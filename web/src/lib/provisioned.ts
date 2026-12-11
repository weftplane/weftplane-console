import type { BootstrapProvisioned, ProvisionedReportEntry } from "../api/types.js";

// Provisioned values are passed through verbatim from Core, so accept either a
// scalar or an object carrying the usual identifying fields.
export function scalarLabel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["name", "displayName", "workspace", "project", "id"]) {
      const candidate = obj[key];
      if (typeof candidate === "string" && candidate.trim()) return candidate;
    }
  }
  return undefined;
}

export function provisionedWorkspaceName(provisioned: BootstrapProvisioned): string {
  return scalarLabel(provisioned.workspace) ?? "default";
}

export function reportEntryLabel(entry: ProvisionedReportEntry): string {
  if (typeof entry === "string") return entry;
  const resource = scalarLabel(entry.resource) ?? scalarLabel(entry.kind);
  const name = scalarLabel(entry.name) ?? scalarLabel(entry.id);
  const subject = [resource, name].filter(Boolean).join(" ");
  const action = typeof entry.action === "string" ? entry.action : typeof entry.status === "string" ? entry.status : undefined;
  const detail = typeof entry.detail === "string" ? entry.detail : typeof entry.message === "string" ? entry.message : undefined;
  const head = [subject, action].filter(Boolean).join(" ");
  return [head, detail].filter(Boolean).join(" — ") || "step recorded";
}
