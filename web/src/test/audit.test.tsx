// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const ENTRY = {
  id: "0193b98a-7c1f-7d04-a5f1-4d1d4d4d4d01",
  time: "2026-11-25T13:30:07Z",
  actorType: "user",
  actorDisplay: "platform-admin",
  workspace: "acme",
  action: "release.create",
  resourceType: "agentrelease",
  resourceId: "e2e-demo/hello-sre",
  requestId: "req-1",
  decisionId: "01a212de-b258-75af-9b37-9784be9af948",
  outcome: "success",
};

const PLAIN = {
  ...ENTRY,
  id: "0193b98a-7c1f-7d04-a5f1-4d1d4d4d4d02",
  actorType: "service_account",
  actorDisplay: "deploy-bot",
  action: "iam.role_binding.delete",
  decisionId: null,
  requestId: "req-2",
  outcome: "failure",
};

const VERIFY = {
  valid: true,
  headId: "0193b98a-7c1f-7d04-a5f1-4d1d4d4d4dff",
  headHash: "ab".repeat(32),
  verifiedRows: 1242,
  lastAnchoredAt: "2026-11-25T12:00:00Z",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

type Handler = (url: string, init?: RequestInit) => Response;

let fetchMock: ReturnType<typeof vi.fn>;

function mockConsole(extra: Record<string, Handler>): void {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    // endsWith: /v1/workspaces/acme/audit must fall through to the extra map
    if (url.endsWith("/v1/workspaces")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1](url, init));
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

describe("audit pages", () => {
  it("lists workspace audit entries with actor, outcome, and decision", async () => {
    mockConsole({ "/workspaces/acme/audit": () => json({ items: [ENTRY, PLAIN], nextCursor: null }) });
    const c = renderApp("/audit");
    await screen.findByText("release.create");
    expect(screen.getByText("platform-admin")).toBeTruthy();
    expect(screen.getByText("req-1")).toBeTruthy();
    expect(screen.getByText("01a212de-b258-75af-9b37-9784be9af948")).toBeTruthy();
    expect(screen.getByText("failure")).toBeTruthy();
    await axeCheck(c);
  });

  it("switches to the platform endpoint and renders its refusal truthfully", async () => {
    mockConsole({ "/v1/audit": () => json({ type: "forbidden", title: "Forbidden", detail: "PA role required", status: 403 }, 403) });
    renderApp("/audit");
    fireEvent.click(await screen.findByRole("radio", { name: "Platform" }));
    await screen.findByText("PA role required");
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith("/v1/audit?"))).toBe(true);
  });

  it("verifies the hash chain and renders the result", async () => {
    mockConsole({
      "/workspaces/acme/audit": () => json({ items: [], nextCursor: null }),
      "/v1/audit/verify": () => json(VERIFY),
    });
    const c = renderApp("/audit");
    fireEvent.click(await screen.findByRole("button", { name: "Verify chain" }));
    await screen.findByText("valid — chain intact");
    expect(screen.getByText("1242")).toBeTruthy();
    expect(screen.getByText("ab".repeat(32))).toBeTruthy();
    await axeCheck(c);
  });

  it("renders a verify refusal as a problem banner", async () => {
    mockConsole({
      "/workspaces/acme/audit": () => json({ items: [], nextCursor: null }),
      "/v1/audit/verify": () => json({ type: "forbidden", title: "Forbidden", detail: "PA role required", status: 403 }, 403),
    });
    renderApp("/audit");
    fireEvent.click(await screen.findByRole("button", { name: "Verify chain" }));
    await screen.findByText("PA role required");
  });

  it("filters decision records to entries carrying a decisionId", async () => {
    mockConsole({ "/workspaces/acme/audit": () => json({ items: [ENTRY, PLAIN], nextCursor: null }) });
    const c = renderApp("/policies/decisions");
    await screen.findByText(/Decision records are audit entries/);
    expect(screen.getByText("release.create")).toBeTruthy();
    expect(screen.queryByText("iam.role_binding.delete")).toBeNull();
    await axeCheck(c);
  });

  it("appends the next page via the camelCase nextCursor", async () => {
    mockConsole({
      "/workspaces/acme/audit": (url: string) =>
        url.includes("cursor=c1")
          ? json({ items: [PLAIN], nextCursor: null })
          : json({ items: [ENTRY], nextCursor: "c1" }),
    });
    renderApp("/audit");
    await screen.findByText("release.create");
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByText("iam.role_binding.delete");
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("cursor=c1")).length).toBe(1));
  });
});
