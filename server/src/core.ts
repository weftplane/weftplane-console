export interface Principal {
  type: string;
  id: string;
  displayName?: string;
  email?: string;
}

export type ProvisionedReportEntry =
  | string
  | {
      resource?: string;
      kind?: string;
      name?: string;
      action?: string;
      status?: string;
      message?: string;
      detail?: string;
      [key: string]: unknown;
    };

// Returned only by bootstrap session creation on newer Core. The BFF forwards
// this object verbatim; it does not interpret the fields.
export interface BootstrapProvisioned {
  workspace?: unknown;
  project?: unknown;
  binding?: unknown;
  report?: ProvisionedReportEntry[];
  [key: string]: unknown;
}

export interface SessionCreated {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresAt: string;
  principal: Principal;
  provisioned?: BootstrapProvisioned;
}

export interface CoreResponse {
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: Buffer;
}

export type CoreFetch = (path: string, init?: RequestInit) => Promise<Response>;

export function coreFetchFactory(coreUrl: string): CoreFetch {
  return (path, init) => fetch(`${coreUrl}${path}`, init);
}

export class ProblemError extends Error {
  constructor(
    public status: number,
    public problem: { type: string; title: string; detail?: string; [k: string]: unknown },
  ) {
    super(problem.title);
  }
}

async function parseProblem(res: Response): Promise<{ type: string; title: string; detail?: string }> {
  const text = await res.text();
  try {
    const json = JSON.parse(text);
    if (json && typeof json === "object" && json.type && json.title) {
      return { type: json.type, title: json.title, detail: json.detail };
    }
  } catch {
    // fall through to generic shape
  }
  return { type: "upstream", title: `Core responded ${res.status}` };
}

export async function coreJson<T>(core: CoreFetch, path: string, init?: RequestInit): Promise<T> {
  const res = await core(path, init);
  if (!res.ok) {
    throw new ProblemError(res.status, await parseProblem(res));
  }
  return (await res.json()) as T;
}

export function sessionCreateBody(idToken: string): string {
  return JSON.stringify({ idToken, client: "console" });
}

export function bootstrapSessionBody(token: string): string {
  return JSON.stringify({ token, client: "console" });
}

export function refreshBody(refreshToken: string): string {
  return JSON.stringify({ refreshToken });
}

export async function corePassthrough(
  core: CoreFetch,
  path: string,
  init?: RequestInit,
): Promise<CoreResponse> {
  const res = await core(path, init);
  const headers: Record<string, string> = {};
  for (const h of ["retry-after", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset", "x-weftplane-degraded", "deprecation", "sunset", "x-request-id"]) {
    const v = res.headers.get(h);
    if (v) headers[h] = v;
  }
  return {
    status: res.status,
    contentType: res.headers.get("content-type") ?? "application/json",
    headers,
    body: Buffer.from(await res.arrayBuffer()),
  };
}

// Server-side claim read of a core-issued access JWT. The BFF parses only
// exp (cache expiry) and sid (logout targeting) — never authz data.
export function accessClaims(jwt: string): { exp: number; sid?: string } {
  const parts = jwt.split(".");
  if (parts.length !== 3) return { exp: 0 };
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return { exp: typeof payload.exp === "number" ? payload.exp : 0, sid: payload.sid };
  } catch {
    return { exp: 0 };
  }
}
