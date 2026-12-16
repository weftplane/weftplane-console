import { api } from "./client.js";
import type { Approval, ApprovalDecision, ApprovalList } from "./types.js";

export interface ApprovalQuery {
  workspace: string;
  status?: "pending" | "approved" | "denied";
  pageSize?: number;
  pageToken?: string;
}

// Core proxies Gate's ListApprovalsResponse verbatim (protojson), so rows are
// Gate approval records — not Release shapes. The inbox renders the release
// the approval snapshots, so normalize the Gate wire form here. Rows that are
// already release-shaped pass through unchanged.
interface GateApproval {
  id: string;
  changeDigest?: string;
  subjectKind?: string;
  subjectNs?: string;
  subjectName?: string;
  workspace?: string;
  status?: string;
  createdAt?: string;
  snapshottedObject?: {
    metadata?: {
      name?: string;
      namespace?: string;
      generation?: number;
      creationTimestamp?: string;
      annotations?: Record<string, string>;
    };
    spec?: {
      artifact?: { repository?: string; digest?: string; version?: string };
      runtime?: { adapter?: string; replicas?: number; serviceAccountName?: string };
    };
  };
}

interface GateApprovalList {
  approvals?: Array<GateApproval | Approval>;
  // protojson emits camelCase; accept the snake_case form too so older
  // fixtures keep working.
  nextPageToken?: string;
  next_page_token?: string;
}

const ANN_ARTIFACT_TYPE = "annotations.weftplane.io/artifact-type";
const ANN_ARTIFACT_NAME = "annotations.weftplane.io/artifact-name";
const ANN_DIGEST = "annotations.weftplane.io/digest";

// Project namespaces are wp-<workspace>-<project>-<hash>.
function projectFromNamespace(ns: string): string {
  const parts = ns.split("-");
  if (parts.length >= 4 && parts[0] === "wp") return parts.slice(2, -1).join("-");
  return "";
}

function normalizeApproval(a: GateApproval | Approval): Approval {
  if ("artifact" in a && a.artifact) return a as Approval;
  const g = a as GateApproval;
  const snap = g.snapshottedObject ?? {};
  const meta = snap.metadata ?? {};
  const ann = meta.annotations ?? {};
  const spec = snap.spec ?? {};
  const art = spec.artifact ?? {};
  const ns = g.subjectNs ?? meta.namespace ?? "";
  return {
    id: g.id,
    name: g.subjectName ?? meta.name ?? "",
    namespace: ns,
    workspace: g.workspace ?? "",
    project: projectFromNamespace(ns),
    artifact: {
      type: ann[ANN_ARTIFACT_TYPE] ?? "",
      name: ann[ANN_ARTIFACT_NAME] ?? g.subjectName ?? "",
      digest: ann[ANN_DIGEST] ?? art.digest ?? g.changeDigest ?? "",
      repository: art.repository ?? "",
      version: art.version,
    },
    runtime: {
      adapter: spec.runtime?.adapter,
      replicas: spec.runtime?.replicas,
      serviceAccountName: spec.runtime?.serviceAccountName,
    },
    revision: typeof meta.generation === "number" ? meta.generation : 0,
    createdAt: meta.creationTimestamp ?? g.createdAt ?? "",
  };
}

export function listApprovals(q: ApprovalQuery, signal?: AbortSignal): Promise<ApprovalList> {
  const params = new URLSearchParams();
  params.set("workspace", q.workspace);
  if (q.status) params.set("status", q.status);
  if (q.pageSize !== undefined) params.set("page_size", String(q.pageSize));
  if (q.pageToken) params.set("page_token", q.pageToken);
  return api<GateApprovalList>(`/v1/approvals?${params.toString()}`, { signal }).then((doc) => ({
    approvals: (doc.approvals ?? []).map(normalizeApproval),
    next_page_token: doc.nextPageToken ?? doc.next_page_token,
  }));
}

// The actor is minted server-side from the session's k8s identity mapping —
// the SPA names only the approval id and the decision. The note is posted
// verbatim: whitespace is the user's, never silently rewritten.
export function decideApproval(approvalId: string, decision: ApprovalDecision, note: string): Promise<unknown> {
  const body: { decision: ApprovalDecision; note?: string } = { decision };
  if (note !== "") body.note = note;
  return api<unknown>(`/v1/approvals/${encodeURIComponent(approvalId)}/decision`, { method: "POST", body });
}
