import type { BootstrapProvisioned } from "../api/types.js";

export function provisionedWorkspaceName(provisioned: BootstrapProvisioned): string {
  return provisioned.workspace?.name ?? "default";
}

export function provisionedProjectName(provisioned: BootstrapProvisioned): string {
  return provisioned.project?.name ?? "default";
}
