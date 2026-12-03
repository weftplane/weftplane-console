import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { queryAudit, verifyChain, type AuditEntry, type AuditScope, type AuditVerify } from "../api/audit.js";
import { Problem } from "../api/client.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useWorkspaces } from "../state/workspace.jsx";

function OutcomeBadge({ outcome }: { outcome: AuditEntry["outcome"] }) {
  if (outcome === "failure") return <strong className="step-failed">failure</strong>;
  if (outcome === "pending") return <span className="muted">pending</span>;
  if (outcome === "success") return <strong>success</strong>;
  return <span className="muted">—</span>;
}

function actorName(e: AuditEntry): ReactNode {
  return e.actorDisplay ? <span>{e.actorDisplay}</span> : <code>{e.actorType}</code>;
}

function resourceCell(e: AuditEntry): ReactNode {
  if (!e.resourceType && !e.resourceId) return "—";
  return (
    <span>
      {e.resourceType ? <code>{e.resourceType}</code> : null}
      {e.resourceId ? (
        <>
          {" "}
          <code>{e.resourceId}</code>
        </>
      ) : null}
    </span>
  );
}

interface Applied {
  action: string;
  since: string;
}

function useAuditEntries(scope: AuditScope, wsName: string | undefined, applied: Applied, refreshKey: number) {
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);

  // A stale in-flight loadMore must not append the previous scope's page onto
  // the new scope's rows — abort it when the main effect re-runs.
  const loadAbort = useRef<AbortController | null>(null);

  // Date.parse guard: an unparseable since must not throw during render.
  const sinceTs = applied.since ? Date.parse(applied.since) : NaN;
  const sinceIso = Number.isNaN(sinceTs) ? "" : new Date(sinceTs).toISOString();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    queryAudit(scope, wsName, { action: applied.action || undefined, since: sinceIso || undefined, limit: 50 }, controller.signal)
      .then((doc) => {
        setRows(doc.items ?? []);
        setCursor(doc.nextCursor ?? null);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "audit", String(err)));
      })
      .finally(() => setLoading(false));
    return () => {
      controller.abort();
      loadAbort.current?.abort();
    };
  }, [scope, wsName, applied.action, sinceIso, refreshKey]);

  const loadMore = (): void => {
    if (!cursor) return;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    setLoading(true);
    queryAudit(scope, wsName, {
      action: applied.action || undefined,
      since: sinceIso || undefined,
      limit: 50,
      cursor,
    }, controller.signal)
      .then((doc) => {
        if (controller.signal.aborted) return;
        setRows((prev) => [...prev, ...(doc.items ?? [])]);
        setCursor(doc.nextCursor ?? null);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "audit", String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  };

  return { rows, cursor, problem, loading, loadMore };
}

function VerifyPanel() {
  const [verify, setVerify] = useState<AuditVerify | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);

  const run = (): void => {
    setBusy(true);
    setProblem(null);
    verifyChain()
      .then((v) => setVerify(v))
      .catch((err: unknown) => setProblem(err instanceof Problem ? err : new Problem(0, "verify", String(err))))
      .finally(() => setBusy(false));
  };

  return (
    <div className="panel">
      <h2>Chain verification</h2>
      <p className="muted">The audit log is hash-chained (D8); verification recomputes the chain head server-side.</p>
      <p>
        <button type="button" onClick={run} disabled={busy}>
          Verify chain
        </button>
      </p>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {verify ? (
        // role="status" on the dl would override its implicit role and orphan
        // the dt/dd — the live region wraps it instead.
        <div role="status" aria-live="polite">
          <dl className="kv">
            <dt>Result</dt>
            <dd>
              {verify.valid ? (
                <strong>valid — chain intact</strong>
              ) : (
                <strong className="step-failed">INVALID CHAIN</strong>
              )}
            </dd>
            <dt>verified rows</dt>
            <dd>{verify.verifiedRows}</dd>
            <dt>chain head</dt>
            <dd>{verify.headHash ? <code>{verify.headHash}</code> : "—"}</dd>
            <dt>head id</dt>
            <dd>{verify.headId ? <code>{verify.headId}</code> : "—"}</dd>
            <dt>last anchored</dt>
            <dd>{verify.lastAnchoredAt ? <code>{verify.lastAnchoredAt}</code> : "—"}</dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}

function AuditView({ mode }: { mode: "all" | "decisions" }) {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [scope, setScope] = useState<AuditScope>("workspace");
  const [action, setAction] = useState("");
  const [since, setSince] = useState("");
  const [applied, setApplied] = useState<Applied>({ action: "", since: "" });
  const [refreshKey, setRefreshKey] = useState(0);

  const { rows, cursor, problem, loading, loadMore } = useAuditEntries(scope, wsName, applied, refreshKey);

  const apply = (e: FormEvent): void => {
    e.preventDefault();
    setApplied({ action, since });
  };

  // Decision records are audit entries carrying a Gate decisionId
  // (pre-check or webhook) — filtered client-side, the REST surface has no
  // decisionId parameter.
  const visible = mode === "decisions" ? rows.filter((r) => r.decisionId) : rows;

  const columns: Array<Column<AuditEntry>> = [
    { key: "time", header: "TIME (UTC)", cell: (e) => <code>{e.time}</code> },
    { key: "actor", header: "ACTOR", cell: actorName },
    { key: "action", header: "ACTION", cell: (e) => <code>{e.action}</code> },
    { key: "resource", header: "RESOURCE", cell: resourceCell },
    { key: "outcome", header: "OUTCOME", cell: (e) => <OutcomeBadge outcome={e.outcome} /> },
    { key: "request", header: "REQUEST", cell: (e) => <code>{e.requestId}</code> },
  ];
  if (mode === "decisions") {
    columns.splice(5, 0, { key: "decision", header: "DECISION", cell: (e) => <code>{e.decisionId ?? "—"}</code> });
  } else {
    columns.push({ key: "decision", header: "DECISION", cell: (e) => (e.decisionId ? <code>{e.decisionId}</code> : "—") });
  }

  return (
    <section aria-labelledby="audit-title" className="page">
      <h1 id="audit-title">{mode === "decisions" ? "Decision records" : "Audit"}</h1>
      {mode === "decisions" ? (
        <p className="muted">
          Decision records are audit entries carrying a Gate decisionId (deploy pre-check or webhook) — live REST, no
          stubs. <Link to="/audit">Audit viewer</Link> includes the hash-chain verification.
        </p>
      ) : null}
      {problem ? <ProblemBanner problem={problem} /> : null}
      <fieldset className="filter-row">
        <legend>Scope</legend>
        <label>
          <input type="radio" name="audit-scope" value="workspace" checked={scope === "workspace"} onChange={() => setScope("workspace")} />{" "}
          Workspace ({wsName ?? "none"})
        </label>
        <label>
          <input type="radio" name="audit-scope" value="platform" checked={scope === "platform"} onChange={() => setScope("platform")} />{" "}
          Platform
        </label>
      </fieldset>
      <form className="filter-row" onSubmit={apply}>
        <label htmlFor="audit-action">Action</label>
        <input
          id="audit-action"
          type="text"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          placeholder="release.create"
        />
        <label htmlFor="audit-since">Since</label>
        <input id="audit-since" type="datetime-local" value={since} onChange={(e) => setSince(e.target.value)} />
        <button type="submit">Apply filters</button>
      </form>
      {loading ? <p aria-live="polite">Loading audit…</p> : null}
      <DataTable
        caption={mode === "decisions" ? "Gate decision records" : `Audit entries (${scope} scope)`}
        columns={columns}
        rows={visible}
        empty={mode === "decisions" ? "No decision records match." : "No audit entries match."}
      />
      {cursor ? (
        <p>
          <button type="button" onClick={loadMore} disabled={loading}>
            Show more
          </button>
        </p>
      ) : null}
      {mode === "all" ? <VerifyPanel /> : null}
    </section>
  );
}

export function AuditPage() {
  return <AuditView mode="all" />;
}

export function PolicyDecisionsPage() {
  return <AuditView mode="decisions" />;
}
