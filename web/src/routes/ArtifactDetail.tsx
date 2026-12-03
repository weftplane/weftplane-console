import { useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { api, Problem } from "../api/client.js";
import type { ArtifactDetail, ArtifactVersion, Referral, SearchResultRow, Verification } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";

const CURATION_STEPS = ["community", "reviewed", "verified", "featured"] as const;

function VerificationPanel({ verification }: { verification: Verification | null | undefined }) {
  return (
    <div className="panel">
      <h2>Verification</h2>
      {verification ? (
        <dl className="kv">
          <dt>cosign</dt>
          <dd>{verification.cosign?.status}</dd>
          <dt>SBOM</dt>
          <dd>{verification.sbom?.digest ? <DigestChip digest={verification.sbom.digest} /> : "absent (recorded fact)"}</dd>
          <dt>provenance</dt>
          <dd>{verification.provenance ? "present" : "absent (recorded fact)"}</dd>
          <dt>verified at</dt>
          <dd>{verification.verifiedAt}</dd>
        </dl>
      ) : (
        <p className="muted">No verification record — absence is a recorded fact, shown not hidden.</p>
      )}
    </div>
  );
}

function CurationPanel({ status }: { status?: string }) {
  const idx = status ? CURATION_STEPS.indexOf(status as (typeof CURATION_STEPS)[number]) : 0;
  return (
    <div className="panel">
      <h2>Curation</h2>
      <p>
        Current: <strong>{status ?? "community"}</strong>
      </p>
      <ol className="curation-steps">
        {CURATION_STEPS.map((s, i) => (
          <li key={s} className={i <= idx ? "step-done" : "step-todo"}>
            {s}
            {s === "verified" ? " (requires approver/admin + cosign verified + policy clear + fresh scan)" : ""}
          </li>
        ))}
      </ol>
      <p className="muted">Transitions are server-enforced; this page renders status read-only.</p>
    </div>
  );
}

export function ArtifactDetailPage() {
  const { type, name } = useParams<{ type: string; name: string }>();
  const location = useLocation();
  const stateId = (location.state as { id?: string } | null)?.id;
  const [detail, setDetail] = useState<ArtifactDetail | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setLoading(true);
    (async () => {
      try {
        let id = stateId;
        if (!id) {
          const q = new URLSearchParams({ type: type ?? "", q: name ?? "", limit: "50" });
          const search = await api<{ results: SearchResultRow[] }>(`/v1/artifacts?${q}`, {
            signal: controller.signal,
          });
          const match = (search.results ?? []).find((r) => r.name === name && r.type === type);
          if (!match) {
            throw new Problem(404, "not-found", "not found or not visible");
          }
          id = match.id;
        }
        const doc = await api<ArtifactDetail>(`/v1/artifacts/${id}`, { signal: controller.signal });
        if (alive) {
          setDetail(doc);
          setProblem(null);
        }
      } catch (err) {
        if (!alive || controller.signal.aborted) return;
        setProblem(
          err instanceof Problem ? err : new Problem(0, "detail", err instanceof Error ? err.message : "failed"),
        );
        setDetail(null);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      controller.abort();
    };
  }, [stateId, type, name]);

  if (loading) {
    return (
      <section className="page">
        <p aria-live="polite">Loading artifact…</p>
      </section>
    );
  }
  if (problem) {
    return (
      <section className="page">
        <h1>{name}</h1>
        <ProblemBanner problem={problem} />
      </section>
    );
  }
  if (!detail) return null;

  const latest = detail.latestVersion;
  const versions = detail.versions ?? [];
  const referrals = detail.referrals ?? [];

  const versionColumns: Array<Column<ArtifactVersion>> = [
    { key: "version", header: "VERSION", cell: (v) => <code>{v.version}</code> },
    { key: "digest", header: "DIGEST", cell: (v) => <DigestChip digest={v.digest} /> },
    { key: "policy", header: "POLICY", cell: (v) => v.policyState ?? "—" },
    { key: "created", header: "CREATED", cell: (v) => v.createdAt ?? "—" },
    {
      key: "channels",
      header: "CHANNELS",
      cell: (v) => (v.channels && v.channels.length > 0 ? v.channels.join(", ") : "—"),
    },
  ];

  const referralColumns: Array<Column<Referral>> = [
    { key: "kind", header: "KIND", cell: (r) => r.kind },
    { key: "name", header: "NAME", cell: (r) => r.name },
    { key: "requested", header: "REQUESTED", cell: (r) => <code>{r.version ?? r.digest ?? "—"}</code> },
    {
      key: "resolved",
      header: "RESOLVED DIGEST",
      cell: (r) => (r.resolvedDigest ? <DigestChip digest={r.resolvedDigest} /> : <span className="cond-false">missing</span>),
    },
  ];

  return (
    <section aria-labelledby="artifact-title" className="page">
      <p className="crumbs">
        <a href="/catalog">Catalog</a> / {detail.type} / {detail.name}
        {detail.deprecated ? <span className="tag tag-warn">deprecated</span> : null}
      </p>
      <h1 id="artifact-title">
        {detail.type}/{detail.name}
      </h1>
      {detail.description ? <p>{detail.description}</p> : null}
      <div className="grid-2">
        <div className="panel">
          <h2>Latest version</h2>
          {latest ? (
            <dl className="kv">
              <dt>version</dt>
              <dd>
                <code>{latest.version}</code>
              </dd>
              <dt>digest</dt>
              <dd>
                <DigestChip digest={latest.digest} />
              </dd>
              {latest.manifestMediaType ? (
                <>
                  <dt>manifest</dt>
                  <dd>
                    <code>{latest.manifestMediaType}</code>
                  </dd>
                </>
              ) : null}
            </dl>
          ) : (
            <p className="muted">No published versions.</p>
          )}
          {latest ? (
            <p className="muted">
              Pull is not a Console feature (browsers take no artifact downloads):
              <br />
              <code>wftctl pull {detail.type} {detail.name} --digest {latest.digest}</code>
            </p>
          ) : null}
        </div>
        <VerificationPanel verification={detail.verification} />
        <CurationPanel status={detail.curation?.status} />
        <div className="panel">
          <h2>Descriptor</h2>
          {detail.descriptor ? (
            <details>
              <summary>descriptor JSON</summary>
              <pre className="code-block">{JSON.stringify(detail.descriptor, null, 2)}</pre>
            </details>
          ) : (
            <p className="muted">Not fetched (catalog-only mode or absent).</p>
          )}
          {detail.readme ? (
            <details>
              <summary>README (rendered as plain text)</summary>
              <pre className="code-block">{detail.readme}</pre>
            </details>
          ) : null}
        </div>
      </div>
      <h2>Versions</h2>
      <DataTable caption="Artifact versions" columns={versionColumns} rows={versions} empty="No versions visible." />
      <h2>Referrals</h2>
      <DataTable caption="Artifact referrals" columns={referralColumns} rows={referrals} empty="No referrals." />
    </section>
  );
}
