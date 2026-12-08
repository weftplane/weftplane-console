import { createContext, useContext, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, Problem } from "../api/client.js";
import { useSession } from "./session.js";
import type { Workspace } from "../api/types.js";

interface WorkspaceState {
  workspaces: Workspace[];
  selected: Workspace | null;
  select: (name: string) => void;
  error: Problem | null;
  loading: boolean;
}

const Ctx = createContext<WorkspaceState | null>(null);

const STORAGE_KEY = "console.workspace";

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { status } = useSession();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [selectedName, setSelectedName] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [error, setError] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback((): (() => void) => {
    let alive = true;
    api<{ items: Workspace[] }>("/v1/workspaces")
      .then((doc) => {
        if (!alive) return;
        setWorkspaces(doc.items ?? []);
        setError(null);
      })
      .catch((err: Problem) => {
        if (alive) setError(err);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // Restored-session boot: the mount-time fetch runs with a live token.
  useEffect(() => load(), [load]);

  // Pickup login: the mount fetch ran before any token existed (fresh session),
  // so refetch once the session becomes authed.
  useEffect(() => {
    if (status !== "authed") return;
    return load();
  }, [status, load]);

  const selected = useMemo(
    () => workspaces.find((w) => w.name === selectedName) ?? workspaces[0] ?? null,
    [workspaces, selectedName],
  );

  const select = (name: string): void => {
    setSelectedName(name);
    try {
      window.localStorage.setItem(STORAGE_KEY, name);
    } catch {
      // private mode: selection stays in memory
    }
  };

  return (
    <Ctx.Provider value={{ workspaces, selected, select, error, loading }}>{children}</Ctx.Provider>
  );
}

export function useWorkspaces(): WorkspaceState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWorkspaces outside WorkspaceProvider");
  return v;
}
