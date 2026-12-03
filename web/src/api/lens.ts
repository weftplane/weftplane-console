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
  return api<TracePage>(`/v1/lens/traces?${p.toString()}`, { signal });
}

export function getTrace(workspace: string, traceId: string, signal?: AbortSignal): Promise<{ spans: LensSpan[] }> {
  return api<{ spans: LensSpan[] }>(
    `/v1/lens/traces/${encodeURIComponent(traceId)}?workspace=${encodeURIComponent(workspace)}`,
    { signal },
  );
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

// RFC3339 helpers for range presets (1h/24h/7d back from now).
export function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}
