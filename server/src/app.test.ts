import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { createHash, generateKeyPairSync, sign as signData, type KeyObject } from "node:crypto";
import { createApp, type Deps } from "./app.js";
import { DEFAULT_LINK_ISSUER, loadConfig, type Config } from "./config.js";

function b64url(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function fakeJwt(exp: number, sid: string): string {
  return `${b64url({ alg: "ES256", kid: "k1" })}.${b64url({ exp, sid })}.sig`;
}

function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    port: 0,
    coreUrl: "http://core.test",
    webDist: "/nonexistent",
    cookieSecure: false,
    devProxy: false,
    pickupEnabled: true,
    idp: {},
    cspReportOnly: false,
    lens: null,
    ...overrides,
  };
}

function sessionCreated(accessToken: string, refreshToken: string): Record<string, unknown> {
  return {
    accessToken,
    refreshToken,
    tokenType: "Bearer",
    expiresAt: new Date().toISOString(),
    principal: { type: "user", id: "11111111-1111-1111-1111-111111111111", displayName: "Ada" },
  };
}

describe("BFF closed route set", () => {
  let server: Server;
  let base = "";
  let core: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;
  let nowMs: number;
  let deps: Deps;

  beforeAll(async () => {
    nowMs = 1_700_000_000_000;
    core = vi.fn();
    deps = { core, now: () => nowMs };
    server = createApp(testConfig({ devProxy: true }), deps);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    core.mockReset();
  });

  const H = { "x-weftplane-console": "1" };

  function jwt(expiresInS: number): string {
    return fakeJwt(Math.floor(nowMs / 1000) + expiresInS, "22222222-2222-2222-2222-222222222222");
  }

  it("never discloses unknown auth routes without the CSRF header (closed set)", async () => {
    const res = await fetch(`${base}/auth/nope`);
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
  });

  it("requires the CSRF header on non-navigation BFF routes", async () => {
    const res = await fetch(`${base}/auth/session/pickup`, { method: "POST" });
    expect(res.status).toBe(403);
    expect((await res.json()).type).toBe("csrf-missing-header");
  });

  it("picks up an id_token session and sets the strict cookie", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_aaa")), { status: 201 }));
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "idt.abc.def" }),
    });
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("wfp_console_srt=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Path=/auth");
    const body = (await res.json()) as { accessToken: string };
    expect(body.accessToken).toBe(access);
    const [path, init] = core.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/auth/sessions");
    expect(String(init?.body)).toContain('"client":"console"');
  });

  it("picks up a bootstrap session", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_bbb")), { status: 201 }));
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "bootstrap", token: "wfp_bootstrap_x" }),
    });
    expect(res.status).toBe(200);
    const [path] = core.mock.calls[0] as [string];
    expect(path).toBe("/v1/auth/bootstrap/session");
  });

  it("passes the pinned bootstrap provisioning shape through unchanged", async () => {
    const access = jwt(900);
    const provisioned = {
      workspace: { name: "default", id: "11111111-1111-1111-1111-111111111111", status: "created" },
      project: { name: "default", id: "22222222-2222-2222-2222-222222222222", status: "created" },
      binding: { role: "admin", scope: "workspace", status: "created" },
      report: ["workspace default created", "project default created", "workspace admin binding created"],
    };
    core.mockResolvedValue(
      new Response(JSON.stringify({ ...sessionCreated(access, "wfp_srt_ppp"), provisioned }), { status: 201 }),
    );
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "bootstrap", token: "wfp_bootstrap_x" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { provisioned: unknown }).provisioned).toEqual(provisioned);
  });

  it("forwards extra provisioned fields from a newer Core without interpreting them", async () => {
    const access = jwt(900);
    const provisioned = {
      workspace: { name: "default", id: "11111111-1111-1111-1111-111111111111", status: "existing" },
      project: { name: "default", id: "22222222-2222-2222-2222-222222222222", status: "existing" },
      binding: { role: "admin", scope: "workspace", status: "existing" },
      report: ["workspace default existing"],
      futureField: { hint: "keep me" },
    };
    core.mockResolvedValue(
      new Response(JSON.stringify({ ...sessionCreated(access, "wfp_srt_ppp2"), provisioned }), { status: 201 }),
    );
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "bootstrap", token: "wfp_bootstrap_x" }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { provisioned: unknown }).provisioned).toEqual(provisioned);
  });

  it("does not synthesize provisioned when Core omits it", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_nopp")), { status: 201 }));
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "bootstrap", token: "wfp_bootstrap_x" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).not.toHaveProperty("provisioned");
  });

  it("surfaces core problems on pickup verbatim", async () => {
    core.mockResolvedValue(
      new Response(JSON.stringify({ type: "invalid-id-token", title: "ID token rejected" }), { status: 401 }),
    );
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "bad" }),
    });
    expect(res.status).toBe(401);
    expect((await res.json()).type).toBe("invalid-id-token");
  });

  it("rejects malformed pickup JSON with 400 validation-failed and a request id", async () => {
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const body = (await res.json()) as { type: string; title: string };
    expect(body.type).toBe("validation-failed");
    expect(body.title).toBe("Malformed JSON body");
    expect(core.mock.calls).toHaveLength(0);
  });

  it("keeps empty pickup body equivalent to {} and rejects non-object JSON with 400", async () => {
    const empty = await fetch(`${base}/auth/session/pickup`, { method: "POST", headers: H });
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { type: string }).type).toBe("validation-failed");
    const nul = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: "null",
    });
    expect(nul.status).toBe(400);
    expect(((await nul.json()) as { type: string }).type).toBe("validation-failed");
    expect(core.mock.calls).toHaveLength(0);
  });

  it("rejects oversized pickup payloads with 413 payload-too-large", async () => {
    const res = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: `{"kind":"id_token","token":"${"x".repeat((1 << 20) + 1)}"}`,
    });
    expect(res.status).toBe(413);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(((await res.json()) as { type: string }).type).toBe("payload-too-large");
    expect(core.mock.calls).toHaveLength(0);
  });

  it("serves the cached access token from the cookie without calling core", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_ccc")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
    const calls = core.mock.calls.length;
    const res = await fetch(`${base}/auth/session`, { headers: { ...H, cookie } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { accessToken: string }).accessToken).toBe(access);
    expect(core.mock.calls.length).toBe(calls);
  });

  it("refreshes server-side and rotates the cookie after a restart loses the cache", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_ddd")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];

    const restarted = createApp(testConfig({ devProxy: true }), { core, now: () => nowMs });
    await new Promise<void>((r) => restarted.listen(0, "127.0.0.1", r));
    try {
      const addr = restarted.address();
      const base2 = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      core.mockResolvedValue(
        new Response(JSON.stringify(sessionCreated(jwt(900), "wfp_srt_eee")), { status: 200 }),
      );
      const res = await fetch(`${base2}/auth/session`, { headers: { ...H, cookie } });
      expect(res.status).toBe(200);
      const last = core.mock.calls[core.mock.calls.length - 1] as [string];
      expect(last[0]).toBe("/v1/auth/sessions/refresh");
      expect(res.headers.get("set-cookie") ?? "").toContain("wfp_srt_eee");
    } finally {
      restarted.close();
    }
  });

  it("renders the family-kill on refresh reuse and clears the cookie", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_fff")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];

    const restarted = createApp(testConfig(), { core, now: () => nowMs });
    await new Promise<void>((r) => restarted.listen(0, "127.0.0.1", r));
    try {
      const addr = restarted.address();
      const base2 = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      core.mockResolvedValue(
        new Response(JSON.stringify({ type: "refresh-revoked", title: "Token family revoked" }), { status: 401 }),
      );
      const res = await fetch(`${base2}/auth/session`, { headers: { ...H, cookie } });
      expect(res.status).toBe(401);
      expect((await res.json()).type).toBe("refresh-revoked");
      expect(res.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
    } finally {
      restarted.close();
    }
  });

  it("proxies only read verbs and the closed write allowlist through /v1 with the user's bearer", async () => {
    const access = jwt(900);
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_ggg")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
    core.mock.calls.length = 0;
    core.mockResolvedValue(
      new Response(JSON.stringify({ results: [], facets: {}, nextCursor: null }), {
        status: 200,
        headers: { "content-type": "application/json", "x-weftplane-degraded": "catalog-only" },
      }),
    );
    const res = await fetch(`${base}/v1/artifacts?q=x`, { headers: { ...H, cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-weftplane-degraded")).toBe("catalog-only");
    const [path, init] = core.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/artifacts?q=x");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    expect(new Headers(init?.headers).get("cookie")).toBeNull();

    const post = await fetch(`${base}/v1/clusters`, {
      method: "POST",
      headers: { ...H, cookie },
      body: "{}",
    });
    expect(post.status).toBe(404);
    expect((await post.json()).type).toBe("not-found");
  });

  it("forwards allowlisted IAM and session writes with body and idempotency headers", async () => {
    core.mockResolvedValue(
      new Response(JSON.stringify({ results: [], facets: {}, nextCursor: null }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const access = jwt(900);
    const cases: Array<[string, string, string | undefined, number]> = [
      ["POST", "/v1/workspaces", JSON.stringify({ name: "acme" }), 201],
      ["PATCH", "/v1/workspaces/acme/projects/weather", JSON.stringify({}), 200],
      ["DELETE", "/v1/workspaces/acme/service_accounts/11111111-1111-1111-1111-111111111111", undefined, 204],
      ["POST", "/v1/workspaces/acme/service_accounts/11111111-1111-1111-1111-111111111111/tokens", JSON.stringify({ name: "ci" }), 201],
      ["PATCH", "/v1/users/11111111-1111-1111-1111-111111111111", JSON.stringify({ status: "disabled" }), 200],
      ["DELETE", "/v1/groups/11111111-1111-1111-1111-111111111111/members?userId=22222222-2222-2222-2222-222222222222", undefined, 204],
      ["DELETE", "/v1/auth/sessions/33333333-3333-3333-3333-333333333333", undefined, 204],
      ["PUT", "/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest", JSON.stringify({ manifestDigest: "sha256:abc" }), 200],
      ["POST", "/v1/workspaces/acme/releases", JSON.stringify({ project: "p", name: "n", artifact: { type: "agent", name: "a", digest: "sha256:x" } }), 201],
    ];
    for (const [method, path, body, status] of cases) {
      core.mock.calls.length = 0;
      core.mockResolvedValueOnce(new Response(status === 204 ? null : JSON.stringify({ ok: true }), { status, headers: { "content-type": "application/json" } }));
      const headers: Record<string, string> = { ...H, authorization: `Bearer ${access}`, "idempotency-key": "idem-1" };
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(`${base}${path}`, { method, headers, body });
      expect(res.status).toBe(status);
      const [gotPath, init] = core.mock.calls[0] as [string, RequestInit];
      expect(gotPath).toBe(path);
      expect(init?.method).toBe(method);
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
      expect(new Headers(init?.headers).get("idempotency-key")).toBe("idem-1");
      if (body !== undefined) {
        expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
        expect(String(init?.body)).toBe(body);
      } else {
        expect(init?.body).toBeUndefined();
      }
    }
  });

  it("forwards the dashboard link mint POST and preserves Core status, headers, and body", async () => {
    const access = jwt(900);
    const minted = {
      token: "eyJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJ3ZWZ0cGxhbmUtY29uc29sZSJ9.sig",
      expiresAt: "2023-11-14T22:18:20Z",
      workspace: "acme",
      view: "/lens/usage",
      url: "https://console.test/link?slt=eyJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJ3ZWZ0cGxhbmUtY29uc29sZSJ9.sig",
    };
    const body = { view: "/lens/usage" };
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(minted), {
        status: 201,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store",
          "x-weftplane-degraded": "policy-precheck-skipped",
          "x-request-id": "req_mint",
        },
      }),
    );
    const res = await fetch(`${base}/v1/workspaces/acme/dashboard/links`, {
      method: "POST",
      headers: { ...H, authorization: `Bearer ${access}`, "content-type": "application/json", "idempotency-key": "idem-mint" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-weftplane-degraded")).toBe("policy-precheck-skipped");
    expect(res.headers.get("x-request-id")).toBe("req_mint");
    expect(await res.json()).toEqual(minted);
    const [gotPath, init] = core.mock.calls[0] as [string, RequestInit];
    expect(gotPath).toBe("/v1/workspaces/acme/dashboard/links");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("idem-mint");
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it("refuses non-allowlisted methods and paths inside the /v1 closed set", async () => {
    const access = jwt(900);
    const bad: Array<[string, string]> = [
      ["POST", "/v1/webhook_subscriptions"],
      ["PUT", "/v1/workspaces/acme/projects/weather"],
      ["DELETE", "/v1/workspaces/acme/role_bindings"],
      ["POST", "/v1/workspaces/acme/role_bindings/abc"],
      ["PUT", "/v1/workspaces/acme/dashboard/links"],
      ["DELETE", "/v1/publish/sessions"],
      ["POST", "/v1/publish/sessions/abc"],
      ["DELETE", "/v1/workspaces/acme/publish/sessions/abc/manifest"],
    ];
    for (const [method, path] of bad) {
      core.mock.calls.length = 0;
      const res = await fetch(`${base}${path}`, { method, headers: { ...H, authorization: `Bearer ${access}` }, body: "{}" });
      expect(res.status).toBe(404);
      expect(core.mock.calls).toHaveLength(0);
    }
  });

  it("dev proxy forwards the SPA's in-memory Authorization header without any cookie", async () => {
    core.mock.calls.length = 0;
    core.mockResolvedValue(
      new Response(JSON.stringify({ results: [], facets: {}, nextCursor: null }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const access = jwt(900);
    const res = await fetch(`${base}/v1/artifacts`, { headers: { ...H, authorization: `Bearer ${access}` } });
    expect(res.status).toBe(200);
    const [path, init] = core.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/v1/artifacts");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    expect(new Headers(init?.headers).get("cookie")).toBeNull();
  });

  it("returns 502 upstream when Core transport fails on the first passthrough attempt", async () => {
    const access = jwt(900);
    core.mockResolvedValueOnce(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_to1")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    expect(pickup.status).toBe(200);
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
    core.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const res = await fetch(`${base}/v1/artifacts`, { headers: { ...H, cookie } });
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(((await res.json()) as { type: string }).type).toBe("upstream");
  });

  it("returns 502 upstream when the retry passthrough throws after a 401", async () => {
    const access = jwt(900);
    core.mockResolvedValueOnce(new Response(JSON.stringify(sessionCreated(access, "wfp_srt_retry")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    expect(pickup.status).toBe(200);
    const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
    core.mockResolvedValueOnce(
      new Response(JSON.stringify({ type: "unauthorized", title: "Unauthorized" }), {
        status: 401,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    core.mockRejectedValueOnce(new Error("socket hang up"));
    const res = await fetch(`${base}/v1/artifacts`, { headers: { ...H, cookie } });
    expect(res.status).toBe(502);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(((await res.json()) as { type: string }).type).toBe("upstream");
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/auth/sessions", "/v1/artifacts", "/v1/artifacts"]);
    const [, retryInit] = core.mock.calls[2] as [string, RequestInit];
    expect(new Headers(retryInit?.headers).get("authorization")).toBe(`Bearer ${access}`);
  });

  it("passes Core 401 and non-2xx responses through unchanged instead of 502", async () => {
    const access = jwt(900);
    const unauthorized = { type: "unauthorized", title: "Unauthorized" };
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(unauthorized), {
        status: 401,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    const res401 = await fetch(`${base}/v1/artifacts`, { headers: { ...H, authorization: `Bearer ${access}` } });
    expect(res401.status).toBe(401);
    expect(await res401.json()).toEqual(unauthorized);
    const notFound = { type: "not-found", title: "Not found" };
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(notFound), {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      }),
    );
    const res404 = await fetch(`${base}/v1/workspaces/acme`, {
      method: "PATCH",
      headers: { ...H, authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(res404.status).toBe(404);
    expect(await res404.json()).toEqual(notFound);
  });

  it("dev proxy forwards the approval decision POST with its body and headers", async () => {
    core.mock.calls.length = 0;
    const access = jwt(900);
    const approvalId = "01a27aad-09db-7aab-9146-b8d5dbb4f511";
    const body = { decision: "approve", note: "ok" };
    core.mockResolvedValue(
      new Response(JSON.stringify({ id: approvalId, status: "approved" }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const res = await fetch(`${base}/v1/approvals/${approvalId}/decision`, {
      method: "POST",
      headers: { ...H, authorization: `Bearer ${access}`, "content-type": "application/json", "idempotency-key": "idem-1" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("approved");
    const [path, init] = core.mock.calls[0] as [string, RequestInit];
    expect(path).toBe(`/v1/approvals/${approvalId}/decision`);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("idem-1");
    expect(String(init?.body)).toBe(JSON.stringify(body));
  });

  it("asserts the CSP header verbatim on every response", async () => {
    const res = await fetch(`${base}/auth/config`);
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("require-trusted-types-for 'script'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("sets Cache-Control: no-store on token-bearing auth responses", async () => {
    core.mockResolvedValue(new Response(JSON.stringify(sessionCreated(jwt(900), "wfp_srt_cache")), { status: 201 }));
    const pickup = await fetch(`${base}/auth/session/pickup`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({ kind: "id_token", token: "t" }),
    });
    expect(pickup.headers.get("cache-control")).toBe("no-store");
  });

  it("survives a malformed cookie jar with 401, not 500", async () => {
    const res = await fetch(`${base}/auth/session`, { headers: { ...H, cookie: "wfp_console_srt=%zz; other=%QQ" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
  });

  it("returns 204 on logout when Core revokes the session or reports it missing", async () => {
    for (const status of [204, 404]) {
      const access = jwt(900);
      core.mockResolvedValueOnce(
        new Response(JSON.stringify(sessionCreated(access, `wfp_srt_logout_${status}`)), { status: 201 }),
      );
      const pickup = await fetch(`${base}/auth/session/pickup`, {
        method: "POST",
        headers: { ...H, "content-type": "application/json" },
        body: JSON.stringify({ kind: "id_token", token: "t" }),
      });
      const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
      core.mockResolvedValueOnce(new Response(null, { status }));
      const res = await fetch(`${base}/auth/logout`, { method: "POST", headers: { ...H, cookie } });
      expect(res.status).toBe(204);
      expect(res.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
      const [path, init] = core.mock.calls[core.mock.calls.length - 1] as [string, RequestInit];
      expect(path).toBe("/v1/auth/sessions/22222222-2222-2222-2222-222222222222");
      expect(init?.method).toBe("DELETE");
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${access}`);
    }
  });

  it("returns 502 upstream and clears the local session when Core revocation fails", async () => {
    for (const mode of ["throw", "500"] as const) {
      const access = jwt(900);
      core.mockResolvedValueOnce(
        new Response(JSON.stringify(sessionCreated(access, `wfp_srt_revfail_${mode}`)), { status: 201 }),
      );
      const pickup = await fetch(`${base}/auth/session/pickup`, {
        method: "POST",
        headers: { ...H, "content-type": "application/json" },
        body: JSON.stringify({ kind: "id_token", token: "t" }),
      });
      const cookie = (pickup.headers.get("set-cookie") ?? "").split(";")[0];
      if (mode === "throw") {
        core.mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
      } else {
        core.mockResolvedValueOnce(
          new Response(JSON.stringify({ type: "internal", title: "boom" }), {
            status: 500,
            headers: { "content-type": "application/problem+json" },
          }),
        );
      }
      const res = await fetch(`${base}/auth/logout`, { method: "POST", headers: { ...H, cookie } });
      expect(res.status).toBe(502);
      expect(res.headers.get("content-type")).toContain("application/problem+json");
      expect(((await res.json()) as { type: string }).type).toBe("upstream");
      expect(res.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
      core.mockResolvedValueOnce(
        new Response(JSON.stringify({ type: "refresh-revoked", title: "Token family revoked" }), { status: 401 }),
      );
      const check = await fetch(`${base}/auth/session`, { headers: { ...H, cookie } });
      expect(check.status).toBe(401);
    }
  });

  it("emits report-only CSP when configured", async () => {
    const ro = createApp(testConfig({ cspReportOnly: true }), deps);
    await new Promise<void>((r) => ro.listen(0, "127.0.0.1", r));
    try {
      const addr = ro.address();
      const roBase = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      const res = await fetch(`${roBase}/auth/config`);
      expect(res.headers.get("content-security-policy")).toBeNull();
      expect(res.headers.get("content-security-policy-report-only") ?? "").toContain("default-src 'none'");
    } finally {
      ro.close();
    }
  });

  it("omits plain-HTTP Core origins from connect-src and advertises HTTPS ones as before", async () => {
    const httpApp = createApp(testConfig({ coreUrl: "http://weftplane-core:8081" }), deps);
    const httpsApp = createApp(testConfig({ coreUrl: "https://weftplane-core:8443" }), deps);
    await new Promise<void>((r) => httpApp.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => httpsApp.listen(0, "127.0.0.1", r));
    try {
      const port = (s: Server): number => {
        const addr = s.address();
        return typeof addr === "object" && addr ? addr.port : 0;
      };
      const httpRes = await fetch(`http://127.0.0.1:${port(httpApp)}/auth/config`);
      const httpCsp = httpRes.headers.get("content-security-policy") ?? "";
      expect(httpCsp).toContain("connect-src 'self'");
      expect(httpCsp).not.toContain("weftplane-core");
      expect(httpCsp).not.toContain("wss://");
      const httpsRes = await fetch(`http://127.0.0.1:${port(httpsApp)}/auth/config`);
      const httpsCsp = httpsRes.headers.get("content-security-policy") ?? "";
      expect(httpsCsp).toContain("connect-src 'self' https://weftplane-core:8443 wss://weftplane-core:8443");
    } finally {
      httpApp.close();
      httpsApp.close();
    }
  });
});

describe("lens BFF proxy", () => {
  const LENS_H = { "x-weftplane-console": "1", authorization: "Bearer user-jwt" };

  function coreReply(url: string): Response | undefined {
    if (url.includes("/v1/workspaces")) {
      return new Response(JSON.stringify({ items: [{ id: "w1-uuid", name: "acme" }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/v1/whoami")) {
      return new Response(
        JSON.stringify({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "w1-uuid", role: "viewer" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return undefined;
  }

  it("503s when unconfigured, independent of the dev-proxy gate", async () => {
    const unconfiguredCore = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
    const srv = createApp(testConfig({ devProxy: false }), { core: unconfiguredCore, now: () => 0 });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const addr = srv.address();
      const b = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      const res = await fetch(`${b}/v1/lens/traces?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(503);
      expect((await res.json()).type).toBe("lens-unconfigured");
    } finally {
      srv.close();
    }
  });

  describe("configured", () => {
    let server: Server;
    let base = "";
    const core = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
    const lensFetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

    beforeAll(async () => {
      server = createApp(testConfig({ devProxy: true, lens: { queryUrl: "http://lens.test", queryToken: "lens-secret" } }), {
        core,
        lensFetch: lensFetch as unknown as typeof fetch,
        now: () => 0,
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const addr = server.address();
      base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    });

    afterAll(() => {
      server.close();
    });

    beforeEach(() => {
      core.mockReset();
      lensFetch.mockReset();
    });

    it("resolves the workspace server-side, injects the lens token, and forwards the SPA bearer to core only", async () => {
      core.mockImplementation((path: string) => Promise.resolve(coreReply(path)!));
      lensFetch.mockResolvedValue(new Response(JSON.stringify({ spans: [{ traceId: "t1" }], nextPageToken: "" }), { status: 200, headers: { "content-type": "application/json" } }));
      const res = await fetch(`${base}/v1/lens/traces?workspace=acme&model=claude&pageSize=50`, { headers: LENS_H });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { spans: unknown[] }).spans).toHaveLength(1);
      const [lensUrl, lensInit] = lensFetch.mock.calls[0] as [string, RequestInit];
      expect(lensUrl).toBe("http://lens.test/weftplane.lens.v1.LensQuery/QueryTraces");
      expect(new Headers(lensInit?.headers).get("authorization")).toBe("Bearer lens-secret");
      expect(JSON.parse(String(lensInit?.body))).toEqual({ workspace: "w1-uuid", model: "claude", pageSize: 50 });
      const [corePath, coreInit] = core.mock.calls[0] as [string, RequestInit];
      expect(corePath).toBe("/v1/workspaces");
      expect(new Headers(coreInit?.headers).get("authorization")).toBe("Bearer user-jwt");
    });

    it("refuses a caller with no lens-capable binding on the workspace", async () => {
      core.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes("/v1/whoami")
            ? new Response(JSON.stringify({ bindings: [{ id: "b1", scope: "workspace", workspace: "other-uuid", role: "viewer" }] }), { status: 200 })
            : new Response(JSON.stringify({ items: [{ id: "w1-uuid", name: "acme" }] }), { status: 200 }),
        ),
      );
      const res = await fetch(`${base}/v1/lens/traces?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(403);
      expect((await res.json()).type).toBe("lens-forbidden");
      expect(lensFetch.mock.calls).toHaveLength(0);
    });

    it("refuses auditor and custom-role-only principals", async () => {
      core.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes("/v1/whoami")
            ? new Response(
                JSON.stringify({ bindings: [{ id: "b1", scope: "workspace", workspace: "w1-uuid", role: "auditor" }, { id: "b2", scope: "workspace", workspace: "w1-uuid", role: { customRoleId: "cr1" } }] }),
                { status: 200 },
              )
            : new Response(JSON.stringify({ items: [{ id: "w1-uuid", name: "acme" }] }), { status: 200 }),
        ),
      );
      const res = await fetch(`${base}/v1/lens/traces?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(403);
    });

    it("404s an unknown workspace without calling lens", async () => {
      core.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes("/v1/workspaces")
            ? new Response(JSON.stringify({ items: [] }), { status: 200 })
            : new Response("{}", { status: 200 }),
        ),
      );
      const res = await fetch(`${base}/v1/lens/traces?workspace=nope`, { headers: LENS_H });
      expect(res.status).toBe(404);
      expect((await res.json()).type).toBe("workspace-not-found");
    });

    it("rewrites the usage body with wire groupBy enums and timeRange", async () => {
      core.mockImplementation((path: string) => Promise.resolve(coreReply(path)!));
      lensFetch.mockResolvedValue(new Response(JSON.stringify({ groups: [], nextPageToken: "" }), { status: 200 }));
      const res = await fetch(`${base}/v1/lens/usage`, {
        method: "POST",
        headers: { ...LENS_H, "content-type": "application/json" },
        body: JSON.stringify({ workspace: "acme", groupBy: ["model", "day"], start: "2026-11-25T00:00:00Z", end: "2026-11-26T00:00:00Z" }),
      });
      expect(res.status).toBe(200);
      const [lensUrl, lensInit] = lensFetch.mock.calls[0] as [string, RequestInit];
      expect(lensUrl).toBe("http://lens.test/weftplane.lens.v1.LensQuery/QueryTokenUsage");
      expect(JSON.parse(String(lensInit?.body))).toEqual({
        workspace: "w1-uuid",
        groupBy: ["GROUP_BY_MODEL", "GROUP_BY_DAY"],
        timeRange: { start: "2026-11-25T00:00:00Z", end: "2026-11-26T00:00:00Z" },
      });
    });

    it("rewrites lens connect errors into problem+json", async () => {
      core.mockImplementation((path: string) => Promise.resolve(coreReply(path)!));
      lensFetch.mockResolvedValue(new Response(JSON.stringify({ code: "permission_denied", message: "telemetry-scope-denied" }), { status: 403 }));
      const res = await fetch(`${base}/v1/lens/traces?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(403);
      expect(res.headers.get("content-type")).toBe("application/problem+json");
      const doc = (await res.json()) as { type: string; detail?: string };
      expect(doc.type).toBe("lens-error");
      expect(doc.detail).toBe("telemetry-scope-denied");
    });

    it("404s unknown lens subpaths (closed set)", async () => {
      const res = await fetch(`${base}/v1/lens/anything`, { headers: LENS_H });
      expect(res.status).toBe(404);
    });

    it("forwards reconciliation for workspace admins with query-derived body", async () => {
      core.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes("/v1/whoami")
            ? new Response(JSON.stringify({ bindings: [{ id: "b1", scope: "workspace", workspace: "w1-uuid", role: "admin" }] }), { status: 200 })
            : new Response(JSON.stringify({ items: [{ id: "w1-uuid", name: "acme" }] }), { status: 200 }),
        ),
      );
      lensFetch.mockResolvedValue(new Response(JSON.stringify({ rows: [], nextPageToken: "" }), { status: 200 }));
      const res = await fetch(
        `${base}/v1/lens/reconciliation?workspace=acme&releaseDigest=sha256:abc&start=2026-11-25T00:00:00Z&end=2026-11-26T00:00:00Z&pageSize=20`,
        { headers: LENS_H },
      );
      expect(res.status).toBe(200);
      const [lensUrl, lensInit] = lensFetch.mock.calls[0] as [string, RequestInit];
      expect(lensUrl).toBe("http://lens.test/weftplane.lens.v1.LensQuery/QueryReconciliation");
      expect(JSON.parse(String(lensInit?.body))).toEqual({
        workspace: "w1-uuid",
        releaseDigest: "sha256:abc",
        timeRange: { start: "2026-11-25T00:00:00Z", end: "2026-11-26T00:00:00Z" },
        pageSize: 20,
      });
    });

    it("restricts reconciliation to admin bindings", async () => {
      core.mockImplementation((path: string) => Promise.resolve(coreReply(path)!));
      const res = await fetch(`${base}/v1/lens/reconciliation?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(403);
      expect((await res.json()).type).toBe("lens-forbidden");
      expect(lensFetch.mock.calls).toHaveLength(0);
    });

    it("rejects a non-GET reconciliation request", async () => {
      const res = await fetch(`${base}/v1/lens/reconciliation`, {
        method: "POST",
        headers: { ...LENS_H, "content-type": "application/json" },
        body: JSON.stringify({ workspace: "acme" }),
      });
      expect(res.status).toBe(405);
    });

    it("forwards deploy events as QueryDeployEvents with query-derived body", async () => {
      core.mockImplementation((path: string) => Promise.resolve(coreReply(path)!));
      lensFetch.mockResolvedValue(
        new Response(JSON.stringify({ events: [{ eventId: "ev1", type: "deploy.release.updated" }], nextPageToken: "" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const res = await fetch(
        `${base}/v1/lens/deploy-events?workspace=acme&releaseNamespace=default&releaseName=sre-assistant&start=2026-11-25T00:00:00Z&end=2026-11-26T00:00:00Z&projectId=p1&pageSize=25&pageToken=cursor-1`,
        { headers: LENS_H },
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as { events: unknown[] }).events).toHaveLength(1);
      const [lensUrl, lensInit] = lensFetch.mock.calls[0] as [string, RequestInit];
      expect(lensUrl).toBe("http://lens.test/weftplane.lens.v1.LensQuery/QueryDeployEvents");
      expect(new Headers(lensInit?.headers).get("authorization")).toBe("Bearer lens-secret");
      expect(JSON.parse(String(lensInit?.body))).toEqual({
        workspace: "w1-uuid",
        releaseNamespace: "default",
        releaseName: "sre-assistant",
        timeRange: { start: "2026-11-25T00:00:00Z", end: "2026-11-26T00:00:00Z" },
        projectId: "p1",
        pageSize: 25,
        pageToken: "cursor-1",
      });
    });

    it("refuses deploy events for a caller without a lens-capable binding", async () => {
      core.mockImplementation((path: string) =>
        Promise.resolve(
          path.includes("/v1/whoami")
            ? new Response(JSON.stringify({ bindings: [{ id: "b1", scope: "workspace", workspace: "other-uuid", role: "viewer" }] }), { status: 200 })
            : new Response(JSON.stringify({ items: [{ id: "w1-uuid", name: "acme" }] }), { status: 200 }),
        ),
      );
      const res = await fetch(`${base}/v1/lens/deploy-events?workspace=acme`, { headers: LENS_H });
      expect(res.status).toBe(403);
      expect((await res.json()).type).toBe("lens-forbidden");
      expect(lensFetch.mock.calls).toHaveLength(0);
    });
  });
});

function signedCompactJws(privateKey: KeyObject, header: Record<string, unknown>, payload: Record<string, unknown>, alg: string): string {
  const h = Buffer.from(JSON.stringify(header)).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const data = Buffer.from(`${h}.${p}`, "ascii");
  const sig =
    alg === "ES256"
      ? signData("sha256", data, { key: privateKey, dsaEncoding: "ieee-p1363" })
      : signData(null, data, privateKey);
  return `${h}.${p}.${sig.toString("base64url")}`;
}

describe("publish BFF", () => {
  const H = { "x-weftplane-console": "1", authorization: "Bearer user-jwt", "content-type": "application/json" };
  const MT_INSTRUCTIONS = "application/vnd.weftplane.agent.instructions.v1+markdown";
  const MT_README = "application/vnd.weftplane.readme.v1+markdown";
  const INSTRUCTIONS = "# Instructions\nBe helpful and concise.\n";
  const sha256 = (data: Buffer | string): string => `sha256:${createHash("sha256").update(data).digest("hex")}`;

  function agentDescriptor(instructions = INSTRUCTIONS, specOverrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      schemaVersion: 1,
      type: "agent",
      spec: {
        name: "weather",
        version: "1.0.0",
        description: "Weather agent",
        labels: ["weather"],
        references: { tools: [], mcp: [], skills: [], prompts: [], subAgents: [] },
        instructionsDigest: sha256(Buffer.from(instructions, "utf8")),
        ...specOverrides,
      },
    };
  }

  const descriptor = agentDescriptor();
  const sessionId = "0192f0a0-7a00-7000-8000-000000000001";
  const sessionResponse = {
    session: {
      id: sessionId,
      workspaceId: "0192f0a0-7a00-7000-8000-000000000002",
      artifactKey: "agent/weather",
      version: "1.0.0",
      state: "validating",
      specDigest: sha256(JSON.stringify(descriptor)),
      requestedBy: "11111111-1111-1111-1111-111111111111",
      createdAt: "2023-11-14T22:13:20Z",
      expiresAt: "2023-11-14T22:28:20Z",
    },
    report: {
      referrals: {
        schema: "weftplane.referral-report.v1",
        status: "passed",
        checked_at: "2023-11-14T22:13:20Z",
        workspace: "0192f0a0-7a00-7000-8000-000000000002",
        references: [],
        failures: 0,
      },
      labels: ["weather"],
      channels: ["stable"],
    },
    pushPlan: {
      repo: "registry.local:5000/weftplane/agent/weather",
      versionTag: "v1.0.0",
      channels: ["stable"],
      maxLayers: 8,
      maxArtifactBytes: 4096,
      maxLayerBytes: 1024,
    },
  };

  let server: Server;
  let base = "";
  let nowMs: number;
  const core = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
  const ociFetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();

  function jsonResponse(body: unknown, status = 200, contentType = "application/json"): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": contentType } });
  }

  function routeMissing(): Response {
    return new Response("404 page not found\n", { status: 404, headers: { "content-type": "text/plain" } });
  }

  function sessionWithRepo(repo: string): Record<string, unknown> {
    return { ...sessionResponse, pushPlan: { ...sessionResponse.pushPlan, repo } };
  }

  beforeAll(async () => {
    nowMs = 1_700_000_000_000;
    server = createApp(testConfig({ devProxy: true }), {
      core,
      ociFetch: ociFetch as unknown as typeof fetch,
      now: () => nowMs,
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(() => {
    server.close();
  });

  beforeEach(() => {
    core.mockReset();
    ociFetch.mockReset();
    nowMs = 1_700_000_000_000;
  });

  async function createSession(overrides: Record<string, unknown> = {}): Promise<Response> {
    return fetch(`${base}/publish/session`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", type: "agent", name: "weather", version: "1.0.0", descriptor, ...overrides }),
    });
  }

  function mockOciSuccess(): void {
    let uploads = 0;
    ociFetch.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input.endsWith("/blobs/uploads/") && init?.method === "POST") {
        uploads += 1;
        return new Response(null, { status: 202, headers: { location: `/v2/weftplane/agent/weather/blobs/uploads/u${uploads}` } });
      }
      if (input.includes("/blobs/uploads/u") && init?.method === "PUT") return new Response(null, { status: 201 });
      if (input.includes("/manifests/") && init?.method === "PUT") return new Response(null, { status: 201 });
      return new Response("unexpected", { status: 500 });
    });
  }

  async function setupReportedFlow(
    descriptorArg: Record<string, unknown> = descriptor,
    instructions = INSTRUCTIONS,
  ): Promise<{ manifestDigest: string }> {
    const spec = descriptorArg.spec as { name: string; version: string };
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    const created = await createSession({ descriptor: descriptorArg, name: spec.name, version: spec.version });
    expect(created.status).toBe(201);
    mockOciSuccess();
    const pushed = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId: "0192f0a0-7a00-7000-8000-000000000001",
        descriptor: descriptorArg,
        layers: [{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.from(instructions, "utf8").toString("base64") }],
      }),
    });
    expect(pushed.status).toBe(200);
    const pushedBody = (await pushed.json()) as { manifestDigest: string };
    core.mockReset();
    core.mockResolvedValueOnce(jsonResponse({ session: { id: "0192f0a0-7a00-7000-8000-000000000001", state: "validated" } }, 200));
    const reported = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ manifestDigest: pushedBody.manifestDigest }),
    });
    expect(reported.status).toBe(200);
    core.mockReset();
    return { manifestDigest: pushedBody.manifestDigest };
  }

  it("creates a C3 publish session from Core's 201 envelope, hashes raw descriptor bytes, and pushes manifest layers in C3 order", async () => {
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    const created = await createSession();
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as Record<string, unknown>;
    expect(createdBody).toEqual(sessionResponse);
    expect(JSON.stringify(createdBody)).not.toContain("push-secret");
    expect(JSON.stringify(createdBody)).not.toContain("push-user");
    const [corePath, coreInit] = core.mock.calls[0] as [string, RequestInit];
    expect(corePath).toBe("/v1/workspaces/acme/publish/sessions");
    expect(new Headers(coreInit?.headers).get("authorization")).toBe("Bearer user-jwt");
    const coreBodyText = String(coreInit?.body);
    expect(coreBodyText).toContain(`"descriptor":${JSON.stringify(descriptor)}`);
    expect(JSON.parse(coreBodyText)).toEqual({ type: "agent", name: "weather", version: "1.0.0", descriptor });

    const calls: Array<{ url: string; method: string; auth: string | null; body: Buffer | null; contentType: string | null }> = [];
    let uploadCount = 0;
    ociFetch.mockImplementation(async (input: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: input,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
        body: init?.body ? Buffer.from(init.body as Uint8Array) : null,
        contentType: headers.get("content-type"),
      });
      if (input.endsWith("/blobs/uploads/") && init?.method === "POST") {
        uploadCount += 1;
        return new Response(null, { status: 202, headers: { location: `/v2/weftplane/agent/weather/blobs/uploads/u${uploadCount}` } });
      }
      if (input.includes("/blobs/uploads/u") && init?.method === "PUT") return new Response(null, { status: 201 });
      if (input.includes("/manifests/") && init?.method === "PUT") return new Response(null, { status: 201 });
      return new Response("unexpected", { status: 500 });
    });
    const instructions = Buffer.from(INSTRUCTIONS, "utf8");
    const readme = Buffer.from("# Weather\n");
    const pushed = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId: "0192f0a0-7a00-7000-8000-000000000001",
        descriptor,
        layers: [
          { mediaType: MT_INSTRUCTIONS, contentBase64: instructions.toString("base64") },
          { mediaType: MT_README, contentBase64: readme.toString("base64") },
        ],
      }),
    });
    expect(pushed.status).toBe(200);
    const pushedBody = (await pushed.json()) as {
      manifestDigest: string;
      configDigest: string;
      versionTag: string;
      layers: Array<{ mediaType: string; digest: string; size: number }>;
    };
    expect(pushedBody.manifestDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(pushedBody.configDigest).toBe(sha256(Buffer.from(JSON.stringify(descriptor), "utf8")));
    expect(pushedBody.versionTag).toBe("v1.0.0");
    expect(JSON.stringify(pushedBody)).not.toContain("push-secret");
    expect(pushedBody.layers.map((l) => l.mediaType)).toEqual([MT_README, MT_INSTRUCTIONS]);
    expect(pushedBody.layers[0].digest).toBe(sha256(readme));
    expect(pushedBody.layers[1].digest).toBe(sha256(instructions));
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/",
      `PUT http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/u1?digest=${pushedBody.configDigest}`,
      "POST http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/",
      `PUT http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/u2?digest=${pushedBody.layers[0].digest}`,
      "POST http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/",
      `PUT http://registry.local:5000/v2/weftplane/agent/weather/blobs/uploads/u3?digest=${pushedBody.layers[1].digest}`,
      `PUT http://registry.local:5000/v2/weftplane/agent/weather/manifests/${pushedBody.manifestDigest}`,
      "PUT http://registry.local:5000/v2/weftplane/agent/weather/manifests/v1.0.0",
    ]);
    for (const c of calls) {
      expect(c.auth).toBeNull();
      expect(c.body?.toString("utf8") ?? "").not.toContain("push-secret");
    }
    const configBlob = Buffer.from(JSON.stringify(descriptor), "utf8");
    expect(calls[0].method).toBe("POST");
    expect(calls[1].body).toEqual(configBlob);
    expect(calls[1].url).toContain(`digest=${sha256(configBlob)}`);
    expect(calls[3].body).toEqual(readme);
    expect(calls[5].body).toEqual(instructions);
    const manifestCall = calls[calls.length - 2];
    expect(manifestCall.contentType).toBe("application/vnd.oci.image.manifest.v1+json");
    const manifest = JSON.parse(Buffer.from(manifestCall.body as Buffer).toString("utf8")) as {
      schemaVersion: number;
      mediaType: string;
      config: { mediaType: string; digest: string; size: number };
      layers: Array<{ mediaType: string; digest: string; size: number }>;
      annotations: Record<string, string>;
    };
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.mediaType).toBe("application/vnd.oci.image.manifest.v1+json");
    expect(manifest.config).toEqual({
      mediaType: "application/vnd.weftplane.agent.v1+json",
      digest: pushedBody.configDigest,
      size: configBlob.length,
    });
    expect(manifest.layers).toEqual(pushedBody.layers);
    expect(manifest.annotations["io.weftplane.workspace"]).toBe("acme");
    expect(manifest.annotations["io.weftplane.name"]).toBe("weather");
    expect(manifest.annotations["io.weftplane.type"]).toBe("agent");
    expect(manifest.annotations["org.opencontainers.image.version"]).toBe("1.0.0");
    expect(manifest.annotations["org.opencontainers.image.created"]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(calls[calls.length - 1].body).toEqual(manifestCall.body);
  });

  it("uses legacy push credentials only for OCI auth and strips them from the session response", async () => {
    core.mockResolvedValueOnce(
      jsonResponse(
        { ...sessionResponse, pushPlan: { ...sessionResponse.pushPlan, username: "push-user", secret: "push-secret" } },
        201,
      ),
    );
    const created = await createSession();
    expect(created.status).toBe(201);
    const body = (await created.json()) as Record<string, unknown>;
    expect(JSON.stringify(body)).not.toContain("push-secret");
    expect(JSON.stringify(body)).not.toContain("push-user");
    expect(body.pushPlan).toEqual(sessionResponse.pushPlan);

    const seenAuth: Array<string | null> = [];
    let uploads = 0;
    ociFetch.mockImplementation(async (input: string, init?: RequestInit) => {
      seenAuth.push(new Headers(init?.headers).get("authorization"));
      if (input.endsWith("/blobs/uploads/") && init?.method === "POST") {
        uploads += 1;
        return new Response(null, { status: 202, headers: { location: `/v2/weftplane/agent/weather/blobs/uploads/u${uploads}` } });
      }
      return new Response(null, { status: 201 });
    });
    const pushed = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId,
        descriptor,
        layers: [{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.from(INSTRUCTIONS, "utf8").toString("base64") }],
      }),
    });
    expect(pushed.status).toBe(200);
    const expectedAuth = `Basic ${Buffer.from("push-user:push-secret").toString("base64")}`;
    expect(seenAuth.length).toBeGreaterThan(0);
    for (const auth of seenAuth) expect(auth).toBe(expectedAuth);
  });

  it.each([
    {
      name: "unknown spec field",
      overrides: { descriptor: agentDescriptor(INSTRUCTIONS, { unexpected: true }) },
      detail: "spec.unexpected",
    },
    {
      name: "invalid labels",
      overrides: { descriptor: agentDescriptor(INSTRUCTIONS, { labels: "not-an-array" }) },
      detail: "labels",
    },
    {
      name: "non-tool referral without version or digest",
      overrides: {
        descriptor: agentDescriptor(INSTRUCTIONS, {
          references: { tools: [], mcp: [{ kind: "mcp", name: "mcp-one" }], skills: [], prompts: [], subAgents: [] },
        }),
      },
      detail: "references.mcp[0]",
    },
    {
      name: "tool referral carrying a digest",
      overrides: {
        descriptor: agentDescriptor(INSTRUCTIONS, {
          references: {
            tools: [{ kind: "tool", name: "search", digest: `sha256:${"a".repeat(64)}` }],
            mcp: [],
            skills: [],
            prompts: [],
            subAgents: [],
          },
        }),
      },
      detail: "references.tools[0].digest",
    },
    {
      name: "reserved external digest sentinel",
      overrides: {
        descriptor: agentDescriptor(INSTRUCTIONS, {
          references: {
            tools: [],
            mcp: [{ kind: "mcp", name: "mcp-one", digest: "sha256:external" }],
            skills: [],
            prompts: [],
            subAgents: [],
          },
        }),
      },
      detail: "sha256:external",
    },
    {
      name: "envelope type mismatch",
      overrides: { type: "mcp" },
      detail: "type",
    },
    {
      name: "request name mismatch",
      overrides: { name: "other-name" },
      detail: "name",
    },
  ])("rejects invalid C3 descriptors ($name) with 422 and field detail", async (c) => {
    const res = await createSession(c.overrides);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { type: string; detail?: string };
    expect(body.type).toBe("validation-failed");
    expect(body.detail ?? "").toContain(c.detail);
    expect(core.mock.calls).toHaveLength(0);
  });

  it("enforces Core's 2-32 character workspace names", async () => {
    for (const workspace of ["", "a", "a".repeat(33), "Acme", "-acme"]) {
      const res = await createSession({ workspace });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { type: string; detail?: string };
      expect(body.type).toBe("validation-failed");
      expect(body.detail ?? "").toContain("2-32");
    }
    expect(core.mock.calls).toHaveLength(0);
    for (const workspace of ["ab", "a".repeat(32)]) {
      core.mockReset();
      core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
      const res = await createSession({ workspace });
      expect(res.status).toBe(201);
      expect(core.mock.calls[0][0]).toBe(`/v1/workspaces/${workspace}/publish/sessions`);
    }
  });

  it("rejects session names outside Registry's 3-63 character range", async () => {
    for (const name of ["a", "ab", "a".repeat(64)]) {
      const res = await createSession({ name });
      expect(res.status).toBe(422);
      const body = (await res.json()) as { type: string; detail?: string };
      expect(body.type).toBe("validation-failed");
      expect(body.detail ?? "").toContain("3-63");
    }
    expect(core.mock.calls).toHaveLength(0);
  });

  it("rejects plain-http DNS names that merely start with private IPv4 prefixes", async () => {
    const repos = [
      "http://10.evil.example/weftplane/agent/weather",
      "http://127.evil.example/weftplane/agent/weather",
      "http://192.168.evil.example/weftplane/agent/weather",
      "http://172.16.evil.example/weftplane/agent/weather",
      "http://127.0.0.1.evil.example/weftplane/agent/weather",
      "http://[::1]evil.example/weftplane/agent/weather",
    ];
    for (const repo of repos) {
      core.mockReset();
      core.mockResolvedValueOnce(jsonResponse(sessionWithRepo(repo), 201));
      const res = await createSession();
      expect(res.status).toBe(502);
      expect(((await res.json()) as { type: string }).type).toBe("publish-plan-invalid");
    }
  });

  it("allows plain-http push plans only for real loopback, private-IP, and in-cluster service hosts", async () => {
    const repos = [
      "http://localhost:5000/weftplane/agent/weather",
      "http://127.0.0.1:5000/weftplane/agent/weather",
      "http://10.1.2.3:5000/weftplane/agent/weather",
      "http://192.168.1.10:5000/weftplane/agent/weather",
      "http://172.16.0.5:5000/weftplane/agent/weather",
      "http://172.31.255.1:5000/weftplane/agent/weather",
      "http://registry.local:5000/weftplane/agent/weather",
      "http://registry.default.svc:5000/weftplane/agent/weather",
      "http://registry.default.svc.cluster.local:5000/weftplane/agent/weather",
      "http://[::1]:5000/weftplane/agent/weather",
      "10.1.2.3:5000/weftplane/agent/weather",
    ];
    for (const repo of repos) {
      core.mockReset();
      core.mockResolvedValueOnce(jsonResponse(sessionWithRepo(repo), 201));
      const res = await createSession();
      expect(res.status).toBe(201);
    }
  });

  it("relays a Core problem+json 404 without falling back to /publishes", async () => {
    core.mockResolvedValueOnce(
      jsonResponse(
        { type: "not-found", title: "Workspace not found", detail: "workspace acme does not exist" },
        404,
        "application/problem+json",
      ),
    );
    const res = await createSession();
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
    expect(await res.json()).toEqual({ type: "not-found", title: "Workspace not found", detail: "workspace acme does not exist" });
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions"]);
  });

  it("falls back to /publishes on a plain route-missing 404 and rejects a commit-shaped fallback as unavailable", async () => {
    core.mockImplementation(async (path: string) => {
      if (path === "/v1/workspaces/acme/publish/sessions") return routeMissing();
      if (path === "/v1/workspaces/acme/publishes") {
        return jsonResponse({ sessionId: "0192f0a0-7a00-7000-8000-000000000001", artifactId: "a-1", version: "1.0.0", digest: "sha256:abc" }, 201);
      }
      return new Response("unexpected", { status: 500 });
    });
    const res = await createSession();
    expect(res.status).toBe(503);
    expect((await res.json()).type).toBe("publish-unavailable");
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions", "/v1/workspaces/acme/publishes"]);
  });

  it("falls back to /publishes on 405", async () => {
    core.mockImplementation(async (path: string) => {
      if (path === "/v1/workspaces/acme/publish/sessions") {
        return jsonResponse({ type: "method-not-allowed", title: "Method not allowed" }, 405, "application/problem+json");
      }
      if (path === "/v1/workspaces/acme/publishes") return jsonResponse(sessionResponse, 201);
      return new Response("unexpected", { status: 500 });
    });
    const res = await createSession();
    expect(res.status).toBe(201);
    expect(((await res.json()) as { session: { id: string } }).session.id).toBe("0192f0a0-7a00-7000-8000-000000000001");
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions", "/v1/workspaces/acme/publishes"]);
  });

  it("returns publish-unavailable when both session routes are missing", async () => {
    core.mockImplementation(async (path: string) => {
      if (path === "/v1/workspaces/acme/publish/sessions" || path === "/v1/workspaces/acme/publishes") return routeMissing();
      return new Response("unexpected", { status: 500 });
    });
    const res = await createSession();
    expect(res.status).toBe(503);
    expect((await res.json()).type).toBe("publish-unavailable");
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions", "/v1/workspaces/acme/publishes"]);
  });

  it("accepts a legacy /publishes fallback only when it returns a session and push plan", async () => {
    core.mockImplementation(async (path: string) => {
      if (path === "/v1/workspaces/acme/publish/sessions") return routeMissing();
      if (path === "/v1/workspaces/acme/publishes") return jsonResponse(sessionResponse, 201);
      return new Response("unexpected", { status: 500 });
    });
    const res = await createSession();
    expect(res.status).toBe(201);
    expect(((await res.json()) as { session: { id: string } }).session.id).toBe("0192f0a0-7a00-7000-8000-000000000001");
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions", "/v1/workspaces/acme/publishes"]);
  });

  it("does not fall back to /publishes on non-404/405 session errors", async () => {
    core.mockResolvedValueOnce(jsonResponse({ type: "policy-denied", title: "Policy denied publish", ruleIds: ["gate.r"] }, 422, "application/problem+json"));
    const res = await createSession();
    expect(res.status).toBe(422);
    expect(core.mock.calls.map((c) => c[0])).toEqual(["/v1/workspaces/acme/publish/sessions"]);
  });

  it("forwards Core policy problems including ruleIds verbatim", async () => {
    core.mockResolvedValue(
      jsonResponse(
        {
          type: "https://weftplane.io/problems/policy-denied",
          title: "Policy denied publish",
          status: 422,
          detail: "rule failed",
          requestId: "req_core_1",
          ruleIds: ["gate.baseline.signed"],
        },
        422,
        "application/problem+json",
      ),
    );
    const res = await createSession();
    expect(res.status).toBe(422);
    const body = (await res.json()) as { type: string; requestId: string; ruleIds: string[] };
    expect(body.type).toBe("https://weftplane.io/problems/policy-denied");
    expect(body.requestId).toBe("req_core_1");
    expect(body.ruleIds).toEqual(["gate.baseline.signed"]);
  });

  it("relays Core degraded, Retry-After, rate-limit, and request-id headers on success and problems", async () => {
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(sessionResponse), {
        status: 201,
        headers: {
          "content-type": "application/json",
          "x-weftplane-degraded": "policy-precheck-skipped",
          "x-request-id": "req_create_ok",
        },
      }),
    );
    const ok = await createSession();
    expect(ok.status).toBe(201);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect(ok.headers.get("x-weftplane-degraded")).toBe("policy-precheck-skipped");
    expect(ok.headers.get("x-request-id")).toBe("req_create_ok");

    const problem = {
      type: "https://weftplane.io/problems/policy-denied",
      title: "Policy denied publish",
      status: 422,
      requestId: "req_create_denied",
      ruleIds: ["gate.baseline.signed"],
    };
    core.mockReset();
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(problem), {
        status: 422,
        headers: {
          "content-type": "application/problem+json",
          "x-weftplane-degraded": "policy-precheck-skipped",
          "retry-after": "7",
          "ratelimit-limit": "10",
          "ratelimit-remaining": "0",
          "ratelimit-reset": "30",
          "x-request-id": "req_create_denied",
        },
      }),
    );
    const denied = await createSession();
    expect(denied.status).toBe(422);
    expect(denied.headers.get("content-type")).toBe("application/problem+json");
    expect(denied.headers.get("cache-control")).toBe("no-store");
    expect(denied.headers.get("x-weftplane-degraded")).toBe("policy-precheck-skipped");
    expect(denied.headers.get("retry-after")).toBe("7");
    expect(denied.headers.get("ratelimit-limit")).toBe("10");
    expect(denied.headers.get("ratelimit-remaining")).toBe("0");
    expect(denied.headers.get("ratelimit-reset")).toBe("30");
    expect(denied.headers.get("x-request-id")).toBe("req_create_denied");
    expect(await denied.json()).toEqual(problem);

    core.mockReset();
    core.mockResolvedValueOnce(
      new Response(JSON.stringify(sessionWithRepo("http://10.evil.example/weftplane/agent/weather")), {
        status: 201,
        headers: {
          "content-type": "application/json",
          "x-weftplane-degraded": "policy-precheck-skipped",
          "x-request-id": "req_create_bad_plan",
        },
      }),
    );
    const invalidPlan = await createSession();
    expect(invalidPlan.status).toBe(502);
    expect(invalidPlan.headers.get("cache-control")).toBe("no-store");
    expect(invalidPlan.headers.get("x-weftplane-degraded")).toBe("policy-precheck-skipped");
    expect(invalidPlan.headers.get("x-request-id")).toBe("req_create_bad_plan");
  });

  it("caps the publish flow at the earliest Core expiry candidate", async () => {
    const shortLived = {
      ...sessionResponse,
      session: { ...sessionResponse.session, createdAt: "2023-11-14T22:13:20Z", expiresAt: "2023-11-14T22:14:20Z" },
      pushPlan: { ...sessionResponse.pushPlan, expiresAt: "2023-11-14T22:20:00Z" },
    };
    core.mockResolvedValueOnce(jsonResponse(shortLived, 201));
    expect((await createSession()).status).toBe(201);
    nowMs += 60_001;
    const push = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ sessionId, descriptor, layers: [] }),
    });
    expect(push.status).toBe(410);
    expect(((await push.json()) as { type: string }).type).toBe("publish-flow-expired");
  });

  it("refuses secret-shaped descriptor fields before calling Core", async () => {
    const res = await createSession({ descriptor: { schemaVersion: 1, type: "agent", spec: { password: "hunter2" } } });
    expect(res.status).toBe(422);
    expect((await res.json()).type).toBe("secret-shaped-field");
    expect(core.mock.calls).toHaveLength(0);
  });

  it("rejects Core session responses that violate the 201 envelope shape", async () => {
    const invalidResponses: unknown[] = [
      { session: sessionResponse.session, report: sessionResponse.report },
      { session: sessionResponse.session, pushPlan: sessionResponse.pushPlan },
      { ...sessionResponse, session: { ...sessionResponse.session, id: "not-a-uuid" } },
      { ...sessionResponse, session: { ...sessionResponse.session, workspaceId: "not-a-uuid" } },
      { ...sessionResponse, session: { ...sessionResponse.session, artifactKey: "agent/other" } },
      { ...sessionResponse, session: { ...sessionResponse.session, version: "2.0.0" } },
      { ...sessionResponse, pushPlan: { repo: sessionResponse.pushPlan.repo, versionTag: sessionResponse.pushPlan.versionTag } },
    ];
    for (const body of invalidResponses) {
      core.mockReset();
      core.mockResolvedValueOnce(jsonResponse(body, 201));
      const res = await createSession();
      expect(res.status).toBe(502);
      expect(((await res.json()) as { type: string }).type).toBe("upstream");
    }
  });

  it("enforces C3 Layer rules, plan caps, tool digest rules, and instructionsDigest equality before OCI upload", async () => {
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    expect((await createSession()).status).toBe(201);
    const basePush = { sessionId: "0192f0a0-7a00-7000-8000-000000000001", descriptor };
    const postPush = (layers: Array<{ mediaType: string; contentBase64: string }>) =>
      fetch(`${base}/publish/push`, { method: "POST", headers: H, body: JSON.stringify({ ...basePush, layers }) });
    const instructionsB64 = Buffer.from(INSTRUCTIONS, "utf8").toString("base64");

    const missing = await postPush([]);
    expect(missing.status).toBe(422);
    expect(((await missing.json()) as { detail: string }).detail).toContain("missing required layer");

    const disallowed = await postPush([{ mediaType: "application/vnd.weftplane.skill.assets.v1+tar", contentBase64: "" }]);
    expect(disallowed.status).toBe(422);
    expect(((await disallowed.json()) as { detail: string }).detail).toContain("mediaType");

    const tooMany = await postPush(
      Array.from({ length: 9 }, () => ({ mediaType: MT_INSTRUCTIONS, contentBase64: instructionsB64 })),
    );
    expect(tooMany.status).toBe(422);
    expect(((await tooMany.json()) as { detail: string }).detail).toContain("layer cap");

    const oversized = await postPush([{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.alloc(1025, 65).toString("base64") }]);
    expect(oversized.status).toBe(422);
    expect(((await oversized.json()) as { detail: string }).detail).toContain("byte cap");

    const mismatch = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId: "0192f0a0-7a00-7000-8000-000000000001",
        descriptor,
        layers: [{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.from("different instructions", "utf8").toString("base64") }],
      }),
    });
    expect(mismatch.status).toBe(422);
    const mismatchBody = (await mismatch.json()) as { type: string; detail: string };
    expect(mismatchBody.type).toBe("validation-failed");
    expect(mismatchBody.detail).toContain("instructionsDigest");
    expect(ociFetch).not.toHaveBeenCalled();

    mockOciSuccess();
    const valid = await postPush([{ mediaType: MT_INSTRUCTIONS, contentBase64: instructionsB64 }]);
    expect(valid.status).toBe(200);
  });

  it("binds push to the caller's session flow, rejects changes/expiry, and never returns OCI errors verbatim", async () => {
    core.mockResolvedValue(jsonResponse(sessionResponse, 201));
    await createSession();
    const pushBody = (extra: Record<string, unknown> = {}): string =>
      JSON.stringify({ sessionId: "0192f0a0-7a00-7000-8000-000000000001", descriptor, layers: [], ...extra });

    const other = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: { ...H, authorization: "Bearer other-jwt" },
      body: pushBody(),
    });
    expect(other.status).toBe(404);

    const changed = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ sessionId: "0192f0a0-7a00-7000-8000-000000000001", descriptor: agentDescriptor(INSTRUCTIONS, { description: "changed" }), layers: [] }),
    });
    expect(changed.status).toBe(409);
    expect((await changed.json()).type).toBe("publish-descriptor-mismatch");

    const badLayer = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: pushBody({ layers: [{ mediaType: "application/octet-stream", contentBase64: "" }] }),
    });
    expect(badLayer.status).toBe(422);

    nowMs += 900_001;
    const expired = await fetch(`${base}/publish/push`, { method: "POST", headers: H, body: pushBody() });
    expect(expired.status).toBe(410);
    expect((await expired.json()).type).toBe("publish-flow-expired");
  });

  it("rewrites GET/PUT/DELETE publish session paths with the flow workspace query and preserves Core headers", async () => {
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    expect((await createSession()).status).toBe(201);
    core.mockReset();
    core.mockImplementation(
      async () =>
        new Response(JSON.stringify({ session: { ...sessionResponse.session, state: "validated" } }), {
          status: 200,
          headers: {
            "content-type": "application/json",
            "x-weftplane-degraded": "catalog-only",
            "x-request-id": "req_session",
          },
        }),
    );

    const get = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001`, { headers: H });
    expect(get.status).toBe(200);
    expect(get.headers.get("x-weftplane-degraded")).toBe("catalog-only");
    expect(get.headers.get("x-request-id")).toBe("req_session");
    expect(core.mock.calls[0]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme");

    const getOtherQuery = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?foo=bar`, { headers: H });
    expect(getOtherQuery.status).toBe(200);
    expect(core.mock.calls[1]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?foo=bar&workspace=acme");

    const getExisting = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme`, { headers: H });
    expect(getExisting.status).toBe(200);
    expect(core.mock.calls[2]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme");

    const manifestBody = { manifestDigest: sha256("manifest") };
    const put = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify(manifestBody),
    });
    expect(put.status).toBe(200);
    const [, init] = core.mock.calls[3] as [string, RequestInit];
    expect(core.mock.calls[3]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest?workspace=acme");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual(manifestBody);

    const del = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001`, {
      method: "DELETE",
      headers: { ...H, "idempotency-key": "idem-cancel" },
    });
    expect(del.status).toBe(200);
    const [, delInit] = core.mock.calls[4] as [string, RequestInit];
    expect(core.mock.calls[4]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme");
    expect(delInit?.method).toBe("DELETE");
    expect(new Headers(delInit?.headers).get("idempotency-key")).toBe("idem-cancel");

    const delExisting = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme`, {
      method: "DELETE",
      headers: H,
    });
    expect(delExisting.status).toBe(200);
    expect(core.mock.calls[5]?.[0]).toBe("/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001?workspace=acme");
  });

  it("commits through Core /publishes with a stable idempotency key and relays 201 digest/policyPending", async () => {
    const { manifestDigest } = await setupReportedFlow();
    const commitBody = {
      sessionId: "0192f0a0-7a00-7000-8000-000000000001",
      artifactId: "0192f0a0-7a00-7000-8000-000000000010",
      versionId: "0192f0a0-7a00-7000-8000-000000000011",
      version: "1.0.0",
      digest: `sha256:${"d".repeat(64)}`,
      releaseDigest: `sha256:${"d".repeat(64)}`,
      policyState: "pending",
      policyPending: true,
      decisionId: "0192f0a0-7a00-7000-8000-000000000012",
      verification: { ok: true },
      validation: { ok: true },
    };
    core.mockImplementation(
      async () =>
        new Response(JSON.stringify(commitBody), {
          status: 201,
          headers: { "content-type": "application/json", "x-request-id": "req_commit_ok" },
        }),
    );
    const res = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-request-id")).toBe("req_commit_ok");
    expect(await res.json()).toEqual(commitBody);
    const res2 = await fetch(`${base}/publish/commit`, { method: "POST", headers: H, body: JSON.stringify({ sessionId: "0192f0a0-7a00-7000-8000-000000000001" }) });
    expect(res2.status).toBe(201);
    expect(core).toHaveBeenCalledTimes(2);
    const stagingRef = `0192f0a0-7a00-7000-8000-000000000001#${manifestDigest}`;
    const expectedIdem = `console-publish-${sha256(stagingRef).slice("sha256:".length)}`;
    for (const [path, init] of core.mock.calls as Array<[string, RequestInit]>) {
      expect(path).toBe("/v1/workspaces/acme/publishes");
      expect(init.method).toBe("POST");
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer user-jwt");
      expect(new Headers(init.headers).get("idempotency-key")).toBe(expectedIdem);
      expect(JSON.parse(String(init.body))).toEqual({ type: "agent", stagingRef });
    }
  });

  it.each([
    { status: 422, type: "policy-denied", title: "Policy denied publish", detail: "rule failed", ruleIds: ["gate.baseline.signed"] },
    { status: 422, type: "validation-failed", title: "Validation failed", detail: "invalid staging reference", ruleIds: [] },
    { status: 409, type: "conflict", title: "Version already exists", detail: "v1.0.0 is immutable" },
    { status: 403, type: "forbidden", title: "Forbidden", detail: "artifact.publish required" },
    { status: 503, type: "policy-precheck-unavailable", title: "Policy pre-check unavailable", detail: "retry later" },
  ])("relays Core commit status $status ($type) verbatim without stripping ruleIds/detail", async (failure) => {
    await setupReportedFlow();
    const body = {
      type: failure.type,
      title: failure.title,
      detail: failure.detail,
      ...(failure.ruleIds ? { ruleIds: failure.ruleIds } : {}),
    };
    core.mockResolvedValueOnce(jsonResponse(body, failure.status, "application/problem+json"));
    const res = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(res.status).toBe(failure.status);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect(await res.json()).toEqual(body);
  });

  it("requires a pushed and reported manifest before commit and rejects mismatched/expired flow state", async () => {
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    expect((await createSession()).status).toBe(201);
    core.mockReset();
    const notPushed = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(notPushed.status).toBe(409);
    expect((await notPushed.json()).type).toBe("publish-manifest-not-pushed");
    expect(core.mock.calls).toHaveLength(0);

    mockOciSuccess();
    const pushed = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId: "0192f0a0-7a00-7000-8000-000000000001",
        descriptor,
        layers: [{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.from(INSTRUCTIONS, "utf8").toString("base64") }],
      }),
    });
    expect(pushed.status).toBe(200);
    const { manifestDigest } = (await pushed.json()) as { manifestDigest: string };

    const notReported = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(notReported.status).toBe(409);
    expect((await notReported.json()).type).toBe("publish-manifest-not-reported");
    expect(core.mock.calls).toHaveLength(0);

    core.mockImplementation(async () => jsonResponse({ session: { id: "0192f0a0-7a00-7000-8000-000000000001", state: "validated" } }, 200));
    const wrongReport = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ manifestDigest: sha256("other-manifest") }),
    });
    expect(wrongReport.status).toBe(200);
    const stillNotReported = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(stillNotReported.status).toBe(409);
    expect((await stillNotReported.json()).type).toBe("publish-manifest-not-reported");

    const rightReport = await fetch(`${base}/v1/publish/sessions/0192f0a0-7a00-7000-8000-000000000001/manifest`, {
      method: "PUT",
      headers: H,
      body: JSON.stringify({ manifestDigest }),
    });
    expect(rightReport.status).toBe(200);

    const wrongWs = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "other", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(wrongWs.status).toBe(400);
    expect((await wrongWs.json()).detail).toContain("workspace");

    const wrongDigest = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001", manifestDigest: sha256("wrong") }),
    });
    expect(wrongDigest.status).toBe(409);
    expect((await wrongDigest.json()).type).toBe("publish-manifest-mismatch");

    const wrongType = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001", type: "mcp" }),
    });
    expect(wrongType.status).toBe(400);

    const otherBearer = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: { ...H, authorization: "Bearer other-jwt" },
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(otherBearer.status).toBe(404);

    nowMs += 900_001;
    const expired = await fetch(`${base}/publish/commit`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({ workspace: "acme", sessionId: "0192f0a0-7a00-7000-8000-000000000001" }),
    });
    expect(expired.status).toBe(410);
    expect((await expired.json()).type).toBe("publish-flow-expired");
  });

  it("surfaces OCI failures as problem+json without credentials", async () => {
    core.mockResolvedValueOnce(jsonResponse(sessionResponse, 201));
    await createSession();
    ociFetch.mockResolvedValue(new Response("denied push-secret", { status: 403 }));
    const res = await fetch(`${base}/publish/push`, {
      method: "POST",
      headers: H,
      body: JSON.stringify({
        sessionId: "0192f0a0-7a00-7000-8000-000000000001",
        descriptor,
        layers: [{ mediaType: MT_INSTRUCTIONS, contentBase64: Buffer.from(INSTRUCTIONS, "utf8").toString("base64") }],
      }),
    });
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).toContain("oci-push-failed");
    expect(text).not.toContain("push-secret");
  });
});

describe("link exchange BFF", () => {
  const H = { "x-weftplane-console": "1", "content-type": "application/json" };
  const nowMs = 1_700_000_000_000;
  const nowS = Math.floor(nowMs / 1000);
  const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ed = generateKeyPairSync("ed25519");
  const ecJwk = { ...(ec.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "ec-1", alg: "ES256", use: "sig" };
  const edJwk = { ...(ed.publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid: "ed-1", alg: "EdDSA", use: "sig" };

  let jtiSeq = 0;

  function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      iss: DEFAULT_LINK_ISSUER,
      aud: "weftplane-console",
      sub: "11111111-1111-1111-1111-111111111111",
      wfp_ws: "acme",
      wfp_view: "/lens/usage",
      iat: nowS,
      exp: nowS + 300,
      jti: `jti-${++jtiSeq}`,
      ...overrides,
    };
  }

  function esToken(overrides: Record<string, unknown> = {}): string {
    return signedCompactJws(ec.privateKey, { alg: "ES256", kid: "ec-1", typ: "JWT" }, claims(overrides), "ES256");
  }

  let server: Server;
  let base = "";
  let core: ReturnType<typeof vi.fn<(path: string, init?: RequestInit) => Promise<Response>>>;

  beforeAll(async () => {
    core = vi.fn(async (path: string) => {
      if (path === "/.well-known/jwks.json") {
        return new Response(JSON.stringify({ keys: [ecJwk, edJwk] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("unexpected", { status: 500 });
    });
    server = createApp(testConfig(), { core, now: () => nowMs });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
  });

  afterAll(() => {
    server.close();
  });

  function exchange(token: string, headers: Record<string, string> = H): Promise<Response> {
    return fetch(`${base}/link/exchange`, { method: "POST", headers, body: JSON.stringify({ token }) });
  }

  it("verifies an ES256 slt, returns only the allowlisted target, and caches JWKS", async () => {
    const token = esToken();
    const res = await exchange(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      workspace: "acme",
      view: "/lens/usage",
      subject: "11111111-1111-1111-1111-111111111111",
      exp: nowS + 300,
      fallback: false,
    });
    const before = core.mock.calls.length;
    const second = await exchange(esToken());
    expect(second.status).toBe(200);
    expect(core.mock.calls.length).toBe(before);
  });

  it("rejects replay of an accepted jti within its lifetime", async () => {
    const token = esToken({ jti: "jti-replay" });
    expect((await exchange(token)).status).toBe(200);
    const replayed = await exchange(token);
    expect(replayed.status).toBe(400);
    expect((await replayed.json()).type).toBe("link-replayed");
  });

  it("accepts EdDSA-signed tokens", async () => {
    const token = signedCompactJws(ed.privateKey, { alg: "EdDSA", kid: "ed-1" }, claims({ wfp_view: "/lens/reconciliation" }), "EdDSA");
    const res = await exchange(token);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { view: string }).view).toBe("/lens/reconciliation");
  });

  it("falls back to the Lens index for a valid signature with an unknown view", async () => {
    const res = await exchange(esToken({ wfp_view: "https://evil.example/steal" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { view: string; fallback: boolean };
    expect(body.view).toBe("/lens/traces");
    expect(body.fallback).toBe(true);
  });

  it("rejects expired, tampered, misaddressed, and malformed tokens", async () => {
    const expired = await exchange(esToken({ iat: nowS - 200, exp: nowS - 1 }));
    expect(expired.status).toBe(410);
    expect((await expired.json()).type).toBe("link-expired");

    const token = esToken();
    const [h, p, s] = token.split(".");
    const flippedSig = `${s[0] === "A" ? "B" : "A"}${s.slice(1)}`;
    const tampered = `${h}.${p}.${flippedSig}`;
    const badSig = await exchange(tampered);
    expect(badSig.status).toBe(400);
    expect((await badSig.json()).type).toBe("invalid-link-token");

    for (const overrides of [
      { aud: "someone-else" },
      { iss: "https://other.test" },
      { wfp_ws: "../etc" },
      { wfp_ws: "a" },
      { wfp_ws: "a".repeat(33) },
      { iat: nowS, exp: nowS + 301 },
      { iat: nowS, exp: nowS + 901 },
      { jti: "" },
    ]) {
      const res = await exchange(esToken(overrides));
      expect(res.status).toBe(400);
      expect((await res.json()).type).toBe("invalid-link-token");
    }

    const shortWorkspace = await exchange(esToken({ wfp_ws: "a" }));
    expect(shortWorkspace.status).toBe(400);
    expect(((await shortWorkspace.json()) as { detail?: string }).detail ?? "").toContain("2-32");

    const none = `${Buffer.from(JSON.stringify({ alg: "none", kid: "ec-1" })).toString("base64url")}.${Buffer.from(JSON.stringify(claims())).toString("base64url")}.`;
    expect((await exchange(none)).status).toBe(400);
    expect((await exchange("not-a-jws")).status).toBe(400);

    const futureNbf = await exchange(esToken({ nbf: nowS + 120 }));
    expect(futureNbf.status).toBe(400);
    expect((await futureNbf.json()).type).toBe("invalid-link-token");

    const infiniteHeader = Buffer.from(JSON.stringify({ alg: "ES256", kid: "ec-1", typ: "JWT" })).toString("base64url");
    const infinitePayload = Buffer.from(
      JSON.stringify(claims()).replace('"jti":', '"nbf":1e400,"jti":'),
    ).toString("base64url");
    const infiniteInput = Buffer.from(`${infiniteHeader}.${infinitePayload}`, "ascii");
    const infiniteSig = signData("sha256", infiniteInput, { key: ec.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
    const infiniteNbf = await exchange(`${infiniteHeader}.${infinitePayload}.${infiniteSig}`);
    expect(infiniteNbf.status).toBe(400);
    expect((await infiniteNbf.json()).type).toBe("invalid-link-token");
  });

  it("requires the CSRF header and POST, and never echoes the token", async () => {
    const token = esToken();
    const noCsrf = await exchange(token, { "content-type": "application/json" });
    expect(noCsrf.status).toBe(403);
    const wrongMethod = await fetch(`${base}/link/exchange`, { method: "GET", headers: H });
    expect(wrongMethod.status).toBe(405);
    const res = await exchange(token);
    expect(await res.text()).not.toContain(token);
  });

  it("loadConfig defaults the expected issuer to Core's default and honors env overrides", () => {
    expect(DEFAULT_LINK_ISSUER).toBe("https://core.weftplane.internal");
    expect(loadConfig({}).linkIssuer).toBe(DEFAULT_LINK_ISSUER);
    expect(loadConfig({ WFP_LINK_ISSUER: "https://link.example.test" }).linkIssuer).toBe("https://link.example.test");
    expect(loadConfig({ WFP_CORE_ISSUER: "https://core.example.test" }).linkIssuer).toBe("https://core.example.test");
    expect(loadConfig({ WFP_LINK_ISSUER: "https://link.example.test", WFP_CORE_ISSUER: "https://core.example.test" }).linkIssuer).toBe(
      "https://link.example.test",
    );
  });

  it("defaults to Core's issuer when unset and still rejects other issuers", async () => {
    const issuerCore = vi.fn(async () =>
      new Response(JSON.stringify({ keys: [ecJwk, edJwk] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const srv = createApp(testConfig({ linkIssuer: undefined }), { core: issuerCore, now: () => nowMs });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const addr = srv.address();
      const b = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      const accepted = await fetch(`${b}/link/exchange`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ token: esToken() }),
      });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({
        workspace: "acme",
        view: "/lens/usage",
        subject: "11111111-1111-1111-1111-111111111111",
        exp: nowS + 300,
        fallback: false,
      });
      const rejected = await fetch(`${b}/link/exchange`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ token: esToken({ iss: "https://core.test" }) }),
      });
      expect(rejected.status).toBe(400);
      expect((await rejected.json()).type).toBe("invalid-link-token");
    } finally {
      srv.close();
    }
  });

  it("honors an explicit issuer override", async () => {
    const override = "https://core.example.test";
    const srv = createApp(testConfig({ linkIssuer: override }), { core, now: () => nowMs });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const addr = srv.address();
      const b = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      const res = await fetch(`${b}/link/exchange`, {
        method: "POST",
        headers: H,
        body: JSON.stringify({ token: esToken({ iss: override }) }),
      });
      expect(res.status).toBe(200);
    } finally {
      srv.close();
    }
  });

  it("502s when Core JWKS is unavailable", async () => {
    const broken = vi.fn(async () => new Response("down", { status: 503 }));
    const srv = createApp(testConfig({ linkIssuer: "https://core.test" }), { core: broken, now: () => nowMs });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const addr = srv.address();
      const b = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
      const res = await fetch(`${b}/link/exchange`, { method: "POST", headers: H, body: JSON.stringify({ token: esToken() }) });
      expect(res.status).toBe(502);
      expect((await res.json()).type).toBe("jwks-unavailable");
    } finally {
      srv.close();
    }
  });
});
