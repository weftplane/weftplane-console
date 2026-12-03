import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Problem } from "../api/client.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useSession } from "../state/session.jsx";

export function LoginPage() {
  const { status, loginPickup, idpEnabled, pickupEnabled } = useSession();
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  if (status === "authed") {
    navigate("/", { replace: true });
    return null;
  }

  async function submit(kind: "id_token" | "bootstrap", e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await loginPickup(kind, token.trim());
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
          <p className="muted">
            No IdP is deployed in this environment yet. Paste an OIDC ID token
            (exchanged at <code>POST /v1/auth/sessions</code>) or a one-time
            bootstrap token (<code>POST /v1/auth/bootstrap/session</code>).
            Both are forwarded verbatim to Core — the BFF holds no secrets.
          </p>
          <label htmlFor="pickup-token">Token</label>
          <textarea
            id="pickup-token"
            rows={4}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            required
          />
          <div className="login-actions">
            <button type="submit" disabled={busy || !token.trim()}>
              Sign in with ID token
            </button>
            <button type="button" disabled={busy || !token.trim()} onClick={(e) => submit("bootstrap", e)}>
              Sign in with bootstrap token
            </button>
          </div>
        </form>
      ) : null}
      {problem ? <ProblemBanner problem={problem} /> : null}
    </main>
  );
}
