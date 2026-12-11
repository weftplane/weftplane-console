// Served shapes, cross-checked against the generated schema
// (web/src/api/schema.d.ts, vendored from core main) by schema-check.ts.
// The UI narrows vocab (curation/cosignStatus) beyond the spec's plain
// strings.

export interface Principal {
  type: string;
  id: string;
  displayName?: string;
  email?: string;
}

export interface RoleRef {
  name?: string;
  customRoleId?: string;
}

export interface RoleBinding {
  id: string;
  scope: "platform" | "workspace" | "project" | "resource";
  workspace?: string;
  project?: string;
  role: RoleRef;
  subject: { type: string; id: string };
  createdAt: string;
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

// Core returns this only on bootstrap session creation (newer Core). The BFF
// passes it through unchanged; the UI renders known keys and ignores extras.
export interface BootstrapProvisioned {
  workspace?: unknown;
  project?: unknown;
  binding?: unknown;
  report?: ProvisionedReportEntry[];
  [key: string]: unknown;
}

export interface Whoami {
  principal: Principal;
  bindings: RoleBinding[];
  quotas?: Record<string, number>;
  featureFlags?: Record<string, unknown>;
}

export interface Workspace {
  id: string;
  name: string;
  displayName?: string;
  status: "active" | "suspended" | "deleting";
  createdAt: string;
}

export type ArtifactType = "agent" | "mcp" | "skill" | "prompt";
export type Curation = "community" | "reviewed" | "verified" | "featured";
export type CosignStatus = "verified" | "unsigned" | "untrusted" | "error";

export interface Facets {
  types?: Record<string, number>;
  curations?: Record<string, number>;
  labels?: Record<string, number>;
  sigVerified?: number;
}

export interface ArtifactVersion {
  version: string;
  digest: string;
  manifestMediaType?: string;
  policyState?: "clear" | "pending";
  createdAt?: string;
  channels?: string[];
  sizeBytes?: number;
}

export interface SearchResultRow {
  id: string;
  type: ArtifactType;
  name: string;
  workspaceId: string;
  description?: string;
  deprecated?: boolean;
  latest?: ArtifactVersion;
  curation?: Curation;
  cosignStatus?: CosignStatus;
  score?: number;
}

export interface SearchResponse {
  results: SearchResultRow[];
  facets: Facets;
  nextCursor?: string | null;
}

export interface Referral {
  kind: string;
  name: string;
  version?: string;
  digest?: string;
  resolvedDigest?: string;
  [key: string]: unknown;
}

export interface Verification {
  cosign: { status: CosignStatus; details?: unknown };
  sbom?: { digest?: string; mediaType?: string };
  provenance?: unknown;
  verifiedAt: string;
}

export interface ArtifactDetail {
  id: string;
  type: ArtifactType;
  name: string;
  workspaceId: string;
  description?: string;
  deprecated?: boolean;
  createdAt?: string;
  updatedAt?: string;
  latestVersion?: ArtifactVersion;
  versions?: ArtifactVersion[];
  descriptor?: unknown;
  readme?: string;
  referrals?: Referral[];
  verification?: Verification | null;
  curation?: { status: Curation; reviewer?: string; notes?: string; updatedAt?: string };
  shareGrants?: unknown[];
}

export interface K8sCondition {
  type: string;
  status: "True" | "False" | "Unknown";
  observedGeneration?: number;
  lastTransitionTime?: string;
  reason?: string;
  message?: string;
}

// Superseded artifact pins, oldest first in the annotation.
export interface ReleaseHistory {
  digest: string;
  repository: string;
  type?: string;
  name?: string;
  version?: string;
  revision: number;
  recordedAt: string;
}

export interface Release {
  id: string;
  name: string;
  namespace: string;
  workspace: string;
  project: string;
  artifact: {
    type: string;
    name: string;
    digest: string;
    repository: string;
    version?: string;
    verification?: { cosignStatus?: string; policyState?: string; decisionId?: string };
  };
  runtime: { adapter?: string; replicas?: number; serviceAccountName?: string };
  revision: number;
  resourceVersion?: string;
  conditions?: K8sCondition[];
  history?: ReleaseHistory[];
  createdAt: string;
}

export interface ReleaseList {
  items: Release[];
  nextCursor?: string | null;
  totalEstimate?: number;
}

// An approval snapshots the release manifest it would create, so the
// wire form is the Release shape (decision history lives on the release).
export type Approval = Release;

export type ApprovalDecision = "approve" | "deny";

export interface ApprovalList {
  approvals?: Approval[];
  next_page_token?: string;
}

export interface ReleaseDescribe {
  release: Release;
  definition?: unknown;
  events?: Array<Record<string, unknown>>;
}

export interface ProblemBody {
  type: string;
  title: string;
  detail?: string;
  requestId?: string;
  ruleIds?: string[];
  status?: number;
  [key: string]: unknown;
}
