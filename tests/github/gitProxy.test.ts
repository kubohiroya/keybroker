import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleGitProxy } from "../../src/providers/github/handleGitProxy.js";

const origin = "tw-editor://.";
const host = "https://git.example.test";
const root = host + "/v1/git/owner/project.git";
const discovery = root + "/info/refs?service=git-upload-pack";
const upload = root + "/git-upload-pack";
const receive = root + "/git-receive-pack";
const pushId = "00000000-0000-4000-8000-000000000001";
const bearer = "Bearer " + "a".repeat(43) + "." + "b".repeat(43);
const bytes = Uint8Array.of(0, 12, 255);

function fixture(allowWrite = false) {
  const pushIds = new Set<string>();
  const resolve = vi.fn(async (_url: string, init: RequestInit) => {
    const grant = JSON.parse(String(init.body));
    if (grant.credential !== "b".repeat(43))
      return Response.json({ code: "SESSION_REQUIRED" }, { status: 401 });
    if (grant.write && !allowWrite)
      return Response.json({ code: "FORBIDDEN" }, { status: 403 });
    if (grant.pushId) {
      if (pushIds.has(grant.pushId))
        return Response.json({ code: "PUSH_DUPLICATE" }, { status: 409 });
      pushIds.add(grant.pushId);
    }
    if (grant.candidate?.repo === "other")
      return Response.json({ code: "REDIRECT_REJECTED" }, { status: 409 });
    return Response.json({
      owner: "owner",
      repo: grant.candidate?.repo ?? "project",
      accessToken: "ghu_private",
      pushId: grant.pushId,
    });
  });
  const env = {
    GIT_PROXY_ORIGIN: host,
    GIT_ALLOWED_ORIGINS: origin + ",https://editor.example.test",
    GIT_SESSIONS: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: resolve }),
    } as unknown as DurableObjectNamespace,
  };
  const send = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body)
      expect(
        new Uint8Array(await new Response(init.body).arrayBuffer()),
      ).toEqual(bytes);
    return new Response(bytes, {
      headers: {
        "Content-Type": new Headers(init?.headers).get("Accept") ?? "",
        "Set-Cookie": "unsafe=ignored",
      },
    });
  });
  const call = (
    url = discovery,
    { headers, ...init }: RequestInit = {},
    allowedOrigin = origin,
  ) =>
    handleGitProxy(
      new Request(url, {
        ...init,
        headers: { Origin: allowedOrigin, ...headers },
      }),
      env,
      send as typeof fetch,
    );
  return { env, call, resolve, send };
}

beforeEach(() => {
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream {
      constructor(_length: number) {
        super();
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Git Smart HTTP Worker", () => {
  it("accepts Desktop GET and POST preflights without invoking auth", async () => {
    const { call, resolve, send } = fixture();
    for (const [url, method, requested] of [
      [discovery, "GET", "authorization"],
      [upload, "POST", "authorization, content-type"],
      [receive, "POST", "authorization, content-type, git-push-id"],
    ] as const) {
      const response = await call(url, {
        method: "OPTIONS",
        headers: {
          "Access-Control-Request-Method": method,
          "Access-Control-Request-Headers": requested,
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(response.headers.get("Access-Control-Allow-Methods")).toBe(method);
      expect(response.headers.get("Vary")).toContain(
        "Access-Control-Request-Headers",
      );
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("requires a single push ID and a reservation from the BFF before egress", async () => {
    const { call, resolve, send } = fixture(true);
    const headers = {
      Authorization: bearer,
      "Content-Type": "application/x-git-receive-pack-request",
      "Content-Length": String(bytes.byteLength),
    };
    const post = (id: string) =>
      call(receive, {
        method: "POST",
        headers: { ...headers, "Git-Push-Id": id },
        body: bytes,
      });
    expect(
      (await call(receive, { method: "POST", headers, body: bytes })).status,
    ).toBe(400);
    expect((await post("invalid")).status).toBe(400);
    expect((await post(pushId + ", " + pushId)).status).toBe(400);
    expect(
      (
        await call(discovery, {
          headers: { Authorization: bearer, "Git-Push-Id": pushId },
        })
      ).status,
    ).toBe(400);
    expect(resolve).not.toHaveBeenCalled();
    resolve.mockResolvedValueOnce(
      Response.json({
        owner: "owner",
        repo: "project",
        accessToken: "ghu_private",
      }),
    );
    expect((await post(pushId)).status).toBe(502);
    expect(send).not.toHaveBeenCalled();
    const response = await post(pushId);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    const duplicate = await post(pushId);
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "PUSH_DUPLICATE" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(
      new Headers(send.mock.calls[0]?.[1]?.headers).has("Git-Push-Id"),
    ).toBe(false);
  });

  it("streams authenticated GET and POST and builds a separate GitHub Authorization header", async () => {
    const { call, send } = fixture();
    const Authorization = bearer;
    const get = await call(discovery, {
      headers: {
        Authorization,
        Cookie: "leak=token",
        Referer: "https://editor.example.test",
      },
    });
    expect(new Uint8Array(await get.arrayBuffer())).toEqual(bytes);
    expect(get.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(get.headers.has("Set-Cookie")).toBe(false);
    const post = await call(upload, {
      method: "POST",
      headers: {
        Authorization,
        "Content-Length": String(bytes.byteLength),
        "Content-Type": "application/x-git-upload-pack-request",
      },
      body: bytes,
    });
    expect(new Uint8Array(await post.arrayBuffer())).toEqual(bytes);
    for (const [url, init] of send.mock.calls) {
      expect(url).toMatch(/^https:\/\/github\.com\/owner\/project\.git\//u);
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(
        "Basic " + btoa("x-access-token:ghu_private"),
      );
      for (const name of ["Cookie", "Referer", "Origin", "Host"])
        expect(headers.has(name)).toBe(false);
      expect(init?.redirect).toBe("manual");
    }
  });

  it("rejects untrusted origins, targets, bearer and size without contacting upstream Git", async () => {
    const { call, send } = fixture();
    for (const value of [
      "",
      "null",
      "*",
      "tw-editor://./",
      "https://evil.test",
    ]) {
      const response = await call(
        discovery,
        { headers: { Authorization: bearer } },
        value,
      );
      expect(response.status).toBe(403);
      expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
    }
    expect((await call(discovery + "&url=https://evil.test")).status).toBe(400);
    expect(
      (await call(discovery.replace(host, "https://spoof.test"))).status,
    ).toBe(403);
    const unauthorized = await call();
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("Access-Control-Allow-Origin")).toBe(
      origin,
    );
    expect(
      (
        await call(discovery, {
          headers: { Authorization: bearer.replace(/b+/u, "x".repeat(43)) },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await call(root + "/info/refs?service=git-receive-pack", {
          headers: { Authorization: bearer },
        })
      ).status,
    ).toBe(403);
    const headers = {
      Authorization: bearer,
      "Content-Type": "application/x-git-upload-pack-request",
    };
    expect(
      (await call(upload, { method: "POST", headers, body: bytes })).status,
    ).toBe(411);
    expect(
      (
        await call(upload, {
          method: "POST",
          headers: {
            ...headers,
            "Content-Length": String(32 * 1024 * 1024 + 1),
          },
          body: bytes,
        })
      ).status,
    ).toBe(413);
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects disallowed redirects and follows one verified same-repository discovery", async () => {
    const { call, send } = fixture();
    const headers = { Authorization: bearer };
    for (const location of [
      "https://evil.test/owner/project.git/info/refs?service=git-upload-pack",
      "https://github.com/owner/other.git/info/refs?service=git-upload-pack",
    ]) {
      send.mockResolvedValueOnce(
        new Response(null, { status: 307, headers: { Location: location } }),
      );
      expect((await call(discovery, { headers })).status).toBe(409);
    }
    send.mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: {
          Location:
            "https://github.com/owner/renamed.git/info/refs?service=git-upload-pack",
        },
      }),
    );
    expect((await call(discovery, { headers })).status).toBe(200);
    expect(send.mock.calls.at(-1)?.[0]).toContain("/owner/renamed.git/");
    send.mockResolvedValueOnce(
      new Response(null, {
        status: 307,
        headers: {
          Location: "https://github.com/owner/renamed.git/git-upload-pack",
        },
      }),
    );
    expect(
      (
        await call(upload, {
          method: "POST",
          body: bytes,
          headers: {
            ...headers,
            "Content-Type": "application/x-git-upload-pack-request",
            "Content-Length": "3",
          },
        })
      ).status,
    ).toBe(409);
    expect(send).toHaveBeenCalledTimes(5);
  });
});

describe("Public Git reads", () => {
  const publicRoot = root.replace("/v1/git/", "/v1/git-public/");
  const refs = publicRoot + "/info/refs?service=git-upload-pack";
  const pack = publicRoot + "/git-upload-pack";
  const post = {
    method: "POST",
    headers: {
      "Content-Type": "application/x-git-upload-pack-request",
      "Content-Length": "3",
    },
    body: bytes,
  };

  it("relays discovery and pack without a session or credentials", async () => {
    const { call, send, resolve } = fixture();
    const options = await call(pack, {
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    expect(options.status).toBe(204);
    expect(options.headers.get("Access-Control-Allow-Headers")).toBe(
      "content-type",
    );
    for (const response of [await call(refs), await call(pack, post)]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("Set-Cookie")).toBeNull();
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe(origin);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
    expect(resolve).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
    for (const [url, init] of send.mock.calls) {
      expect(url).toMatch(/^https:\/\/github\.com\/owner\/project\.git\//u);
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
      expect(new Headers(init?.headers).has("Cookie")).toBe(false);
      expect(init?.redirect).toBe("manual");
    }
  });

  it("rejects writes, credentials, oversized packs and untrusted origins before forwarding", async () => {
    const { call, send, resolve } = fixture();
    expect(
      (await call(publicRoot + "/info/refs?service=git-receive-pack")).status,
    ).toBe(403);
    expect((await call(publicRoot + "/git-receive-pack", post)).status).toBe(
      403,
    );
    for (const key of ["Authorization", "Cookie", "Git-Push-Id"])
      expect((await call(refs, { headers: { [key]: bearer } })).status).toBe(
        400,
      );
    expect(
      (
        await call(pack, {
          ...post,
          headers: { ...post.headers, "Content-Length": "33554433" },
        })
      ).status,
    ).toBe(413);
    expect((await call(refs, {}, "https://other.example")).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("requests authentication only when the remote is unavailable anonymously", async () => {
    const { call, send, resolve } = fixture();
    for (const [upstream, expected] of [
      [401, 401],
      [404, 401],
      [403, 403],
      [429, 429],
      [502, 502],
      [302, 409],
    ] as const) {
      send.mockResolvedValueOnce(
        new Response(null, {
          status: upstream,
          headers: { Location: discovery },
        }),
      );
      const response = await call(refs);
      expect(response.status).toBe(expected);
      if (expected === 401)
        expect(await response.json()).toMatchObject({
          code: "SESSION_REQUIRED",
        });
    }
    expect(send).toHaveBeenCalledTimes(6);
    expect(resolve).not.toHaveBeenCalled();
  });
});
