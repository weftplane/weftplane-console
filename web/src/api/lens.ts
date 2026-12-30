import { api } from "./client.js";

// Lens query surface via the BFF /v1/lens/* proxy. Wire is
// protojson camelCase from weftplane.lens.v1; 64-bit values arrive as JSON
// strings and stay strings until render. The BFF resolves the workspace
// name server-side — the SPA passes only the name.

export interface LensSpan {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  spanKind: number;
  statusCode: number;
  statusMessage: string;
  durationNs: string;
  ts: string;
  releaseDigest: string;
  releaseRef: string;
  cluster: string;
  provider: string;
  model: string;
  errorType: string;
  projectId?: string;
}

export interface TraceQuery {
  start?: string;
  end?: string;
  releaseDigest?: string;
  releaseRef?: string;
  name?: string;
  statusCode?: number;
  model?: string;
  projectId?: string;
  pageSize?: number;
  pageToken?: string;
}

export interface TracePage {
  spans: LensSpan[];
  nextPageToken?: string;
}

// protojson omits fields at their default values, so a span with no
// error type arrives WITHOUT errorType (undefined, not "") and a root
// span arrives WITHOUT parentSpanId. statusCode rides the 64-bit wire
// shape (string). Callers compare these against literal defaults
// (isErr's `errorType !== ""`, root detection's `parentSpanId === ""`),
// so normalize each decoded span back to the declared LensSpan shape.
function normSpan(s: LensSpan): LensSpan {
  // Explicit finite fallback: a malformed statusCode string must not
  // become NaN and silently drop the errored-row signal.
  const code = typeof s.statusCode === "number" ? s.statusCode : Number(s.statusCode ?? 0);
  return {
    ...s,
    parentSpanId: s.parentSpanId ?? "",
    statusCode: Number.isFinite(code) ? code : 0,
    statusMessage: s.statusMessage ?? "",
    durationNs: s.durationNs ?? "0",
    releaseDigest: s.releaseDigest ?? "",
    releaseRef: s.releaseRef ?? "",
    cluster: s.cluster ?? "",
    provider: s.provider ?? "",
    model: s.model ?? "",
    errorType: s.errorType ?? "",
  };
}

function normSpans<T extends { spans?: LensSpan[] }>(page: T): T {
  return { ...page, spans: (page.spans ?? []).filter(Boolean).map(normSpan) };
}

export function queryTraces(workspace: string, q: TraceQuery, signal?: AbortSignal): Promise<TracePage> {
  const p = new URLSearchParams({ workspace });
  if (q.start) p.set("start", q.start);
  if (q.end) p.set("end", q.end);
  if (q.releaseDigest) p.set("releaseDigest", q.releaseDigest);
  if (q.releaseRef) p.set("releaseRef", q.releaseRef);
  if (q.name) p.set("name", q.name);
  if (q.statusCode !== undefined) p.set("statusCode", String(q.statusCode));
  if (q.model) p.set("model", q.model);
  if (q.projectId) p.set("projectId", q.projectId);
  if (q.pageSize !== undefined) p.set("pageSize", String(q.pageSize));
  if (q.pageToken) p.set("pageToken", q.pageToken);
  return api<TracePage>(`/v1/lens/traces?${p.toString()}`, { signal }).then(normSpans);
}

export function getTrace(workspace: string, traceId: string, signal?: AbortSignal): Promise<{ spans: LensSpan[] }> {
  return api<{ spans: LensSpan[] }>(
    `/v1/lens/traces/${encodeURIComponent(traceId)}?workspace=${encodeURIComponent(workspace)}`,
    { signal },
  ).then(normSpans);
}

export type GroupBy = "project" | "release" | "day" | "model";

export interface UsageGroup {
  projectId?: string;
  releaseDigest: string;
  day: string;
  model: string;
  tokensIn: string;
  tokensOut: string;
  records: string;
}

export interface UsageQuery {
  groupBy?: GroupBy[];
  projectId?: string;
  start?: string;
  end?: string;
  releaseDigest?: string;
  pageSize?: number;
  pageToken?: string;
}

export function queryTokenUsage(
  workspace: string,
  q: UsageQuery,
  signal?: AbortSignal,
): Promise<{ records?: unknown[]; groups: UsageGroup[]; nextPageToken?: string }> {
  return api("/v1/lens/usage", {
    method: "POST",
    body: { workspace, ...q },
    signal,
  });
}

export interface CostGroup {
  projectId?: string;
  releaseDigest: string;
  day: string;
  costMicros: string;
  currency: string;
  records: string;
}

export function queryCostRollup(
  workspace: string,
  q: UsageQuery,
  signal?: AbortSignal,
): Promise<{ groups: CostGroup[]; nextPageToken?: string }> {
  return api("/v1/lens/cost", { method: "POST", body: { workspace, ...q }, signal });
}

export interface ReconciliationQuery {
  releaseDigest?: string;
  start?: string;
  end?: string;
  pageSize?: number;
  pageToken?: string;
}

export interface ReconciliationRow {
  releaseDigest: string;
  providerReportedTokensIn: string;
  providerReportedTokensOut: string;
  estimatedTokensIn: string;
  estimatedTokensOut: string;
  providerReportedCalls: string;
  estimatedCalls: string;
}

export interface ReconciliationPage {
  rows: ReconciliationRow[];
  nextPageToken?: string;
}

function intString(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return "";
}

function normReconciliationRow(raw: unknown): ReconciliationRow {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      if (key in r) return intString(r[key]);
    }
    return "";
  };
  return {
    releaseDigest: pick("releaseDigest", "release_digest"),
    providerReportedTokensIn: pick("providerReportedTokensIn", "provider_reported_tokens_in"),
    providerReportedTokensOut: pick("providerReportedTokensOut", "provider_reported_tokens_out"),
    estimatedTokensIn: pick("estimatedTokensIn", "estimated_tokens_in"),
    estimatedTokensOut: pick("estimatedTokensOut", "estimated_tokens_out"),
    providerReportedCalls: pick("providerReportedCalls", "provider_reported_calls"),
    estimatedCalls: pick("estimatedCalls", "estimated_calls"),
  };
}

export function queryReconciliation(
  workspace: string,
  q: ReconciliationQuery,
  signal?: AbortSignal,
): Promise<ReconciliationPage> {
  const p = new URLSearchParams({ workspace });
  if (q.releaseDigest) p.set("releaseDigest", q.releaseDigest);
  if (q.start) p.set("start", q.start);
  if (q.end) p.set("end", q.end);
  if (q.pageSize !== undefined) p.set("pageSize", String(q.pageSize));
  if (q.pageToken) p.set("pageToken", q.pageToken);
  return api<{ rows?: unknown[]; nextPageToken?: string; next_page_token?: string }>(
    `/v1/lens/reconciliation?${p.toString()}`,
    { signal },
  ).then((page) => ({
    rows: (page.rows ?? []).filter(Boolean).map(normReconciliationRow),
    nextPageToken: page.nextPageToken ?? page.next_page_token,
  }));
}

export interface DeployEvent {
  eventId: string;
  eventTime: string;
  type: string;
  wefteventversion: number;
  workspaceId: string;
  projectId?: string;
  releaseNamespace: string;
  releaseName: string;
  releaseDigest: string;
  cluster: string;
  data?: Record<string, unknown>;
}

export interface DeployEventsQuery {
  releaseNamespace?: string;
  releaseName?: string;
  start?: string;
  end?: string;
  projectId?: string;
  pageSize?: number;
  pageToken?: string;
}

export interface DeployEventsPage {
  events: DeployEvent[];
  nextPageToken?: string;
}

function normDeployEvent(raw: unknown): DeployEvent {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (...keys: string[]): string => {
    for (const key of keys) {
      if (typeof r[key] === "string") return r[key] as string;
    }
    return "";
  };
  const count = (...keys: string[]): number => {
    for (const key of keys) {
      const v = r[key];
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && v !== "" && Number.isFinite(Number(v))) return Number(v);
    }
    return 0;
  };
  const data =
    r.data && typeof r.data === "object" && !Array.isArray(r.data)
      ? (r.data as Record<string, unknown>)
      : undefined;
  const projectId = text("projectId", "project_id");
  return {
    eventId: text("eventId", "event_id"),
    eventTime: text("eventTime", "event_time"),
    type: text("type"),
    wefteventversion: count("wefteventversion", "wefteventVersion", "weftevent_version"),
    workspaceId: text("workspaceId", "workspace_id"),
    ...(projectId ? { projectId } : {}),
    releaseNamespace: text("releaseNamespace", "release_namespace"),
    releaseName: text("releaseName", "release_name"),
    releaseDigest: text("releaseDigest", "release_digest"),
    cluster: text("cluster"),
    ...(data ? { data } : {}),
  };
}

export function queryDeployEvents(
  workspace: string,
  q: DeployEventsQuery,
  signal?: AbortSignal,
): Promise<DeployEventsPage> {
  const p = new URLSearchParams({ workspace });
  if (q.releaseNamespace) p.set("releaseNamespace", q.releaseNamespace);
  if (q.releaseName) p.set("releaseName", q.releaseName);
  if (q.start) p.set("start", q.start);
  if (q.end) p.set("end", q.end);
  if (q.projectId) p.set("projectId", q.projectId);
  if (q.pageSize !== undefined) p.set("pageSize", String(q.pageSize));
  if (q.pageToken) p.set("pageToken", q.pageToken);
  return api<{ events?: unknown[]; nextPageToken?: string; next_page_token?: string }>(
    `/v1/lens/deploy-events?${p.toString()}`,
    { signal },
  ).then((page) => ({
    events: (page.events ?? []).filter(Boolean).map(normDeployEvent),
    nextPageToken: page.nextPageToken ?? page.next_page_token,
  }));
}

// RFC3339 helpers for range presets (1h/24h/7d back from now).
export function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}
