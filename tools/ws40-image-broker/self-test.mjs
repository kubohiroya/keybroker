import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createBroker, issueCode, openLedger, pngOnly } from "./server.mjs";
const src =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkYQAAAAASUVORK5CYII=";
const origin = "https://example.test";
const apiKey = "test-server-only-secret";
const endpoint = "/api/ws40/image";
const fixture = { pose: "kime", details: "笑顔", reference: src, stick: src };
test("PNG only accepts bounded raster input", () => {
  assert.deepEqual(pngOnly(src, 1024, 640), Buffer.from(src, "base64"));
  assert.equal(pngOnly(src, 1024, 0), null);
  assert.equal(
    pngOnly(Buffer.from("<svg/>").toString("base64"), 1024, 640),
    null,
  );
  assert.equal(pngOnly(src, 10, 640), null);
});
test("limit by expiring grant and event across restart; no upload or secret exposure for unauthorized calls", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ws40-broker-"));
  let db,
    server,
    base,
    calls = 0;
  const fake = async (url, request) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/images/edits");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.Authorization, "Bearer " + apiKey);
    const body = request.body;
    assert.equal(body.get("model"), "gpt-image-2.6-flare");
    assert.equal(body.get("n"), "1");
    assert.equal(body.get("size"), "1024x1024");
    assert.equal(body.get("background"), "transparent");
    assert.equal(body.get("output_format"), "png");
    assert.ok([1, 2].includes(body.getAll("image[]").length));
    assert.doesNotMatch(body.get("prompt"), /ws40_|test-server-only-secret/u);
    if (calls === 2) return new Response(apiKey, { status: 500 });
    return Response.json({ data: [{ b64_json: src }] });
  };
  async function start() {
    db = openLedger(join(dir, "event.sqlite"));
    server = createBroker({
      db,
      apiKey,
      origins: [origin],
      eventLimit: 2,
      fetchImpl: fake,
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    base = "http://127.0.0.1:" + server.address().port + endpoint;
  }
  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    server = null;
    db.close();
  }
  const post = (code, data = fixture, from = origin) =>
    fetch(base, {
      method: "POST",
      headers: {
        origin: from,
        "X-Workshop-Code": code,
        "content-type": "application/json",
      },
      body: JSON.stringify(data),
    });
  try {
    await start();
    const a = issueCode(db, { expires: Date.now() + 60000, limit: 1 }),
      b = issueCode(db, { expires: Date.now() + 60000, limit: 2 });
    const c = issueCode(db, { expires: Date.now() + 60000, limit: 1 });
    db.exec(
      "UPDATE grants SET expiry=0 WHERE remaining=1 AND digest=(SELECT digest FROM grants ORDER BY rowid DESC LIMIT 1)",
    );
    assert.equal((await post(c)).status, 401);
    assert.equal((await post("wrong")).status, 401);
    assert.equal((await post(a, fixture, "https://wrong.test")).status, 403);
    const cors = await fetch(base, { method: "OPTIONS", headers: { origin } });
    assert.equal(cors.status, 204);
    assert.equal(cors.headers.get("access-control-allow-origin"), origin);
    assert.equal((await post(a, { ...fixture, model: "other" })).status, 400);
    assert.equal(
      (await post(a, { ...fixture, details: "x".repeat(241) })).status,
      400,
    );
    assert.equal(calls, 0);
    const result = await post(a);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("content-type"), "image/png");
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.deepEqual(
      Buffer.from(await result.arrayBuffer()),
      Buffer.from(src, "base64"),
    );
    await stop();
    await start();
    const spent = await post(a);
    assert.equal(spent.status, 429);
    assert.deepEqual(await spent.json(), { error: "code_limit" });
    const rejected = await post(b, {
      pose: "rejected",
      details: "",
      reference: src,
    });
    assert.equal(rejected.status, 502);
    assert.deepEqual(await rejected.json(), { error: "provider" });
    const capped = await post(b);
    assert.equal(capped.status, 429);
    assert.deepEqual(await capped.json(), { error: "event_limit" });
    assert.equal(calls, 2);
  } finally {
    if (server) await stop();
    await rm(dir, { recursive: true, force: true });
  }
});
