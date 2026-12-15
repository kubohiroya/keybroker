import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createBroker,
  issueCode,
  memoryLedger,
  openSqliteLedger,
  pngOnly,
} from "./server.mjs";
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
  let ledger,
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
    ledger = await openSqliteLedger(join(dir, "event.sqlite"));
    server = createBroker({
      ledger,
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
    ledger.close();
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
    const a = issueCode(ledger, { expires: Date.now() + 60000, limit: 1 }),
      b = issueCode(ledger, { expires: Date.now() + 60000, limit: 2 });
    const c = "ws40_" + "x".repeat(32);
    ledger.add(createHash("sha256").update(c).digest("hex"), 0, 1);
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

test("memory broker keeps both quotas and rejects old codes after restart", async () => {
  let calls = 0;
  const make = async () => {
    const ledger = memoryLedger();
    const a = issueCode(ledger, { expires: Date.now() + 60000, limit: 1 });
    const b = issueCode(ledger, { expires: Date.now() + 60000, limit: 2 });
    const server = createBroker({
      ledger,
      apiKey,
      origins: [origin],
      eventLimit: 2,
      fetchImpl: async () => {
        calls++;
        return Response.json({ data: [{ b64_json: src }] });
      },
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = "http://127.0.0.1:" + server.address().port + endpoint;
    return {
      a,
      b,
      post: (code) =>
        fetch(url, {
          method: "POST",
          headers: {
            origin,
            "X-Workshop-Code": code,
            "content-type": "application/json",
          },
          body: JSON.stringify(fixture),
        }),
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  };
  const run = await make();
  try {
    // Concurrent submissions of the last token cannot both reserve it.
    const claims = await Promise.all([run.post(run.a), run.post(run.a)]);
    assert.deepEqual(claims.map((r) => r.status).sort(), [200, 429]);
    assert.equal(
      (await claims.find((r) => r.status === 429).json()).error,
      "code_limit",
    );
    assert.equal((await run.post(run.b)).status, 200);
    const capped = await run.post(run.b);
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).error, "event_limit");
  } finally {
    await run.close();
  }
  const restart = await make();
  try {
    assert.equal((await restart.post(run.a)).status, 401);
    assert.equal((await restart.post(run.b)).status, 401);
    assert.equal(calls, 2);
  } finally {
    await restart.close();
  }
});

test(
  "default CLI issues a private list without creating a DB or overwriting an earlier list",
  { timeout: 10000 },
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), "ws40-memory-"));
    const runner = new URL("./main.mjs", import.meta.url);
    const env = {
      OPENAI_API_KEY: apiKey,
      WS40_ALLOWED_ORIGINS: origin,
      WS40_EVENT_LIMIT: "2",
      WS40_CODE_COUNT: "2",
      PORT: "0",
    };
    const launch = (extra = {}) =>
      spawn(process.execPath, [runner.pathname], {
        cwd,
        env: { ...env, ...extra },
        stdio: ["ignore", "pipe", "pipe"],
      });
    let first = launch();
    try {
      assert.match(
        String((await once(first.stdout, "data"))[0]),
        /loopback \(memory\)/,
      );
      const file = join(cwd, "ws40.codes");
      const original = await readFile(file, "utf8");
      const codes = original.trim().split("\n");
      assert.equal(codes.length, 2);
      assert.equal(new Set(codes).size, 2);
      for (const code of codes) assert.match(code, /^ws40_[A-Za-z0-9_-]{32}$/u);
      assert.equal((await stat(file)).mode & 0o777, 0o600);
      assert.deepEqual(await readdir(cwd), ["ws40.codes"]);
      const closed = once(first, "exit");
      first.kill();
      await closed;
      first = null;
      const again = launch();
      let stderr = "";
      again.stderr.on("data", (data) => {
        stderr += data;
      });
      assert.deepEqual(await once(again, "close"), [1, null]);
      assert.match(stderr, /codes file already exists/);
      assert.equal(await readFile(file, "utf8"), original);
      const unknown = launch({ WS40_STORAGE: "other" });
      assert.deepEqual(await once(unknown, "close"), [1, null]);
    } finally {
      first?.kill();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
