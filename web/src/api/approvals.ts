import { api } from "./client.js";
import type { ApprovalDecision, ApprovalList } from "./types.js";

export interface ApprovalQuery {
  workspace: string;
  status?: "pending" | "approved" | "denied";
  pageSize?: number;
  pageToken?: string;
}

export function listApprovals(q: ApprovalQuery, signal?: AbortSignal): Promise<ApprovalList> {
  const params = new URLSearchParams();
  params.set("workspace", q.workspace);
  if (q.status) params.set("status", q.status);
  if (q.pageSize !== undefined) params.set("page_size", String(q.pageSize));
  if (q.pageToken) params.set("page_token", q.pageToken);
  return api<ApprovalList>(`/v1/approvals?${params.toString()}`, { signal });
}

// The actor is minted server-side from the session's k8s identity mapping —
// the SPA names only the approval id and the decision. The note is posted
// verbatim: whitespace is the user's, never silently rewritten.
export function decideApproval(approvalId: string, decision: ApprovalDecision, note: string): Promise<unknown> {
  const body: { decision: ApprovalDecision; note?: string } = { decision };
  if (note !== "") body.note = note;
  return api<unknown>(`/v1/approvals/${encodeURIComponent(approvalId)}/decision`, { method: "POST", body });
}
