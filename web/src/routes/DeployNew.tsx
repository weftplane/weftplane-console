import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Problem } from "../api/client.js";
import { postRelease, resolveArtifact, searchDeployableArtifacts, type DeployRequest, type ResolveResponse, type ValueSource } from "../api/deploy.js";
import { SECRET_KEY_RE } from "../api/publish.js";
import { isParked, type ParkedDeploy } from "../api/rollback.js";
import type { Release, SearchResultRow } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useWorkspaces } from "../state/workspace.jsx";

interface ValueEntry {
  key: string;
  mode: "plain" | "secretKeyRef";
  value: string;
  secretName: string;
  secretKey: string;
}

function problemOf(err: unknown, fallback: string): Problem {
  return err instanceof Problem ? err : new Problem(0, fallback, err instanceof Error ? err.message : String(err));
}

function newValueEntry(): ValueEntry {
  return { key: "", mode: "plain", value: "", secretName: "", secretKey: "" };
}

export function DeployNewPage() {
  const { selected } = useWorkspaces();
  const wsName = selected?.name;
  const [artifacts, setArtifacts] = useState<SearchResultRow[]>([]);
  const [listProblem, setListProblem] = useState<Problem | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<SearchResultRow | null>(null);
  const [resolved, setResolved] = useState<ResolveResponse | null>(null);
  const [resolveProblem, setResolveProblem] = useState<Problem | null>(null);
  const [resolving, setResolving] = useState(false);
  const resolveSeq = useRef(0);

  const [project, setProject] = useState("");
  const [releaseName, setReleaseName] = useState("");
  const [replicas, setReplicas] = useState("");
  const [adapter, setAdapter] = useState("");
  const [serviceAccountName, setServiceAccountName] = useState("");
  const [values, setValues] = useState<ValueEntry[]>([]);
  const [submitProblem, setSubmitProblem] = useState<Problem | null>(null);
  const [localErrors, setLocalErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<Release | ParkedDeploy | null>(null);

  useEffect(() => {
    if (!wsName) {
      setArtifacts([]);
      return;
    }
    const controller = new AbortController();
    setListLoading(true);
    searchDeployableArtifacts(wsName, controller.signal)
      .then((doc) => {
        setArtifacts(doc.results ?? []);
        setListProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setArtifacts([]);
        setListProblem(problemOf(err, "catalog-search"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false);
      });
    return () => controller.abort();
  }, [wsName]);

  useEffect(
    () => () => {
      resolveSeq.current += 1;
    },
    [],
  );

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return artifacts;
    return artifacts.filter((a) => a.name.toLowerCase().includes(q) || a.type.toLowerCase().includes(q));
  }, [artifacts, filter]);

  const chooseArtifact = (row: SearchResultRow): void => {
    if (!wsName) return;
    const seq = ++resolveSeq.current;
    setPicked(row);
    setResolved(null);
    setResolveProblem(null);
    setOutcome(null);
    setReleaseName((prev) => prev || row.name);
    setResolving(true);
    resolveArtifact(wsName, { type: row.type, name: row.name, version: row.latest?.version })
      .then((doc) => {
        if (seq !== resolveSeq.current) return;
        setResolved(doc);
      })
      .catch((err: unknown) => {
        if (seq !== resolveSeq.current) return;
        setResolved(null);
        setResolveProblem(problemOf(err, "resolve"));
      })
      .finally(() => {
        if (seq === resolveSeq.current) setResolving(false);
      });
  };

  const pickerColumns: Array<Column<SearchResultRow>> = [
    { key: "type", header: "TYPE", cell: (a) => a.type },
    { key: "name", header: "NAME", cell: (a) => <strong>{a.name}</strong> },
    { key: "version", header: "LATEST VERSION", cell: (a) => (a.latest?.version ? <code>{a.latest.version}</code> : "—") },
    {
      key: "digest",
      header: "CATALOG DIGEST",
      cell: (a) => (a.latest?.digest ? <DigestChip digest={a.latest.digest} /> : "—"),
    },
    {
      key: "select",
      header: "",
      cell: (a) => (
        <button
          type="button"
          onClick={() => chooseArtifact(a)}
          aria-label={`Select artifact ${a.type}/${a.name}`}
          disabled={!wsName}
        >
          {picked?.id === a.id ? "Selected" : "Select"}
        </button>
      ),
    },
  ];

  const updateValue = (index: number, patch: Partial<ValueEntry>): void => {
    setValues((prev) => prev.map((v, i) => (i === index ? { ...v, ...patch } : v)));
  };

  const buildValues = (): { values: Record<string, ValueSource>; errors: string[] } => {
    const errors: string[] = [];
    const out: Record<string, ValueSource> = {};
    const seen = new Set<string>();
    values.forEach((entry, i) => {
      const key = entry.key.trim();
      if (!key) {
        errors.push(`Value ${i + 1} has no key`);
        return;
      }
      if (seen.has(key)) errors.push(`Value key "${key}" is duplicated`);
      seen.add(key);
      if (entry.mode === "plain") {
        if (entry.value.length > 4096) errors.push(`Value "${key}" exceeds 4096 characters`);
        out[key] = { value: entry.value };
      } else {
        const name = entry.secretName.trim();
        const secretKey = entry.secretKey.trim();
        if (!name) errors.push(`Value "${key}" secretKeyRef requires a secret name`);
        if (!secretKey) errors.push(`Value "${key}" secretKeyRef requires a secret key`);
        if (secretKey && !/^[-._a-zA-Z0-9]+$/.test(secretKey)) {
          errors.push(`Value "${key}" secretKeyRef key must match [-._a-zA-Z0-9]+`);
        }
        out[key] = { secretKeyRef: { name, key: secretKey } };
      }
    });
    return { values: out, errors };
  };

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (submitting) return;
    setSubmitProblem(null);
    setOutcome(null);
    const errors: string[] = [];
    if (!wsName) errors.push("Select a workspace before deploying");
    if (!picked || !resolved) errors.push("Select a catalog artifact and wait for digest resolution");
    if (!project.trim()) errors.push("Project is required");
    if (!releaseName.trim()) errors.push("Release name is required");
    let replicasNumber: number | undefined;
    if (replicas.trim() !== "") {
      const n = Number(replicas);
      if (!Number.isInteger(n) || n < 0 || n > 99) errors.push("Replicas must be an integer between 0 and 99");
      else replicasNumber = n;
    }
    const built = buildValues();
    errors.push(...built.errors);
    setLocalErrors(errors);
    if (errors.length > 0 || !wsName || !picked || !resolved) return;

    const body: DeployRequest = {
      project: project.trim(),
      name: releaseName.trim(),
      artifact: {
        type: picked.type,
        name: picked.name,
        digest: resolved.digest,
      },
    };
    if (replicasNumber !== undefined) body.target = { replicas: replicasNumber };
    const runtime: NonNullable<DeployRequest["runtime"]> = {};
    if (adapter) runtime.adapter = adapter;
    if (serviceAccountName.trim()) runtime.serviceAccountName = serviceAccountName.trim();
    if (Object.keys(runtime).length > 0) body.runtime = runtime;
    if (Object.keys(built.values).length > 0) body.values = built.values;

    setSubmitting(true);
    postRelease(wsName, body)
      .then((resp) => {
        setOutcome(resp);
        setSubmitProblem(null);
      })
      .catch((err: unknown) => setSubmitProblem(problemOf(err, "deploy")))
      .finally(() => setSubmitting(false));
  };

  const parked = outcome && isParked(outcome) ? outcome : null;
  const release = outcome && !isParked(outcome) ? outcome : null;

  return (
    <section aria-labelledby="deploy-new-title" className="page">
      <h1 id="deploy-new-title">Deploy new release</h1>
      <p className="muted">
        Pick a catalog artifact, resolve an immutable digest pin, then submit a DeployRequest. Admission is
        authoritative: Core and Gate enforce policy, quotas, and pinning at admission; the checks on this screen are
        advisory.
      </p>
      <p className="muted">
        <Link to="/deployments">Back to deployments</Link> ·{" "}
        <Link to="/catalog">Browse catalog</Link>
      </p>

      <section className="panel" aria-labelledby="artifact-picker-title">
        <h2 id="artifact-picker-title">1. Choose artifact</h2>
        {listProblem ? <ProblemBanner problem={listProblem} /> : null}
        {listLoading ? <p aria-live="polite">Loading catalog artifacts…</p> : null}
        <label>
          Filter artifacts{" "}
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="name or type"
            aria-label="Filter artifacts"
          />
        </label>
        <DataTable
          caption={`Deployable artifacts in workspace ${wsName ?? ""}`}
          columns={pickerColumns}
          rows={filtered}
          empty={wsName ? "No catalog artifacts match." : "Select a workspace to browse artifacts."}
        />
        {picked ? (
          <div className="panel" aria-live="polite">
            <h3>
              Selected: {picked.type}/{picked.name}
            </h3>
            {resolving ? <p>Resolving digest pin…</p> : null}
            {resolveProblem ? <ProblemBanner problem={resolveProblem} /> : null}
            {resolved ? (
              <dl className="kv">
                <dt>Pinned digest</dt>
                <dd>
                  <DigestChip digest={resolved.digest} />
                </dd>
                <dt>Version</dt>
                <dd>
                  <code>{resolved.version}</code>
                </dd>
                <dt>Repository</dt>
                <dd>
                  <code>{resolved.repo}</code>
                </dd>
                <dt>Policy state</dt>
                <dd>{resolved.policyState}</dd>
              </dl>
            ) : null}
            {picked.type === "mcp" ? (
              <p className="muted">
                MCP releases require an <code>mcp</code> source block; this form submits only the digest-pinned
                artifact, so Core may reject it as incomplete. Use the CLI or API for MCP source blocks.
              </p>
            ) : null}
          </div>
        ) : null}
      </section>

      <form className="panel stack-form" onSubmit={submit} aria-label="Deploy release form">
        <h2>2. Release configuration</h2>
        <div className="form-grid">
          <label>
            Project{" "}
            <input value={project} onChange={(e) => setProject(e.target.value)} placeholder="main" required />
          </label>
          <label>
            Release name{" "}
            <input value={releaseName} onChange={(e) => setReleaseName(e.target.value)} placeholder="my-release" required />
          </label>
          <label>
            Replicas (0–99, optional){" "}
            <input
              type="number"
              min={0}
              max={99}
              value={replicas}
              onChange={(e) => setReplicas(e.target.value)}
              placeholder="1"
            />
          </label>
          <label>
            Runtime adapter (optional){" "}
            <select value={adapter} onChange={(e) => setAdapter(e.target.value)}>
              <option value="">Core default</option>
              <option value="kagent">kagent</option>
              <option value="custom-agent">custom-agent</option>
            </select>
          </label>
          <label>
            Service account (optional){" "}
            <input
              value={serviceAccountName}
              onChange={(e) => setServiceAccountName(e.target.value)}
              placeholder="default"
            />
          </label>
        </div>

        <fieldset className="layers-fieldset">
          <legend>Values (optional)</legend>
          <p className="muted">
            Plain values are sent as written. Secret-key references name an existing Secret/key; the Console never
            resolves secrets or displays secret material.
          </p>
          {values.map((entry, index) => {
            const secretShapeWarning = entry.mode === "plain" && SECRET_KEY_RE.test(entry.key);
            return (
              <div className="layer-row panel" key={index}>
                <div className="form-row">
                  <label>
                    Value {index + 1} key{" "}
                    <input
                      aria-label={`Value ${index + 1} key`}
                      value={entry.key}
                      onChange={(e) => updateValue(index, { key: e.target.value })}
                      placeholder="model"
                    />
                  </label>
                  <label>
                    Value {index + 1} source{" "}
                    <select
                      aria-label={`Value ${index + 1} source`}
                      value={entry.mode}
                      onChange={(e) => updateValue(index, { mode: e.target.value as ValueEntry["mode"] })}
                    >
                      <option value="plain">plain value</option>
                      <option value="secretKeyRef">secretKeyRef</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => setValues((prev) => prev.filter((_, i) => i !== index))}
                    aria-label={`Remove value ${index + 1}`}
                  >
                    Remove value
                  </button>
                </div>
                {entry.mode === "plain" ? (
                  <label>
                    Value {index + 1} plain value{" "}
                    <input
                      aria-label={`Value ${index + 1} plain value`}
                      value={entry.value}
                      onChange={(e) => updateValue(index, { value: e.target.value })}
                    />
                  </label>
                ) : (
                  <div className="form-row">
                    <label>
                      Value {index + 1} secret name{" "}
                      <input
                        aria-label={`Value ${index + 1} secret name`}
                        value={entry.secretName}
                        onChange={(e) => updateValue(index, { secretName: e.target.value })}
                        placeholder="model-credentials"
                      />
                    </label>
                    <label>
                      Value {index + 1} secret key{" "}
                      <input
                        aria-label={`Value ${index + 1} secret key`}
                        value={entry.secretKey}
                        onChange={(e) => updateValue(index, { secretKey: e.target.value })}
                        placeholder="api-key"
                      />
                    </label>
                  </div>
                )}
                {secretShapeWarning ? (
                  <p className="banner banner-degraded" role="note">
                    Non-blocking warning: key "{entry.key}" looks secret-shaped. Prefer secretKeyRef; plain values
                    are sent to Core as written and are never resolved by the Console.
                  </p>
                ) : null}
              </div>
            );
          })}
          <button type="button" onClick={() => setValues((prev) => [...prev, newValueEntry()])}>
            Add value
          </button>
        </fieldset>

        {localErrors.length > 0 ? (
          <div role="alert" className="banner banner-problem">
            <ul>
              {localErrors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {submitProblem ? <ProblemBanner problem={submitProblem} /> : null}

        <div className="inline-actions">
          <button type="submit" disabled={submitting || !wsName || !resolved}>
            {submitting ? "Submitting…" : "Deploy release"}
          </button>
        </div>
      </form>

      {parked ? (
        <section className="panel" role="status" aria-labelledby="deploy-parked-title">
          <h2 id="deploy-parked-title">Parked pending approval</h2>
          <p>
            The release was written and is parked on a require-approval decision. Decision{" "}
            <code>{parked.decisionId}</code>
            {parked.ruleIds.length > 0 ? (
              <>
                {" "}
                — rules: <code>{parked.ruleIds.join(", ")}</code>
              </>
            ) : null}
            . <Link to="/approvals">Open the approvals inbox</Link>
          </p>
        </section>
      ) : null}

      {release ? (
        <section className="panel" role="status" aria-labelledby="deploy-success-title">
          <h2 id="deploy-success-title">Release created</h2>
          <dl className="kv">
            <dt>Release</dt>
            <dd>
              <Link to={`/deployments/${release.namespace}/${release.name}`}>
                {release.namespace}/{release.name}
              </Link>
            </dd>
            <dt>Revision</dt>
            <dd>{release.revision}</dd>
            <dt>Artifact</dt>
            <dd>
              {release.artifact.type}/{release.artifact.name} <DigestChip digest={release.artifact.digest} />
            </dd>
            {release.runtime?.adapter ? (
              <>
                <dt>Adapter</dt>
                <dd>{release.runtime.adapter}</dd>
              </>
            ) : null}
            {release.runtime?.replicas !== undefined ? (
              <>
                <dt>Replicas</dt>
                <dd>{release.runtime.replicas}</dd>
              </>
            ) : null}
          </dl>
          <p className="muted">
            Scale, rollback, and delete: rollback is available from the release detail timeline as a new revision.
            Scale and delete are not available from this Console page; use the CLI/API for those lifecycle actions.
          </p>
        </section>
      ) : null}
    </section>
  );
}
