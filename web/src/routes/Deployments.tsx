import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { api, Problem } from "../api/client.js";
import type { K8sCondition, Release, ReleaseList } from "../api/types.js";
import {
  buildTimeline,
  fetchAllReleases,
  isParked,
  postRollback,
  rollbackRequestBody,
  type ParkedDeploy,
  type TimelineEntry,
} from "../api/rollback.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { ConditionBadge } from "../components/ConditionBadge.js";
import { useWorkspaces } from "../state/workspace.jsx";
import { ageOf } from "../lib/format.js";

function readyCondition(r: Release): K8sCondition | undefined {
  return r.conditions?.find((c) => c.type === "Ready");
}

export function useReleases() {
  const { selected } = useWorkspaces();
  const [rows, setRows] = useState<Release[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const wsName = selected?.name;

  useEffect(() => {
    if (!wsName) return;
    const controller = new AbortController();
    setLoading(true);
    api<ReleaseList>(`/v1/workspaces/${encodeURIComponent(wsName)}/releases?limit=100`, {
      signal: controller.signal,
    })
      .then((doc) => {
        setRows(doc.items ?? []);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "releases", String(err)));
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [wsName]);

  return { rows, problem, loading, wsName };
}

const columns: Array<Column<Release>> = [
  {
    key: "name",
    header: "NAME",
    cell: (r) => <Link to={`/deployments/${r.namespace}/${r.name}`}>{r.name}</Link>,
  },
  { key: "namespace", header: "NAMESPACE", cell: (r) => <code>{r.namespace}</code> },
  {
    key: "artifact",
    header: "ARTIFACT",
    cell: (r) => (
      <span>
        {r.artifact.name} <DigestChip digest={r.artifact.digest} />
      </span>
    ),
  },
  { key: "version", header: "VERSION", cell: (r) => (r.artifact.version ? <code>{r.artifact.version}</code> : "—") },
  { key: "adapter", header: "ADAPTER", cell: (r) => r.runtime?.adapter ?? "—" },
  { key: "ready", header: "READY", cell: (r) => <ConditionBadge condition={readyCondition(r)} /> },
  { key: "age", header: "AGE", cell: (r) => ageOf(r.createdAt) },
];

export function DeploymentsPage() {
  const { rows, problem, loading, wsName } = useReleases();
  return (
    <section aria-labelledby="deployments-title" className="page">
      <h1 id="deployments-title">Deployments</h1>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {loading ? <p aria-live="polite">Loading releases…</p> : null}
      <DataTable
        caption={`Releases in workspace ${wsName ?? ""}`}
        columns={columns}
        rows={rows}
        empty="No releases in this workspace."
      />
    </section>
  );
}

export function ReleaseDetailPage() {
  const { ns, name } = useParams<{ ns: string; name: string }>();
  const { selected } = useWorkspaces();
  const [describe, setDescribe] = useState<{ release: Release; events?: Array<Record<string, unknown>> } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);
  const wsName = selected?.name;

  useEffect(() => {
    if (!wsName || !ns || !name) return;
    const controller = new AbortController();
    setLoading(true);
    api<{ release: Release; events?: Array<Record<string, unknown>> }>(
      `/v1/workspaces/${encodeURIComponent(wsName)}/releases/${encodeURIComponent(ns)}/${encodeURIComponent(name)}/describe`,
      { signal: controller.signal },
    )
      .then((doc) => {
        setDescribe(doc);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "describe", String(err)));
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [wsName, ns, name, refreshKey]);

  const cur = describe?.release;
  const [timeline, setTimeline] = useState<TimelineEntry[] | null>(null);
  const [timelineProblem, setTimelineProblem] = useState<Problem | null>(null);

  useEffect(() => {
    if (!wsName || !cur || cur.artifact.type === "mcp") return;
    const controller = new AbortController();
    fetchAllReleases(wsName, controller.signal)
      .then((all) => {
        setTimeline(buildTimeline(cur, all));
        setTimelineProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setTimelineProblem(err instanceof Problem ? err : new Problem(0, "timeline", String(err)));
      });
    return () => controller.abort();
  }, [wsName, cur]);

  const [rollbackTarget, setRollbackTarget] = useState<TimelineEntry | null>(null);
  const [rolling, setRolling] = useState(false);
  const [rollbackProblem, setRollbackProblem] = useState<Problem | null>(null);
  const [parked, setParked] = useState<ParkedDeploy | null>(null);
  const [outcome, setOutcome] = useState<ReactNode>("");

  const startRollback = (e: TimelineEntry): void => {
    setRollbackTarget(e);
    setRollbackProblem(null);
    setOutcome("");
  };

  const submitRollback = (): void => {
    if (!wsName || !cur || !rollbackTarget || rolling) return;
    setRolling(true);
    setRollbackProblem(null);
    postRollback(wsName, rollbackRequestBody(cur, rollbackTarget))
      .then((resp) => {
        if (isParked(resp)) {
          setParked(resp);
        } else {
          setParked(null);
          setOutcome(
            <>
              Revision {resp.revision} created, restoring <DigestChip digest={rollbackTarget.digest} /> — the prior pin
              moves to history.
            </>,
          );
        }
        setRollbackTarget(null);
        setRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => {
        setRollbackProblem(err instanceof Problem ? err : new Problem(0, "rollback", String(err)));
      })
      .finally(() => setRolling(false));
  };

  const timelineColumns: Array<Column<TimelineEntry>> = [
    { key: "digest", header: "DIGEST", cell: (e) => <DigestChip digest={e.digest} /> },
    { key: "version", header: "VERSION", cell: (e) => (e.version ? <code>{e.version}</code> : "—") },
    { key: "revision", header: "REV", cell: (e) => e.revision },
    { key: "recorded", header: "RECORDED", cell: (e) => ageOf(e.recordedAt) },
    { key: "source", header: "SOURCE", cell: (e) => <code>{e.releaseName}</code> },
    {
      key: "status",
      header: "STATUS",
      cell: (e) => (e.isCurrent ? <strong>current pin</strong> : <span className="muted">superseded</span>),
    },
    {
      key: "action",
      header: "",
      cell: (e) =>
        e.isCurrent ? null : (
          <button
            type="button"
            aria-label={`Roll back ${e.releaseName} to ${e.digest.slice(0, 19)}`}
            onClick={() => startRollback(e)}
          >
            Roll back here
          </button>
        ),
    },
  ];

  if (loading) {
    return (
      <section className="page">
        <p aria-live="polite">Loading release…</p>
      </section>
    );
  }
  if (problem) {
    return (
      <section className="page">
        <h1>{name}</h1>
        <ProblemBanner problem={problem} />
      </section>
    );
  }
  if (!describe) return null;
  const r = describe.release;
  const decisionId = r.artifact?.verification?.decisionId;

  return (
    <section aria-labelledby="release-title" className="page">
      <p className="crumbs">
        <a href="/deployments">Deployments</a> / {r.namespace} / {r.name}
      </p>
      <h1 id="release-title">
        {r.namespace}/{r.name}
      </h1>
      <div className="condition-row">
        {(r.conditions ?? ["Ready", "Verified", "PolicyCompliant", "Placed", "SyncFailed"].map((t) => ({ type: t, status: "Unknown" as const }))).map(
          (c, i) => (
            <ConditionBadge key={i} condition={c} />
          ),
        )}
      </div>
      <div className="grid-2">
        <div className="panel">
          <h2>Artifact</h2>
          <dl className="kv">
            <dt>reference</dt>
            <dd>
              {r.artifact.type}/{r.artifact.name}
            </dd>
            <dt>digest</dt>
            <dd>
              <DigestChip digest={r.artifact.digest} />
            </dd>
            <dt>repository</dt>
            <dd>
              <code>{r.artifact.repository}</code>
            </dd>
            <dt>cosign</dt>
            <dd>{r.artifact.verification?.cosignStatus ?? "—"}</dd>
            {decisionId ? (
              <>
                <dt>decision</dt>
                <dd>
                  <code>{decisionId}</code>
                </dd>
              </>
            ) : null}
          </dl>
        </div>
        <div className="panel">
          <h2>Runtime</h2>
          <dl className="kv">
            <dt>adapter</dt>
            <dd>{r.runtime?.adapter ?? "—"}</dd>
            <dt>replicas</dt>
            <dd>{r.runtime?.replicas ?? "—"}</dd>
            <dt>revision</dt>
            <dd>{r.revision}</dd>
            <dt>project</dt>
            <dd>{r.project}</dd>
          </dl>
        </div>
      </div>
      <h2>Events</h2>
      {describe.events && describe.events.length > 0 ? (
        <DataTable
          caption="Release events"
          columns={[
            { key: "type", header: "TYPE", cell: (e: Record<string, unknown>) => <code>{String(e.type ?? e.reason ?? "—")}</code> },
            { key: "reason", header: "REASON", cell: (e: Record<string, unknown>) => String(e.reason ?? "—") },
            { key: "message", header: "MESSAGE", cell: (e: Record<string, unknown>) => String(e.message ?? "") },
            { key: "when", header: "WHEN", cell: (e: Record<string, unknown>) => String(e.lastTimestamp ?? e.eventTime ?? "—") },
          ]}
          rows={describe.events}
        />
      ) : (
        <p className="muted">No events returned by describe.</p>
      )}
      {r.artifact.type === "mcp" ? (
        <p className="muted">Rollback for mcp releases is CLI-only.</p>
      ) : (
        <>
          <h2>Timeline</h2>
          <p className="muted">
            Rolling back posts a new revision (N+1) of this release restoring the old digest — never an in-place
            mutation. Requires the deployer role; a require-approval policy parks the rollback as a pending approval.
          </p>
          {timelineProblem ? <ProblemBanner problem={timelineProblem} /> : null}
          <DataTable
            caption={`Artifact timeline for ${r.namespace}/${r.name}`}
            columns={timelineColumns}
            rows={timeline ?? []}
            empty="No pins in this artifact lineage yet."
          />
          {rollbackTarget ? (
            <form
              className="panel"
              aria-labelledby="rollback-title"
              onSubmit={(e) => {
                e.preventDefault();
                submitRollback();
              }}
            >
              <h2 id="rollback-title">
                Roll back {r.namespace}/{r.name}
              </h2>
              <p className="muted">
                Creates a NEW revision (N+1) restoring <DigestChip digest={rollbackTarget.digest} /> (rev{" "}
                {rollbackTarget.revision}, pinned via {rollbackTarget.releaseName}). The current pin moves to history;
                nothing is mutated in place.
              </p>
              <div className="filter-row">
                <button type="submit" disabled={rolling}>
                  Create revision N+1
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRollbackTarget(null);
                    setRollbackProblem(null);
                  }}
                >
                  Cancel
                </button>
              </div>
              {rollbackProblem ? <ProblemBanner problem={rollbackProblem} /> : null}
            </form>
          ) : null}
          {parked ? (
            <div className="panel" role="status">
              <h2>Parked pending approval</h2>
              <p>
                The rollback was written and is parked on a require-approval decision. Decision{" "}
                <code>{parked.decisionId}</code>
                {parked.ruleIds.length > 0 ? (
                  <>
                    {" "}
                    — rules: <code>{parked.ruleIds.join(", ")}</code>
                  </>
                ) : null}
                . <Link to="/approvals">Open the approvals inbox</Link>
              </p>
            </div>
          ) : null}
          {outcome ? (
            <p aria-live="polite" className="muted">
              {outcome}
            </p>
          ) : null}
        </>
      )}
      <p className="muted">Scale and the log viewer are not available yet.</p>
    </section>
  );
}
