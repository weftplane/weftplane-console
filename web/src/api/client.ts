import type { ProblemBody } from "./types.js";

export class Problem extends Error {
  constructor(
    public status: number,
    public type: string,
    public title: string,
    public detail?: string,
    public ruleIds?: string[],
    public requestId?: string,
  ) {
    super(title);
  }
}

// uuidv7: 48-bit unix ms timestamp + random.
export function uuidv7(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ts = Date.now();
  bytes[0] = (ts / 2 ** 40) & 0xff;
  bytes[1] = (ts / 2 ** 32) & 0xff;
  bytes[2] = (ts / 2 ** 24) & 0xff;
  bytes[3] = (ts / 2 ** 16) & 0xff;
  bytes[4] = (ts / 2 ** 8) & 0xff;
  bytes[5] = ts & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

type Listener = () => void;

export interface DegradedState {
  message: string | null;
  retryAt: number | null;
}

// Module-level client state for cross-cutting response signals
// (X-Weftplane-Degraded, 429 Retry-After). useSyncExternalStore-compatible.
class ClientSignals {
  private degradedListeners = new Set<Listener>();
  private degradedMessage: string | null = null;
  private retryUntil: number | null = null;
  private cached: DegradedState = { message: null, retryAt: null };

  private emit(): void {
    this.cached = { message: this.degradedMessage, retryAt: this.retryUntil };
    this.degradedListeners.forEach((l) => l());
  }

  setDegraded(message: string | null): void {
    if (this.degradedMessage === message) return;
    this.degradedMessage = message;
    this.emit();
  }

  setRetry(untilMs: number | null): void {
    if (this.retryUntil === untilMs) return;
    this.retryUntil = untilMs;
    this.emit();
  }

  get snapshot(): DegradedState {
    return this.cached;
  }

  // Bound arrow so the method can be passed to useSyncExternalStore directly.
  subscribe = (l: Listener): (() => void) => {
    this.degradedListeners.add(l);
    return () => {
      this.degradedListeners.delete(l);
    };
  };
}

export const signals = new ClientSignals();

let accessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

// The SPA reads only exp and sid from the access JWT (session invalidation
// targeting and display); authorization stays server-side.
export function accessTokenClaims(): { sid?: string; exp?: number } {
  if (!accessToken) return {};
  const parts = accessToken.split(".");
  if (parts.length !== 3) return {};
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "===".slice((b64.length + 3) % 4);
    const payload = JSON.parse(atob(padded)) as { sid?: unknown; exp?: unknown };
    return {
      sid: typeof payload.sid === "string" ? payload.sid : undefined,
      exp: typeof payload.exp === "number" ? payload.exp : undefined,
    };
  } catch {
    return {};
  }
}

export type AuthResolver = () => Promise<boolean>;

let onUnauthenticated: AuthResolver = async () => false;

export function setUnauthenticatedHandler(h: AuthResolver): void {
  onUnauthenticated = h;
}

async function parseProblem(res: Response): Promise<Problem> {
  const requestId = res.headers.get("x-request-id") ?? undefined;
  let body: ProblemBody = { type: "upstream", title: `Request failed (${res.status})`, status: res.status };
  try {
    const json = (await res.json()) as ProblemBody;
    if (json && typeof json === "object" && json.type) body = { ...json, status: res.status };
  } catch {
    // non-problem body: keep the generic shape
  }
  return new Problem(res.status, body.type, body.title, body.detail, body.ruleIds, requestId ?? body.requestId);
}

function degradedOf(res: Response): string | null {
  const v = res.headers.get("x-weftplane-degraded");
  if (!v) return null;
  if (v === "catalog-only") {
    return "registry catalog is degraded — results are catalog-only; digests not re-verified against the backend";
  }
  return `degraded: ${v}`;
}

async function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  // Set on auth-surface calls so a 401 cannot re-enter the handler and await itself.
  noAuthRetry?: boolean;
}

export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? "GET";
  const headers: Record<string, string> = {
    "x-weftplane-console": "1",
    accept: "application/json",
    ...opts.headers,
  };
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET" && method !== "HEAD") headers["idempotency-key"] = opts.idempotencyKey ?? uuidv7();

  const attempt = async (): Promise<Response> => {
    // Re-evaluate per attempt: the 401-retry path must carry the access token
    // set by onUnauthenticated(), not the one captured at call entry.
    if (accessToken) headers.authorization = `Bearer ${accessToken}`;
    else delete headers.authorization;
    return fetch(path, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: opts.signal,
    });
  };

  let res = await attempt();

  const degraded = degradedOf(res);
  signals.setDegraded(degraded);

  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after") ?? "0");
    const waitMs = Number.isFinite(ra) ? ra * 1000 : 1000;
    if (method === "GET") {
      signals.setRetry(Date.now() + waitMs);
      await delay(waitMs);
      signals.setRetry(null);
      res = await attempt();
      signals.setDegraded(degradedOf(res));
    }
  }

  if (res.status === 401 && !opts.noAuthRetry && (await onUnauthenticated())) {
    res = await attempt();
    signals.setDegraded(degradedOf(res));
  }

  if (!res.ok) throw await parseProblem(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export interface UploadProgress {
  loaded: number;
  total: number;
}

export interface UploadOptions {
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
  idempotencyKey?: string;
}

const UPLOAD_PROGRESS_THRESHOLD = 1 << 20;

// Uploads whose encoded body exceeds 1 MiB use XHR so the browser reports
// actual byte progress and an abort cancels the in-flight request; smaller
// uploads keep the ordinary fetch path.
export async function uploadJson<T>(path: string, body: unknown, opts: UploadOptions = {}): Promise<T> {
  const payload = JSON.stringify(body);
  const total = new TextEncoder().encode(payload).byteLength;
  const idempotencyKey = opts.idempotencyKey ?? uuidv7();
  if (typeof XMLHttpRequest === "undefined" || total <= UPLOAD_PROGRESS_THRESHOLD) {
    return api<T>(path, { method: "POST", body, signal: opts.signal, idempotencyKey });
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let xhr: XMLHttpRequest | null = null;
    let attempt = 0;
    const abortError = (): Error => new DOMException("Upload aborted", "AbortError");
    const cleanup = (): void => {
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const settleResolve = (value: T): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const settleReject = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = (): void => {
      if (xhr) xhr.abort();
      settleReject(abortError());
    };
    if (opts.signal?.aborted) {
      reject(abortError());
      return;
    }
    opts.signal?.addEventListener("abort", onAbort);

    const finish = (req: XMLHttpRequest): void => {
      if (settled) return;
      const requestId = req.getResponseHeader("x-request-id") ?? undefined;
      if (req.status === 401 && attempt === 0) {
        attempt += 1;
        void onUnauthenticated()
          .then((ok) => {
            if (settled) return;
            if (ok) send();
            else finish(req);
          })
          .catch(() => finish(req));
        return;
      }
      if (req.status < 200 || req.status >= 300) {
        let parsed: ProblemBody = { type: "upstream", title: `Request failed (${req.status})`, status: req.status };
        try {
          const j = JSON.parse(req.responseText) as ProblemBody;
          if (j && typeof j === "object" && j.type) parsed = { ...j, status: req.status };
        } catch {
          // keep generic shape
        }
        settleReject(new Problem(req.status, parsed.type, parsed.title, parsed.detail, parsed.ruleIds, requestId ?? parsed.requestId));
        return;
      }
      if (req.status === 204) {
        settleResolve(undefined as T);
        return;
      }
      try {
        settleResolve(JSON.parse(req.responseText || "{}") as T);
      } catch {
        settleReject(new Problem(req.status, "invalid-response", "Invalid JSON response"));
      }
    };

    const send = (): void => {
      if (settled) return;
      const req = new XMLHttpRequest();
      xhr = req;
      req.open("POST", path, true);
      req.setRequestHeader("x-weftplane-console", "1");
      req.setRequestHeader("accept", "application/json");
      req.setRequestHeader("content-type", "application/json");
      req.setRequestHeader("idempotency-key", idempotencyKey);
      if (accessToken) req.setRequestHeader("authorization", `Bearer ${accessToken}`);
      req.upload.onprogress = (ev: ProgressEvent) => {
        if (!opts.onProgress) return;
        const loaded = typeof ev.loaded === "number" ? ev.loaded : 0;
        const evTotal = ev.lengthComputable && ev.total > 0 ? ev.total : 0;
        opts.onProgress({ loaded, total: Math.max(total, evTotal) });
      };
      req.onload = () => finish(req);
      req.onerror = () => settleReject(new Problem(0, "network", "Upload failed"));
      req.onabort = () => settleReject(abortError());
      req.send(payload);
    };

    send();
  });
}
