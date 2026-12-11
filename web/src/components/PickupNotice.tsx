import type { BootstrapProvisioned } from "../api/types.js";
import { provisionedProjectName, provisionedWorkspaceName } from "../lib/provisioned.js";

export function PickupNotice({
  provisioned,
  onDismiss,
}: {
  provisioned: BootstrapProvisioned | null;
  onDismiss: () => void;
}) {
  if (!provisioned) {
    return (
      <div role="status" className="banner banner-degraded" aria-label="Bootstrap result">
        <span aria-hidden="true" className="banner-icon">
          ⓘ
        </span>
        <div>
          <strong>Bootstrap session created without provisioning</strong>
          <div className="banner-meta">
            <div>
              This Core version returned no provisioning report. Run{" "}
              <code>wftctl login --bootstrap-token</code> to create the default workspace,
              project, and workspace-admin binding.
            </div>
          </div>
          <button type="button" onClick={onDismiss}>
            Dismiss bootstrap notice
          </button>
        </div>
      </div>
    );
  }

  // Raw JSON from Core: guard against a truthy non-array before mapping.
  const report = Array.isArray(provisioned.report) ? provisioned.report : [];

  return (
    <div role="status" className="banner banner-success" aria-label="Bootstrap result">
      <span aria-hidden="true" className="banner-icon">
        ✓
      </span>
      <div>
        <strong>Bootstrap complete</strong>
        <div className="banner-meta">
          <div>
            Provisioned workspace <code>{provisionedWorkspaceName(provisioned)}</code>, project{" "}
            <code>{provisionedProjectName(provisioned)}</code>, and the workspace-admin binding.
          </div>
          {report.length > 0 ? (
            <ul className="provisioned-report">
              {report.map((entry, i) => (
                <li key={i}>{entry}</li>
              ))}
            </ul>
          ) : null}
          <div>
            Sign out, then run <code>wftctl login</code> to sign in as your admin user.
          </div>
        </div>
        <button type="button" onClick={onDismiss}>
          Dismiss bootstrap notice
        </button>
      </div>
    </div>
  );
}
