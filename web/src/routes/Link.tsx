import { useEffect, useRef, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate } from "react-router-dom";
import { Problem } from "../api/client.js";
import { exchangeLink, normalizeLinkView, savePendingLink, type LinkExchangeResponse } from "../api/link.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useSession } from "../state/session.jsx";
import { useWorkspaces } from "../state/workspace.jsx";

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

export function LinkPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { status } = useSession();
  const { selected, workspaces, select, loading: wsLoading } = useWorkspaces();
  const [token, setToken] = useState<string | null>(() => new URLSearchParams(location.search).get("slt"));
  const [result, setResult] = useState<LinkExchangeResponse | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [exchanging, setExchanging] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const strippedRef = useRef(false);
  const startedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (strippedRef.current) return;
    strippedRef.current = true;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has("slt")) {
        url.searchParams.delete("slt");
        window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      // Keep the token in memory even when history manipulation is unavailable.
    }
  }, []);

  useEffect(() => {
    if (!token || startedRef.current) return;
    startedRef.current = true;
    setExchanging(true);
    exchangeLink(token)
      .then((doc) => {
        if (!mountedRef.current) return;
        setToken(null);
        if (doc.exp * 1000 <= Date.now()) {
          setProblem(new Problem(410, "link-expired", "Link expired", "The deep link token has expired"));
          return;
        }
        setResult(doc);
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        setToken(null);
        setProblem(problemOf(err, "link-exchange"));
      })
      .finally(() => {
        if (mountedRef.current) setExchanging(false);
      });
  }, [token]);

  useEffect(() => {
    if (!result || cancelled) return;
    if (status === "boot") return;
    const norm = normalizeLinkView(result.view);
    const pending = {
      workspace: result.workspace,
      view: norm.view,
      exp: result.exp,
      fallback: result.fallback || norm.fallback,
    };
    if (status === "anon") {
      const expired = result.exp * 1000 <= Date.now();
      if (!expired) savePendingLink(pending);
      navigate("/login", {
        replace: true,
        state: expired ? { linkExpired: true, linkPending: false } : { linkPending: true, linkExpired: false },
      });
      return;
    }
    if (wsLoading) return;
    if (selected?.name === result.workspace) {
      navigate(norm.view, { replace: true });
    }
  }, [result, status, wsLoading, selected?.name, cancelled, navigate]);

  const pendingWorkspaceVisible = result ? workspaces.some((w) => w.name === result.workspace) : false;
  const authedDifferent = Boolean(
    result && status === "authed" && !wsLoading && selected?.name !== result.workspace,
  );

  if (!token && !result && !problem && !exchanging) {
    return (
      <main id="main" className="login-main">
        <h1>Weftplane deep link</h1>
        <p>No link token was provided. Open the link from your tool or notification again.</p>
        <p>
          <RouterLink to="/">Go to the Console</RouterLink>
        </p>
      </main>
    );
  }

  return (
    <main id="main" className="login-main">
      <h1>Weftplane deep link</h1>
      {exchanging ? <p aria-live="polite">Exchanging link token…</p> : null}
      {problem ? (
        <>
          <ProblemBanner problem={problem} />
          <p>
            <RouterLink to="/">Go to the Console</RouterLink>
          </p>
        </>
      ) : null}
      {result && status === "boot" ? <p aria-live="polite">Checking session…</p> : null}
      {result && status === "anon" ? <p aria-live="polite">Redirecting to sign in…</p> : null}
      {result && status === "authed" && wsLoading ? <p aria-live="polite">Loading workspaces…</p> : null}
      {authedDifferent && result ? (
        <section className="panel" aria-labelledby="link-switch-title">
          <h2 id="link-switch-title">Switch workspace?</h2>
          {!pendingWorkspaceVisible ? (
            <p>
              This link targets workspace <strong>{result.workspace}</strong>, which is not visible to your account.
            </p>
          ) : (
            <p>
              This link targets workspace <strong>{result.workspace}</strong>, but you are currently in{" "}
              <strong>{selected?.name ?? "no workspace"}</strong>. Switch workspace to continue to{" "}
              <code>{result.view}</code>.
            </p>
          )}
          {normalizeLinkView(result.view).fallback ? (
            <p className="muted">The requested Lens view was not recognized; continuing will open Lens traces.</p>
          ) : null}
          <div className="inline-actions">
            <button
              type="button"
              disabled={!pendingWorkspaceVisible}
              onClick={() => {
                if (!pendingWorkspaceVisible) return;
                select(result.workspace);
                navigate(normalizeLinkView(result.view).view, { replace: true });
              }}
            >
              Switch workspace and continue
            </button>
            <button type="button" onClick={() => setCancelled(true)}>
              Cancel
            </button>
            {cancelled ? (
              <RouterLink to="/" onClick={() => setCancelled(false)}>
                Go to default dashboard
              </RouterLink>
            ) : null}
          </div>
        </section>
      ) : null}
    </main>
  );
}
