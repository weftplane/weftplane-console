import { createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CoreFetch } from "./core.js";
import { DEFAULT_LINK_ISSUER } from "./config.js";

const AUDIENCE = "weftplane-console";
const MAX_TOKEN_TTL_S = 300;
const CLOCK_SKEW_S = 60;
const JWKS_TTL_MS = 5 * 60_000;
const MAX_SEEN_JTI = 10_000;
const MAX_LINK_BODY = 16 << 10;
const WORKSPACE_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])$/;
const VIEWS = new Set(["/lens/traces", "/lens/usage", "/lens/cost", "/lens/reconciliation", "/lens/deploy-events"]);
const LENS_INDEX = "/lens/traces";

interface Jwk {
  kty?: unknown;
  kid?: unknown;
  alg?: unknown;
  crv?: unknown;
  use?: unknown;
  x?: unknown;
  y?: unknown;
}

interface LinkClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  wfp_ws?: unknown;
  wfp_view?: unknown;
  iat?: unknown;
  exp?: unknown;
  jti?: unknown;
  nbf?: unknown;
}

class LinkError extends Error {
  constructor(
    public status: number,
    public type: string,
    public title: string,
    public detail?: string,
  ) {
    super(title);
  }
}

function sendProblem(res: ServerResponse, status: number, type: string, title: string, detail?: string): void {
  res.writeHead(status, { "content-type": "application/problem+json", "cache-control": "no-store" });
  res.end(JSON.stringify({ type, title, ...(detail ? { detail } : {}) }));
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_LINK_BODY) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => (tooLarge ? reject(new LinkError(413, "payload-too-large", "Payload too large")) : resolve(Buffer.concat(chunks))));
    req.on("error", reject);
  });
}

function decodeBase64Url(part: string): Buffer {
  if (!part || !/^[A-Za-z0-9_-]+$/.test(part)) throw new LinkError(400, "invalid-link-token", "Malformed link token");
  return Buffer.from(part, "base64url");
}

function parseJsonObject(buf: Buffer): Record<string, unknown> {
  const value: unknown = JSON.parse(buf.toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
  return value as Record<string, unknown>;
}

function audienceMatches(aud: unknown): boolean {
  if (typeof aud === "string") return aud === AUDIENCE;
  return Array.isArray(aud) && aud.some((a) => a === AUDIENCE);
}

function keyCompatible(jwk: Jwk, alg: string): boolean {
  if (jwk.use !== undefined && jwk.use !== "sig") return false;
  if (jwk.alg !== undefined && jwk.alg !== alg) return false;
  if (alg === "ES256") return jwk.kty === "EC" && jwk.crv === "P-256" && typeof jwk.x === "string" && typeof jwk.y === "string";
  return jwk.kty === "OKP" && jwk.crv === "Ed25519" && typeof jwk.x === "string";
}

function verifyJws(keys: Jwk[], alg: string, kid: string, signingInput: Buffer, sig: Buffer): boolean {
  for (const jwk of keys) {
    if (jwk.kid !== kid || !keyCompatible(jwk, alg)) continue;
    let key: ReturnType<typeof createPublicKey>;
    try {
      key = createPublicKey({ key: jwk as unknown as JsonWebKey, format: "jwk" });
    } catch {
      continue;
    }
    try {
      if (alg === "ES256") {
        if (sig.length !== 64 || !verifySignature("sha256", signingInput, { key, dsaEncoding: "ieee-p1363" }, sig)) continue;
        return true;
      }
      if (sig.length !== 64 || !verifySignature(null, signingInput, key, sig)) continue;
      return true;
    } catch {
      continue;
    }
  }
  return false;
}

export interface LinkDeps {
  core: CoreFetch;
  now: () => number;
  issuer?: string;
}

// Validates Core-signed `slt` deep links against Core's JWKS. Tokens are
// navigation aids only: the handler returns the allowlisted view and never
// echoes or logs the token.
export function createLinkExchange(deps: LinkDeps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const expectedIssuer = deps.issuer?.trim() || DEFAULT_LINK_ISSUER;
  let cached: { keys: Jwk[]; fetchedAt: number } | null = null;
  const seenJti = new Map<string, number>();

  function noteJti(issuer: string, jti: string, expMs: number): void {
    const now = deps.now();
    for (const [key, expiry] of seenJti) {
      if (expiry <= now) seenJti.delete(key);
    }
    const key = `${issuer}\u0000${jti}`;
    if (seenJti.has(key)) throw new LinkError(400, "link-replayed", "Link token has already been used");
    while (seenJti.size >= MAX_SEEN_JTI) {
      const oldest = seenJti.keys().next();
      if (oldest.done) break;
      seenJti.delete(oldest.value);
    }
    seenJti.set(key, expMs);
  }

  async function loadKeys(force: boolean): Promise<Jwk[]> {
    if (!force && cached && deps.now() - cached.fetchedAt < JWKS_TTL_MS) return cached.keys;
    let res: Response;
    try {
      res = await deps.core("/.well-known/jwks.json", { headers: { accept: "application/json" } });
    } catch {
      throw new LinkError(502, "jwks-unavailable", "Core JWKS unavailable");
    }
    if (!res.ok) throw new LinkError(502, "jwks-unavailable", "Core JWKS unavailable");
    try {
      const doc = (await res.json()) as { keys?: unknown };
      const keys = Array.isArray(doc.keys) ? (doc.keys.filter((k) => k && typeof k === "object") as Jwk[]) : [];
      cached = { keys, fetchedAt: deps.now() };
      return keys;
    } catch {
      throw new LinkError(502, "jwks-unavailable", "Core JWKS unavailable");
    }
  }

  async function verify(token: string): Promise<{ workspace: string; view: string; subject: string; exp: number; fallback: boolean }> {
    const parts = token.split(".");
    if (parts.length !== 3) throw new LinkError(400, "invalid-link-token", "Malformed link token");
    let header: Record<string, unknown>;
    let claims: LinkClaims;
    let sig: Buffer;
    try {
      header = parseJsonObject(decodeBase64Url(parts[0]));
      claims = parseJsonObject(decodeBase64Url(parts[1])) as LinkClaims;
      sig = decodeBase64Url(parts[2]);
    } catch (err) {
      if (err instanceof LinkError) throw err;
      throw new LinkError(400, "invalid-link-token", "Malformed link token");
    }
    const alg = header.alg;
    const kid = header.kid;
    if ((alg !== "ES256" && alg !== "EdDSA") || typeof kid !== "string" || !kid) {
      throw new LinkError(400, "invalid-link-token", "Unsupported link token signing algorithm");
    }
    const signingInput = Buffer.from(`${parts[0]}.${parts[1]}`, "ascii");
    let keys = await loadKeys(false);
    let valid = verifyJws(keys, alg, kid, signingInput, sig);
    if (!valid) {
      keys = await loadKeys(true);
      valid = verifyJws(keys, alg, kid, signingInput, sig);
    }
    if (!valid) throw new LinkError(400, "invalid-link-token", "Invalid link token signature");

    const nowS = Math.floor(deps.now() / 1000);
    const exp = claims.exp;
    const iat = claims.iat;
    if (typeof exp !== "number" || !Number.isFinite(exp) || typeof iat !== "number" || !Number.isFinite(iat)) {
      throw new LinkError(400, "invalid-link-token", "Link token is missing timestamps");
    }
    if (exp <= nowS) throw new LinkError(410, "link-expired", "Link token has expired");
    if (iat > nowS + CLOCK_SKEW_S || exp - iat <= 0 || exp - iat > MAX_TOKEN_TTL_S) {
      throw new LinkError(400, "invalid-link-token", "Link token lifetime is invalid");
    }
    if (
      claims.nbf !== undefined &&
      (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > nowS + CLOCK_SKEW_S)
    ) {
      throw new LinkError(400, "invalid-link-token", "Link token is not yet valid");
    }
    if (!audienceMatches(claims.aud)) throw new LinkError(400, "invalid-link-token", "Link token audience mismatch");
    if (typeof claims.iss !== "string" || claims.iss === "") {
      throw new LinkError(400, "invalid-link-token", "Link token issuer is missing");
    }
    if (claims.iss !== expectedIssuer) throw new LinkError(400, "invalid-link-token", "Link token issuer mismatch");
    if (typeof claims.sub !== "string" || claims.sub === "" || typeof claims.jti !== "string" || claims.jti === "") {
      throw new LinkError(400, "invalid-link-token", "Link token subject is missing");
    }
    if (typeof claims.wfp_ws !== "string" || !WORKSPACE_RE.test(claims.wfp_ws)) {
      throw new LinkError(
        400,
        "invalid-link-token",
        "Link token workspace is invalid",
        "workspace: must be 2-32 characters matching [a-z0-9]([a-z0-9-]{0,30}[a-z0-9])",
      );
    }
    if (typeof claims.wfp_view !== "string") throw new LinkError(400, "invalid-link-token", "Link token view is missing");
    noteJti(claims.iss, claims.jti, exp * 1000);
    const fallback = !VIEWS.has(claims.wfp_view);
    return {
      workspace: claims.wfp_ws,
      view: fallback ? LENS_INDEX : claims.wfp_view,
      subject: claims.sub,
      exp,
      fallback,
    };
  }

  return async (req, res) => {
    try {
      let body: unknown;
      try {
        body = JSON.parse((await readBody(req)).toString("utf8") || "");
      } catch (err) {
        if (err instanceof LinkError) throw err;
        throw new LinkError(400, "validation-failed", "Malformed JSON body");
      }
      const token = body && typeof body === "object" ? (body as { token?: unknown }).token : undefined;
      if (typeof token !== "string" || token === "") {
        throw new LinkError(400, "validation-failed", "Expected {token}");
      }
      const target = await verify(token);
      sendJson(res, 200, target);
    } catch (err) {
      if (err instanceof LinkError) sendProblem(res, err.status, err.type, err.title, err.detail);
      else sendProblem(res, 502, "link-exchange-failed", "Deep-link validation failed");
    }
  };
}
