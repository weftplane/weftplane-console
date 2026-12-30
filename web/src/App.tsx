import { useEffect, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { applyTheme, defaultTheme, type Theme } from "@weftplane/design-tokens";
import { DegradedBanner } from "./components/DegradedBanner.js";
import { PickupNotice } from "./components/PickupNotice.js";
import { AdminProjectsPage, AdminServiceAccountsPage, AdminUsersPage } from "./routes/AdminShell.js";
import { AdminWorkspacesPage } from "./routes/AdminWorkspaces.js";
import { ArtifactDetailPage } from "./routes/ArtifactDetail.js";
import { ApprovalsPage } from "./routes/Approvals.js";
import { AuditPage, PolicyDecisionsPage } from "./routes/Audit.js";
import { CatalogPage } from "./routes/Catalog.js";
import { DeployNewPage } from "./routes/DeployNew.js";
import { DeploymentsPage, ReleaseDetailPage } from "./routes/Deployments.js";
import {
  LensCostPage,
  LensDeployEventsPage,
  LensReconciliationPage,
  LensTraceDetailPage,
  LensTracesPage,
  LensUsagePage,
} from "./routes/Lens.js";
import { LinkPage } from "./routes/Link.js";
import { LoginPage } from "./routes/Login.js";
import { OverviewPage } from "./routes/Overview.js";
import { PolicyPacksPage } from "./routes/Policies.js";
import { PublishPage } from "./routes/Publish.js";
import { SessionsPage } from "./routes/Sessions.js";
import { SessionProvider, useSession } from "./state/session.jsx";
import { WorkspaceProvider, useWorkspaces } from "./state/workspace.jsx";

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return (window.localStorage.getItem("console.theme") as Theme) ?? defaultTheme;
    } catch {
      return defaultTheme;
    }
  });
  useEffect(() => {
    applyTheme(theme);
    try {
      window.localStorage.setItem("console.theme", theme);
    } catch {
      // ignore private-mode
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === "light" ? "dark" : "light"))];
}

function Shell({ children }: { children: React.ReactNode }) {
  const { status, whoami, logout, bootstrapNotice, dismissBootstrapNotice } = useSession();
  const { workspaces, selected, select } = useWorkspaces();
  const [theme, toggleTheme] = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const gPressed = useRef(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") {
        gPressed.current = false;
        return;
      }
      if (e.key === "g") {
        gPressed.current = true;
        window.setTimeout(() => {
          gPressed.current = false;
        }, 1000);
        return;
      }
      if (gPressed.current) {
        gPressed.current = false;
        if (e.key === "d") navigate("/deployments");
        if (e.key === "c") navigate("/catalog");
        if (e.key === "a") navigate("/approvals");
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [navigate]);

  if (status === "boot") {
    return (
      <div className="boot">
        <p aria-live="polite">Restoring session…</p>
      </div>
    );
  }

  return (
    <div className="shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="topbar">
        <span className="brand">
          weftplane <span className="brand-sub">console</span>
        </span>
        <label htmlFor="ws-picker" className="visually-hidden">
          Workspace
        </label>
        <select
          id="ws-picker"
          value={selected?.name ?? ""}
          onChange={(e) => select(e.target.value)}
          disabled={workspaces.length === 0}
        >
          {workspaces.length === 0 ? <option value="">no workspaces visible</option> : null}
          {workspaces.map((w) => (
            <option key={w.id} value={w.name}>
              {w.displayName || w.name}
            </option>
          ))}
        </select>
        <nav aria-label="Primary">
          <a href="/" className={location.pathname === "/" ? "nav-active" : undefined}>
            Overview
          </a>
          <a href="/catalog" className={location.pathname.startsWith("/catalog") ? "nav-active" : undefined}>
            Catalog
          </a>
          <a href="/deployments" className={location.pathname.startsWith("/deployments") ? "nav-active" : undefined}>
            Deployments
          </a>
          <a href="/approvals" className={location.pathname.startsWith("/approvals") ? "nav-active" : undefined}>
            Approvals
          </a>
          <a href="/policies" className={location.pathname.startsWith("/policies") ? "nav-active" : undefined}>
            Policies
          </a>
          <a href="/audit" className={location.pathname.startsWith("/audit") ? "nav-active" : undefined}>
            Audit
          </a>
          <a href="/lens/traces" className={location.pathname.startsWith("/lens") ? "nav-active" : undefined}>
            Lens
          </a>
        </nav>
        <div className="topbar-right">
          <button type="button" onClick={toggleTheme} aria-label={`Switch theme (currently ${theme})`}>
            {theme === "dark" ? "◐ light" : "◑ dark"}
          </button>
          <span className="muted">{whoami?.principal?.displayName || whoami?.principal?.email}</span>
          <button type="button" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>
      <DegradedBanner />
      {bootstrapNotice ? (
        <PickupNotice provisioned={bootstrapNotice.provisioned} onDismiss={dismissBootstrapNotice} />
      ) : null}
      <main id="main">{children}</main>
    </div>
  );
}

function Guarded({ children }: { children: React.ReactNode }) {
  const { status } = useSession();
  if (status === "anon") return <Navigate to="/login" replace />;
  return <Shell>{children}</Shell>;
}

export function App() {
  return (
    <SessionProvider>
      <WorkspaceProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/"
            element={
              <Guarded>
                <OverviewPage />
              </Guarded>
            }
          />
          <Route
            path="/catalog"
            element={
              <Guarded>
                <CatalogPage />
              </Guarded>
            }
          />
          <Route
            path="/catalog/:type/:name"
            element={
              <Guarded>
                <ArtifactDetailPage />
              </Guarded>
            }
          />
          <Route
            path="/deployments"
            element={
              <Guarded>
                <DeploymentsPage />
              </Guarded>
            }
          />
          <Route
            path="/deployments/:ns/:name"
            element={
              <Guarded>
                <ReleaseDetailPage />
              </Guarded>
            }
          />
          <Route
            path="/deploy/new"
            element={
              <Guarded>
                <DeployNewPage />
              </Guarded>
            }
          />
          <Route
            path="/publish"
            element={
              <Guarded>
                <PublishPage />
              </Guarded>
            }
          />
          <Route
            path="/approvals"
            element={
              <Guarded>
                <ApprovalsPage />
              </Guarded>
            }
          />
          <Route
            path="/audit"
            element={
              <Guarded>
                <AuditPage />
              </Guarded>
            }
          />
          <Route
            path="/policies"
            element={
              <Guarded>
                <PolicyPacksPage />
              </Guarded>
            }
          />
          <Route
            path="/policies/decisions"
            element={
              <Guarded>
                <PolicyDecisionsPage />
              </Guarded>
            }
          />
          <Route
            path="/admin/workspaces"
            element={
              <Guarded>
                <AdminWorkspacesPage />
              </Guarded>
            }
          />
          <Route
            path="/admin/projects"
            element={
              <Guarded>
                <AdminProjectsPage />
              </Guarded>
            }
          />
          <Route
            path="/admin/users"
            element={
              <Guarded>
                <AdminUsersPage />
              </Guarded>
            }
          />
          <Route
            path="/admin/service-accounts"
            element={
              <Guarded>
                <AdminServiceAccountsPage />
              </Guarded>
            }
          />
          <Route
            path="/lens/traces"
            element={
              <Guarded>
                <LensTracesPage />
              </Guarded>
            }
          />
          <Route
            path="/lens/traces/:traceId"
            element={
              <Guarded>
                <LensTraceDetailPage />
              </Guarded>
            }
          />
          <Route
            path="/lens/usage"
            element={
              <Guarded>
                <LensUsagePage />
              </Guarded>
            }
          />
          <Route
            path="/lens/cost"
            element={
              <Guarded>
                <LensCostPage />
              </Guarded>
            }
          />
          <Route
            path="/lens/reconciliation"
            element={
              <Guarded>
                <LensReconciliationPage />
              </Guarded>
            }
          />
          <Route
            path="/lens/deploy-events"
            element={
              <Guarded>
                <LensDeployEventsPage />
              </Guarded>
            }
          />
          <Route
            path="/settings/sessions"
            element={
              <Guarded>
                <SessionsPage />
              </Guarded>
            }
          />
          <Route path="/link" element={<LinkPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </WorkspaceProvider>
    </SessionProvider>
  );
}
