import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Problem } from "../api/client.js";
import { listApprovals } from "../api/approvals.js";
import type { K8sCondition } from "../api/types.js";
import { ConditionBadge } from "../components/ConditionBadge.js";
import { useSession } from "../state/session.jsx";
import { useWorkspaces } from "../state/workspace.jsx";
import { useReleases } from "./Deployments.js";

function usePendingApprovals(wsName: string | undefined): { count: number | null; more: boolean; forbidden: boolean } {
  const [count, setCount] = useState<number | null>(null);
  const [more, setMore] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  useEffect(() => {
    if (!wsName) return;
    const controller = new AbortController();
    setCount(null);
    setForbidden(false);
    listApprovals({ workspace: wsName, status: "pending", pageSize: 100 }, controller.signal)
      .then((doc) => {
        setCount(doc.approvals?.length ?? 0);
        setMore(Boolean(doc.next_page_token));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        // The inbox is approval.decide-gated: non-approvers see a muted
        // note instead of an error.
        setForbidden(err instanceof Problem && err.status === 403);
        setCount(null);
      });
    return () => controller.abort();
  }, [wsName]);

  return { count, more, forbidden };
}

export function OverviewPage() {
  const { whoami } = useSession();
  const { selected } = useWorkspaces();
  const p = whoami?.principal;
  const { rows, problem, loading } = useReleases();
  const { count, more, forbidden } = usePendingApprovals(selected?.name);
  const degraded = rows.filter((r) => r.conditions?.find((c): c is K8sCondition => c.type === "Ready")?.status !== "True");
  return (
    <section aria-labelledby="overview-title" className="page">
      <h1 id="overview-title">Overview</h1>
      <div className="grid-2">
        <div className="panel">
          <h2>Identity</h2>
          <dl className="kv">
            <dt>Principal</dt>
            <dd>{p?.displayName || p?.email || p?.id}</dd>
            <dt>Type</dt>
            <dd>{p?.type}</dd>
            <dt>Bindings</dt>
            <dd>
              {whoami?.bindings.length ? (
                <ul>
                  {whoami.bindings.map((b) => (
                    <li key={b.id}>
                      {b.role.name ?? b.role.customRoleId} @ {b.scope}
                      {b.workspace ? ` (${b.workspace})` : ""}
                    </li>
                  ))}
                </ul>
              ) : (
                "none"
              )}
            </dd>
          </dl>
          <p className="muted">
            Bindings are display data — enforcement is Core-side. Group
            membership takes effect at next login.
          </p>
        </div>
        <div className="panel">
          <h2>Workspace</h2>
          <p>
            Active: <strong>{selected?.name ?? "none"}</strong>
          </p>
          <ul>
            <li>
              <Link to="/catalog">Browse the artifact catalog</Link>
            </li>
            <li>
              <Link to={`/deployments`}>View deployments</Link>
            </li>
            <li>
              <Link to="/approvals">Approvals inbox</Link>
            </li>
          </ul>
        </div>
        <div className="panel">
          <h2>Pending approvals</h2>
          {count === null ? (
            <p className="muted">{forbidden ? "Approver role required to view the inbox." : "Unavailable."}</p>
          ) : count === 0 ? (
            <p className="muted">No pending approvals in {selected?.name ?? "this workspace"}.</p>
          ) : (
            <p>
              <Link to="/approvals">
                {count} pending approval{count === 1 ? "" : "s"}
                {more ? "+ (more)" : ""} — open the inbox
              </Link>
            </p>
          )}
        </div>
        <div className="panel">
          <h2>Attention</h2>
          {problem ? (
            <p className="muted">Releases unavailable: {problem.title}</p>
          ) : loading ? (
            <p aria-live="polite">Loading releases…</p>
          ) : degraded.length === 0 ? (
            <p className="muted">All releases Ready{selected?.name ? ` in ${selected.name}` : ""}.</p>
          ) : (
            <ul>
              {degraded.map((r) => (
                <li key={r.id}>
                  <Link to={`/deployments/${r.namespace}/${r.name}`}>
                    {r.namespace}/{r.name}
                  </Link>{" "}
                  <ConditionBadge condition={r.conditions?.find((c) => c.type === "Ready")} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
