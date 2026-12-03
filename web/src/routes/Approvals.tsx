import { useEffect, useRef, useState, type FormEvent } from "react";
import { decideApproval, listApprovals } from "../api/approvals.js";
import { Problem } from "../api/client.js";
import type { Approval, ApprovalDecision } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useWorkspaces } from "../state/workspace.jsx";
import { ageOf } from "../lib/format.js";

const STATUSES = ["pending", "approved", "denied", "all"] as const;
type StatusFilter = (typeof STATUSES)[number];

export function ApprovalsPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [status, setStatus] = useState<StatusFilter>("pending");
  const [rows, setRows] = useState<Approval[]>([]);
  const [token, setToken] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  const [deciding, setDeciding] = useState<Approval | null>(null);
  const [decision, setDecision] = useState<ApprovalDecision | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [decideProblem, setDecideProblem] = useState<Problem | null>(null);
  const [outcome, setOutcome] = useState("");

  const startDecide = (a: Approval): void => {
    setDeciding(a);
    setDecision(null);
    setNote("");
    setDecideProblem(null);
    setOutcome("");
  };

  const columns: Array<Column<Approval>> = [
    { key: "name", header: "NAME", cell: (a) => <code>{a.name}</code> },
    { key: "namespace", header: "NAMESPACE", cell: (a) => <code>{a.namespace}</code> },
    { key: "project", header: "PROJECT", cell: (a) => a.project },
    {
      key: "artifact",
      header: "ARTIFACT",
      cell: (a) => (
        <span>
          {a.artifact.name} <DigestChip digest={a.artifact.digest} />
        </span>
      ),
    },
    { key: "revision", header: "REV", cell: (a) => a.revision },
    { key: "age", header: "AGE", cell: (a) => ageOf(a.createdAt) },
    {
      key: "review",
      header: "",
      cell: (a) => (
        <button type="button" aria-label={`Review ${a.name}`} onClick={() => startDecide(a)}>
          Review
        </button>
      ),
    },
  ];

  const query = status === "all" ? undefined : status;

  // A stale in-flight loadMore must not append the previous filter's page onto
  // the new filter's rows — abort it when the main effect re-runs.
  const loadAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!wsName) return;
    const controller = new AbortController();
    setLoading(true);
    listApprovals({ workspace: wsName, status: query, pageSize: 50 }, controller.signal)
      .then((doc) => {
        setRows(doc.approvals ?? []);
        setToken(doc.next_page_token || undefined);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "approvals", String(err)));
      })
      .finally(() => setLoading(false));
    return () => {
      controller.abort();
      loadAbort.current?.abort();
    };
  }, [wsName, query, refreshKey]);

  const loadMore = (): void => {
    if (!wsName || !token) return;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    setLoading(true);
    listApprovals({ workspace: wsName, status: query, pageSize: 50, pageToken: token }, controller.signal)
      .then((doc) => {
        if (controller.signal.aborted) return;
        setRows((prev) => [...prev, ...(doc.approvals ?? [])]);
        setToken(doc.next_page_token || undefined);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "approvals", String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  };

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!deciding || !decision || submitting) return;
    setSubmitting(true);
    setDecideProblem(null);
    decideApproval(deciding.id, decision, note)
      .then(() => {
        setOutcome(`Decision recorded for ${deciding.name}: ${decision === "approve" ? "approved" : "denied"}.`);
        setDeciding(null);
        setDecision(null);
        setNote("");
        setRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => {
        const p = err instanceof Problem ? err : new Problem(0, "decide", String(err));
        setDecideProblem(p);
        // A refusal (409 approval-refused: superseded, expired, already
        // decided) usually means the inbox is stale — refresh it.
        if (p.status === 409) setRefreshKey((k) => k + 1);
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <section aria-labelledby="approvals-title" className="page">
      <h1 id="approvals-title">Approvals</h1>
      {problem ? <ProblemBanner problem={problem} /> : null}
      <fieldset className="filter-row">
        <legend>Status</legend>
        {STATUSES.map((s) => (
          <label key={s}>
            <input
              type="radio"
              name="approval-status"
              value={s}
              checked={status === s}
              onChange={() => setStatus(s)}
            />{" "}
            {s}
          </label>
        ))}
      </fieldset>
      {loading ? <p aria-live="polite">Loading approvals…</p> : null}
      <DataTable
        caption={`Approvals in workspace ${wsName ?? ""}`}
        columns={columns}
        rows={rows}
        empty={status === "pending" ? "No pending approvals in this workspace." : "No approvals match this filter."}
      />
      {token ? (
        <p>
          <button type="button" onClick={loadMore} disabled={loading}>
            Show more
          </button>
        </p>
      ) : null}
      {deciding ? (
        <form className="panel decide-form" aria-labelledby="decide-title" onSubmit={submit}>
          <h2 id="decide-title">
            Record decision — {deciding.name} <code>{deciding.namespace}</code> rev {deciding.revision}
          </h2>
          <p className="muted">
            Approval <code>{deciding.id}</code> — the actor is recorded server-side from your session identity and the
            note is stored verbatim. Decisions are final; a superseded, expired, or already-decided approval refuses
            with <code>approval-refused</code>.
          </p>
          <fieldset>
            <legend>Decision</legend>
            <label>
              <input
                type="radio"
                name="decide-decision"
                value="approve"
                checked={decision === "approve"}
                onChange={() => setDecision("approve")}
              />{" "}
              Approve
            </label>
            <label>
              <input
                type="radio"
                name="decide-decision"
                value="deny"
                checked={decision === "deny"}
                onChange={() => setDecision("deny")}
              />{" "}
              Deny
            </label>
          </fieldset>
          <label htmlFor="decide-note">Note (recorded verbatim)</label>
          <textarea id="decide-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="filter-row">
            <button type="submit" disabled={decision === null || submitting}>
              Record decision
            </button>
            <button
              type="button"
              onClick={() => {
                setDeciding(null);
                setDecideProblem(null);
              }}
            >
              Cancel
            </button>
          </div>
          {decideProblem ? <ProblemBanner problem={decideProblem} /> : null}
        </form>
      ) : null}
      {outcome ? (
        <p aria-live="polite" className="muted">
          {outcome}
        </p>
      ) : null}
    </section>
  );
}
