import { Link } from "react-router-dom";

export function TelemetryBanner() {
  return (
    <div className="telemetry-banner" role="note" aria-label="Telemetry notice">
      <span>
        Operational telemetry, not the audit chain (A2). Audit records: <Link to="/audit">Governance → Audit</Link>.
      </span>
    </div>
  );
}
