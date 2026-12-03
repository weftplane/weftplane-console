import { api } from "./client.js";

export interface AuditEntry {
  id: string;
  time: string;
  actorType: string;
  actorDisplay?: string;
  workspace?: string;
  action: string;
  resourceType?: string;
  resourceId?: string;
  requestId: string;
  decisionId?: string | null;
  outcome?: "pending" | "success" | "failure";
}

export interface AuditList {
  items?: AuditEntry[];
  nextCursor?: string | null;
  totalEstimate?: number;
}

export interface AuditVerify {
  valid: boolean;
  headId?: string | null;
  headHash?: string | null;
  verifiedRows: number;
  lastAnchoredAt?: string | null;
}

export type AuditScope = "workspace" | "platform";

export interface AuditQuery {
  action?: string;
  since?: string;
  limit?: number;
  cursor?: string;
}

function auditUrl(path: string, q: AuditQuery): string {
  const params = new URLSearchParams();
  if (q.action) params.set("action", q.action);
  if (q.since) params.set("since", q.since);
  if (q.limit !== undefined) params.set("limit", String(q.limit));
  if (q.cursor) params.set("cursor", q.cursor);
  const qs = params.toString();
  return `${path}${qs ? `?${qs}` : ""}`;
}

// GET /v1/workspaces/{ws}/audit is workspace-admin gated (A); /v1/audit is
// platform-admin gated (PA) — enforcement is Core-side, the SPA renders the
// refusal truthfully.
export function queryAudit(scope: AuditScope, ws: string | undefined, q: AuditQuery, signal?: AbortSignal): Promise<AuditList> {
  if (scope === "platform") return api<AuditList>(auditUrl("/v1/audit", q), { signal });
  return api<AuditList>(auditUrl(`/v1/workspaces/${encodeURIComponent(ws ?? "")}/audit`, q), { signal });
}

export function verifyChain(signal?: AbortSignal): Promise<AuditVerify> {
  return api<AuditVerify>("/v1/audit/verify", { signal });
}
