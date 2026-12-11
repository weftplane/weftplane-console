// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Problem, signals } from "../api/client.js";
import { ConditionBadge } from "../components/ConditionBadge.js";
import { DegradedBanner } from "../components/DegradedBanner.js";
import { PickupNotice } from "../components/PickupNotice.js";
import { ProblemBanner } from "../components/ProblemBanner.js";
import { App } from "../App.js";

const AB = "ab".repeat(32);
const CD = "cd".repeat(32);
const EF = "ef".repeat(32);

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const WHOAMI = {
  principal: { type: "user", id: "u1", displayName: "Ada", email: "ada@example.test" },
  bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: { name: "admin" }, subject: { type: "user", id: "u1" }, createdAt: "2026-01-01T00:00:00Z" }],
};

const WORKSPACES = { items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] };

const SEARCH = {
  results: [
    {
      id: "a1",
      type: "agent",
      name: "sre-assistant",
      workspaceId: "w1",
      description: "troubleshoots incidents",
      latest: { version: "1.2.0", digest: `sha256:${AB}` },
      curation: "verified",
      cosignStatus: "verified",
    },
  ],
  facets: { types: { agent: 1 }, curations: { verified: 1 }, labels: { team: 1 }, sigVerified: 1 },
  nextCursor: null,
};

let fetchMock: ReturnType<typeof vi.fn>;

function mockResponses(authed: boolean, extra: Record<string, () => Response> = {}): void {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.startsWith("/auth/session") || url.endsWith("/auth/session")) {
      return Promise.resolve(
        authed
          ? json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString(), principal: WHOAMI.principal })
          : json({ type: "unauthenticated", title: "No console session" }, 401),
      );
    }
    if (url.includes("/auth/session")) {
      return Promise.resolve(
        authed
          ? json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() })
          : json({ type: "unauthenticated", title: "No console session" }, 401),
      );
    }
    if (url.includes("/v1/whoami")) return Promise.resolve(json(WHOAMI));
    if (url.includes("/v1/workspaces") && !url.includes("releases")) return Promise.resolve(json(WORKSPACES));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1]());
    if (url.includes("/v1/artifacts")) return Promise.resolve(json(SEARCH));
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

describe("a11y (axe-core, zero critical/serious)", () => {
  it("login page is clean", async () => {
    mockResponses(false);
    const c = renderApp("/login");
    await screen.findByRole("button", { name: "Sign in with ID token" });
    await axeCheck(c);
  });

  it("catalog page is clean with data", async () => {
    mockResponses(true);
    const c = renderApp("/catalog");
    await screen.findByRole("link", { name: "sre-assistant" });
    await axeCheck(c);
  });

  it("deployments page is clean", async () => {
    mockResponses(true, {
      "/releases": () =>
        json({
          items: [
            {
              id: "r1",
              name: "sre-assistant",
              namespace: "wp-acme-main",
              workspace: "acme",
              project: "main",
              artifact: { type: "agent", name: "sre-assistant", digest: `sha256:${CD}`, repository: "registry/acme/agent/sre-assistant", version: "1.2.0" },
              runtime: { adapter: "kagent", replicas: 1 },
              revision: 3,
              createdAt: new Date(Date.now() - 3_600_000).toISOString(),
            },
          ],
          nextCursor: null,
        }),
    });
    const c = renderApp("/deployments");
    await screen.findByRole("link", { name: "sre-assistant" });
    await axeCheck(c);
  });
});

describe("login copy and bootstrap provisioning", () => {
  it("states the bootstrap token is single-use and exclusive to one login path", async () => {
    mockResponses(false);
    renderApp("/login");
    const bootstrapButton = await screen.findByRole("button", { name: "Sign in with bootstrap token" });
    expect(bootstrapButton.getAttribute("aria-describedby")).toBe("bootstrap-note");
    expect(screen.getByText(/single-use/i)).toBeTruthy();
    expect(screen.getByText(/wftctl login --bootstrap-token/)).toBeTruthy();
    expect(screen.getByText(/not both/i)).toBeTruthy();
    expect(screen.getByText(/provisions the default workspace, project, and workspace-admin binding/i)).toBeTruthy();
  });

  it("renders the provisioned report after a bootstrap pickup", () => {
    render(
      <PickupNotice
        provisioned={{
          workspace: { name: "default", id: "w1", status: "created" },
          project: { name: "default", id: "p1", status: "created" },
          binding: { role: "admin", scope: "workspace", status: "created" },
          report: ["workspace default created", "project default created", "workspace admin binding created"],
        }}
        onDismiss={() => undefined}
      />,
    );
    expect(screen.getByText("Bootstrap complete")).toBeTruthy();
    expect(screen.getByText(/Provisioned workspace/)).toBeTruthy();
    expect(screen.getByText("workspace default created")).toBeTruthy();
    expect(screen.getByText("project default created")).toBeTruthy();
  });

  it("hints wftctl when an older Core returns no provisioning", () => {
    render(<PickupNotice provisioned={null} onDismiss={() => undefined} />);
    expect(screen.getByText(/Bootstrap session created without provisioning/)).toBeTruthy();
    expect(screen.getByText(/wftctl login --bootstrap-token/)).toBeTruthy();
  });
});

describe("catalog slice", () => {
  it("renders rows and facets through the served search shape", async () => {
    mockResponses(true);
    renderApp("/catalog");
    await screen.findByRole("link", { name: "sre-assistant" });
    expect(screen.getAllByText("verified").length).toBeGreaterThan(0);
    const call = fetchMock.mock.calls.find((u: unknown[]) => String(u[0]).includes("/v1/artifacts"));
    expect(String(call?.[0])).toContain("workspace=acme");
  });

  it("renders artifact detail with verification and referrals", async () => {
    const DETAIL = {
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
    };
    mockResponses(true, { "/v1/artifacts/a1": () => json(DETAIL) });
    renderApp("/catalog/agent/sre-assistant");
    await screen.findByRole("heading", { name: "agent/sre-assistant" });
    expect(screen.getByText("Verification")).toBeTruthy();
    expect(screen.getByText("Referrals")).toBeTruthy();
    expect(screen.getByText(/wftctl pull/)).toBeTruthy();
  });
});

describe("banner machinery", () => {
  it("ProblemBanner renders title, ruleIds, then requestId", () => {
    const p = new Problem(422, "https://weftplane.io/problems/policy-denied", "Deploy denied by policy", "digest not pinned", ["wp.digestPinned"], "req-1");
    render(<ProblemBanner problem={p} />);
    expect(screen.getByText("Deploy denied by policy")).toBeTruthy();
    expect(screen.getByText(/wp\.digestPinned/)).toBeTruthy();
    expect(screen.getByText(/req-1/)).toBeTruthy();
  });

  it("DegradedBanner reflects the degraded signal", async () => {
    const { waitFor } = await import("@testing-library/react");
    render(<DegradedBanner />);
    signals.setDegraded("registry catalog is degraded — results are catalog-only; digests not re-verified against the backend");
    await waitFor(() => {
      expect(screen.getByText(/catalog-only/)).toBeTruthy();
    });
  });

  it("ConditionBadge renders Unknown when absent, never blank", () => {
    render(<ConditionBadge condition={undefined} />);
    expect(screen.getByText(/Unknown/)).toBeTruthy();
  });
});
