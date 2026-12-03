import { Link } from "react-router-dom";
import { DataTable, type Column } from "../components/DataTable.js";
import { RECORDED_AT, recordedPacks, type RecordedPack, type RecordedRule } from "../data/recordedPolicies.js";

const RULE_COLUMNS: Array<Column<RecordedRule>> = [
  { key: "id", header: "ID", cell: (r) => <code>{r.id}</code> },
  { key: "expression", header: "CEL", cell: (r) => <code>{r.expression}</code> },
  { key: "action", header: "ACTION", cell: (r) => <strong>{r.action}</strong> },
  { key: "severity", header: "SEVERITY", cell: (r) => r.severity },
  { key: "message", header: "MESSAGE", cell: (r) => r.message },
  {
    key: "approval",
    header: "APPROVAL",
    cell: (r) =>
      r.approval ? (
        <span>
          {r.approval.approvalsRequired} required ·{" "}
          {r.approval.approvers.map((a) => `${a.type}:${a.id}`).join(", ")} · expires {r.approval.expiry}
        </span>
      ) : (
        "—"
      ),
  },
];

function PackBlock({ pack }: { pack: RecordedPack }) {
  return (
    <div className="panel">
      <h2>
        {pack.name} <span className="muted">mode {pack.mode}</span>
      </h2>
      <p className="muted">Recorded snapshot — read-only; enforcement is Gate-side, never this page.</p>
      <DataTable caption={`Rules in ${pack.name}`} columns={RULE_COLUMNS} rows={pack.rules} empty="No rules." />
    </div>
  );
}

export function PolicyPacksPage() {
  return (
    <section aria-labelledby="policies-title" className="page">
      <h1 id="policies-title">Policy packs</h1>
      <p className="muted">
        Recorded snapshot of the gate policy ConfigMap ({RECORDED_AT}) — read-only. The console has no
        policy-authoring surface: apply policy changes via the operator, out of band; CEL authoring is
        not available here.
      </p>
      <p>
        Live Gate outcomes: <Link to="/policies/decisions">decision records</Link> · hash-chain verification on{" "}
        <Link to="/audit">Audit</Link>.
      </p>
      {recordedPacks.map((pack) => (
        <PackBlock key={pack.name} pack={pack} />
      ))}
    </section>
  );
}
