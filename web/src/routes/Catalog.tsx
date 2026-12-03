import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, Problem } from "../api/client.js";
import type { ArtifactType, SearchResponse, SearchResultRow } from "../api/types.js";
import { DataTable, type Column } from "../components/DataTable.js";
import { DigestChip } from "../components/DigestChip.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { useWorkspaces } from "../state/workspace.jsx";

const TYPES: ArtifactType[] = ["agent", "mcp", "skill", "prompt"];
const CURATIONS = ["community", "reviewed", "verified", "featured"] as const;

interface Filters {
  q: string;
  type: string;
  curation: string;
  sig: boolean;
  labels: string[];
}

function buildQuery(ws: string, f: Filters, cursor?: string): string {
  const q = new URLSearchParams();
  q.set("workspace", ws);
  if (f.q) q.set("q", f.q);
  if (f.type) q.set("type", f.type);
  if (f.curation) q.set("curation", f.curation);
  if (f.sig) q.set("sig", "verified");
  for (const l of f.labels) q.append("label", l);
  q.set("limit", "50");
  if (cursor) q.set("cursor", cursor);
  return q.toString();
}

export function CatalogPage() {
  const { selected } = useWorkspaces();
  const [filters, setFilters] = useState<Filters>({ q: "", type: "", curation: "", sig: false, labels: [] });
  const [rows, setRows] = useState<SearchResultRow[]>([]);
  const [facets, setFacets] = useState<SearchResponse["facets"]>({});
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const wsName = selected?.name;
  const queryKey = useMemo(() => (wsName ? buildQuery(wsName, filters) : null), [wsName, filters]);

  useEffect(() => {
    if (!queryKey) return;
    const controller = new AbortController();
    setLoading(true);
    api<SearchResponse>(`/v1/artifacts?${queryKey}`, { signal: controller.signal })
      .then((doc) => {
        setRows(doc.results ?? []);
        setFacets(doc.facets ?? {});
        setNextCursor(doc.nextCursor ?? null);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setProblem(
          err instanceof Problem ? err : new Problem(0, "catalog", err instanceof Error ? err.message : "failed"),
        );
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [queryKey]);

  async function loadMore() {
    if (!wsName || !nextCursor) return;
    try {
      const doc = await api<SearchResponse>(`/v1/artifacts?${buildQuery(wsName, filters, nextCursor)}`);
      setRows((prev) => [...prev, ...(doc.results ?? [])]);
      setNextCursor(doc.nextCursor ?? null);
    } catch (err) {
      setProblem(err instanceof Problem ? err : null);
    }
  }

  function toggleLabel(label: string) {
    setFilters((f) => ({
      ...f,
      labels: f.labels.includes(label) ? f.labels.filter((l) => l !== label) : [...f.labels, label],
    }));
  }

  const columns: Array<Column<SearchResultRow>> = [
    {
      key: "name",
      header: "NAME",
      cell: (r) => <Link to={`/catalog/${r.type}/${r.name}?id=${r.id}`}>{r.name}</Link>,
    },
    { key: "type", header: "TYPE", cell: (r) => r.type },
    { key: "curation", header: "CURATION", cell: (r) => r.curation ?? "—" },
    { key: "sig", header: "SIG", cell: (r) => r.cosignStatus ?? "—" },
    {
      key: "version",
      header: "VERSION",
      cell: (r) => (r.latest ? <code>{r.latest.version}</code> : "—"),
    },
    {
      key: "workspace",
      header: "WORKSPACE",
      cell: (r) => <code>{r.workspaceId}</code>,
    },
  ];

  const labelEntries = Object.entries(facets.labels ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 12);

  return (
    <section aria-labelledby="catalog-title" className="page">
      <h1 id="catalog-title">Catalog</h1>
      {problem ? <ProblemBanner problem={problem} /> : null}
      <div className="catalog-layout">
        <form
          className="catalog-facets"
          role="search"
          aria-label="Artifact filters"
          onSubmit={(e) => e.preventDefault()}
        >
          <label htmlFor="catalog-q">Search</label>
          <input
            id="catalog-q"
            ref={searchRef}
            type="search"
            value={filters.q}
            onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
            placeholder="Press / to focus"
          />
          <fieldset>
            <legend>Type</legend>
            <label className="facet-row">
              <input type="radio" name="type" checked={filters.type === ""} onChange={() => setFilters((f) => ({ ...f, type: "" }))} /> all ({Object.values(facets.types ?? {}).reduce((a, b) => a + b, 0)})
            </label>
            {TYPES.map((t) => (
              <label key={t} className="facet-row">
                <input type="radio" name="type" checked={filters.type === t} onChange={() => setFilters((f) => ({ ...f, type: t }))} /> {t} ({facets.types?.[t] ?? 0})
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Curation</legend>
            <label className="facet-row">
              <input type="radio" name="curation" checked={filters.curation === ""} onChange={() => setFilters((f) => ({ ...f, curation: "" }))} /> all
            </label>
            {CURATIONS.map((c) => (
              <label key={c} className="facet-row">
                <input type="radio" name="curation" checked={filters.curation === c} onChange={() => setFilters((f) => ({ ...f, curation: c }))} /> {c} ({facets.curations?.[c] ?? 0})
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Signature</legend>
            <label className="facet-row">
              <input type="checkbox" checked={filters.sig} onChange={(e) => setFilters((f) => ({ ...f, sig: e.target.checked }))} /> cosign verified ({facets.sigVerified ?? 0})
            </label>
          </fieldset>
          {labelEntries.length > 0 ? (
            <fieldset>
              <legend>Labels (AND)</legend>
              {labelEntries.map(([label, count]) => (
                <label key={label} className="facet-row">
                  <input type="checkbox" checked={filters.labels.includes(label)} onChange={() => toggleLabel(label)} /> {label} ({count})
                </label>
              ))}
            </fieldset>
          ) : null}
        </form>
        <div className="catalog-results">
          <p aria-live="polite" className="muted">
            {loading ? "Searching…" : `${rows.length} artifact${rows.length === 1 ? "" : "s"}${nextCursor ? " (more available)" : ""}`}
          </p>
          <DataTable
            caption="Artifact search results"
            columns={columns}
            rows={rows}
            empty="No artifacts match the current filters."
          />
          {nextCursor ? (
            <button type="button" onClick={() => void loadMore()}>
              Load more
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
