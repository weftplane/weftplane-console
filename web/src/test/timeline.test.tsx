// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const DIGEST_CUR = "sha256:" + "cc".repeat(32);
const DIGEST_A = "sha256:" + "aa".repeat(32);
const DIGEST_B = "sha256:" + "bb".repeat(32);
const DIGEST_D = "sha256:" + "dd".repeat(32);

const CUR = {
  id: "r1",
  name: "hello-sre",
  namespace: "e2e-demo",
  workspace: "acme",
  project: "e2e-demo",
  artifact: { type: "agent", name: "hello-sre", digest: DIGEST_CUR, repository: "repo/acme/hello-sre" },
  runtime: { adapter: "kagent", replicas: 2 },
  revision: 3,
  createdAt: "2026-11-25T13:00:00.000Z",
  history: [
    { digest: DIGEST_A, repository: "repo/acme/hello-sre", type: "agent", name: "hello-sre", revision: 1, recordedAt: "2026-11-20T18:50:06.306Z" },
    { digest: DIGEST_B, repository: "repo/acme/hello-sre", type: "agent", name: "hello-sre", version: "1.0.0", revision: 2, recordedAt: "2026-11-20T19:58:52.334Z" },
  ],
};

// A different-name release sharing the artifact repository: part of the same
// lineage under the namespace+repository narrowing.
const OTHER = {
  id: "r2",
  name: "hello-sre-canary",
  namespace: "e2e-demo",
  workspace: "acme",
  project: "e2e-demo",
  artifact: { type: "agent", name: "hello-sre", digest: DIGEST_D, repository: "repo/acme/hello-sre" },
  runtime: { adapter: "kagent", replicas: 1 },
  revision: 1,
  createdAt: "2026-11-24T10:00:00.000Z",
};

const MCP_RELEASE = { ...CUR, artifact: { type: "mcp", name: "hello-sre", digest: DIGEST_CUR, repository: "repo/acme/hello-sre" }, history: undefined };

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
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "deployer" }] }));
    if (url.includes("/v1/workspaces") && !url.includes("releases")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1](url, init));
    return Promise.resolve(json({ type: "not-found", title: "Route not in the BFF closed set" }, 404));
  });
}

const describeCalls = (): number => fetchMock.mock.calls.filter(([u]) => String(u).includes("/describe")).length;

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

describe("release timeline + rollback", () => {
  function mockDetail(overrides: Record<string, Handler> = {}): void {
    mockConsole({
      "/describe": () => json({ release: CUR, events: [] }),
      "/releases": (url: string, init?: RequestInit) =>
        init?.method === "POST" && overrides["/releases"] ? overrides["/releases"](url, init) : json({ items: [CUR, OTHER] }),
      ...overrides,
    });
  }

  it("lists the artifact lineage newest-first with the current pin marked", async () => {
    mockDetail();
    const c = renderApp("/deployments/e2e-demo/hello-sre");
    await screen.findByText("current pin");
    expect(screen.getAllByText("superseded").length).toBe(3);
    expect(screen.getByRole("button", { name: `Roll back hello-sre to ${DIGEST_B.slice(0, 19)}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `Roll back hello-sre-canary to ${DIGEST_D.slice(0, 19)}` })).toBeTruthy();
    await axeCheck(c);
  });

  it("posts the exact wftctl rollback body and refreshes describe", async () => {
    let body: Record<string, unknown> | undefined;
    mockDetail({
      "/releases": (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          body = JSON.parse(String(init.body));
          return json({ ...CUR, revision: 4, artifact: { ...CUR.artifact, digest: DIGEST_B } }, 201);
        }
        return json({ items: [CUR, OTHER] });
      },
    });
    renderApp("/deployments/e2e-demo/hello-sre");
    fireEvent.click(await screen.findByRole("button", { name: `Roll back hello-sre to ${DIGEST_B.slice(0, 19)}` }));
    fireEvent.click(screen.getByRole("button", { name: "Create revision N+1" }));
    expect(body).toEqual({
      project: "e2e-demo",
      name: "hello-sre",
      artifact: { type: "agent", name: "hello-sre", digest: DIGEST_B },
    });
    await screen.findByText(/Revision 4 created/);
    await waitFor(() => expect(describeCalls()).toBe(2));
  });

  it("carries target.replicas only when the picked pin has one", async () => {
    let body: Record<string, unknown> | undefined;
    mockDetail({
      "/releases": (_url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          body = JSON.parse(String(init.body));
          return json({ ...CUR, revision: 4, artifact: { ...CUR.artifact, digest: DIGEST_D } }, 201);
        }
        return json({ items: [CUR, OTHER] });
      },
    });
    renderApp("/deployments/e2e-demo/hello-sre");
    fireEvent.click(await screen.findByRole("button", { name: `Roll back hello-sre-canary to ${DIGEST_D.slice(0, 19)}` }));
    fireEvent.click(screen.getByRole("button", { name: "Create revision N+1" }));
    expect(body).toEqual({
      project: "e2e-demo",
      name: "hello-sre",
      artifact: { type: "agent", name: "hello-sre", digest: DIGEST_D },
      target: { replicas: 1 },
    });
  });

  it("surfaces a parked rollback with its decisionId and ruleIds", async () => {
    mockDetail({
      "/releases": (_url: string, init?: RequestInit) =>
        init?.method === "POST"
          ? json({ state: "awaiting_approval", decisionId: "01a212de-b258-75af-9b37-9784be9af948", ruleIds: ["s42.demo.require-approval"] }, 202)
          : json({ items: [CUR, OTHER] }),
    });
    renderApp("/deployments/e2e-demo/hello-sre");
    fireEvent.click(await screen.findByRole("button", { name: `Roll back hello-sre to ${DIGEST_B.slice(0, 19)}` }));
    fireEvent.click(screen.getByRole("button", { name: "Create revision N+1" }));
    await screen.findByText("Parked pending approval");
    expect(screen.getByText("01a212de-b258-75af-9b37-9784be9af948")).toBeTruthy();
    expect(screen.getByText("s42.demo.require-approval")).toBeTruthy();
  });

  it("refuses mcp rollbacks client-side", async () => {
    mockConsole({
      "/describe": () => json({ release: MCP_RELEASE, events: [] }),
      "/releases": () => json({ items: [] }),
    });
    renderApp("/deployments/e2e-demo/hello-sre");
    await screen.findByText(/Rollback for mcp releases is CLI-only/);
    expect(screen.queryByRole("button", { name: /Roll back/ })).toBeNull();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("limit=500")).length).toBe(0);
  });
});
