import { createHash, randomUUID } from "node:crypto";
import type { CoreFetch, Principal, SessionCreated } from "./core.js";
import { accessClaims, coreJson, refreshBody } from "./core.js";

export interface SessionEntry {
  access: string;
  accessExp: number;
  createdAt: number;
  coreSessionId?: string;
  principal?: Principal;
}

export const SESSION_TTL_S = 30 * 24 * 3600;

// In-memory per-session cache keyed by refresh-token hash.
// Nothing at rest: lost on restart, re-established by a core refresh.
export class SessionStore {
  private byRefresh = new Map<string, SessionEntry>();
  private bySid = new Map<string, string>();

  key(refreshToken: string): string {
    return createHash("sha256").update(refreshToken).digest("hex");
  }

  get(refreshToken: string): SessionEntry | undefined {
    return this.byRefresh.get(this.key(refreshToken));
  }

  put(refreshToken: string, created: SessionCreated): SessionEntry {
    const claims = accessClaims(created.accessToken);
    const k = this.key(refreshToken);
    const entry: SessionEntry = {
      access: created.accessToken,
      accessExp: claims.exp,
      createdAt: Math.floor(Date.now() / 1000),
      coreSessionId: claims.sid,
      principal: created.principal,
    };
    // Abandoned sessions otherwise live forever in a long-lived pod.
    for (const [old, e] of this.byRefresh) {
      if (e.createdAt + SESSION_TTL_S <= entry.createdAt) {
        this.byRefresh.delete(old);
        if (e.coreSessionId && this.bySid.get(e.coreSessionId) === old) this.bySid.delete(e.coreSessionId);
      }
    }
    this.byRefresh.set(k, entry);
    if (claims.sid) {
      const old = this.bySid.get(claims.sid);
      if (old && old !== k) this.byRefresh.delete(old);
      this.bySid.set(claims.sid, k);
    }
    return entry;
  }

  // Rotation re-keys the cache entry; the old refresh token is dead.
  rotate(oldRefreshToken: string, newRefreshToken: string, created: SessionCreated): SessionEntry {
    this.byRefresh.delete(this.key(oldRefreshToken));
    return this.put(newRefreshToken, created);
  }

  drop(refreshToken: string): void {
    const k = this.key(refreshToken);
    const entry = this.byRefresh.get(k);
    if (entry?.coreSessionId) this.bySid.delete(entry.coreSessionId);
    this.byRefresh.delete(k);
  }

  accessTokenForSid(sid: string): string | undefined {
    const k = this.bySid.get(sid);
    return k ? this.byRefresh.get(k)?.access : undefined;
  }
}

export const ACCESS_SKEW_S = 30;

export function accessUsable(entry: SessionEntry, now = Date.now()): boolean {
  return entry.accessExp === 0 || entry.accessExp - ACCESS_SKEW_S > Math.floor(now / 1000);
}

export async function refreshSession(
  core: CoreFetch,
  store: SessionStore,
  refreshToken: string,
): Promise<SessionCreated> {
  const created = await coreJson<SessionCreated>(core, "/v1/auth/sessions/refresh", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: refreshBody(refreshToken),
  });
  store.rotate(refreshToken, created.refreshToken, created);
  return created;
}

export function newRequestId(): string {
  return randomUUID();
}
