import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Server } from "node:http";
import { createApp, type Deps } from "./app.js";
import type { Config } from "./config.js";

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

  it("proxies only read verbs through the dev /v1 passthrough with the user's bearer", async () => {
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

    const post = await fetch(`${base}/v1/workspaces/ws/releases`, {
      method: "POST",
      headers: { ...H, cookie },
    });
    expect(post.status).toBe(404);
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

  it("503s when unconfigured", async () => {
    const unconfiguredCore = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>();
    const srv = createApp(testConfig({ devProxy: true }), { core: unconfiguredCore, now: () => 0 });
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
  });
});
