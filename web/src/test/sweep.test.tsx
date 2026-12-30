// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const AB = "ab".repeat(32);
const EF = "ef".repeat(32);
const NOW = "2026-01-01T00:00:00Z";
const RELEASE = {
  id: "r1",
  name: "sre-assistant",
  namespace: "default",
  workspace: "acme",
  project: "main",
  artifact: { type: "agent", name: "sre-assistant", digest: `sha256:${AB}`, repository: "ghcr.io/weftplane/agents/sre-assistant", version: "1.2.0" },
  runtime: { adapter: "kagent", replicas: 1 },
  revision: 1,
  createdAt: NOW,
};
const SESSION = {
  id: "s1",
  client: "cli",
  deviceLabel: "laptop",
  createdAt: NOW,
  lastRefreshedAt: NOW,
  expiresAt: "2027-01-01T00:00:00Z",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

function mockConsole(extra: Record<string, () => Response> = {}): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/v1/auth/sessions")) {
      return Promise.resolve(json({ items: [SESSION] }));
    }
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1", displayName: "Ada" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    if (url.endsWith("/v1/workspaces")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: NOW }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1]());
    if (url.includes("/v1/lens/deploy-events")) {
      return Promise.resolve(
        json({
          events: [
            {
              eventId: "ev1",
              eventTime: NOW,
              type: "deploy.release.updated",
              wefteventversion: 1,
              workspaceId: "w1",
              projectId: "p1",
              releaseNamespace: "default",
              releaseName: "sre-assistant",
              releaseDigest: `sha256:${AB}`,
              cluster: "dev",
              data: { reason: "Reconciled", message: "Release applied" },
            },
          ],
          nextPageToken: "",
        }),
      );
    }
    if (url.includes("/describe")) {
      return Promise.resolve(
        json({
          release: RELEASE,
          events: [
            { type: "Normal", reason: "Reconciled", message: "Release applied", lastTimestamp: NOW },
          ],
        }),
      );
    }
    if (url.includes("/v1/workspaces/acme/releases")) return Promise.resolve(json({ items: [RELEASE] }));
    if (url.includes("/v1/workspaces/acme/projects")) {
      return Promise.resolve(json({ items: [{ id: "p1", workspaceId: "w1", name: "main", namespace: "wp-acme-main", status: "active", createdAt: NOW }] }));
    }
    if (url.includes("/v1/users")) {
      return Promise.resolve(json({ items: [{ id: "u1", issuer: "https://idp.example", subject: "sub-1", email: "ada@example.com", displayName: "Ada", status: "active", createdAt: NOW }] }));
    }
    if (url.includes("/v1/groups")) {
      return Promise.resolve(json({ items: [{ id: "g1", source: "local", name: "platform-admins", members: [{ userId: "u1" }], createdAt: NOW }] }));
    }
    if (url.includes("/v1/platform/role_bindings")) {
      return Promise.resolve(json({ items: [{ id: "pb1", scope: "platform", role: { name: "admin" }, subject: { type: "user", id: "u1" }, createdAt: NOW }] }));
    }
    if (url.includes("/v1/workspaces/acme/role_bindings")) {
      return Promise.resolve(json({ items: [{ id: "wb1", scope: "workspace", workspace: "acme", workspaceId: "w1", role: { name: "viewer" }, subject: { type: "user", id: "u1" }, createdAt: NOW }] }));
    }
    if (url.includes("/v1/workspaces/acme/roles")) {
      return Promise.resolve(json({ items: [{ id: "cr1", name: "release-manager", rules: [{ action: "deploy", effect: "allow" }], version: 1, createdAt: NOW }] }));
    }
    if (url.includes("/service_accounts/sa1/tokens")) return Promise.resolve(json({ items: [] }));
    if (url.includes("/v1/workspaces/acme/service_accounts")) {
      return Promise.resolve(json({ items: [{ id: "sa1", workspaceId: "w1", name: "ci-deployer", description: "CI", status: "active", createdAt: NOW }] }));
    }
    if (url.includes("/v1/artifacts")) {
      return Promise.resolve(json({
        results: [{ id: "a1", type: "agent", name: "sre-assistant", workspaceId: "w1", description: "troubleshoots incidents", latest: { version: "1.2.0", digest: `sha256:${AB}` }, curation: "verified", cosignStatus: "verified" }],
        facets: {},
        nextCursor: null,
      }));
    }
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

describe("a11y sweep: implemented routes + detail routes", () => {
  const routes: Array<{ route: string; heading: string; ready?: RegExp }> = [
    { route: "/publish", heading: "Publish artifact" },
    { route: "/deploy/new", heading: "Deploy new release", ready: /sre-assistant/ },
    { route: "/lens/deploy-events", heading: "Deploy events", ready: /Release applied/ },
    { route: "/lens/reconciliation", heading: "Metering reconciliation" },
    { route: "/admin/workspaces", heading: "Workspaces admin", ready: /^acme$/ },
    { route: "/settings/sessions", heading: "Sessions", ready: /laptop/ },
    { route: "/link", heading: "Weftplane deep link", ready: /No link token was provided/ },
  ];

  for (const { route, heading, ready } of routes) {
    it(`${route} is clean`, async () => {
      mockConsole();
      const c = renderApp(route);
      await screen.findByRole("heading", { name: heading });
      if (ready) await screen.findAllByText(ready);
      await axeCheck(c);
    });
  }

  it("/admin/projects is clean", async () => {
    mockConsole();
    const c = renderApp("/admin/projects");
    await screen.findByRole("heading", { name: "Projects admin" });
    await screen.findByText("wp-acme-main");
    await axeCheck(c);
  });

  it("/admin/users is clean", async () => {
    mockConsole();
    const c = renderApp("/admin/users");
    await screen.findByRole("heading", { name: "Users and groups" });
    await screen.findAllByText("Ada");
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
