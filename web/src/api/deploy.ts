import { api } from "./client.js";
import type { ParkedDeploy } from "./rollback.js";
import type { ArtifactType, Release, SearchResponse } from "./types.js";

const enc = encodeURIComponent;

export interface ResolveQuery {
  type: ArtifactType | string;
  name: string;
  version?: string;
  digest?: string;
  channel?: string;
}

export interface ResolveResponse {
  artifactId: string;
  versionId: string;
  version: string;
  digest: string;
  repo: string;
  manifestMediaType?: string;
  policyState: "clear" | "pending";
  resolvedTag?: string;
}

export function resolveArtifact(ws: string, q: ResolveQuery, signal?: AbortSignal): Promise<ResolveResponse> {
  const p = new URLSearchParams({ workspace: ws, type: q.type, name: q.name });
  if (q.version) p.set("version", q.version);
  if (q.digest) p.set("digest", q.digest);
  if (q.channel) p.set("channel", q.channel);
  return api<ResolveResponse>(`/v1/resolve?${p.toString()}`, { signal });
}

export interface ValueSource {
  value?: string;
  secretKeyRef?: { name: string; key: string };
}

export interface DeployRequest {
  project: string;
  name: string;
  artifact: {
    type: string;
    name: string;
    digest?: string;
    version?: string;
    channel?: string;
    repository?: string;
  };
  target?: { cluster?: string; replicas?: number };
  runtime?: {
    adapter?: string;
    serviceAccountName?: string;
    imagePullSecrets?: Array<{ name: string }>;
    resources?: Record<string, unknown>;
  };
  values?: Record<string, ValueSource>;
  mcp?: Record<string, unknown>;
}

export function postRelease(ws: string, body: DeployRequest): Promise<Release | ParkedDeploy> {
  return api<Release | ParkedDeploy>(`/v1/workspaces/${enc(ws)}/releases`, { method: "POST", body });
}

export function searchDeployableArtifacts(ws: string, signal?: AbortSignal): Promise<SearchResponse> {
  const p = new URLSearchParams({ workspace: ws, limit: "100" });
  return api<SearchResponse>(`/v1/artifacts?${p.toString()}`, { signal });
}
