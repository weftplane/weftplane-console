// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const SPAN_A = {
  traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  spanId: "s1",
  parentSpanId: "",
  name: "agent.run",
  spanKind: 1,
  statusCode: 1,
  statusMessage: "",
  durationNs: "1500000000",
  ts: "2026-11-25T10:00:00.000000000Z",
  releaseDigest: "sha256:" + "ab".repeat(32),
  releaseRef: "sre-assistant:1.2.0",
  cluster: "dev",
  provider: "anthropic",
  model: "claude",
  errorType: "",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

function mockLens(extra: Record<string, () => Response>): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    if (url.includes("/v1/workspaces") && !url.includes("releases")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1]());
    return Promise.resolve(json({ type: "not-found", title: "Route not in the BFF closed set" }, 404));
  });
}

async function axeCheck(container: HTMLElement): Promise<void> {
  const axe = (await import("axe-core")).default;
  const results = await axe.run(container, { resultTypes: ["violations"] });
  const blocking = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
  expect(blocking.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

function renderApp(route: string): HTMLElement {
  const { container } = render(
    <MemoryRouter initialEntries={[route]}>
      <App />
    </MemoryRouter>,
  );
  return container;
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signals.setDegraded(null);
  signals.setRetry(null);
});

describe("lens pages", () => {
  it("traces page groups spans into a trace table", async () => {
    mockLens({
      "/v1/lens/traces?": () =>
        json({
          spans: [SPAN_A, { ...SPAN_A, spanId: "s2", parentSpanId: "s1", name: "llm.call", durationNs: "900000000" }],
          nextPageToken: "",
        }),
    });
    const c = renderApp("/lens/traces");
    await screen.findByRole("link", { name: "agent.run" });
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("2.40s")).toBeTruthy();
    expect(screen.getByText(/Operational telemetry, not the audit chain \(A2\)/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Governance → Audit" })).toBeTruthy();
    await axeCheck(c);
  });

  it("traces empty state hints at unconfigured telemetry", async () => {
    mockLens({ "/v1/lens/traces?": () => json({ spans: [], nextPageToken: "" }) });
    renderApp("/lens/traces");
    await screen.findByText(/telemetry may not be configured/i);
    expect(screen.getByText(/Lens OTLP ingest bindings in the Administration manual/)).toBeTruthy();
  });

  it("trace detail renders the span waterfall", async () => {
    mockLens({
      "/v1/lens/traces/a": () => json({ spans: [SPAN_A, { ...SPAN_A, spanId: "s2", parentSpanId: "s1", name: "llm.call", durationNs: "900000000" }] }),
    });
    const c = renderApp("/lens/traces/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    await screen.findByText("llm.call");
    expect(screen.getByText("agent.run")).toBeTruthy();
    expect(screen.getByText("900.0ms")).toBeTruthy();
    await axeCheck(c);
  });

  it("usage page renders the group chart with its data table", async () => {
    mockLens({
      "/v1/lens/usage": () => json({ groups: [{ projectId: "", releaseDigest: "", day: "", model: "claude", tokensIn: "1500", tokensOut: "300", records: "3" }], nextPageToken: "" }),
    });
    const c = renderApp("/lens/usage");
    await screen.findAllByText("claude");
    expect(screen.getByText("1,500 tok")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "tokens in" })).toBeTruthy();
    await axeCheck(c);
  });

  it("cost page renders dollar rollups and the never-invented note", async () => {
    mockLens({
      "/v1/lens/cost": () => json({ groups: [{ projectId: "", releaseDigest: "", day: "2026-11-25", costMicros: "1500000", currency: "USD", records: "3" }], nextPageToken: "" }),
    });
    const c = renderApp("/lens/cost");
    await screen.findAllByText("2026-11-25");
    expect(screen.getAllByText("$1.50").length).toBeGreaterThan(0);
    expect(screen.getByText(/never invented/)).toBeTruthy();
    await axeCheck(c);
  });

  it("reconciliation page queries metering rows", async () => {
    mockLens({
      "/v1/lens/reconciliation": () =>
        json({
          rows: [
            {
              releaseDigest: "sha256:" + "ab".repeat(32),
              providerReportedTokensIn: "1234",
              providerReportedTokensOut: "5678",
              estimatedTokensIn: "1300",
              estimatedTokensOut: "5700",
              providerReportedCalls: "12",
              estimatedCalls: "13",
            },
          ],
          nextPageToken: "",
        }),
    });
    const c = renderApp("/lens/reconciliation");
    await screen.findByRole("heading", { name: "Metering reconciliation" });
    fireEvent.change(screen.getByLabelText(/Release digest/), {
      target: { value: "sha256:" + "ab".repeat(32) },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run reconciliation" }));
    await screen.findByText("1,234");
    expect(screen.getByText("5,678")).toBeTruthy();
    expect(screen.getByText("1,300")).toBeTruthy();
    expect(screen.getByText("5,700")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getByText("13")).toBeTruthy();
    await axeCheck(c);
  });

  it("deploy events page reads Lens QueryDeployEvents through the BFF and labels provenance", async () => {
    const release = {
      id: "r1",
      name: "sre-assistant",
      namespace: "default",
      workspace: "acme",
      project: "main",
      artifact: { type: "agent", name: "sre-assistant", digest: "sha256:" + "ab".repeat(32), repository: "ghcr.io/weftplane/agents/sre-assistant", version: "1.2.0" },
      runtime: { adapter: "kagent", replicas: 1 },
      revision: 1,
      createdAt: "2026-11-25T09:00:00Z",
    };
    mockLens({
      "/v1/workspaces/acme/releases?": () => json({ items: [release] }),
      "/v1/lens/deploy-events": () =>
        json({
          events: [
            {
              eventId: "ev1",
              eventTime: "2026-11-25T10:00:00Z",
              type: "deploy.release.updated",
              wefteventversion: 1,
              workspaceId: "w1",
              projectId: "p1",
              releaseNamespace: "default",
              releaseName: "sre-assistant",
              releaseDigest: "sha256:" + "ab".repeat(32),
              cluster: "dev",
              data: { reason: "Reconciled", message: "Release applied" },
            },
          ],
          nextPageToken: "",
        }),
    });
    const c = renderApp("/lens/deploy-events");
    await screen.findByText("Release applied", { exact: false });
    expect(screen.getByText(/GET \/v1\/lens\/deploy-events/)).toBeTruthy();
    expect(screen.getByText(/operational telemetry/)).toBeTruthy();
    expect(screen.queryByText(/has no/)).toBeNull();
    expect(screen.getByText("deploy.release.updated")).toBeTruthy();
    expect(screen.getAllByText("default/sre-assistant").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("dev")).toBeTruthy();
    expect(screen.getByText("2026-11-25T10:00:00Z")).toBeTruthy();
    const lensCall = fetchMock.mock.calls.map(([u]) => String(u)).find((u) => u.includes("/v1/lens/deploy-events"));
    expect(lensCall).toContain("workspace=acme");
    expect(lensCall).toContain("releaseNamespace=default");
    expect(lensCall).toContain("releaseName=sre-assistant");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/describe"))).toBe(false);
    await axeCheck(c);
  });
});
