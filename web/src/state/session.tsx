import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, setAccessToken, setUnauthenticatedHandler, uuidv7 } from "../api/client.js";
import type { BootstrapProvisioned, Principal, Whoami } from "../api/types.js";

export interface PickupResponse {
  accessToken: string;
  expiresAt?: string;
  principal?: Principal;
  provisioned?: BootstrapProvisioned;
}

interface SessionState {
  status: "boot" | "anon" | "authed";
  whoami: Whoami | null;
  refresh: () => Promise<boolean>;
  loginPickup: (kind: "id_token" | "bootstrap", token: string) => Promise<PickupResponse>;
  logout: () => Promise<void>;
  idpEnabled: boolean;
  pickupEnabled: boolean;
  // Present after a bootstrap pickup; null means Core returned no provisioning.
  bootstrapNotice: { provisioned: BootstrapProvisioned | null } | null;
  dismissBootstrapNotice: () => void;
}

const Ctx = createContext<SessionState | null>(null);

interface AuthConfig {
  idpEnabled: boolean;
  pickupEnabled: boolean;
}

let authConfig: AuthConfig = { idpEnabled: false, pickupEnabled: true };

export function authConfigSnapshot(): AuthConfig {
  return authConfig;
}

function loadAuthConfig(): void {
  // Non-navigation /auth/* call: the BFF requires the CSRF header (403 otherwise).
  fetch("/auth/config", { headers: { "x-weftplane-console": "1" } })
    .then((r) => (r.ok ? r.json() : null))
    .then((doc: AuthConfig | null) => {
      if (doc) authConfig = doc;
    })
    .catch(() => undefined);
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionState["status"]>("boot");
  const [whoami, setWhoami] = useState<Whoami | null>(null);
  const [bootstrapNotice, setBootstrapNotice] = useState<SessionState["bootstrapNotice"]>(null);
  const refreshTimer = useRef<number | undefined>(undefined);
  const refreshInFlight = useRef<Promise<boolean> | null>(null);

  const scheduleRefresh = useCallback((expiresAtIso: string | undefined) => {
    window.clearTimeout(refreshTimer.current);
    if (!expiresAtIso) return;
    const ttl = Date.parse(expiresAtIso) - Date.now();
    if (ttl <= 0) return;
    const delayMs = Math.max(ttl * 0.8, 5_000);
    refreshTimer.current = window.setTimeout(() => {
      void doRefresh();
    }, delayMs);
  }, []);

  const loadWhoami = useCallback(async (): Promise<boolean> => {
    try {
      const doc = await api<Whoami>("/v1/whoami", { noAuthRetry: true });
      setWhoami(doc);
      return true;
    } catch {
      return false;
    }
  }, []);

  const doRefresh = useCallback(async (): Promise<boolean> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    refreshInFlight.current = (async () => {
      try {
        const doc = await api<PickupResponse>("/auth/session/refresh", { method: "POST", noAuthRetry: true });
        setAccessToken(doc.accessToken);
        scheduleRefresh(doc.expiresAt);
        return await loadWhoami();
      } catch {
        setAccessToken(null);
        setStatus("anon");
        return false;
      } finally {
        refreshInFlight.current = null;
      }
    })();
    return refreshInFlight.current;
  }, [loadWhoami, scheduleRefresh]);

  useEffect(() => {
    loadAuthConfig();
    setUnauthenticatedHandler(() => doRefresh());
    (async () => {
      try {
        const doc = await api<PickupResponse>("/auth/session", { noAuthRetry: true });
        setAccessToken(doc.accessToken);
        scheduleRefresh(doc.expiresAt);
        const ok = await loadWhoami();
        setStatus(ok ? "authed" : "anon");
      } catch {
        setAccessToken(null);
        setStatus("anon");
      }
    })();
    return () => window.clearTimeout(refreshTimer.current);
  }, [loadWhoami, scheduleRefresh]);

  const loginPickup = useCallback(
    async (kind: "id_token" | "bootstrap", token: string) => {
      const doc = await api<PickupResponse>("/auth/session/pickup", {
        method: "POST",
        body: { kind, token },
        idempotencyKey: uuidv7(),
        noAuthRetry: true,
      });
      setAccessToken(doc.accessToken);
      scheduleRefresh(doc.expiresAt);
      setBootstrapNotice(kind === "bootstrap" ? { provisioned: doc.provisioned ?? null } : null);
      const ok = await loadWhoami();
      setStatus(ok ? "authed" : "anon");
      if (!ok) throw new Error("whoami failed after login");
      return doc;
    },
    [loadWhoami, scheduleRefresh],
  );

  const dismissBootstrapNotice = useCallback(() => setBootstrapNotice(null), []);

  const logout = useCallback(async () => {
    try {
      await api("/auth/logout", { method: "POST", noAuthRetry: true });
    } finally {
      window.clearTimeout(refreshTimer.current);
      setAccessToken(null);
      setWhoami(null);
      setBootstrapNotice(null);
      setStatus("anon");
    }
  }, []);

  const value = useMemo<SessionState>(
    () => ({
      status,
      whoami,
      refresh: doRefresh,
      loginPickup,
      logout,
      idpEnabled: authConfig.idpEnabled,
      pickupEnabled: authConfig.pickupEnabled,
      bootstrapNotice,
      dismissBootstrapNotice,
    }),
    [status, whoami, doRefresh, loginPickup, logout, bootstrapNotice, dismissBootstrapNotice],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
