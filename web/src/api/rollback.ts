import { api } from "./client.js";
import type { Release } from "./types.js";

// 202 awaiting_approval deploy body: the CR is written and a
// require-approval decision is outstanding.
export interface ParkedDeploy {
  state: "awaiting_approval";
  decisionId: string;
  ruleIds: string[];
}

export interface TimelineEntry {
  digest: string;
  repository: string;
  type?: string;
  name: string;
  version?: string;
  revision: number;
  recordedAt: string;
  releaseName: string;
  isCurrent: boolean;
  replicas?: number;
}

const MAX_PAGES = 10;

// Timeline source: the workspace release list (cursor-paginated,
// bounded) — Core has no namespace filter, narrowing is client-side.
export async function fetchAllReleases(ws: string, signal?: AbortSignal): Promise<Release[]> {
  const items: Release[] = [];
  let cursor = "";
  for (let page = 0; page < MAX_PAGES; page++) {
    const doc = await api<{ items?: Release[]; nextCursor?: string | null }>(
      `/v1/workspaces/${encodeURIComponent(ws)}/releases?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      { signal },
    );
    items.push(...(doc.items ?? []));
    if (!doc.nextCursor) return items;
    cursor = doc.nextCursor;
  }
  return items;
}

// wftctl lineage semantics: same-namespace releases
// sharing the artifact repository, plus each release's superseded history
// pins. Deduped by digest; the current CR pin always sorts first.
export function buildTimeline(cur: Release, all: Release[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  for (const r of all) {
    if (r.namespace !== cur.namespace || r.artifact.repository !== cur.artifact.repository) continue;
    entries.push({
      digest: r.artifact.digest,
      repository: r.artifact.repository,
      type: r.artifact.type,
      name: r.artifact.name,
      version: r.artifact.version,
      revision: r.revision,
      recordedAt: r.createdAt,
      releaseName: r.name,
      isCurrent: r.id === cur.id && r.artifact.digest === cur.artifact.digest,
      replicas: r.runtime?.replicas,
    });
    for (const h of r.history ?? []) {
      if (!h.repository || h.repository !== cur.artifact.repository) continue;
      entries.push({
        digest: h.digest,
        repository: h.repository,
        type: h.type,
        name: h.name ?? cur.artifact.name,
        version: h.version,
        revision: h.revision,
        recordedAt: h.recordedAt,
        releaseName: r.name,
        isCurrent: false,
      });
    }
  }
  const byDigest = new Map<string, TimelineEntry>();
  for (const e of entries) {
    const prev = byDigest.get(e.digest);
    if (!prev || (e.isCurrent && !prev.isCurrent) || (!prev.isCurrent && !e.isCurrent && e.recordedAt > prev.recordedAt)) {
      byDigest.set(e.digest, e);
    }
  }
  return [...byDigest.values()].sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return b.recordedAt.localeCompare(a.recordedAt);
  });
}

// Exactly wftctl's rollbackRequest: project+name+digest pin
// with optional target.replicas — no repository, no runtime override; core
// resolves the digest through Registry and derives the namespace from the
// project.
export function rollbackRequestBody(cur: Release, target: TimelineEntry): Record<string, unknown> {
  const body: {
    project: string;
    name: string;
    artifact: { type: string; name: string; digest: string };
    target?: { replicas: number };
  } = {
    project: cur.project || cur.namespace,
    name: cur.name,
    artifact: { type: target.type ?? cur.artifact.type, name: target.name || cur.artifact.name, digest: target.digest },
  };
  if (target.replicas !== undefined) body.target = { replicas: target.replicas };
  return body;
}

export function postRollback(ws: string, body: Record<string, unknown>): Promise<Release | ParkedDeploy> {
  return api<Release | ParkedDeploy>(`/v1/workspaces/${encodeURIComponent(ws)}/releases`, { method: "POST", body });
}

export function isParked(resp: Release | ParkedDeploy): resp is ParkedDeploy {
  return (resp as ParkedDeploy).state === "awaiting_approval";
}
