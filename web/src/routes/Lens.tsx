import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { vizSeriesVar } from "@weftplane/design-tokens";
import { Problem } from "../api/client.js";
import {
  getTrace,
  queryCostRollup,
  queryDeployEvents,
  queryReconciliation,
  queryTokenUsage,
  queryTraces,
  type CostGroup,
  type DeployEvent,
  type GroupBy,
  type LensSpan,
  type ReconciliationRow,
  type UsageGroup,
} from "../api/lens.js";
import type { Release } from "../api/types.js";
import { BarSeries } from "../components/viz/BarSeries.js";
import { ChartFrame } from "../components/viz/ChartFrame.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { TelemetryBanner } from "../components/TelemetryBanner.js";
import { useReleases } from "./Deployments.js";
import { useWorkspaces } from "../state/workspace.jsx";

const RANGE_MS: Record<string, number> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 };

function fmtDuration(ns: string): string {
  const n = Number(ns);
  if (!Number.isFinite(n)) return "—";
  if (n < 1_000) return `${n}ns`;
  if (n < 1_000_000) return `${(n / 1_000).toFixed(1)}µs`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}ms`;
  return `${(n / 1_000_000_000).toFixed(2)}s`;
}

function fmtMicros(micros: string, currency: string): string {
  const n = Number(micros);
  if (!Number.isFinite(n)) return "—";
  return `${currency === "USD" ? "$" : `${currency} `}${(n / 1_000_000).toFixed(2)}`;
}

function isErr(s: LensSpan): boolean {
  return s.statusCode === 2 || s.errorType !== "";
}

function useLensData<T>(run: (ws: string, signal: AbortSignal) => Promise<T>, wsName: string | undefined, key: string): {
  data: T | null;
  problem: Problem | null;
  loading: boolean;
} {
  const [data, setData] = useState<T | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!wsName) return;
    const controller = new AbortController();
    setLoading(true);
    run(wsName, controller.signal)
      .then((d) => {
        setData(d);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(err instanceof Problem ? err : new Problem(0, "lens", String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsName, key]);
  return { data, problem, loading };
}

function LensShell(props: { title: string; children: ReactNode; problem?: Problem | null; loading?: boolean }) {
  return (
    <section aria-labelledby="lens-title" className="page">
      <h1 id="lens-title">{props.title}</h1>
      <TelemetryBanner />
      <nav aria-label="Lens views" className="subnav">
        <Link to="/lens/traces">Traces</Link>
        <Link to="/lens/usage">Usage</Link>
        <Link to="/lens/cost">Cost</Link>
        <Link to="/lens/reconciliation">Reconciliation</Link>
        <Link to="/lens/deploy-events">Deploy events</Link>
      </nav>
      {props.problem ? <ProblemBanner problem={props.problem} /> : null}
      {props.loading ? <p className="muted">Loading…</p> : props.children}
    </section>
  );
}

interface TraceRow {
  traceId: string;
  root: string;
  spans: number;
  durationNs: string;
  errored: boolean;
  model: string;
}

export function LensTracesPage() {
  const { selected } = useWorkspaces();
  const [filters, setFilters] = useState({ name: "", model: "", range: "24h" });
  const [submitted, setSubmitted] = useState(filters);
  const start = useMemo(() => new Date(Date.now() - (RANGE_MS[submitted.range] ?? RANGE_MS["24h"])).toISOString(), [submitted]);
  const key = `${submitted.name}|${submitted.model}|${start}`;
  const { data, problem, loading } = useLensData(
    (ws, signal) => queryTraces(ws, { start, name: submitted.name || undefined, model: submitted.model || undefined, pageSize: 1000 }, signal),
    selected?.name,
    key,
  );
  const rows = useMemo<TraceRow[]>(() => {
    const byTrace = new Map<string, LensSpan[]>();
    for (const s of data?.spans ?? []) {
      const list = byTrace.get(s.traceId) ?? [];
      list.push(s);
      byTrace.set(s.traceId, list);
    }
    return [...byTrace.entries()].map(([traceId, spans]) => {
      const root = spans.find((s) => s.parentSpanId === "") ?? spans[0];
      const total = spans.reduce((acc, s) => acc + Number(s.durationNs || 0), 0);
      return {
        traceId,
        root: root?.name ?? traceId,
        spans: spans.length,
        durationNs: String(total),
        errored: spans.some(isErr),
        model: spans.map((s) => s.model).find(Boolean) ?? "",
      };
    });
  }, [data]);
  const columns: Array<Column<TraceRow>> = [
    { key: "root", header: "TRACE", cell: (r) => <Link to={`/lens/traces/${r.traceId}`}>{r.root}</Link> },
    { key: "id", header: "TRACE ID", cell: (r) => <code>{r.traceId.slice(0, 16)}…</code> },
    { key: "spans", header: "SPANS", cell: (r) => r.spans },
    { key: "dur", header: "DURATION", cell: (r) => fmtDuration(r.durationNs) },
    { key: "model", header: "MODEL", cell: (r) => r.model || "—" },
    {
      key: "status",
      header: "STATUS",
      cell: (r) => (r.errored ? <span className="step-failed">error</span> : <span className="step-done">ok</span>),
    },
  ];
  return (
    <LensShell title="Traces" problem={problem} loading={loading}>
      <form
        className="filter-row"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted({ ...filters });
        }}
      >
        <label>
          Span name{" "}
          <input value={filters.name} onChange={(e) => setFilters({ ...filters, name: e.target.value })} placeholder="agent.run" />
        </label>
        <label>
          Model{" "}
          <input value={filters.model} onChange={(e) => setFilters({ ...filters, model: e.target.value })} placeholder="claude" />
        </label>
        <label>
          Range{" "}
          <select value={filters.range} onChange={(e) => setFilters({ ...filters, range: e.target.value })}>
            <option value="1h">last hour</option>
            <option value="24h">last 24h</option>
            <option value="7d">last 7d</option>
          </select>
        </label>
        <button type="submit">Search</button>
      </form>
      <DataTable
        caption="Traces"
        columns={columns}
        rows={rows}
        empty="No spans in range — telemetry may not be configured. See Lens OTLP ingest bindings in the Administration manual."
      />
    </LensShell>
  );
}

const W = 100;

export function LensTraceDetailPage() {
  const { traceId } = useParams();
  const { selected } = useWorkspaces();
  const { data, problem, loading } = useLensData((ws, signal) => getTrace(ws, traceId ?? "", signal), selected?.name, traceId ?? "");
  const spans = useMemo(() => [...(data?.spans ?? [])].sort((a, b) => a.ts.localeCompare(b.ts) || a.spanId.localeCompare(b.spanId)), [data]);
  const depthOf = useMemo(() => {
    const byId = new Map(spans.map((s) => [s.spanId, s]));
    const depth = new Map<string, number>();
    for (const s of spans) {
      let d = 0;
      let cur = s;
      const seen = new Set<string>();
      while (cur.parentSpanId && byId.has(cur.parentSpanId) && !seen.has(cur.spanId)) {
        seen.add(cur.spanId);
        cur = byId.get(cur.parentSpanId)!;
        d += 1;
      }
      depth.set(s.spanId, d);
    }
    return depth;
  }, [spans]);
  const t0 = spans.length ? Date.parse(spans[0].ts) : 0;
  const tEnd = spans.reduce((acc, s) => Math.max(acc, Date.parse(s.ts) + Number(s.durationNs || 0)), t0);
  const span = Math.max(tEnd - t0, 1);
  return (
    <LensShell title={`Trace ${traceId?.slice(0, 16)}…`} problem={problem} loading={loading}>
      <ol className="wfp-viz-bars waterfall" role="list">
        {spans.map((s) => {
          const off = ((Date.parse(s.ts) - t0) / span) * W;
          const width = Math.max((Number(s.durationNs || 0) / span) * W, 0.5);
          const depth = Math.min(depthOf.get(s.spanId) ?? 0, 8);
          return (
            <li key={s.spanId}>
              <span className={`wfp-viz-bar-label wfp-depth-${depth}`}>
                {s.name}
                {isErr(s) ? <span className="step-failed"> (error)</span> : null}
              </span>
              <svg className="wfp-viz-bar-track" viewBox={`0 0 ${W} 10`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <rect className="wfp-viz-bar-track-bg" x="0" y="0" width={W} height="10" />
                <rect x={off.toFixed(2)} y="1" width={width.toFixed(2)} height="8" fill={vizSeriesVar(isErr(s) ? 4 : 0)} />
              </svg>
              <span className="wfp-viz-bar-value">{fmtDuration(s.durationNs)}</span>
            </li>
          );
        })}
      </ol>
      {spans.length === 0 ? <p className="muted">No spans for this trace.</p> : null}
    </LensShell>
  );
}

const GROUP_LABEL: Record<GroupBy, (g: { projectId?: string; releaseDigest: string; day: string; model?: string }) => string> = {
  model: (g) => g.model || "—",
  day: (g) => g.day,
  release: (g) => g.releaseDigest.slice(7, 19),
  project: (g) => g.projectId?.slice(0, 8) ?? "—",
};

export function LensUsagePage() {
  const { selected } = useWorkspaces();
  const [groupBy, setGroupBy] = useState<GroupBy[]>(["model"]);
  const { data, problem, loading } = useLensData(
    (ws, signal) => queryTokenUsage(ws, { groupBy }, signal),
    selected?.name,
    groupBy.join(","),
  );
  const groups: UsageGroup[] = data?.groups ?? [];
  const labeler = (g: UsageGroup): string => GROUP_LABEL[groupBy[0] ?? "model"](g);
  const chartData = groups.map((g) => ({ label: labeler(g), value: Number(g.tokensIn) }));
  return (
    <LensShell title="Token usage" problem={problem} loading={loading}>
      <form className="filter-row" onSubmit={(e) => e.preventDefault()}>
        <fieldset>
          <legend>Group by</legend>
          {(["model", "day", "release", "project"] as const).map((g) => (
            <label key={g}>
              <input
                type="checkbox"
                checked={groupBy.includes(g)}
                onChange={(e) => setGroupBy(e.target.checked ? [...groupBy, g] : groupBy.filter((x) => x !== g))}
              />{" "}
              {g}
            </label>
          ))}
        </fieldset>
      </form>
      <ChartFrame
        title="Token usage (input tokens)"
        description={groupBy.join(" / ")}
        table={{ head: ["group", "tokens in", "tokens out", "records"], rows: groups.map((g) => [labeler(g), g.tokensIn, g.tokensOut, g.records]) }}
      >
        <BarSeries data={chartData} format={(v) => `${v.toLocaleString()} tok`} />
      </ChartFrame>
    </LensShell>
  );
}

export function LensCostPage() {
  const { selected } = useWorkspaces();
  const [groupBy, setGroupBy] = useState<GroupBy[]>(["day"]);
  const { data, problem, loading } = useLensData(
    (ws, signal) => queryCostRollup(ws, { groupBy }, signal),
    selected?.name,
    groupBy.join(","),
  );
  const groups: CostGroup[] = data?.groups ?? [];
  const currency = groups[0]?.currency ?? "USD";
  const chartData = groups.map((g) => ({ label: GROUP_LABEL[groupBy[0] ?? "day"](g), value: Number(g.costMicros) }));
  return (
    <LensShell title="Cost rollups" problem={problem} loading={loading}>
      <form className="filter-row" onSubmit={(e) => e.preventDefault()}>
        <fieldset>
          <legend>Group by</legend>
          {(["day", "release", "project"] as const).map((g) => (
            <label key={g}>
              <input
                type="checkbox"
                checked={groupBy.includes(g)}
                onChange={(e) => setGroupBy(e.target.checked ? [...groupBy, g] : groupBy.filter((x) => x !== g))}
              />{" "}
              {g}
            </label>
          ))}
        </fieldset>
      </form>
      <ChartFrame
        title={`Cost (${currency})`}
        description={groupBy.join(" / ")}
        table={{ head: ["group", "cost", "records"], rows: groups.map((g) => [GROUP_LABEL[groupBy[0] ?? "day"](g), fmtMicros(g.costMicros, g.currency), g.records]) }}
      >
        <BarSeries data={chartData} format={(v) => fmtMicros(String(v), currency)} />
      </ChartFrame>
      <p className="muted">Unpriced rows are excluded, not zeroed (cost is never invented).</p>
    </LensShell>
  );
}

function fmtIntString(v: string): string {
  if (!v) return "—";
  try {
    return BigInt(v).toLocaleString("en-US");
  } catch {
    return v;
  }
}

export function LensReconciliationPage() {
  const { selected } = useWorkspaces();
  const [form, setForm] = useState({ releaseDigest: "", start: "", end: "" });
  const [submitted, setSubmitted] = useState<{ releaseDigest: string; start: string; end: string; at: number } | null>(null);
  const [rows, setRows] = useState<ReconciliationRow[]>([]);
  const [nextToken, setNextToken] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const wsName = selected?.name;
  const key = submitted ? `${wsName ?? ""}|${submitted.releaseDigest}|${submitted.start}|${submitted.end}|${submitted.at}` : "";

  useEffect(() => {
    if (!wsName || !submitted) return;
    const controller = new AbortController();
    setLoading(true);
    queryReconciliation(
      wsName,
      {
        releaseDigest: submitted.releaseDigest,
        start: submitted.start || undefined,
        end: submitted.end || undefined,
        pageSize: 100,
      },
      controller.signal,
    )
      .then((page) => {
        setRows(page.rows);
        setNextToken(page.nextPageToken || undefined);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setNextToken(undefined);
        setProblem(err instanceof Problem ? err : new Problem(0, "reconciliation", String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const loadMore = async (): Promise<void> => {
    if (!wsName || !submitted || !nextToken || loading) return;
    setLoading(true);
    try {
      const page = await queryReconciliation(wsName, {
        releaseDigest: submitted.releaseDigest,
        start: submitted.start || undefined,
        end: submitted.end || undefined,
        pageSize: 100,
        pageToken: nextToken,
      });
      setRows((prev) => [...prev, ...page.rows]);
      setNextToken(page.nextPageToken || undefined);
    } catch (err) {
      setProblem(err instanceof Problem ? err : new Problem(0, "reconciliation", String(err)));
    } finally {
      setLoading(false);
    }
  };

  const columns: Array<Column<ReconciliationRow>> = [
    {
      key: "digest",
      header: "RELEASE DIGEST",
      cell: (r) => (r.releaseDigest ? <DigestChip digest={r.releaseDigest} /> : "—"),
    },
    { key: "provIn", header: "PROVIDER TOKENS IN", cell: (r) => fmtIntString(r.providerReportedTokensIn) },
    { key: "provOut", header: "PROVIDER TOKENS OUT", cell: (r) => fmtIntString(r.providerReportedTokensOut) },
    { key: "estIn", header: "ESTIMATED TOKENS IN", cell: (r) => fmtIntString(r.estimatedTokensIn) },
    { key: "estOut", header: "ESTIMATED TOKENS OUT", cell: (r) => fmtIntString(r.estimatedTokensOut) },
    { key: "provCalls", header: "PROVIDER CALLS", cell: (r) => fmtIntString(r.providerReportedCalls) },
    { key: "estCalls", header: "ESTIMATED CALLS", cell: (r) => fmtIntString(r.estimatedCalls) },
  ];

  return (
    <LensShell title="Metering reconciliation" problem={problem} loading={false}>
      <p className="muted">
        Admin-only view of Lens&apos;s 5% metering estimate against provider-reported usage. Estimates are directional
        and are not billing truth. Provider-reported values come from telemetry ingest; the BFF enforces the admin
        role and surfaces a 403 verbatim.
      </p>
      <form
        className="filter-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!form.releaseDigest.trim()) return;
          setSubmitted({ ...form, releaseDigest: form.releaseDigest.trim(), at: Date.now() });
        }}
      >
        <label>
          Release digest{" "}
          <input
            value={form.releaseDigest}
            onChange={(e) => setForm({ ...form, releaseDigest: e.target.value })}
            placeholder="sha256:…"
            required
          />
        </label>
        <label>
          Start{" "}
          <input
            type="datetime-local"
            value={form.start}
            onChange={(e) => setForm({ ...form, start: e.target.value })}
          />
        </label>
        <label>
          End{" "}
          <input
            type="datetime-local"
            value={form.end}
            onChange={(e) => setForm({ ...form, end: e.target.value })}
          />
        </label>
        <button type="submit" disabled={loading || !form.releaseDigest.trim()}>
          Run reconciliation
        </button>
      </form>
      {loading ? <p aria-live="polite">Loading reconciliation…</p> : null}
      <DataTable
        caption="Metering reconciliation rows"
        columns={columns}
        rows={rows}
        empty={
          submitted
            ? "No reconciliation rows for this release digest and range."
            : "Enter a release digest to query reconciliation."
        }
      />
      {nextToken ? (
        <p>
          <button type="button" onClick={() => void loadMore()} disabled={loading}>
            Show more
          </button>
        </p>
      ) : null}
    </LensShell>
  );
}

export function LensDeployEventsPage() {
  const { rows: releases, problem: releasesProblem, loading: releasesLoading, wsName } = useReleases();
  const [selectedKey, setSelectedKey] = useState("");
  const [events, setEvents] = useState<DeployEvent[]>([]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (releases.length === 0) {
      setSelectedKey("");
      return;
    }
    const exists = releases.some((r) => `${r.namespace}/${r.name}` === selectedKey);
    if (!exists) setSelectedKey(`${releases[0].namespace}/${releases[0].name}`);
  }, [releases, selectedKey]);

  const release: Release | undefined = releases.find((r) => `${r.namespace}/${r.name}` === selectedKey);

  useEffect(() => {
    if (!wsName || !release) {
      setEvents([]);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    queryDeployEvents(
      wsName,
      { releaseNamespace: release.namespace, releaseName: release.name },
      controller.signal,
    )
      .then((page) => {
        if (controller.signal.aborted) return;
        setEvents(page.events);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setEvents([]);
        setProblem(err instanceof Problem ? err : new Problem(0, "deploy-events", String(err)));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [wsName, release?.namespace, release?.name, selectedKey]);

  const columns: Array<Column<DeployEvent>> = [
    {
      key: "type",
      header: "TYPE",
      cell: (e) => <code>{e.type || "—"}</code>,
    },
    { key: "release", header: "RELEASE", cell: (e) => `${e.releaseNamespace}/${e.releaseName}` },
    { key: "cluster", header: "CLUSTER", cell: (e) => e.cluster || "—" },
    { key: "when", header: "EVENT TIME", cell: (e) => e.eventTime || "—" },
    {
      key: "data",
      header: "DATA",
      cell: (e) => <code>{e.data ? JSON.stringify(e.data) : "{}"}</code>,
    },
  ];

  return (
    <LensShell title="Deploy events" problem={problem ?? releasesProblem} loading={false}>
      <p className="muted">
        Source: Lens <code>QueryDeployEvents</code> via <code>GET /v1/lens/deploy-events</code> — operational telemetry
        only, not the Gate decision or audit chain.
      </p>
      {releasesLoading ? <p aria-live="polite">Loading releases…</p> : null}
      {releases.length > 0 ? (
        <label>
          Release{" "}
          <select value={selectedKey} onChange={(e) => setSelectedKey(e.target.value)}>
            {releases.map((r) => {
              const key = `${r.namespace}/${r.name}`;
              return (
                <option key={r.id} value={key}>
                  {key}
                </option>
              );
            })}
          </select>
        </label>
      ) : !releasesLoading && !releasesProblem ? (
        <p className="muted">No releases in this workspace.</p>
      ) : null}
      {loading ? <p aria-live="polite">Loading deploy events…</p> : null}
      <DataTable
        caption={selectedKey ? `Deploy events for ${selectedKey}` : "Deploy events"}
        columns={columns}
        rows={events}
        empty={release ? "No deploy events returned by Lens." : "Select a release to view deploy events."}
      />
      <p className="muted">
        Deploy events are diagnostic release telemetry, not the Gate decision or audit chain (A2).
      </p>
    </LensShell>
  );
}
