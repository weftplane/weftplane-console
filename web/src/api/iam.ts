import { api } from "./client.js";
import type {
  ApiToken,
  ApiTokenCreated,
  AuthSession,
  CustomRole,
  CustomRoleRule,
  Group,
  Project,
  RoleBinding,
  RoleRef,
  ServiceAccount,
  User,
  Workspace,
} from "./types.js";

const enc = encodeURIComponent;

interface Page<T> {
  items?: T[];
  nextCursor?: string | null;
  totalEstimate?: number;
}

function itemsOf<T>(doc: Page<T> | T[] | null | undefined): T[] {
  if (Array.isArray(doc)) return doc;
  return doc?.items ?? [];
}

export async function listWorkspaces(signal?: AbortSignal): Promise<Workspace[]> {
  return itemsOf(await api<Page<Workspace>>("/v1/workspaces", { signal }));
}

export interface WorkspaceCreate {
  name: string;
  displayName?: string;
  quota?: Record<string, unknown>;
}

export function createWorkspace(body: WorkspaceCreate): Promise<Workspace> {
  return api<Workspace>("/v1/workspaces", { method: "POST", body });
}

export interface WorkspacePatch {
  displayName?: string;
  status?: "active" | "suspended";
  quota?: Record<string, unknown>;
  settings?: Record<string, unknown>;
}

export function patchWorkspace(name: string, body: WorkspacePatch): Promise<Workspace> {
  return api<Workspace>(`/v1/workspaces/${enc(name)}`, { method: "PATCH", body });
}

export function deleteWorkspace(name: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(name)}`, { method: "DELETE" });
}

export async function listProjects(ws: string, signal?: AbortSignal): Promise<Project[]> {
  return itemsOf(await api<Page<Project>>(`/v1/workspaces/${enc(ws)}/projects`, { signal }));
}

export function createProject(ws: string, name: string): Promise<Project> {
  return api<Project>(`/v1/workspaces/${enc(ws)}/projects`, { method: "POST", body: { name } });
}

export function patchProject(ws: string, project: string, body: { name?: string }): Promise<Project> {
  return api<Project>(`/v1/workspaces/${enc(ws)}/projects/${enc(project)}`, { method: "PATCH", body });
}

export function deleteProject(ws: string, project: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/projects/${enc(project)}`, { method: "DELETE" });
}

export async function listUsers(signal?: AbortSignal): Promise<User[]> {
  return itemsOf(await api<Page<User>>("/v1/users", { signal }));
}

export function patchUser(userId: string, status: "active" | "disabled"): Promise<User> {
  return api<User>(`/v1/users/${enc(userId)}`, { method: "PATCH", body: { status } });
}

export async function listGroups(signal?: AbortSignal): Promise<Group[]> {
  return itemsOf(await api<Page<Group>>("/v1/groups", { signal }));
}

export function createGroup(name: string): Promise<Group> {
  return api<Group>("/v1/groups", { method: "POST", body: { name } });
}

export function addGroupMember(groupId: string, userId: string): Promise<void> {
  return api<void>(`/v1/groups/${enc(groupId)}/members`, { method: "POST", body: { userId } });
}

export function removeGroupMember(groupId: string, userId: string): Promise<void> {
  return api<void>(`/v1/groups/${enc(groupId)}/members?userId=${enc(userId)}`, { method: "DELETE" });
}

export async function listRoleBindings(ws: string, signal?: AbortSignal): Promise<RoleBinding[]> {
  return itemsOf(await api<Page<RoleBinding>>(`/v1/workspaces/${enc(ws)}/role_bindings`, { signal }));
}

export async function listPlatformRoleBindings(signal?: AbortSignal): Promise<RoleBinding[]> {
  return itemsOf(await api<Page<RoleBinding>>("/v1/platform/role_bindings", { signal }));
}

export interface RoleBindingCreateBase {
  role: RoleRef;
  subject: { type: "user" | "group" | "service_account"; id: string };
}

export interface WorkspaceRoleBindingCreate extends RoleBindingCreateBase {
  scope: "workspace";
}

export interface PlatformRoleBindingCreate extends RoleBindingCreateBase {
  scope: "platform";
}

export interface ProjectRoleBindingCreate extends RoleBindingCreateBase {
  scope: "project" | "resource";
  resource?: string;
}

export function createWorkspaceRoleBinding(ws: string, body: WorkspaceRoleBindingCreate): Promise<RoleBinding> {
  return api<RoleBinding>(`/v1/workspaces/${enc(ws)}/role_bindings`, { method: "POST", body });
}

export async function listProjectRoleBindings(
  ws: string,
  project: string,
  signal?: AbortSignal,
): Promise<RoleBinding[]> {
  return itemsOf(
    await api<Page<RoleBinding>>(
      `/v1/workspaces/${enc(ws)}/projects/${enc(project)}/role_bindings`,
      { signal },
    ),
  );
}

export function createProjectRoleBinding(
  ws: string,
  project: string,
  body: ProjectRoleBindingCreate,
): Promise<RoleBinding> {
  return api<RoleBinding>(`/v1/workspaces/${enc(ws)}/projects/${enc(project)}/role_bindings`, {
    method: "POST",
    body: {
      scope: body.scope,
      ...(body.resource ? { resource: body.resource } : {}),
      role: body.role,
      subject: body.subject,
    },
  });
}

export function createPlatformRoleBinding(body: PlatformRoleBindingCreate): Promise<RoleBinding> {
  return api<RoleBinding>("/v1/platform/role_bindings", { method: "POST", body });
}

export function deleteWorkspaceRoleBinding(ws: string, id: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/role_bindings/${enc(id)}`, { method: "DELETE" });
}

export function deleteProjectRoleBinding(ws: string, project: string, id: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/projects/${enc(project)}/role_bindings/${enc(id)}`, {
    method: "DELETE",
  });
}

export function deletePlatformRoleBinding(id: string): Promise<void> {
  return api<void>(`/v1/platform/role_bindings/${enc(id)}`, { method: "DELETE" });
}

export async function listCustomRoles(ws: string, signal?: AbortSignal): Promise<CustomRole[]> {
  return itemsOf(await api<Page<CustomRole>>(`/v1/workspaces/${enc(ws)}/roles`, { signal }));
}

export function createCustomRole(ws: string, name: string, rules: CustomRoleRule[]): Promise<CustomRole> {
  return api<CustomRole>(`/v1/workspaces/${enc(ws)}/roles`, { method: "POST", body: { name, rules } });
}

export function patchCustomRole(
  ws: string,
  roleId: string,
  body: { name?: string; rules?: CustomRoleRule[] },
): Promise<CustomRole> {
  return api<CustomRole>(`/v1/workspaces/${enc(ws)}/roles/${enc(roleId)}`, { method: "PATCH", body });
}

export function deleteCustomRole(ws: string, roleId: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/roles/${enc(roleId)}`, { method: "DELETE" });
}

export async function listServiceAccounts(ws: string, signal?: AbortSignal): Promise<ServiceAccount[]> {
  return itemsOf(await api<Page<ServiceAccount>>(`/v1/workspaces/${enc(ws)}/service_accounts`, { signal }));
}

export function createServiceAccount(ws: string, name: string, description?: string): Promise<ServiceAccount> {
  return api<ServiceAccount>(`/v1/workspaces/${enc(ws)}/service_accounts`, {
    method: "POST",
    body: description ? { name, description } : { name },
  });
}

export function patchServiceAccount(
  ws: string,
  id: string,
  body: { description?: string; status?: "active" | "disabled" },
): Promise<ServiceAccount> {
  return api<ServiceAccount>(`/v1/workspaces/${enc(ws)}/service_accounts/${enc(id)}`, { method: "PATCH", body });
}

export function deleteServiceAccount(ws: string, id: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/service_accounts/${enc(id)}`, { method: "DELETE" });
}

export async function listApiTokens(ws: string, saId: string, signal?: AbortSignal): Promise<ApiToken[]> {
  return itemsOf(
    await api<Page<ApiToken>>(`/v1/workspaces/${enc(ws)}/service_accounts/${enc(saId)}/tokens`, { signal }),
  );
}

export function createApiToken(ws: string, saId: string, name: string, expiresAt?: string): Promise<ApiTokenCreated> {
  const body: { name: string; expiresAt?: string } = { name };
  if (expiresAt) body.expiresAt = expiresAt;
  return api<ApiTokenCreated>(`/v1/workspaces/${enc(ws)}/service_accounts/${enc(saId)}/tokens`, {
    method: "POST",
    body,
  });
}

export function revokeApiToken(ws: string, saId: string, tokenId: string): Promise<void> {
  return api<void>(`/v1/workspaces/${enc(ws)}/service_accounts/${enc(saId)}/tokens/${enc(tokenId)}`, {
    method: "DELETE",
  });
}

export async function listSessions(signal?: AbortSignal): Promise<AuthSession[]> {
  return itemsOf(await api<Page<AuthSession>>("/v1/auth/sessions", { signal }));
}

export function revokeSession(sessionId: string): Promise<void> {
  return api<void>(`/v1/auth/sessions/${enc(sessionId)}`, { method: "DELETE" });
}
