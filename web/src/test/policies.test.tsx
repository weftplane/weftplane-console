// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockConsole(): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    if (url.endsWith("/v1/workspaces")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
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
  mockConsole();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signals.setDegraded(null);
  signals.setRetry(null);
});

describe("policy packs + admin shells", () => {
  it("renders the recorded packs with visible recorded-snapshot labeling", async () => {
    const c = renderApp("/policies");
    await screen.findByText("Policy packs");
    expect(screen.getByText("bringup-demo")).toBeTruthy();
    expect(screen.getByText("s3-signing")).toBeTruthy();
    expect(screen.getByText("s42-demo")).toBeTruthy();
    expect(screen.getAllByText(/Recorded snapshot/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/out of band/)).toBeTruthy();
    expect(screen.getByText("gate.signing.require-cosign")).toBeTruthy();
    await axeCheck(c);
  });

  it("renders the recorded approval block verbatim", async () => {
    renderApp("/policies");
    await screen.findByText("s42.demo.require-approval");
    expect(screen.getByText("1 required · user:platform-admin · expires 1h")).toBeTruthy();
  });

  it("links to the live decision records and audit", async () => {
    renderApp("/policies");
    await screen.findByText("Policy packs");
    expect(screen.getByRole("link", { name: "decision records" })).toBeTruthy();
  });

  it("renders admin shells with reserved-surface copy and performs no data fetches", async () => {
    const c = renderApp("/admin/service-accounts");
    await screen.findByText("Service accounts");
    expect(screen.getByText(/revealed exactly once/)).toBeTruthy();
    expect(screen.getByText(/not yet registered server-side/)).toBeTruthy();
    await axeCheck(c);
    renderApp("/admin/projects");
    await screen.findByText("Projects admin");
    renderApp("/admin/users");
    await screen.findByText("Users and groups");
    const dataCalls = fetchMock.mock.calls.filter(([u]) => /\/v1\/(projects|users|groups|service_accounts)/.test(String(u)));
    expect(dataCalls).toEqual([]);
  });

  it("routes clusters and webhooks to the overview fallback", async () => {
    renderApp("/admin/clusters");
    await screen.findByRole("heading", { name: "Overview" });
    renderApp("/admin/webhooks");
    await screen.findByRole("heading", { name: "Overview" });
  });
});
