import { api } from "./client.js";

export const LENS_INDEX = "/lens/traces";

export const LINK_VIEWS = [
  "/lens/traces",
  "/lens/usage",
  "/lens/cost",
  "/lens/reconciliation",
  "/lens/deploy-events",
] as const;

export type LinkView = (typeof LINK_VIEWS)[number];

export interface LinkExchangeResponse {
  workspace: string;
  view: string;
  subject: string;
  exp: number;
  fallback?: boolean;
}

export interface PendingLink {
  workspace: string;
  view: LinkView;
  exp: number;
  fallback?: boolean;
}

const PENDING_KEY = "console.link.pending";
let memoryPending: PendingLink | null = null;

export function normalizeLinkView(view: unknown): { view: LinkView; fallback: boolean } {
  if (typeof view === "string" && (LINK_VIEWS as readonly string[]).includes(view)) {
    return { view: view as LinkView, fallback: false };
  }
  return { view: LENS_INDEX, fallback: true };
}

export function exchangeLink(token: string, signal?: AbortSignal): Promise<LinkExchangeResponse> {
  return api<LinkExchangeResponse>("/link/exchange", {
    method: "POST",
    body: { token },
    signal,
    noAuthRetry: true,
  });
}

// Only the post-login destination and expiry are kept for the SSO redirect;
// the link token itself stays in memory and is never persisted.
export function savePendingLink(link: PendingLink): void {
  if (link.exp * 1000 <= Date.now()) return;
  memoryPending = link;
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(link));
  } catch {
    // storage unavailable: the in-memory copy still covers same-tab pickup
  }
}

export function clearPendingLink(): void {
  memoryPending = null;
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // ignore private-mode failures
  }
}

export function consumePendingLink(): { target?: PendingLink; expired: boolean } | null {
  let raw: string | null = null;
  try {
    raw = window.sessionStorage.getItem(PENDING_KEY);
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    raw = null;
  }
  let stored: PendingLink | null = null;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<PendingLink>;
      if (
        parsed &&
        typeof parsed.workspace === "string" &&
        typeof parsed.view === "string" &&
        typeof parsed.exp === "number"
      ) {
        const norm = normalizeLinkView(parsed.view);
        stored = { workspace: parsed.workspace, view: norm.view, exp: parsed.exp, fallback: parsed.fallback || norm.fallback };
      }
    } catch {
      stored = null;
    }
  }
  const pending = stored ?? memoryPending;
  memoryPending = null;
  if (!pending) return null;
  if (pending.exp * 1000 <= Date.now()) return { expired: true };
  return { target: pending, expired: false };
}
