import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { DataTable, type Column } from "../components/DataTable.js";
import { RECORDED_AT, recordedPacks, type RecordedPack, type RecordedRule } from "../data/recordedPolicies.js";
import {
  BASELINE_RULES,
  BUILTIN_SNIPPETS,
  CEL_ENVIRONMENT,
  PACK_ACTIONS,
  PACK_MODES,
  PACK_SCOPE_KINDS,
  PLANNED_SNIPPETS,
  buildPackDocument,
  defaultPackDraft,
  type BaselineRule,
  type PackAction,
  type PackDraft,
  type PackMode,
  type PackRuleDraft,
  type PackScopeKind,
} from "../data/policyTemplates.js";
import { validateCel } from "../lib/cel.js";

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
        <span>{pack.name}</span> <span className="muted">mode {pack.mode}</span>
      </h2>
      <p className="muted">Recorded snapshot — read-only; enforcement is Gate-side, never this page.</p>
      <DataTable caption={`Rules in ${pack.name}`} columns={RULE_COLUMNS} rows={pack.rules} empty="No rules." />
    </div>
  );
}

const BASELINE_COLUMNS: Array<Column<BaselineRule>> = [
  { key: "id", header: "RULE ID", cell: (r) => <code>{r.id}</code> },
  { key: "summary", header: "SUMMARY", cell: (r) => r.summary },
];

function nextRuleId(rules: PackRuleDraft[]): string {
  let n = rules.length + 1;
  const existing = new Set(rules.map((r) => r.id));
  while (existing.has(`gate.user.rule-${n}`)) n += 1;
  return `gate.user.rule-${n}`;
}

function validatePackDraft(draft: PackDraft): string[] {
  const errors: string[] = [];
  if (!draft.name.trim()) errors.push("Pack name is required");
  if (!draft.namespace.trim()) errors.push("Namespace is required");
  if (draft.workspaces.split(",").map((s) => s.trim()).filter(Boolean).length === 0) {
    errors.push("At least one scope workspace is required");
  }
  if (draft.kinds.length === 0) errors.push("Select at least one scope kind");
  try {
    const selector: unknown = JSON.parse(draft.selector || "{}");
    if (!selector || typeof selector !== "object" || Array.isArray(selector)) {
      errors.push("Scope selector must be a JSON object");
    }
  } catch {
    errors.push("Scope selector must be valid JSON");
  }
  if (draft.rules.length === 0) errors.push("At least one rule is required");
  const seenIds = new Set<string>();
  draft.rules.forEach((rule, i) => {
    const label = rule.id.trim() || `rule ${i + 1}`;
    if (!rule.id.trim() || !rule.id.includes(".")) {
      errors.push(`Rule ${i + 1}: ID must be non-empty reverse-DNS dotted`);
    } else if (seenIds.has(rule.id)) {
      errors.push(`Rule ${label}: duplicate rule ID`);
    }
    seenIds.add(rule.id);
    const cel = validateCel(rule.expression);
    if (!cel.ok) errors.push(`Rule ${label}: CEL syntax error: ${cel.error}`);
    if (!rule.message.trim()) errors.push(`Rule ${label}: message is required`);
  });
  return errors;
}

export function PolicyPacksPage() {
  const [draft, setDraft] = useState<PackDraft>(() => defaultPackDraft());
  const [activeRule, setActiveRule] = useState(0);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  const activeIndex = Math.min(activeRule, Math.max(0, draft.rules.length - 1));
  const packErrors = useMemo(() => validatePackDraft(draft), [draft]);
  const packJson = useMemo(() => JSON.stringify(buildPackDocument(draft), null, 2), [draft]);

  const updateRule = (index: number, patch: Partial<PackRuleDraft>): void => {
    setDraft((prev) => ({
      ...prev,
      rules: prev.rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)),
    }));
  };

  const insertSnippet = (expression: string): void => {
    setDraft((prev) => {
      if (prev.rules.length === 0) {
        return {
          ...prev,
          rules: [
            {
              id: nextRuleId(prev.rules),
              expression,
              action: "deny",
              message: "",
            },
          ],
        };
      }
      const index = Math.min(activeRule, prev.rules.length - 1);
      return {
        ...prev,
        rules: prev.rules.map((rule, i) => {
          if (i !== index) return rule;
          const current = rule.expression.trim();
          return { ...rule, expression: current ? `${current} && ${expression}` : expression };
        }),
      };
    });
  };

  const addRule = (): void => {
    const index = draft.rules.length;
    setDraft((prev) => {
      const next: PackRuleDraft = {
        id: nextRuleId(prev.rules),
        expression: "wp.digestPinned()",
        action: "deny",
        message: "",
      };
      return { ...prev, rules: [...prev.rules, next] };
    });
    setActiveRule(index);
  };

  const removeRule = (index: number): void => {
    setDraft((prev) => ({ ...prev, rules: prev.rules.filter((_, i) => i !== index) }));
    setActiveRule((prev) => (prev >= index ? Math.max(0, prev - 1) : prev));
  };

  const copyPack = (): void => {
    if (!navigator.clipboard?.writeText) {
      setCopyStatus("Clipboard unavailable — select the JSON preview to copy manually.");
      return;
    }
    void navigator.clipboard
      .writeText(packJson)
      .then(() => setCopyStatus("Pack JSON copied."))
      .catch(() => setCopyStatus("Copy failed — select the JSON preview to copy manually."));
  };

  return (
    <section aria-labelledby="policies-title" className="page">
      <h1 id="policies-title">Policy packs</h1>
      <p className="muted">
        Author policy packs locally with the Gate <code>{CEL_ENVIRONMENT}</code> CEL environment, validate CEL
        syntax in the browser, and preview the AgentPolicy document. Enforcement is always Gate-side, never this
        page. Persisting packs is disabled: Core has no policy CRUD proxy yet (OQ-console-01), so apply policy
        changes via the operator, out of band.
      </p>
      <p>
        Live Gate outcomes: <Link to="/policies/decisions">decision records</Link> · hash-chain verification on{" "}
        <Link to="/audit">Audit</Link>.
      </p>

      <section className="panel" aria-labelledby="pack-editor-title">
        <h2 id="pack-editor-title">Pack authoring (local draft)</h2>
        <p className="muted">
          CEL environment: <code>{CEL_ENVIRONMENT}</code>. Validation is parse/syntax only — expressions are never
          evaluated in the browser; Gate remains authoritative. Editor state is local and read-only to Core until a
          policy CRUD proxy exists.
        </p>
        <form className="stack-form" onSubmit={(e) => e.preventDefault()} aria-label="Policy pack draft editor">
          <div className="form-grid">
            <label>
              Pack name{" "}
              <input
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder="acme-deploy-guard"
              />
            </label>
            <label>
              Namespace{" "}
              <input
                value={draft.namespace}
                onChange={(e) => setDraft({ ...draft, namespace: e.target.value })}
                placeholder="wp-acme"
              />
            </label>
            <label>
              Scope workspaces (comma-separated){" "}
              <input
                value={draft.workspaces}
                onChange={(e) => setDraft({ ...draft, workspaces: e.target.value })}
                placeholder="acme"
              />
            </label>
            <label>
              Enforcement mode{" "}
              <select
                value={draft.mode}
                onChange={(e) => setDraft({ ...draft, mode: e.target.value as PackMode })}
              >
                {PACK_MODES.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Selector (JSON object){" "}
              <input
                value={draft.selector}
                onChange={(e) => setDraft({ ...draft, selector: e.target.value })}
                placeholder="{}"
              />
            </label>
          </div>
          <fieldset className="bundle-fields">
            <legend>Scope kinds</legend>
            {PACK_SCOPE_KINDS.map((kind) => (
              <label key={kind} className="checkbox-label">
                <input
                  type="checkbox"
                  checked={draft.kinds.includes(kind)}
                  onChange={(e) => {
                    const next = e.target.checked
                      ? ([...draft.kinds, kind] as PackScopeKind[])
                      : draft.kinds.filter((k) => k !== kind);
                    setDraft({ ...draft, kinds: next });
                  }}
                />{" "}
                {kind}
              </label>
            ))}
          </fieldset>

          <div className="inline-actions">
            <button type="button" onClick={addRule}>
              Add rule
            </button>
            <label>
              Target rule for snippet insert{" "}
              <select value={activeIndex} onChange={(e) => setActiveRule(Number(e.target.value))}>
                {draft.rules.length === 0 ? <option value={0}>no rules</option> : null}
                {draft.rules.map((rule, i) => (
                  <option key={i} value={i}>
                    Rule {i + 1}: {rule.id || "(unnamed)"}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {draft.rules.map((rule, index) => {
            const cel = validateCel(rule.expression);
            return (
              <div className="layer-row panel" key={index}>
                <div className="form-row">
                  <label>
                    Rule {index + 1} ID{" "}
                    <input
                      aria-label={`Rule ${index + 1} ID`}
                      value={rule.id}
                      onChange={(e) => updateRule(index, { id: e.target.value })}
                      placeholder="gate.signing.require-cosign"
                    />
                  </label>
                  <label>
                    Rule {index + 1} action{" "}
                    <select
                      aria-label={`Rule ${index + 1} action`}
                      value={rule.action}
                      onChange={(e) => updateRule(index, { action: e.target.value as PackAction })}
                    >
                      {PACK_ACTIONS.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => removeRule(index)}
                    aria-label={`Remove rule ${index + 1}`}
                  >
                    Remove rule
                  </button>
                </div>
                <label>
                  Rule {index + 1} CEL expression
                  <textarea
                    rows={2}
                    value={rule.expression}
                    onChange={(e) => updateRule(index, { expression: e.target.value })}
                    spellCheck={false}
                    className="code-input"
                  />
                </label>
                {cel.ok ? (
                  <p className="cel-ok" aria-live="polite">
                    CEL syntax OK (parse-only; never evaluated in browser)
                  </p>
                ) : (
                  <p className="cel-error" role="alert">
                    CEL syntax error: {cel.error}
                  </p>
                )}
                <label>
                  Rule {index + 1} message
                  <input
                    value={rule.message}
                    onChange={(e) => updateRule(index, { message: e.target.value })}
                    placeholder="Human-readable denial reason"
                  />
                </label>
              </div>
            );
          })}

          {packErrors.length > 0 ? (
            <div role="alert" className="banner banner-problem">
              <div>
                <strong>Pack validation issues</strong>
                <ul>
                  {packErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            </div>
          ) : (
            <p className="cel-ok">Pack draft passes local parse/shape checks.</p>
          )}

          <section aria-labelledby="builtin-snippets-title">
            <h3 id="builtin-snippets-title">
              Built-in CEL snippets <span className="muted">({CEL_ENVIRONMENT})</span>
            </h3>
            <p className="muted">Only functions registered in Gate's current CEL environment can be inserted.</p>
            <ul className="snippet-list">
              {BUILTIN_SNIPPETS.map((snippet) => (
                <li key={snippet.name}>
                  <div>
                    <code>{snippet.signature}</code> → <code>{snippet.returns}</code>
                    <span className="muted"> — {snippet.description}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => insertSnippet(snippet.example)}
                    aria-label={`Insert ${snippet.name} into rule ${activeIndex + 1}`}
                  >
                    Insert
                  </button>
                </li>
              ))}
            </ul>
            <h4 id="planned-snippets-title">Planned built-ins (not yet implemented by Gate)</h4>
            <p className="muted">
              Documented for planning only — these functions are not registered in Gate and are not insertable;
              expressions using them fail Gate-side.
            </p>
            <ul className="snippet-list" aria-labelledby="planned-snippets-title">
              {PLANNED_SNIPPETS.map((snippet) => (
                <li key={snippet.name}>
                  <div>
                    <code>{snippet.signature}</code> → <code>{snippet.returns}</code>
                    <span className="muted"> — {snippet.description}</span>
                  </div>
                  <button type="button" disabled aria-label={`${snippet.name} is planned and not insertable`}>
                    Planned
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <div className="inline-actions">
            <button type="button" onClick={copyPack}>
              Copy pack JSON
            </button>
            <button type="button" disabled title="Core has no policy CRUD proxy yet (OQ-console-01)">
              Save pack (disabled)
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(defaultPackDraft());
                setActiveRule(0);
                setCopyStatus(null);
              }}
            >
              Reset example pack
            </button>
          </div>
          <p id="policy-persist-note" className="muted">
            Persist is disabled: Core has no policy CRUD proxy yet (OQ-console-01). Apply packs through the operator
            outside this Console.
          </p>
          {copyStatus ? (
            <p role="status" className="muted">
              {copyStatus}
            </p>
          ) : null}
          <div className="field-block">
            <p id="pack-json-preview-label" className="field-label">
              Pack JSON preview
            </p>
            <pre className="code-block" aria-describedby="pack-json-preview-label" tabIndex={0}>
              {packJson}
            </pre>
          </div>
        </form>
      </section>

      <section aria-labelledby="baseline-rules-title">
        <h2 id="baseline-rules-title">Gate baseline rules</h2>
        <p className="muted">
          Baseline invariants are enforced in every mode and cannot be disabled by a pack; denials cite their{" "}
          <code>gate.baseline.*</code> rule IDs.
        </p>
        <DataTable
          caption="Gate baseline rules"
          columns={BASELINE_COLUMNS}
          rows={BASELINE_RULES}
          empty="No baseline rules."
        />
      </section>

      <section aria-labelledby="recorded-packs-title">
        <h2 id="recorded-packs-title">Recorded snapshot</h2>
        <p className="muted">
          Recorded snapshot of the gate policy ConfigMap ({RECORDED_AT}) — read-only display data, never a source of
          enforcement truth. Apply policy changes via the operator.
        </p>
        {recordedPacks.map((pack) => (
          <PackBlock key={pack.name} pack={pack} />
        ))}
      </section>
    </section>
  );
}
