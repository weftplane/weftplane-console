import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Problem } from "../api/client.js";
import { listApprovals } from "../api/approvals.js";
import { consumePendingLink } from "../api/link.js";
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
  const { workspaces, selected, select, loading: wsLoading } = useWorkspaces();
  const navigate = useNavigate();
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const linkHandled = useRef(false);
  const p = whoami?.principal;
  const { rows, problem, loading } = useReleases();
  const { count, more, forbidden } = usePendingApprovals(selected?.name);
  const degraded = rows.filter((r) => r.conditions?.find((c): c is K8sCondition => c.type === "Ready")?.status !== "True");

  useEffect(() => {
    if (linkHandled.current || wsLoading) return;
    linkHandled.current = true;
    const pending = consumePendingLink();
    if (!pending) return;
    if (pending.expired) {
      setLinkNotice("Deep link expired before sign-in completed.");
      return;
    }
    const target = pending.target;
    if (!target) return;
    if (!workspaces.some((w) => w.name === target.workspace)) {
      setLinkNotice(`Deep link destination unavailable: workspace ${target.workspace} is not visible to your account.`);
      return;
    }
    select(target.workspace);
    navigate(target.view, { replace: true });
  }, [wsLoading, workspaces, select, navigate]);

  return (
    <section aria-labelledby="overview-title" className="page">
      <h1 id="overview-title">Overview</h1>
      {linkNotice ? (
        <div role="alert" className="banner banner-problem">
          <div>{linkNotice}</div>
        </div>
      ) : null}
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
            <li>
              <Link to="/publish">Publish an artifact</Link>
            </li>
            <li>
              <Link to="/deploy/new">Deploy an artifact</Link>
            </li>
            <li>
              <Link to="/admin/workspaces">Workspace administration</Link>
            </li>
            <li>
              <Link to="/admin/projects">Project administration</Link>
            </li>
            <li>
              <Link to="/admin/users">Users, groups, and roles</Link>
            </li>
            <li>
              <Link to="/admin/service-accounts">Service accounts and tokens</Link>
            </li>
            <li>
              <Link to="/settings/sessions">Auth sessions</Link>
            </li>
            <li>
              <Link to="/lens/reconciliation">Lens reconciliation</Link>
            </li>
            <li>
              <Link to="/lens/deploy-events">Lens deploy events</Link>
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
