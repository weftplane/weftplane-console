import type { IncomingMessage, ServerResponse } from "node:http";
import { ProblemError, type CoreFetch } from "./core.js";

export interface LensConfig {
  queryUrl: string;
  queryToken: string;
}

export interface LensDeps {
  core: CoreFetch;
  getSession: (req: IncomingMessage, res: ServerResponse) => Promise<string | null>;
  lensFetch?: typeof fetch;
}

// Named-route → RPC map: the closed set. No generic proxy — an unknown
// /v1/lens/* path is a 404, never a forward.
const ROUTES: Array<{ match: RegExp; verb: string; rpc: string }> = [
  { match: /^\/v1\/lens\/traces$/, verb: "GET", rpc: "QueryTraces" },
  { match: /^\/v1\/lens\/traces\/([^/]+)$/, verb: "GET", rpc: "GetTrace" },
  { match: /^\/v1\/lens\/usage$/, verb: "POST", rpc: "QueryTokenUsage" },
  { match: /^\/v1\/lens\/cost$/, verb: "POST", rpc: "QueryCostRollup" },
  { match: /^\/v1\/lens\/reconciliation$/, verb: "GET", rpc: "QueryReconciliation" },
  { match: /^\/v1\/lens\/deploy-events$/, verb: "GET", rpc: "QueryDeployEvents" },
];

// Builtin roles that imply release/telemetry read. Custom-only
// and project-scope bindings are fail-closed 403s.
const LENS_ROLES = new Set(["admin", "publisher", "deployer", "approver", "viewer"]);
const RECONCILIATION_ROLES = new Set(["admin"]);

const GROUP_BY = new Set(["project", "release", "day", "model"]);

function groupByWire(v: string): string {
  return `GROUP_BY_${v.toUpperCase()}`;
}

function sendProblem(res: ServerResponse, status: number, type: string, title: string, detail?: string): void {
  res.writeHead(status, { "content-type": "application/problem+json", "cache-control": "no-store" });
  res.end(JSON.stringify({ type, title, ...(detail ? { detail } : {}) }));
}

function sendJson(res: ServerResponse, status: number, body: Buffer, contentType: string): void {
  res.writeHead(status, { "content-type": contentType, "cache-control": "no-store" });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  return new Promise((resolve, reject) => {
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > (1 << 20)) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

interface Workspaces {
  items?: Array<{ id?: string; name?: string }>;
}

interface Whoami {
  bindings?: Array<{ scope?: string; workspace?: string | null; workspaceId?: string | null; role?: unknown }>;
}

async function resolveWorkspaceId(core: CoreFetch, bearer: string, name: string): Promise<string> {
  const res = await core("/v1/workspaces", { headers: { authorization: `Bearer ${bearer}` } });
  if (!res.ok) {
    throw new ProblemError(res.status, { type: "upstream", title: `Core responded ${res.status}` });
  }
  const doc = (await res.json()) as Workspaces;
  const hit = doc.items?.find((w) => w.name === name);
  if (!hit?.id) {
    throw new ProblemError(404, { type: "workspace-not-found", title: `No workspace named ${name}` });
  }
  return hit.id;
}

// The BFF is the per-user gate on the lens path (lens authn is a static
// service token with no per-principal identity): every proxy call re-checks
// the caller's own whoami bindings for a builtin role at workspace or
// platform scope. Load-bearing — the refusal test pins it.
export async function callerMayLens(
  core: CoreFetch,
  bearer: string,
  workspaceId: string,
  roles: Set<string> = LENS_ROLES,
): Promise<boolean> {
  const res = await core("/v1/whoami", { headers: { authorization: `Bearer ${bearer}` } });
  if (!res.ok) return false;
  const doc = (await res.json()) as Whoami;
  return (doc.bindings ?? []).some((b) => {
    const role =
      typeof b.role === "string"
        ? b.role
        : b.role && typeof b.role === "object" && typeof (b.role as { name?: unknown }).name === "string"
          ? (b.role as { name: string }).name
          : undefined;
    if (!role || !roles.has(role)) return false;
    if (b.scope === "platform") return true;
    if (b.scope !== "workspace") return false;
    // Core's whoami carries both the workspace display name and UUID; older
    // fixtures put the UUID in workspace, so accept either.
    return b.workspaceId === workspaceId || b.workspace === workspaceId;
  });
}

// Connect error codes → HTTP status for the problem rewrite.
const CODE_STATUS: Record<string, number> = {
  invalid_argument: 400,
  failed_precondition: 400,
  unauthenticated: 401,
  permission_denied: 403,
  not_found: 404,
  already_exists: 409,
  aborted: 409,
  resource_exhausted: 429,
  unavailable: 503,
  deadline_exceeded: 503,
};

function statusOf(code: string | undefined): number {
  return (code && CODE_STATUS[code]) || 502;
}

function num(v: string | null): number | undefined {
  if (v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function str(v: string | null): string | undefined {
  return v ? v : undefined;
}

// handleLens serves the six named /v1/lens/* routes: session gate →
// workspace name→UUID resolution (the SPA never supplies a UUID) → per-user
// whoami check → token-injected Connect-JSON forward to lens. The SPA's
// bearer and the srt cookie never reach lens.
export async function handleLens(
  lens: LensConfig | null,
  deps: LensDeps,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<boolean> {
  const pathname = url.pathname;
  const route = ROUTES.find((r) => r.match.test(pathname));
  if (!route) {
    sendProblem(res, 404, "not-found", "Route not in the BFF closed set");
    return true;
  }
  if (req.method !== route.verb) {
    sendProblem(res, 405, "method-not-allowed", `Use ${route.verb} for this lens route`);
    return true;
  }
  if (!lens?.queryUrl || !lens.queryToken) {
    sendProblem(res, 503, "lens-unconfigured", "Lens query proxy is not configured");
    return true;
  }
  const clientAuth = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
  // Normalize to the raw token: the session path returns a token, the header
  // path arrives as "Bearer <token>".
  const bearer = clientAuth
    ? clientAuth.replace(/^Bearer\s+/i, "")
    : await deps.getSession(req, res).catch(() => null);
  if (!bearer) {
    sendProblem(res, 401, "unauthenticated", "No console session");
    return true;
  }

  let workspaceName: string | undefined;
  let body: Record<string, unknown>;
  if (route.rpc === "QueryTraces") {
    const q = url.searchParams;
    workspaceName = str(q.get("workspace"));
    const start = str(q.get("start"));
    const end = str(q.get("end"));
    body = {
      ...(start || end ? { timeRange: { ...(start ? { start } : {}), ...(end ? { end } : {}) } } : {}),
      releaseDigest: str(q.get("releaseDigest")),
      releaseRef: str(q.get("releaseRef")),
      name: str(q.get("name")),
      statusCode: num(q.get("statusCode")),
      model: str(q.get("model")),
      projectId: str(q.get("projectId")),
      pageSize: num(q.get("pageSize")),
      pageToken: str(q.get("pageToken")),
    };
  } else if (route.rpc === "GetTrace") {
    workspaceName = str(url.searchParams.get("workspace"));
    body = { traceId: decodeURIComponent(pathname.slice("/v1/lens/traces/".length)) };
  } else if (route.rpc === "QueryReconciliation") {
    const q = url.searchParams;
    workspaceName = str(q.get("workspace"));
    const start = str(q.get("start"));
    const end = str(q.get("end"));
    body = {
      ...(start || end ? { timeRange: { ...(start ? { start } : {}), ...(end ? { end } : {}) } } : {}),
      releaseDigest: str(q.get("releaseDigest")),
      pageSize: num(q.get("pageSize")),
      pageToken: str(q.get("pageToken")),
    };
  } else if (route.rpc === "QueryDeployEvents") {
    const q = url.searchParams;
    workspaceName = str(q.get("workspace"));
    const start = str(q.get("start"));
    const end = str(q.get("end"));
    body = {
      releaseNamespace: str(q.get("releaseNamespace")) ?? str(q.get("namespace")),
      releaseName: str(q.get("releaseName")) ?? str(q.get("name")),
      ...(start || end ? { timeRange: { ...(start ? { start } : {}), ...(end ? { end } : {}) } } : {}),
      projectId: str(q.get("projectId")),
      pageSize: num(q.get("pageSize")),
      pageToken: str(q.get("pageToken")),
    };
  } else {
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse((await readBody(req)).toString("utf8") || "{}") as Record<string, unknown>;
    } catch {
      sendProblem(res, 400, "validation-failed", "Malformed JSON body");
      return true;
    }
    workspaceName = typeof raw.workspace === "string" ? raw.workspace : undefined;
    const groupBy = Array.isArray(raw.groupBy)
      ? raw.groupBy.map((g) => (typeof g === "string" && GROUP_BY.has(g) ? groupByWire(g) : null))
      : [];
    if (groupBy.includes(null)) {
      sendProblem(res, 400, "validation-failed", "groupBy entries must be project|release|day|model");
      return true;
    }
    body = {
      projectId: typeof raw.projectId === "string" ? raw.projectId : undefined,
      ...(raw.start || raw.end ? { timeRange: { ...(raw.start ? { start: raw.start } : {}), ...(raw.end ? { end: raw.end } : {}) } } : {}),
      releaseDigest: typeof raw.releaseDigest === "string" ? raw.releaseDigest : undefined,
      ...(groupBy.length ? { groupBy } : {}),
      pageSize: typeof raw.pageSize === "number" ? raw.pageSize : undefined,
      pageToken: typeof raw.pageToken === "string" ? raw.pageToken : undefined,
    };
  }
  if (!workspaceName) {
    sendProblem(res, 400, "validation-failed", "workspace is required");
    return true;
  }

  let workspaceId: string;
  try {
    workspaceId = await resolveWorkspaceId(deps.core, bearer, workspaceName);
  } catch (err) {
    if (err instanceof ProblemError) sendProblem(res, err.status, err.problem.type, err.problem.title);
    else sendProblem(res, 502, "upstream", "Core unreachable");
    return true;
  }
  const allowedRoles = route.rpc === "QueryReconciliation" ? RECONCILIATION_ROLES : LENS_ROLES;
  if (!(await callerMayLens(deps.core, bearer, workspaceId, allowedRoles).catch(() => false))) {
    sendProblem(res, 403, "lens-forbidden", route.rpc === "QueryReconciliation" ? "Admin role required for reconciliation" : "No lens-capable role on this workspace");
    return true;
  }

  const doFetch = deps.lensFetch ?? fetch;
  const out = await doFetch(`${lens.queryUrl}/weftplane.lens.v1.LensQuery/${route.rpc}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${lens.queryToken}` },
    body: JSON.stringify({ ...body, workspace: workspaceId }),
  }).catch(() => undefined);
  if (!out) {
    sendProblem(res, 503, "lens-unavailable", "Lens query service unreachable");
    return true;
  }
  const raw = Buffer.from(await out.arrayBuffer());
  if (out.ok) {
    // Pinned: a misbehaving lens must not set a non-JSON content type on
    // this same-origin response, whatever it sends.
    sendJson(res, 200, raw, "application/json");
    return true;
  }
  let code: string | undefined;
  let message: string | undefined;
  try {
    const doc = JSON.parse(raw.toString("utf8")) as { code?: string; message?: string };
    code = doc.code;
    message = doc.message;
  } catch {
    // non-JSON failure body: keep the generic problem
  }
  sendProblem(res, statusOf(code), "lens-error", "Lens query failed", message);
  return true;
}
