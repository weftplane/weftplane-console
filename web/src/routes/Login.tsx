import { useEffect, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Problem } from "../api/client.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { provisionedWorkspaceName } from "../lib/provisioned.js";
import { useSession } from "../state/session.jsx";
import { useWorkspaces } from "../state/workspace.jsx";

export function LoginPage() {
  const { status, loginPickup, idpEnabled, pickupEnabled } = useSession();
  const { reload: reloadWorkspaces, select: selectWorkspace } = useWorkspaces();
  const navigate = useNavigate();
  const location = useLocation();
  const linkState = location.state as { linkExpired?: boolean; linkPending?: boolean } | null;
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    if (status === "authed") navigate("/", { replace: true });
  }, [status, navigate]);

  if (status === "authed") return null;

  async function submit(kind: "id_token" | "bootstrap", e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const doc = await loginPickup(kind, token.trim());
      if (kind === "bootstrap" && doc.provisioned) {
        await reloadWorkspaces();
        selectWorkspace(provisionedWorkspaceName(doc.provisioned));
      }
      navigate("/", { replace: true });
    } catch (err) {
      setProblem(
        err instanceof Problem
          ? err
          : new Problem(0, "login-failed", err instanceof Error ? err.message : "Login failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main id="main" className="login-main">
      <h1>Sign in to Weftplane Console</h1>
      {linkState?.linkExpired ? (
        <div role="alert" className="banner banner-problem">
          <div>
            <strong>Deep link expired</strong>
            <p>The link expired before sign-in completed. Sign in to continue to the default dashboard.</p>
          </div>
        </div>
      ) : null}
      {linkState?.linkPending ? (
        <p className="muted">Deep link pending — sign in to continue to its destination.</p>
      ) : null}
      {idpEnabled ? (
        <p>
          <a className="button" href="/auth/login">
            Continue with SSO (authorization code + PKCE)
          </a>
        </p>
      ) : null}
      {pickupEnabled ? (
        <form className="login-form" onSubmit={(e) => submit("id_token", e)}>
          <h2>Session pickup</h2>
          <p className="muted" id="pickup-note">
            No IdP is deployed in this environment yet. Paste an OIDC ID token
            (exchanged at <code>POST /v1/auth/sessions</code>) or a one-time
            bootstrap token (<code>POST /v1/auth/bootstrap/session</code>).
            Both are forwarded verbatim to Core — the BFF holds no secrets.
          </p>
          <p className="muted" id="bootstrap-note">
            The bootstrap token is <strong>single-use</strong>: it burns on the
            first successful sign-in. Use <strong>either</strong> this form{" "}
            <strong>or</strong> <code>wftctl login --bootstrap-token</code> —{" "}
            <strong>not both</strong>. Signing in with a bootstrap token
            provisions the default workspace, project, and workspace-admin
            binding.
          </p>
          <label htmlFor="pickup-token">Token</label>
          <textarea
            id="pickup-token"
            rows={4}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            aria-describedby="pickup-note bootstrap-note"
            autoComplete="off"
            spellCheck={false}
            required
          />
          <div className="login-actions">
            <button type="submit" disabled={busy || !token.trim()} aria-describedby="pickup-note">
              Sign in with ID token
            </button>
            <button
              type="button"
              disabled={busy || !token.trim()}
              aria-describedby="bootstrap-note"
              onClick={(e) => submit("bootstrap", e)}
            >
              Sign in with bootstrap token
            </button>
          </div>
        </form>
      ) : null}
      {problem ? <ProblemBanner problem={problem} /> : null}
    </main>
  );
}
