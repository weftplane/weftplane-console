import { useState, type FormEvent } from "react";
import { Problem } from "../api/client.js";
import { createWorkspace, deleteWorkspace, patchWorkspace } from "../api/iam.js";
import type { Workspace } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { ageOf } from "../lib/format.js";
import { useWorkspaces } from "../state/workspace.jsx";

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

function purgeDateOf(workspace: Workspace): string {
  const base = workspace.updatedAt ?? workspace.createdAt;
  const t = Date.parse(base);
  if (!Number.isFinite(t)) return "—";
  return new Date(t + 7 * 24 * 60 * 60 * 1000).toISOString();
}

export function AdminWorkspacesPage() {
  const { workspaces, selected, select, reload, error: contextError, loading } = useWorkspaces();
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState("");

  const refresh = async (): Promise<void> => {
    await reload().catch(() => undefined);
  };

  const submitCreate = (e: FormEvent): void => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    createWorkspace({
      name: name.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
    })
      .then(async () => {
        setName("");
        setDisplayName("");
        setProblem(null);
        setNotice("Workspace created.");
        await refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-workspace")))
      .finally(() => setBusy(false));
  };

  const saveRename = (workspace: Workspace): void => {
    if (busy || !editName.trim()) return;
    setBusy(true);
    patchWorkspace(workspace.name, { displayName: editName.trim() })
      .then(async () => {
        setEditing(null);
        setEditName("");
        setProblem(null);
        await refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "patch-workspace")))
      .finally(() => setBusy(false));
  };

  const toggleStatus = (workspace: Workspace): void => {
    if (busy) return;
    setBusy(true);
    patchWorkspace(workspace.name, { status: workspace.status === "active" ? "suspended" : "active" })
      .then(async () => {
        setProblem(null);
        await refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "patch-workspace")))
      .finally(() => setBusy(false));
  };

  const remove = (workspace: Workspace): void => {
    if (busy || deleteConfirm !== workspace.name) return;
    setBusy(true);
    deleteWorkspace(workspace.name)
      .then(async () => {
        const purgeAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        setPendingDelete(null);
        setDeleteConfirm("");
        setProblem(null);
        setNotice(`Workspace ${workspace.name} marked deleting. Purge eligible after ${purgeAt} (7-day grace period).`);
        await refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "delete-workspace")))
      .finally(() => setBusy(false));
  };

  const columns: Array<Column<Workspace>> = [
    {
      key: "name",
      header: "NAME",
      cell: (w) =>
        editing === w.name ? (
          <span className="inline-actions">
            <input
              aria-label={`Display name for ${w.name}`}
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
            />
            <button type="button" onClick={() => saveRename(w)} disabled={busy || !editName.trim()}>
              Save name
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </span>
        ) : (
          <span>
            <strong>{w.name}</strong>
            {w.displayName ? <span className="muted"> ({w.displayName})</span> : null}
          </span>
        ),
    },
    { key: "status", header: "STATUS", cell: (w) => w.status },
    {
      key: "purge",
      header: "PURGE ELIGIBLE",
      cell: (w) => (w.status === "deleting" ? purgeDateOf(w) : "—"),
    },
    { key: "created", header: "CREATED", cell: (w) => ageOf(w.createdAt) },
    {
      key: "actions",
      header: "",
      cell: (w) => (
        <span className="inline-actions">
          <button
            type="button"
            onClick={() => select(w.name)}
            disabled={selected?.name === w.name}
            aria-label={`Select workspace ${w.name}`}
          >
            {selected?.name === w.name ? "Selected" : "Use"}
          </button>
          <button
            type="button"
            onClick={() => {
              setEditing(w.name);
              setEditName(w.displayName ?? w.name);
            }}
            aria-label={`Rename workspace ${w.name}`}
          >
            Rename
          </button>
          <button
            type="button"
            onClick={() => toggleStatus(w)}
            disabled={busy || w.status === "deleting"}
            aria-label={`${w.status === "active" ? "Suspend" : "Activate"} workspace ${w.name}`}
          >
            {w.status === "active" ? "Suspend" : "Activate"}
          </button>
          {pendingDelete === w.name ? (
            <button type="button" onClick={() => remove(w)} disabled={busy || deleteConfirm !== w.name}>
              Confirm delete
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setPendingDelete(w.name);
                setDeleteConfirm("");
              }}
              disabled={w.status === "deleting"}
              aria-label={`Delete workspace ${w.name}`}
            >
              Delete
            </button>
          )}
        </span>
      ),
    },
  ];

  const deleting = workspaces.find((w) => w.name === pendingDelete);

  return (
    <section aria-labelledby="admin-workspaces-title" className="page">
      <h1 id="admin-workspaces-title">Workspaces admin</h1>
      <p className="muted">
        Creating, renaming, suspending, and deleting workspaces requires a platform-admin binding. Core enforces
        platform-admin-only access; the BFF only forwards allowlisted workspace writes.
      </p>
      {contextError ? <ProblemBanner problem={contextError} /> : null}
      {problem ? <ProblemBanner problem={problem} /> : null}
      {notice ? (
        <p className="banner banner-success" role="status">
          {notice}
        </p>
      ) : null}
      <form className="form-row" onSubmit={submitCreate}>
        <label>
          Workspace name{" "}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="team-alpha" required />
        </label>
        <label>
          Display name (optional){" "}
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Team Alpha" />
        </label>
        <button type="submit" disabled={!name.trim() || busy}>
          Create workspace
        </button>
        <button type="button" onClick={() => void refresh()} disabled={loading || busy}>
          Reload workspaces
        </button>
      </form>
      {pendingDelete && deleting ? (
        <div className="panel danger-panel" role="group" aria-label={`Confirm deletion of ${deleting.name}`}>
          <h2>Delete workspace {deleting.name}</h2>
          <p>
            Deletion is a soft delete with a 7-day grace period; purge eligibility is calculated from the deletion
            timestamp. Type the workspace name to confirm.
          </p>
          <label>
            Type <code>{deleting.name}</code> to confirm{" "}
            <input
              aria-label={`Type ${deleting.name} to confirm deletion`}
              value={deleteConfirm}
              onChange={(e) => setDeleteConfirm(e.target.value)}
              autoComplete="off"
            />
          </label>
          <span className="inline-actions">
            <button type="button" onClick={() => remove(deleting)} disabled={busy || deleteConfirm !== deleting.name}>
              Confirm delete
            </button>
            <button type="button" onClick={() => setPendingDelete(null)}>
              Cancel
            </button>
          </span>
        </div>
      ) : null}
      {loading ? <p aria-live="polite">Loading workspaces…</p> : null}
      <DataTable
        caption="Workspaces"
        columns={columns}
        rows={workspaces}
        empty="No workspaces visible to this principal."
      />
    </section>
  );
}
