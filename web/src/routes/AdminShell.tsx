import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Problem } from "../api/client.js";
import {
  addGroupMember,
  createApiToken,
  createCustomRole,
  createGroup,
  createPlatformRoleBinding,
  createProject,
  createProjectRoleBinding,
  createServiceAccount,
  createWorkspaceRoleBinding,
  deleteCustomRole,
  deletePlatformRoleBinding,
  deleteProject,
  deleteProjectRoleBinding,
  deleteServiceAccount,
  deleteWorkspaceRoleBinding,
  listApiTokens,
  listCustomRoles,
  listGroups,
  listPlatformRoleBindings,
  listProjects,
  listProjectRoleBindings,
  listRoleBindings,
  listServiceAccounts,
  listUsers,
  patchServiceAccount,
  patchUser,
  removeGroupMember,
  revokeApiToken,
} from "../api/iam.js";
import type {
  ApiToken,
  CustomRole,
  CustomRoleRule,
  Group,
  Project,
  RoleBinding,
  RoleRef,
  ServiceAccount,
  User,
} from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { TokenReveal } from "../components/TokenReveal.js";
import { ageOf } from "../lib/format.js";
import { useWorkspaces } from "../state/workspace.jsx";

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

function userLabel(u: Pick<User, "displayName" | "email" | "id">): string {
  return u.displayName || u.email || u.id;
}

function memberIdOf(member: string | { userId?: string; id?: string }): string {
  return typeof member === "string" ? member : (member.userId ?? member.id ?? "");
}

export function AdminProjectsPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [rows, setRows] = useState<Project[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  useEffect(() => {
    if (!wsName) {
      setRows([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    listProjects(wsName, controller.signal)
      .then((items) => {
        setRows(items);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setProblem(problemOf(err, "projects"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [wsName, refreshKey]);

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || !name.trim() || busy) return;
    setBusy(true);
    createProject(wsName, name.trim())
      .then(() => {
        setName("");
        setProblem(null);
        setRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-project")))
      .finally(() => setBusy(false));
  };

  const remove = (project: string): void => {
    if (!wsName || busy) return;
    setBusy(true);
    deleteProject(wsName, project)
      .then(() => {
        setPendingDelete(null);
        setProblem(null);
        setRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "delete-project")))
      .finally(() => setBusy(false));
  };

  const columns: Array<Column<Project>> = [
    { key: "name", header: "NAME", cell: (p) => <strong>{p.name}</strong> },
    { key: "namespace", header: "NAMESPACE", cell: (p) => <code>{p.namespace}</code> },
    { key: "status", header: "STATUS", cell: (p) => p.status },
    { key: "created", header: "CREATED", cell: (p) => ageOf(p.createdAt) },
    {
      key: "actions",
      header: "",
      cell: (p) =>
        pendingDelete === p.name ? (
          <span className="inline-actions">
            <button type="button" onClick={() => remove(p.name)} disabled={busy}>
              Confirm delete
            </button>
            <button type="button" onClick={() => setPendingDelete(null)}>
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" onClick={() => setPendingDelete(p.name)} aria-label={`Delete project ${p.name}`}>
            Delete
          </button>
        ),
    },
  ];

  return (
    <section aria-labelledby="admin-title" className="page">
      <h1 id="admin-title">Projects admin</h1>
      <p className="muted">
        Projects scoped to workspace <strong>{wsName ?? "—"}</strong>. Core IAM enforces authorization; the BFF
        forwards only the closed write allowlist.
      </p>
      <form className="form-row" onSubmit={submit}>
        <label>
          Project name{" "}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="main" required />
        </label>
        <button type="submit" disabled={!wsName || !name.trim() || busy}>
          Create project
        </button>
      </form>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {loading ? <p aria-live="polite">Loading projects…</p> : null}
      <DataTable
        caption={`Projects in workspace ${wsName ?? ""}`}
        columns={columns}
        rows={rows}
        empty={wsName ? "No projects in this workspace." : "Select a workspace to manage projects."}
      />
    </section>
  );
}

const BUILTIN_ROLES = ["admin", "publisher", "deployer", "approver", "viewer"];
const SUBJECT_TYPES = ["user", "group", "service_account"] as const;

interface BindingForm {
  subjectType: (typeof SUBJECT_TYPES)[number];
  subjectId: string;
  roleKind: "builtin" | "custom";
  roleName: string;
  customRoleId: string;
}

const EMPTY_BINDING: BindingForm = {
  subjectType: "user",
  subjectId: "",
  roleKind: "builtin",
  roleName: "viewer",
  customRoleId: "",
};

function roleLabel(role: RoleRef | string | undefined | null): string {
  if (!role) return "—";
  if (typeof role === "string") return role;
  return role.name ?? role.customRoleId ?? "—";
}

function subjectLabel(subject: RoleBinding["subject"] | undefined | null): string {
  if (!subject) return "—";
  return `${subject.type ?? "?"}:${subject.id ?? "?"}`;
}

function RoleBindingsTable({
  rows,
  onDelete,
  busy,
}: {
  rows: RoleBinding[];
  onDelete: (id: string) => void;
  busy: boolean;
}) {
  const columns: Array<Column<RoleBinding>> = [
    { key: "scope", header: "SCOPE", cell: (b) => <code>{b.scope}</code> },
    { key: "workspace", header: "WORKSPACE / PROJECT", cell: (b) => b.project ?? b.workspace ?? b.workspaceId ?? "—" },
    { key: "role", header: "ROLE", cell: (b) => <code>{roleLabel(b.role)}</code> },
    { key: "subject", header: "SUBJECT", cell: (b) => subjectLabel(b.subject) },
    { key: "created", header: "CREATED", cell: (b) => ageOf(b.createdAt) },
    {
      key: "actions",
      header: "",
      cell: (b) => (
        <button type="button" onClick={() => onDelete(b.id)} disabled={busy} aria-label={`Delete binding ${b.id}`}>
          Delete
        </button>
      ),
    },
  ];
  return <DataTable caption="Role bindings" columns={columns} rows={rows} empty="No role bindings." />;
}

export function AdminUsersPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [users, setUsers] = useState<User[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [wsBindings, setWsBindings] = useState<RoleBinding[]>([]);
  const [projectBindings, setProjectBindings] = useState<RoleBinding[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState("");
  const [platformBindings, setPlatformBindings] = useState<RoleBinding[]>([]);
  const [roles, setRoles] = useState<CustomRole[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [memberGroup, setMemberGroup] = useState("");
  const [memberUser, setMemberUser] = useState("");
  const [wsBindingForm, setWsBindingForm] = useState<BindingForm>(EMPTY_BINDING);
  const [projectBindingForm, setProjectBindingForm] = useState<BindingForm>(EMPTY_BINDING);
  const [platformBindingForm, setPlatformBindingForm] = useState<BindingForm>({ ...EMPTY_BINDING, roleName: "admin" });
  const [roleNameInput, setRoleNameInput] = useState("");
  const [roleRulesInput, setRoleRulesInput] = useState('[{"action":"deploy","effect":"allow"}]');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const tasks: Array<Promise<unknown>> = [
      listUsers(controller.signal),
      listGroups(controller.signal),
      listPlatformRoleBindings(controller.signal),
      wsName ? listRoleBindings(wsName, controller.signal) : Promise.resolve([]),
      wsName ? listCustomRoles(wsName, controller.signal) : Promise.resolve([]),
      wsName ? listProjects(wsName, controller.signal) : Promise.resolve([]),
    ];
    void Promise.allSettled(tasks).then((results) => {
      if (controller.signal.aborted) return;
      const [u, g, p, wb, cr, pr] = results;
      if (u.status === "fulfilled") setUsers(u.value as User[]);
      if (g.status === "fulfilled") setGroups(g.value as Group[]);
      if (p.status === "fulfilled") setPlatformBindings(p.value as RoleBinding[]);
      if (wb.status === "fulfilled") setWsBindings(wb.value as RoleBinding[]);
      if (cr.status === "fulfilled") setRoles(cr.value as CustomRole[]);
      if (pr.status === "fulfilled") setProjects(pr.value as Project[]);
      const firstRejected = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      setProblem(firstRejected ? problemOf(firstRejected.reason, "iam") : null);
      setLoading(false);
    });
    return () => controller.abort();
  }, [wsName, refreshKey]);

  useEffect(() => {
    if (projects.length === 0) {
      if (selectedProject) setSelectedProject("");
      return;
    }
    if (!projects.some((p) => p.name === selectedProject)) setSelectedProject(projects[0].name);
  }, [projects, selectedProject]);

  useEffect(() => {
    if (!wsName || !selectedProject) {
      setProjectBindings([]);
      return;
    }
    const controller = new AbortController();
    listProjectRoleBindings(wsName, selectedProject, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setProjectBindings(items);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProjectBindings([]);
        setProblem(problemOf(err, "list-project-bindings"));
      });
    return () => controller.abort();
  }, [wsName, selectedProject, refreshKey]);

  useEffect(() => {
    if (groups.length === 0) {
      if (memberGroup) setMemberGroup("");
      return;
    }
    if (!groups.some((g) => g.id === memberGroup)) setMemberGroup(groups[0].id);
  }, [groups, memberGroup]);

  const refresh = (): void => setRefreshKey((k) => k + 1);

  const toggleUser = (user: User): void => {
    if (busy) return;
    setBusy(true);
    patchUser(user.id, user.status === "active" ? "disabled" : "active")
      .then((updated) => {
        setUsers((prev) => prev.map((u) => (u.id === user.id ? { ...u, ...updated } : u)));
        setProblem(null);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "patch-user")))
      .finally(() => setBusy(false));
  };

  const submitGroup = (e: FormEvent): void => {
    e.preventDefault();
    if (!groupName.trim() || busy) return;
    setBusy(true);
    createGroup(groupName.trim())
      .then(() => {
        setGroupName("");
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-group")))
      .finally(() => setBusy(false));
  };

  const addMember = (e: FormEvent): void => {
    e.preventDefault();
    if (!memberGroup || !memberUser.trim() || busy) return;
    setBusy(true);
    addGroupMember(memberGroup, memberUser.trim())
      .then(() => {
        setMemberUser("");
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "add-member")))
      .finally(() => setBusy(false));
  };

  const removeMember = (groupId: string, userId: string): void => {
    if (busy) return;
    setBusy(true);
    removeGroupMember(groupId, userId)
      .then(() => {
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "remove-member")))
      .finally(() => setBusy(false));
  };

  function bindingBody<S extends "workspace" | "project" | "platform">(
    form: BindingForm,
    scope: S,
  ): {
    scope: S;
    role: RoleRef;
    subject: { type: "user" | "group" | "service_account"; id: string };
  } | null {
    const subjectId = form.subjectId.trim();
    if (!subjectId) return null;
    const role: RoleRef =
      form.roleKind === "custom" ? { customRoleId: form.customRoleId } : { name: form.roleName };
    if (form.roleKind === "custom" && !form.customRoleId) return null;
    return { scope, role, subject: { type: form.subjectType, id: subjectId } };
  }

  const submitWorkspaceBinding = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || busy) return;
    const body = bindingBody(wsBindingForm, "workspace");
    if (!body || body.scope !== "workspace") return;
    setBusy(true);
    createWorkspaceRoleBinding(wsName, body)
      .then(() => {
        setWsBindingForm(EMPTY_BINDING);
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-binding")))
      .finally(() => setBusy(false));
  };

  const submitProjectBinding = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || !selectedProject || busy) return;
    const body = bindingBody(projectBindingForm, "project");
    if (!body || body.scope !== "project") return;
    setBusy(true);
    createProjectRoleBinding(wsName, selectedProject, body)
      .then(() => {
        setProjectBindingForm(EMPTY_BINDING);
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-project-binding")))
      .finally(() => setBusy(false));
  };

  const submitPlatformBinding = (e: FormEvent): void => {
    e.preventDefault();
    if (busy) return;
    const body = bindingBody(platformBindingForm, "platform");
    if (!body || body.scope !== "platform") return;
    setBusy(true);
    createPlatformRoleBinding(body)
      .then(() => {
        setPlatformBindingForm({ ...EMPTY_BINDING, roleName: "admin" });
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-platform-binding")))
      .finally(() => setBusy(false));
  };

  const submitCustomRole = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || !roleNameInput.trim() || busy) return;
    let rules: CustomRoleRule[];
    try {
      const parsed: unknown = JSON.parse(roleRulesInput);
      if (
        !Array.isArray(parsed) ||
        !parsed.every(
          (r) =>
            r &&
            typeof r === "object" &&
            typeof (r as Record<string, unknown>).action === "string" &&
            ((r as Record<string, unknown>).effect === "allow" || (r as Record<string, unknown>).effect === "deny"),
        )
      ) {
        throw new Error("rules must be a JSON array of {action, effect: allow|deny}");
      }
      rules = parsed as CustomRoleRule[];
    } catch (err: unknown) {
      setProblem(new Problem(400, "validation-failed", "Invalid custom role rules", err instanceof Error ? err.message : "invalid JSON"));
      return;
    }
    setBusy(true);
    createCustomRole(wsName, roleNameInput.trim(), rules)
      .then(() => {
        setRoleNameInput("");
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-role")))
      .finally(() => setBusy(false));
  };

  const userColumns: Array<Column<User>> = [
    { key: "id", header: "ID", cell: (u) => <code>{u.id}</code> },
    {
      key: "user",
      header: "USER",
      cell: (u) => (
        <span>
          <strong>{u.displayName || u.email || "—"}</strong>
          {u.email && u.displayName ? <span className="muted"> ({u.email})</span> : null}
        </span>
      ),
    },
    { key: "subject", header: "ISSUER / SUBJECT", cell: (u) => <code>{u.issuer}:{u.subject}</code> },
    {
      key: "status",
      header: "STATUS",
      cell: (u) => (
        <span>
          {u.status}
          {!u.lastLoginAt ? <span className="tag">JIT</span> : null}
        </span>
      ),
    },
    { key: "last", header: "LAST LOGIN", cell: (u) => (u.lastLoginAt ? ageOf(u.lastLoginAt) : "never") },
    {
      key: "actions",
      header: "",
      cell: (u) => (
        <button
          type="button"
          onClick={() => toggleUser(u)}
          disabled={busy}
          aria-label={`${u.status === "active" ? "Disable" : "Enable"} ${userLabel(u)}`}
        >
          {u.status === "active" ? "Disable" : "Enable"}
        </button>
      ),
    },
  ];

  const groupColumns: Array<Column<Group>> = [
    { key: "name", header: "NAME", cell: (g) => <strong>{g.name}</strong> },
    { key: "source", header: "SOURCE", cell: (g) => g.source },
    { key: "id", header: "ID", cell: (g) => <code>{g.id}</code> },
    { key: "created", header: "CREATED", cell: (g) => ageOf(g.createdAt) },
    {
      key: "members",
      header: "MEMBERS",
      cell: (g) =>
        g.members && g.members.length > 0 ? (
          <ul className="plain-list">
            {g.members.map((m, i) => {
              const id = memberIdOf(m);
              return (
                <li key={`${id}-${i}`}>
                  <code>{id || "—"}</code>{" "}
                  <button
                    type="button"
                    onClick={() => removeMember(g.id, id)}
                    disabled={busy || !id}
                    aria-label={`Remove ${id} from ${g.name}`}
                  >
                    Remove
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <span className="muted">—</span>
        ),
    },
  ];

  const roleColumns: Array<Column<CustomRole>> = [
    { key: "name", header: "NAME", cell: (r) => <strong>{r.name}</strong> },
    { key: "id", header: "ID", cell: (r) => <code>{r.id}</code> },
    { key: "rules", header: "RULES", cell: (r) => r.rules.map((x) => `${x.effect}:${x.action}`).join(", ") },
    { key: "version", header: "VERSION", cell: (r) => r.version },
    {
      key: "actions",
      header: "",
      cell: (r) => (
        <button
          type="button"
          disabled={busy || !wsName}
          onClick={() => {
            if (!wsName || busy) return;
            setBusy(true);
            deleteCustomRole(wsName, r.id)
              .then(() => {
                setProblem(null);
                refresh();
              })
              .catch((err: unknown) => setProblem(problemOf(err, "delete-role")))
              .finally(() => setBusy(false));
          }}
          aria-label={`Delete custom role ${r.name}`}
        >
          Delete
        </button>
      ),
    },
  ];

  const selectedGroup = useMemo(() => groups.find((g) => g.id === memberGroup), [groups, memberGroup]);

  function renderBindingFields(
    form: BindingForm,
    setForm: (f: BindingForm) => void,
  ): ReactNode {
    return (
      <>
        <label>
          Subject type{" "}
          <select
            value={form.subjectType}
            onChange={(e) => setForm({ ...form, subjectType: e.target.value as BindingForm["subjectType"] })}
          >
            {SUBJECT_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label>
          Subject ID{" "}
          <input
            value={form.subjectId}
            onChange={(e) => setForm({ ...form, subjectId: e.target.value })}
            placeholder="uuid"
            required
          />
        </label>
        <label>
          Role kind{" "}
          <select
            value={form.roleKind}
            onChange={(e) => setForm({ ...form, roleKind: e.target.value as BindingForm["roleKind"] })}
          >
            <option value="builtin">built-in</option>
            <option value="custom">custom</option>
          </select>
        </label>
        {form.roleKind === "builtin" ? (
          <label>
            Role{" "}
            <select value={form.roleName} onChange={(e) => setForm({ ...form, roleName: e.target.value })}>
              {BUILTIN_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            Custom role{" "}
            <select value={form.customRoleId} onChange={(e) => setForm({ ...form, customRoleId: e.target.value })} required>
              <option value="">select custom role</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {form.roleKind === "custom" && roles.length === 0 ? (
          <span className="muted">No custom roles in this workspace yet.</span>
        ) : null}
      </>
    );
  }

  return (
    <section aria-labelledby="admin-title" className="page">
      <h1 id="admin-title">Users and groups</h1>
      <p className="muted">
        Identity administration is enabled by the IAM REST now registered server-side through the BFF closed write
        allowlist. Authorization is enforced by Core; group membership takes effect at the member&apos;s next login.
        Claims and passwords cannot be edited here.
      </p>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {loading ? <p aria-live="polite">Loading IAM data…</p> : null}

      <h2>Users</h2>
      <DataTable caption="Users" columns={userColumns} rows={users} empty="No users visible." />

      <h2>Groups</h2>
      <form className="form-row" onSubmit={submitGroup}>
        <label>
          Group name{" "}
          <input value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="platform-admins" required />
        </label>
        <button type="submit" disabled={!groupName.trim() || busy}>
          Create group
        </button>
      </form>
      <DataTable caption="Groups" columns={groupColumns} rows={groups} empty="No groups visible." />
      <form className="form-row panel" onSubmit={addMember} aria-label="Manage group membership">
        <label>
          Group{" "}
          <select value={memberGroup} onChange={(e) => setMemberGroup(e.target.value)} disabled={groups.length === 0}>
            {groups.length === 0 ? <option value="">no groups</option> : null}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          User ID{" "}
          <input value={memberUser} onChange={(e) => setMemberUser(e.target.value)} placeholder="uuid" />
        </label>
        <button type="submit" disabled={!memberGroup || !memberUser.trim() || busy}>
          Add member
        </button>
        <button
          type="button"
          disabled={!memberGroup || !memberUser.trim() || busy}
          onClick={() => removeMember(memberGroup, memberUser.trim())}
        >
          Remove member
        </button>
        <p className="muted">
          Membership is effective at the next login. {selectedGroup ? `Selected: ${selectedGroup.name}.` : ""}
        </p>
      </form>

      <h2>Workspace role bindings</h2>
      <p className="muted">Scope: workspace <strong>{wsName ?? "—"}</strong>.</p>
      <form className="form-row panel" onSubmit={submitWorkspaceBinding}>
        {renderBindingFields(wsBindingForm, setWsBindingForm)}
        <button type="submit" disabled={!wsName || !wsBindingForm.subjectId.trim() || busy}>
          Create workspace binding
        </button>
      </form>
      <RoleBindingsTable
        rows={wsBindings}
        busy={busy}
        onDelete={(id) => {
          if (!wsName || busy) return;
          setBusy(true);
          deleteWorkspaceRoleBinding(wsName, id)
            .then(() => {
              setProblem(null);
              refresh();
            })
            .catch((err: unknown) => setProblem(problemOf(err, "delete-binding")))
            .finally(() => setBusy(false));
        }}
      />

      <h2>Project role bindings</h2>
      {projects.length > 0 ? (
        <label>
          Project{" "}
          <select value={selectedProject} onChange={(e) => setSelectedProject(e.target.value)}>
            {projects.map((p) => (
              <option key={p.id} value={p.name}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="muted">
          {wsName ? "No projects in this workspace." : "Select a workspace to manage project bindings."}
        </p>
      )}
      <form className="form-row panel" onSubmit={submitProjectBinding}>
        {renderBindingFields(projectBindingForm, setProjectBindingForm)}
        <button type="submit" disabled={!wsName || !selectedProject || !projectBindingForm.subjectId.trim() || busy}>
          Create project binding
        </button>
      </form>
      <RoleBindingsTable
        rows={projectBindings}
        busy={busy}
        onDelete={(id) => {
          if (!wsName || !selectedProject || busy) return;
          setBusy(true);
          deleteProjectRoleBinding(wsName, selectedProject, id)
            .then(() => {
              setProblem(null);
              refresh();
            })
            .catch((err: unknown) => setProblem(problemOf(err, "delete-project-binding")))
            .finally(() => setBusy(false));
        }}
      />

      <h2>Custom roles</h2>
      <form className="panel stack-form" onSubmit={submitCustomRole}>
        <label>
          Role name{" "}
          <input value={roleNameInput} onChange={(e) => setRoleNameInput(e.target.value)} placeholder="release-manager" required />
        </label>
        <label>
          Rules (JSON array of action + effect){" "}
          <textarea
            rows={3}
            value={roleRulesInput}
            onChange={(e) => setRoleRulesInput(e.target.value)}
            spellCheck={false}
          />
        </label>
        <div>
          <button type="submit" disabled={!wsName || !roleNameInput.trim() || busy}>
            Create custom role
          </button>
        </div>
      </form>
      <DataTable caption="Custom roles" columns={roleColumns} rows={roles} empty="No custom roles in this workspace." />

      <h2>Platform role bindings</h2>
      <form className="form-row panel" onSubmit={submitPlatformBinding}>
        {renderBindingFields(platformBindingForm, setPlatformBindingForm)}
        <button type="submit" disabled={!platformBindingForm.subjectId.trim() || busy}>
          Create platform binding
        </button>
      </form>
      <RoleBindingsTable
        rows={platformBindings}
        busy={busy}
        onDelete={(id) => {
          if (busy) return;
          setBusy(true);
          deletePlatformRoleBinding(id)
            .then(() => {
              setProblem(null);
              refresh();
            })
            .catch((err: unknown) => setProblem(problemOf(err, "delete-platform-binding")))
            .finally(() => setBusy(false));
        }}
      />
    </section>
  );
}

export function AdminServiceAccountsPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [accounts, setAccounts] = useState<ServiceAccount[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState("");
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [tokenName, setTokenName] = useState("");
  const [tokenExpires, setTokenExpires] = useState("");
  const [reveal, setReveal] = useState<{ token: string; prefix: string } | null>(null);
  const [tokenRefreshKey, setTokenRefreshKey] = useState(0);

  useEffect(() => {
    if (!wsName) {
      setAccounts([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    listServiceAccounts(wsName, controller.signal)
      .then((items) => {
        setAccounts(items);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setAccounts([]);
        setProblem(problemOf(err, "service-accounts"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [wsName, refreshKey]);

  useEffect(() => {
    if (accounts.length === 0) {
      setSelectedId("");
      return;
    }
    if (!accounts.some((a) => a.id === selectedId)) setSelectedId(accounts[0].id);
  }, [accounts, selectedId]);

  const selectedAccount = accounts.find((a) => a.id === selectedId);

  useEffect(() => {
    if (!wsName || !selectedId) {
      setTokens([]);
      return;
    }
    const controller = new AbortController();
    setTokensLoading(true);
    listApiTokens(wsName, selectedId, controller.signal)
      .then((items) => {
        setTokens(items);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setTokens([]);
        setProblem(problemOf(err, "tokens"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setTokensLoading(false);
      });
    return () => controller.abort();
  }, [wsName, selectedId, tokenRefreshKey]);

  const refresh = (): void => setRefreshKey((k) => k + 1);

  const submitAccount = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || !name.trim() || busy) return;
    setBusy(true);
    createServiceAccount(wsName, name.trim(), description.trim() || undefined)
      .then(() => {
        setName("");
        setDescription("");
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-service-account")))
      .finally(() => setBusy(false));
  };

  const toggleAccount = (sa: ServiceAccount): void => {
    if (!wsName || busy) return;
    setBusy(true);
    patchServiceAccount(wsName, sa.id, { status: sa.status === "active" ? "disabled" : "active" })
      .then((updated) => {
        setAccounts((prev) => prev.map((a) => (a.id === sa.id ? { ...a, ...updated } : a)));
        setProblem(null);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "patch-service-account")))
      .finally(() => setBusy(false));
  };

  const removeAccount = (id: string): void => {
    if (!wsName || busy) return;
    setBusy(true);
    deleteServiceAccount(wsName, id)
      .then(() => {
        setPendingDelete(null);
        setProblem(null);
        refresh();
      })
      .catch((err: unknown) => setProblem(problemOf(err, "delete-service-account")))
      .finally(() => setBusy(false));
  };

  const submitToken = (e: FormEvent): void => {
    e.preventDefault();
    if (!wsName || !selectedId || !tokenName.trim() || busy) return;
    let expiresAt: string | undefined;
    if (tokenExpires) {
      const parsed = new Date(tokenExpires);
      if (!Number.isFinite(parsed.getTime())) {
        setProblem(new Problem(400, "validation-failed", "Invalid expiry date"));
        return;
      }
      expiresAt = parsed.toISOString();
    }
    setBusy(true);
    createApiToken(wsName, selectedId, tokenName.trim(), expiresAt)
      .then((created) => {
        setTokenName("");
        setTokenExpires("");
        setProblem(null);
        setReveal({ token: created.token, prefix: created.tokenPrefix });
        setTokens((prev) => [
          ...prev,
          { id: created.id, name: created.name, tokenPrefix: created.tokenPrefix, expiresAt: created.expiresAt, createdAt: created.createdAt },
        ]);
        setTokenRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "create-token")))
      .finally(() => setBusy(false));
  };

  const revoke = (tokenId: string): void => {
    if (!wsName || !selectedId || busy) return;
    setBusy(true);
    revokeApiToken(wsName, selectedId, tokenId)
      .then(() => {
        setProblem(null);
        setTokens((prev) => prev.filter((t) => t.id !== tokenId));
        setTokenRefreshKey((k) => k + 1);
      })
      .catch((err: unknown) => setProblem(problemOf(err, "revoke-token")))
      .finally(() => setBusy(false));
  };

  const accountColumns: Array<Column<ServiceAccount>> = [
    { key: "name", header: "NAME", cell: (a) => <strong>{a.name}</strong> },
    { key: "description", header: "DESCRIPTION", cell: (a) => a.description || "—" },
    { key: "status", header: "STATUS", cell: (a) => a.status },
    { key: "last", header: "LAST USED", cell: (a) => (a.lastUsedAt ? ageOf(a.lastUsedAt) : "never") },
    { key: "created", header: "CREATED", cell: (a) => ageOf(a.createdAt) },
    {
      key: "actions",
      header: "",
      cell: (a) => (
        <span className="inline-actions">
          <button type="button" onClick={() => setSelectedId(a.id)} aria-label={`Manage tokens for ${a.name}`}>
            {selectedId === a.id ? "Selected" : "Tokens"}
          </button>
          <button
            type="button"
            onClick={() => toggleAccount(a)}
            disabled={busy}
            aria-label={`${a.status === "active" ? "Disable" : "Enable"} ${a.name}`}
          >
            {a.status === "active" ? "Disable" : "Enable"}
          </button>
          {pendingDelete === a.id ? (
            <>
              <button type="button" onClick={() => removeAccount(a.id)} disabled={busy}>
                Confirm delete
              </button>
              <button type="button" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setPendingDelete(a.id)} aria-label={`Delete service account ${a.name}`}>
              Delete
            </button>
          )}
        </span>
      ),
    },
  ];

  const tokenColumns: Array<Column<ApiToken>> = [
    { key: "name", header: "NAME", cell: (t) => t.name },
    { key: "prefix", header: "PREFIX", cell: (t) => <code>{t.tokenPrefix}…</code> },
    { key: "expires", header: "EXPIRES", cell: (t) => t.expiresAt },
    { key: "created", header: "CREATED", cell: (t) => (t.createdAt ? ageOf(t.createdAt) : "—") },
    {
      key: "revoke",
      header: "",
      cell: (t) => (
        <button type="button" onClick={() => revoke(t.id)} disabled={busy} aria-label={`Revoke token ${t.name}`}>
          Revoke
        </button>
      ),
    },
  ];

  return (
    <section aria-labelledby="admin-title" className="page">
      <h1 id="admin-title">Service accounts</h1>
      <p className="muted">
        Workspace service accounts are authorized by Core IAM. API tokens are revealed exactly once; afterward the
        Console keeps only the prefix and never persists the token value.
      </p>
      {problem ? <ProblemBanner problem={problem} /> : null}
      {loading ? <p aria-live="polite">Loading service accounts…</p> : null}
      <form className="form-row" onSubmit={submitAccount}>
        <label>
          Service account name{" "}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="ci-deployer" required />
        </label>
        <label>
          Description{" "}
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="optional" />
        </label>
        <button type="submit" disabled={!wsName || !name.trim() || busy}>
          Create service account
        </button>
      </form>
      <DataTable
        caption={`Service accounts in workspace ${wsName ?? ""}`}
        columns={accountColumns}
        rows={accounts}
        empty={wsName ? "No service accounts in this workspace." : "Select a workspace to manage service accounts."}
      />
      {selectedAccount ? (
        <section className="panel" aria-labelledby="tokens-title">
          <h2 id="tokens-title">
            API tokens — {selectedAccount.name}
          </h2>
          {reveal ? (
            <TokenReveal
              token={reveal.token}
              prefix={reveal.prefix}
              label="API token"
              onDismiss={() => setReveal(null)}
            />
          ) : null}
          <form className="form-row" onSubmit={submitToken}>
            <label>
              Token name{" "}
              <input value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="ci" required />
            </label>
            <label>
              Expires at (optional){" "}
              <input
                type="datetime-local"
                value={tokenExpires}
                onChange={(e) => setTokenExpires(e.target.value)}
              />
            </label>
            <button type="submit" disabled={!tokenName.trim() || busy}>
              Create token
            </button>
          </form>
          <p className="muted">Tokens default to 90 days and are capped at 365 days by Core.</p>
          {tokensLoading ? <p aria-live="polite">Loading tokens…</p> : null}
          <DataTable
            caption={`API tokens for ${selectedAccount.name}`}
            columns={tokenColumns}
            rows={tokens}
            empty="No active tokens for this service account."
          />
        </section>
      ) : null}
    </section>
  );
}
