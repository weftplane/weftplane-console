import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Problem, accessTokenClaims } from "../api/client.js";
import { listSessions, revokeSession } from "../api/iam.js";
import type { AuthSession } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { ageOf } from "../lib/format.js";
import { useSession } from "../state/session.jsx";

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

export function SessionsPage() {
  const { logout } = useSession();
  const navigate = useNavigate();
  const [rows, setRows] = useState<AuthSession[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null);
  const claims = useMemo(() => accessTokenClaims(), [rows, refreshKey]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    listSessions(controller.signal)
      .then((items) => {
        setRows(items);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setProblem(problemOf(err, "sessions"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [refreshKey]);

  const revoke = (session: AuthSession): void => {
    if (busy) return;
    setBusy(true);
    revokeSession(session.id)
      .then(async () => {
        setPendingRevoke(null);
        setProblem(null);
        if (session.id === claims.sid) {
          await logout().catch(() => undefined);
          navigate("/login", { replace: true });
          return;
        }
        setRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "revoke-session")))
      .finally(() => setBusy(false));
  };

  const columns: Array<Column<AuthSession>> = [
    { key: "id", header: "ID", cell: (s) => <code>{s.id}</code> },
    {
      key: "client",
      header: "CLIENT",
      cell: (s) => (
        <span>
          {s.client}
          {s.id === claims.sid ? <span className="tag">current</span> : null}
        </span>
      ),
    },
    { key: "device", header: "DEVICE", cell: (s) => s.deviceLabel || "—" },
    { key: "created", header: "CREATED", cell: (s) => ageOf(s.createdAt) },
    { key: "refreshed", header: "LAST REFRESHED", cell: (s) => (s.lastRefreshedAt ? ageOf(s.lastRefreshedAt) : "—") },
    { key: "expires", header: "EXPIRES", cell: (s) => s.expiresAt },
    {
      key: "actions",
      header: "",
      cell: (s) =>
        pendingRevoke === s.id ? (
          <span className="inline-actions">
            <button type="button" onClick={() => revoke(s)} disabled={busy}>
              Confirm revoke
            </button>
            <button type="button" onClick={() => setPendingRevoke(null)}>
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setPendingRevoke(s.id)}
            aria-label={`Revoke session ${s.id}`}
          >
            Revoke
          </button>
        ),
    },
  ];

  return (
    <section aria-labelledby="sessions-title" className="page">
      <h1 id="sessions-title">Sessions</h1>
      <p className="muted">
        Active CLI and Console sessions for your identity. Revoking the current session signs this browser out.
        Authorization is enforced by Core; a 403 response is shown verbatim.
      </p>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {loading ? <p aria-live="polite">Loading sessions…</p> : null}
      <DataTable caption="Active sessions" columns={columns} rows={rows} empty="No active sessions." />
    </section>
  );
}
