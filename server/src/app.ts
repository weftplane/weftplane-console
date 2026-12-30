import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import type { Config } from "./config.js";
import {
  ProblemError,
  accessClaims,
  bootstrapSessionBody,
  coreJson,
  corePassthrough,
  sessionCreateBody,
  type CoreFetch,
  type CoreResponse,
  type SessionCreated,
} from "./core.js";
import { SESSION_TTL_S, SessionStore, accessUsable, newRequestId, refreshSession } from "./session.js";
import { CSRF_HEADER, securityHeaders } from "./headers.js";
import { handleLens, type LensDeps } from "./lens.js";
import { createPublishHandlers } from "./publish.js";
import { createLinkExchange } from "./link.js";

const REFRESH_COOKIE = "wfp_console_srt";
const STATE_COOKIE = "wfp_console_state";
const MAX_BODY = 1 << 20;
const MAX_ATTEMPTS = 10_000;

const SEG = "[A-Za-z0-9._~-]+";
const WRITE_RULES: Array<{ methods: string[]; re: RegExp }> = [
  { methods: ["POST"], re: new RegExp(`^/v1/approvals/${SEG}/decision$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/releases$`) },
  { methods: ["PATCH", "DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/releases/${SEG}/${SEG}$`) },
  { methods: ["POST"], re: /^\/v1\/workspaces$/ },
  { methods: ["PATCH", "DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/projects$`) },
  { methods: ["PATCH", "DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/projects/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/role_bindings$`) },
  { methods: ["DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/role_bindings/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/projects/${SEG}/role_bindings$`) },
  { methods: ["DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/projects/${SEG}/role_bindings/${SEG}$`) },
  { methods: ["POST"], re: /^\/v1\/platform\/role_bindings$/ },
  { methods: ["DELETE"], re: new RegExp(`^/v1/platform/role_bindings/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/roles$`) },
  { methods: ["PATCH", "DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/roles/${SEG}$`) },
  { methods: ["PATCH"], re: new RegExp(`^/v1/users/${SEG}$`) },
  { methods: ["POST"], re: /^\/v1\/groups$/ },
  { methods: ["POST", "DELETE"], re: new RegExp(`^/v1/groups/${SEG}/members$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/service_accounts$`) },
  { methods: ["PATCH", "DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/service_accounts/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/service_accounts/${SEG}/tokens$`) },
  { methods: ["DELETE"], re: new RegExp(`^/v1/workspaces/${SEG}/service_accounts/${SEG}/tokens/${SEG}$`) },
  { methods: ["DELETE"], re: new RegExp(`^/v1/auth/sessions/${SEG}$`) },
  { methods: ["POST"], re: new RegExp(`^/v1/workspaces/${SEG}/dashboard/links$`) },
  { methods: ["DELETE"], re: new RegExp(`^/v1/publish/sessions/${SEG}$`) },
  { methods: ["PUT"], re: new RegExp(`^/v1/publish/sessions/${SEG}/manifest$`) },
];

function isAllowedWrite(method: string, pathname: string): boolean {
  return WRITE_RULES.some((rule) => rule.methods.includes(method) && rule.re.test(pathname));
}

function bearerToken(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1].trim() || null : null;
}

function publishSessionId(pathname: string): string | undefined {
  const m = /^\/v1\/publish\/sessions\/([^/]+)(?:\/manifest)?$/.exec(pathname);
  if (!m) return undefined;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

interface IdpAttempt {
  verifier: string;
  nonce: string;
  exp: number;
}

export interface Deps {
  core: CoreFetch;
  idpTokenFetch?: typeof fetch;
  lensFetch?: typeof fetch;
  ociFetch?: typeof fetch;
  now?: () => number;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      // malformed pair: skip rather than fail the whole request
    }
  }
  return out;
}

function setCookie(res: ServerResponse, c: string): void {
  const prev = res.getHeader("set-cookie");
  res.setHeader("set-cookie", prev ? [...(Array.isArray(prev) ? prev : [String(prev)]), c] : [c]);
}

function refreshCookieValue(cfg: Config, token: string, maxAge?: number): string {
  return `${REFRESH_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/auth; Max-Age=${maxAge ?? SESSION_TTL_S}${cfg.cookieSecure ? "; Secure" : ""}`;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooLarge) reject(new Error("payload too large"));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function sendProblem(res: ServerResponse, status: number, type: string, title: string, detail?: string): void {
  res.writeHead(status, { "content-type": "application/problem+json" });
  res.end(JSON.stringify({ type, title, ...(detail ? { detail } : {}) }));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

// Only TLS Core origins are advertised in connect-src; an internal plain-HTTP
// Core must not be upgraded to https/wss by the browser (the SPA goes
// same-origin through the BFF anyway).
function coreOrigin(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === "https:" ? u.host : "";
  } catch {
    return "";
  }
}

export function createApp(cfg: Config, deps: Deps): Server {
  const store = new SessionStore();
  let cspViolations = 0;
  const attempts = new Map<string, IdpAttempt>();
  const security = securityHeaders([coreOrigin(cfg.coreUrl)], cfg.cspReportOnly);
  const idpReady = Boolean(cfg.idp.authorizeUrl && cfg.idp.tokenUrl && cfg.idp.clientId && cfg.idp.redirectUrl);
  const now = deps.now ?? (() => Date.now());

  function establish(res: ServerResponse, created: SessionCreated): void {
    store.put(created.refreshToken, created);
    setCookie(res, refreshCookieValue(cfg, created.refreshToken));
  }

  // Returns the user's access token, refreshing against Core (and rotating
  // the cookie) when the cached one is gone or near expiry.
  async function sessionFromRequest(req: IncomingMessage, res: ServerResponse): Promise<string | null> {
    const refresh = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
    if (!refresh) return null;
    const entry = store.get(refresh);
    if (entry && accessUsable(entry, now())) return entry.access;
    try {
      const created = await refreshSession(deps.core, store, refresh);
      setCookie(res, refreshCookieValue(cfg, created.refreshToken));
      return created.accessToken;
    } catch (err) {
      if (err instanceof ProblemError && err.status === 401) {
        store.drop(refresh);
        setCookie(res, refreshCookieValue(cfg, "", 0));
      }
      throw err;
    }
  }

  async function getBearer(req: IncomingMessage, res: ServerResponse): Promise<string | null> {
    const header = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
    if (header) {
      const m = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (!m) return null;
      return m[1].trim() || null;
    }
    return sessionFromRequest(req, res).catch(() => null);
  }

  const publishHandlers = createPublishHandlers({
    core: deps.core,
    getBearer,
    now,
    ociFetch: deps.ociFetch,
  });
  const linkExchange = createLinkExchange({ core: deps.core, now, issuer: cfg.linkIssuer });

  async function idpTokenExchange(code: string, verifier: string): Promise<string> {
    const doFetch = deps.idpTokenFetch ?? fetch;
    const res = await doFetch(cfg.idp.tokenUrl!, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: cfg.idp.redirectUrl!,
        client_id: cfg.idp.clientId!,
        code_verifier: verifier,
      }).toString(),
    });
    const doc = (await res.json()) as { id_token?: string };
    if (!res.ok || !doc.id_token) throw new Error("token exchange failed");
    return doc.id_token;
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const pathname = url.pathname;
    if (pathname === "/csp-report" && req.method === "POST") {
      cspViolations += 1;
      res.writeHead(204).end();
      return true;
    }
    const isAuth = pathname.startsWith("/auth/");
    const isLens = pathname.startsWith("/v1/lens/");
    const isPublish = pathname === "/publish/session" || pathname === "/publish/push" || pathname === "/publish/commit";
    const isLinkExchange = pathname === "/link/exchange";
    const isV1 = pathname.startsWith("/v1/");
    if (!isAuth && !isLens && !isPublish && !isLinkExchange && !isV1) return false;

    const isNavigation = pathname === "/auth/login" || pathname === "/auth/callback";
    if (!isNavigation && req.headers[CSRF_HEADER] !== "1") {
      sendProblem(res, 403, "csrf-missing-header", "Missing X-Weftplane-Console header");
      return true;
    }

    switch (true) {
      case pathname === "/auth/config" && req.method === "GET": {
        sendJson(res, 200, { idpEnabled: idpReady, pickupEnabled: cfg.pickupEnabled, client: "console" });
        return true;
      }
      case pathname === "/auth/login" && req.method === "GET": {
        if (!idpReady) {
          sendProblem(res, 503, "idp-unconfigured", "No IdP configured for the authorization-code flow");
          return true;
        }
        const state = b64url(randomBytes(16));
        const nonce = b64url(randomBytes(16));
        const verifier = b64url(randomBytes(48));
        const challenge = b64url(createHash("sha256").update(verifier).digest());
        const nowS = now() / 1000;
        // Unauthenticated route: sweep expired flows and evict oldest beyond
        // the cap so abandoned logins cannot grow the heap unboundedly.
        for (const [k, v] of attempts) {
          if (v.exp <= nowS) attempts.delete(k);
        }
        while (attempts.size >= MAX_ATTEMPTS) {
          attempts.delete(attempts.keys().next().value!);
        }
        attempts.set(state, { verifier, nonce, exp: nowS + 600 });
        setCookie(res, `${STATE_COOKIE}=${state}; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=600${cfg.cookieSecure ? "; Secure" : ""}`);
        const u = new URL(cfg.idp.authorizeUrl!);
        u.searchParams.set("response_type", "code");
        u.searchParams.set("client_id", cfg.idp.clientId!);
        u.searchParams.set("redirect_uri", cfg.idp.redirectUrl!);
        u.searchParams.set("scope", "openid profile email groups");
        u.searchParams.set("state", state);
        u.searchParams.set("nonce", nonce);
        u.searchParams.set("code_challenge", challenge);
        u.searchParams.set("code_challenge_method", "S256");
        res.writeHead(302, { location: u.toString() }).end();
        return true;
      }
      case pathname === "/auth/callback" && req.method === "GET": {
        const state = url.searchParams.get("state");
        const code = url.searchParams.get("code");
        const cookieState = parseCookies(req.headers.cookie)[STATE_COOKIE];
        const attempt = state ? attempts.get(state) : undefined;
        const ok = Boolean(state && code && attempt && attempt.exp > now() / 1000 && state === cookieState);
        if (state) attempts.delete(state);
        setCookie(res, `${STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/auth/callback; Max-Age=0${cfg.cookieSecure ? "; Secure" : ""}`);
        if (!state || !code || !attempt || !ok) {
          sendProblem(res, 400, "invalid-callback", "Missing, stale, or single-use state; no fallback");
          return true;
        }
        let idToken = "";
        try {
          idToken = await idpTokenExchange(code, attempt.verifier);
        } catch {
          sendProblem(res, 502, "idp-exchange-failed", "IdP token exchange failed");
          return true;
        }
        try {
          const created = await coreJson<SessionCreated>(deps.core, "/v1/auth/sessions", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: sessionCreateBody(idToken),
          });
          establish(res, created);
          res.writeHead(302, { location: "/" }).end();
        } catch (err) {
          const status = err instanceof ProblemError ? err.status : 502;
          sendProblem(res, status, "session-create-failed", "Core rejected the session create");
        }
        return true;
      }
      case pathname === "/auth/session" && req.method === "GET": {
        try {
          const access = await sessionFromRequest(req, res);
          if (!access) {
            sendProblem(res, 401, "unauthenticated", "No console session");
            return true;
          }
          const entry = store.get(parseCookies(req.headers.cookie)[REFRESH_COOKIE]);
          sendJson(res, 200, {
            accessToken: access,
            expiresAt: entry ? new Date(entry.accessExp * 1000).toISOString() : undefined,
            principal: entry?.principal,
          });
        } catch (err) {
          if (err instanceof ProblemError) sendProblem(res, err.status, err.problem.type, err.problem.title);
          else sendProblem(res, 502, "upstream", "Core unreachable");
        }
        return true;
      }
      case pathname === "/auth/session/refresh" && req.method === "POST": {
        const refresh = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
        if (!refresh) {
          sendProblem(res, 401, "unauthenticated", "No console session");
          return true;
        }
        try {
          const created = await refreshSession(deps.core, store, refresh);
          setCookie(res, refreshCookieValue(cfg, created.refreshToken));
          sendJson(res, 200, {
            accessToken: created.accessToken,
            expiresAt: created.expiresAt,
            principal: created.principal,
          });
        } catch (err) {
          if (err instanceof ProblemError && err.status === 401) {
            store.drop(refresh);
            setCookie(res, refreshCookieValue(cfg, "", 0));
            sendProblem(res, 401, "refresh-revoked", "Token family revoked; all sessions in this family were logged out");
            return true;
          }
          sendProblem(res, 502, "upstream", "Core unreachable");
        }
        return true;
      }
      case pathname === "/auth/session/pickup" && req.method === "POST": {
        if (!cfg.pickupEnabled) {
          sendProblem(res, 404, "not-found", "Not found");
          return true;
        }
        let raw: string;
        try {
          raw = (await readBody(req)).toString("utf8");
        } catch {
          sendProblem(res, 413, "payload-too-large", "Payload too large");
          return true;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw || "{}");
        } catch {
          sendProblem(res, 400, "validation-failed", "Malformed JSON body");
          return true;
        }
        const body = (parsed && typeof parsed === "object" ? parsed : {}) as { kind?: string; token?: string };
        if (!body.token || (body.kind !== "id_token" && body.kind !== "bootstrap")) {
          sendProblem(res, 400, "validation-failed", "Expected {kind: id_token|bootstrap, token}");
          return true;
        }
        const path = body.kind === "id_token" ? "/v1/auth/sessions" : "/v1/auth/bootstrap/session";
        const payload = body.kind === "id_token" ? sessionCreateBody(body.token) : bootstrapSessionBody(body.token);
        try {
          const created = await coreJson<SessionCreated>(deps.core, path, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: payload,
          });
          establish(res, created);
          sendJson(res, 200, {
            accessToken: created.accessToken,
            expiresAt: created.expiresAt,
            principal: created.principal,
            ...(created.provisioned !== undefined ? { provisioned: created.provisioned } : {}),
          });
        } catch (err) {
          if (err instanceof ProblemError) sendProblem(res, err.status, err.problem.type, err.problem.title);
          else sendProblem(res, 502, "upstream", "Core unreachable");
        }
        return true;
      }
      case pathname === "/auth/logout" && req.method === "POST": {
        const refresh = parseCookies(req.headers.cookie)[REFRESH_COOKIE];
        let sid: string | undefined;
        let bearer: string | undefined;
        if (refresh) {
          const entry = store.get(refresh);
          sid = entry?.coreSessionId;
          bearer = entry?.access;
        }
        if (!bearer) {
          try {
            const body = JSON.parse((await readBody(req)).toString("utf8") || "{}") as { sessionId?: string; accessToken?: string };
            if (body.accessToken) {
              bearer = body.accessToken;
              sid = sid ?? accessClaims(body.accessToken).sid;
            }
          } catch {
            // empty or malformed body: still clear the cookie below
          }
        }
        let revokeFailure: string | null = null;
        if (bearer && sid) {
          try {
            const out = await deps.core(`/v1/auth/sessions/${encodeURIComponent(sid)}`, {
              method: "DELETE",
              headers: { authorization: `Bearer ${bearer}` },
            });
            if (!out.ok && out.status !== 404) revokeFailure = `Core rejected session revocation (${out.status})`;
          } catch {
            revokeFailure = "Core unreachable";
          }
        }
        if (refresh) store.drop(refresh);
        setCookie(res, refreshCookieValue(cfg, "", 0));
        if (revokeFailure) {
          sendProblem(res, 502, "upstream", revokeFailure);
          return true;
        }
        res.writeHead(204).end();
        return true;
      }
      case pathname.startsWith("/v1/lens/"): {
        return handleLens(cfg.lens, { core: deps.core, getSession: sessionFromRequest, lensFetch: deps.lensFetch } satisfies LensDeps, req, res, url);
      }
      case pathname === "/link/exchange": {
        if (req.method !== "POST") {
          sendProblem(res, 405, "method-not-allowed", "Use POST for /link/exchange");
          return true;
        }
        await linkExchange(req, res);
        return true;
      }
      case pathname === "/publish/session": {
        if (req.method !== "POST") {
          sendProblem(res, 405, "method-not-allowed", "Use POST for /publish/session");
          return true;
        }
        await publishHandlers.createSession(req, res);
        return true;
      }
      case pathname === "/publish/push": {
        if (req.method !== "POST") {
          sendProblem(res, 405, "method-not-allowed", "Use POST for /publish/push");
          return true;
        }
        await publishHandlers.push(req, res);
        return true;
      }
      case pathname === "/publish/commit": {
        if (req.method !== "POST") {
          sendProblem(res, 405, "method-not-allowed", "Use POST for /publish/commit");
          return true;
        }
        await publishHandlers.commit(req, res);
        return true;
      }
      default: {
        const isRead = req.method === "GET" || req.method === "HEAD";
        const write = !isRead && isAllowedWrite(req.method ?? "", pathname);
        if (cfg.devProxy && pathname.startsWith("/v1/") && (isRead || write)) {
          // SPA holds the access token in memory and sends it as
          // Authorization; the srt cookie never reaches /v1/* (Path=/auth).
          const clientAuth = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
          let access = clientAuth ?? (await sessionFromRequest(req, res).catch(() => null));
          if (!access) {
            sendProblem(res, 401, "unauthenticated", "No console session");
            return true;
          }
          const flowBearer = clientAuth ? bearerToken(clientAuth) : access;
          const sessionId = publishSessionId(pathname);
          const isSessionGet = req.method === "GET" && sessionId !== undefined && !pathname.endsWith("/manifest");
          const isSessionDelete = req.method === "DELETE" && sessionId !== undefined && !pathname.endsWith("/manifest");
          const isManifestPut = req.method === "PUT" && sessionId !== undefined && pathname.endsWith("/manifest");
          let suffix = req.url?.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
          if ((isSessionGet || isSessionDelete || isManifestPut) && flowBearer && sessionId) {
            const hasWorkspace = suffix ? new URLSearchParams(suffix.slice(1)).has("workspace") : false;
            if (!hasWorkspace) {
              const flowWorkspace = publishHandlers.workspaceForSession(flowBearer, sessionId);
              if (flowWorkspace) suffix = `${suffix}${suffix ? "&" : "?"}workspace=${encodeURIComponent(flowWorkspace)}`;
            }
          }
          const target = `${pathname}${suffix}`;
          const extra: Record<string, string> = {};
          let body: string | undefined;
          let reportedManifestDigest: string | undefined;
          if (write) {
            try {
              const rawBody = (await readBody(req)).toString("utf8");
              if (rawBody.length > 0) body = rawBody;
            } catch {
              sendProblem(res, 413, "payload-too-large", "Payload too large");
              return true;
            }
            if (body !== undefined && typeof req.headers["content-type"] === "string") {
              extra["content-type"] = req.headers["content-type"];
            }
            if (typeof req.headers["idempotency-key"] === "string") extra["idempotency-key"] = req.headers["idempotency-key"];
            if (isManifestPut && body) {
              try {
                const parsed = JSON.parse(body) as { manifestDigest?: unknown };
                if (typeof parsed.manifestDigest === "string") reportedManifestDigest = parsed.manifestDigest;
              } catch {
                // malformed body is rejected upstream
              }
            }
          }
          let out: CoreResponse;
          try {
            out = await corePassthrough(deps.core, target, {
              method: req.method,
              headers: { ...(clientAuth ? { authorization: clientAuth } : { authorization: `Bearer ${access}` }), ...extra },
              body,
            });
          } catch {
            sendProblem(res, 502, "upstream", "Core unreachable");
            return true;
          }
          if (out.status === 401) {
            access = clientAuth ? null : await sessionFromRequest(req, res).catch(() => null);
            if (access) {
              try {
                out = await corePassthrough(deps.core, target, {
                  method: req.method,
                  headers: { authorization: `Bearer ${access}`, ...extra },
                  body,
                });
              } catch {
                sendProblem(res, 502, "upstream", "Core unreachable");
                return true;
              }
            }
          }
          if (isManifestPut && out.status >= 200 && out.status < 300 && flowBearer && sessionId && reportedManifestDigest) {
            publishHandlers.noteManifestReported(flowBearer, sessionId, reportedManifestDigest);
          }
          res.writeHead(out.status, {
            "content-type": out.contentType,
            "cache-control": "no-store",
            ...out.headers,
          });
          res.end(out.body);
          return true;
        }
        if (isAuth || isV1 || isPublish || isLinkExchange) {
          sendProblem(res, 404, "not-found", "Route not in the BFF closed set");
          return true;
        }
        return false;
      }
    }
  }

  async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
    const rel = pathname === "/" ? "/index.html" : normalize(pathname);
    if (rel.includes("..")) {
      res.writeHead(404).end();
      return;
    }
    try {
      const file = await readFile(join(cfg.webDist, rel));
      res.writeHead(200, {
        "content-type": MIME[extname(rel)] ?? "application/octet-stream",
        "cache-control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      });
      res.end(file);
    } catch {
      if (!extname(pathname)) {
        try {
          const index = await readFile(join(cfg.webDist, "index.html"));
          res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-cache" });
          res.end(index);
        } catch {
          sendProblem(res, 503, "spa-unbuilt", "web/dist is not built");
        }
      } else {
        res.writeHead(404).end();
      }
    }
  }

  return createServer(async (req, res) => {
    for (const [k, v] of Object.entries(security)) res.setHeader(k, v);
    res.setHeader("x-request-id", newRequestId());
    const url = new URL(req.url ?? "/", "http://internal");
    try {
      const handled = await handleApi(req, res, url);
      if (!handled) {
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendProblem(res, 405, "method-not-allowed", "Static surface is read-only");
          return;
        }
        await serveStatic(res, url.pathname);
      }
    } catch {
      if (!res.headersSent) sendProblem(res, 500, "internal", "Internal error");
      else res.end();
    }
  });
}
