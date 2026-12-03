// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const AB = "ab".repeat(32);
const EF = "ef".repeat(32);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

function mockConsole(extra: Record<string, () => Response> = {}): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1", displayName: "Ada" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    if (url.includes("/v1/workspaces") && !url.includes("releases")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1]());
    if (url.includes("/v1/artifacts")) return Promise.resolve(json({
      results: [{ id: "a1", type: "agent", name: "sre-assistant", workspaceId: "w1", description: "troubleshoots incidents", latest: { version: "1.2.0", digest: `sha256:${AB}` }, curation: "verified", cosignStatus: "verified" }],
      facets: {},
      nextCursor: null,
    }));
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

// Per-route sweep: every route not already axe-gated in its own slice
// test runs here — zero critical/serious violations each. Contrast stays
// with the design-tokens gate (jsdom computes no styles).
describe("a11y sweep: stub + detail routes", () => {
  const stubRoutes = [
    "/publish",
    "/deploy/new",
    "/lens/deploy-events",
    "/lens/reconciliation",
    "/admin/workspaces",
    "/settings/sessions",
    "/link",
  ];

  for (const route of stubRoutes) {
    it(`${route} is clean`, async () => {
      mockConsole();
      const c = renderApp(route);
      await screen.findByRole("heading", { name: "Reserved route" });
      await axeCheck(c);
    });
  }

  it("/admin/projects is clean", async () => {
    mockConsole();
    const c = renderApp("/admin/projects");
    await screen.findByRole("heading", { name: "Projects admin" });
    await axeCheck(c);
  });

  it("/admin/users is clean", async () => {
    mockConsole();
    const c = renderApp("/admin/users");
    await screen.findByRole("heading", { name: "Users and groups" });
    await axeCheck(c);
  });

  it("/catalog/:type/:name artifact detail is clean", async () => {
    mockConsole({
      "/v1/artifacts/a1": () =>
        json({
          id: "a1",
          type: "agent",
          name: "sre-assistant",
          workspaceId: "w1",
          description: "troubleshoots incidents",
          latestVersion: { version: "1.2.0", digest: `sha256:${AB}`, policyState: "clear" },
          versions: [{ version: "1.2.0", digest: `sha256:${AB}`, policyState: "clear" }],
          verification: { cosign: { status: "verified" }, verifiedAt: "2026-11-19T00:00:00Z" },
          referrals: [{ kind: "mcp", name: "kubernetes", resolvedDigest: `sha256:${EF}` }],
          curation: { status: "verified" },
        }),
    });
    const c = renderApp("/catalog/agent/sre-assistant");
    await screen.findByRole("heading", { name: "agent/sre-assistant" });
    await axeCheck(c);
  });
});
