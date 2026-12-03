// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const APPROVAL = {
  id: "01a212d2-a6b4-7be2-882e-8e0ae509e703",
  name: "s42-approve",
  namespace: "e2e-demo",
  workspace: "acme",
  project: "e2e-demo",
  artifact: {
    type: "agent",
    name: "hello-sre",
    digest: "sha256:" + "29".repeat(32),
    repository: "weftplane-oci.weftplane.svc.cluster.local/acme/weftplane/agent/hello-sre",
  },
  runtime: { adapter: "kagent", replicas: 1, serviceAccountName: "default" },
  revision: 1,
  resourceVersion: "1226467",
  conditions: [
    { type: "Ready", status: "False", lastTransitionTime: "2026-11-25T11:44:23.000Z", reason: "ChildrenProgressing", message: "" },
    { type: "Placed", status: "True", lastTransitionTime: "2026-11-25T11:44:23.000Z", reason: "WorkloadObserved", message: "" },
  ],
  createdAt: "2026-11-25T11:44:23.000Z",
};

const RELEASE_DEGRADED = {
  id: "9b459e9c-c473-443e-987d-fb98d9797ad5",
  name: "hello-sre-cli",
  namespace: "e2e-demo",
  workspace: "acme",
  project: "e2e-demo",
  artifact: { type: "agent", name: "hello-sre", digest: "sha256:" + "29".repeat(32), repository: "weftplane-oci/acme/hello-sre" },
  runtime: { adapter: "kagent", replicas: 1 },
  revision: 3,
  conditions: [{ type: "Ready", status: "False", lastTransitionTime: "2026-11-20T08:23:15.000Z", reason: "ChildrenProgressing", message: "workload exists but is not yet available" }],
  createdAt: "2026-11-20T08:23:15.000Z",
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
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "approver" }] }));
    if (url.includes("/v1/workspaces") && !url.includes("releases")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    const hit = Object.entries(extra).find(([k]) => url.includes(k));
    if (hit) return Promise.resolve(hit[1](url, init));
    return Promise.resolve(json({ type: "not-found", title: "Route not in the BFF closed set" }, 404));
  });
}

const approvalsCalls = (): number => fetchMock.mock.calls.filter(([u]) => String(u).includes("/v1/approvals?")).length;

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

describe("approvals inbox", () => {
  it("lists pending approvals with artifact and digest", async () => {
    mockConsole({ "/v1/approvals?": () => json({ approvals: [APPROVAL], next_page_token: "" }) });
    const c = renderApp("/approvals");
    await screen.findByLabelText("Review s42-approve");
    expect(screen.getByText("s42-approve")).toBeTruthy();
    expect(screen.getAllByText("e2e-demo").length).toBe(2);
    await axeCheck(c);
  });

  it("records an approval decision and refreshes the inbox", async () => {
    let decideBody: unknown;
    mockConsole({
      "/v1/approvals?": () => json({ approvals: [APPROVAL], next_page_token: "" }),
      "/decision": (_url: string, init?: RequestInit) => {
        decideBody = JSON.parse(String(init?.body));
        return json({ id: APPROVAL.id, name: APPROVAL.name });
      },
    });
    renderApp("/approvals");
    fireEvent.click(await screen.findByLabelText("Review s42-approve"));
    fireEvent.click(screen.getByRole("radio", { name: "Approve" }));
    fireEvent.change(screen.getByLabelText("Note (recorded verbatim)"), { target: { value: "  ship it  " } });
    fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
    expect(decideBody).toEqual({ decision: "approve", note: "  ship it  " });
    await screen.findByText(/Decision recorded for s42-approve: approved/);
    await waitFor(() => expect(approvalsCalls()).toBe(2));
    expect(screen.queryByRole("button", { name: "Record decision" })).toBeNull();
  });

  it("surfaces approval-refused verbatim and refreshes the stale inbox", async () => {
    mockConsole({
      "/v1/approvals?": () => json({ approvals: [APPROVAL], next_page_token: "" }),
      "/decision": () => json({ type: "approval-refused", title: "Approval refused", detail: "approval already decided by another approver", status: 409 }, 409),
    });
    renderApp("/approvals");
    fireEvent.click(await screen.findByLabelText("Review s42-approve"));
    fireEvent.click(screen.getByRole("radio", { name: "Deny" }));
    fireEvent.click(screen.getByRole("button", { name: "Record decision" }));
    await screen.findByText("approval already decided by another approver");
    await waitFor(() => expect(approvalsCalls()).toBe(2));
  });

  it("renders a non-approver's 403 as a problem banner, not a crash", async () => {
    mockConsole({ "/v1/approvals?": () => json({ type: "forbidden", title: "Forbidden", detail: "approval.decide required", status: 403 }, 403) });
    const c = renderApp("/approvals");
    await screen.findByText("Forbidden");
    expect(screen.getByText("approval.decide required")).toBeTruthy();
    await axeCheck(c);
  });
});

describe("overview wiring", () => {
  it("shows the pending approvals count and degraded release banners", async () => {
    mockConsole({
      "/v1/approvals?": () => json({ approvals: [APPROVAL], next_page_token: "" }),
      "/releases": () => json({ items: [RELEASE_DEGRADED] }),
    });
    const c = renderApp("/");
    await screen.findByText(/1 pending approval — open the inbox/);
    await screen.findByRole("link", { name: "e2e-demo/hello-sre-cli" });
    await axeCheck(c);
  });

  it("hides the approvals count behind a muted note for non-approvers", async () => {
    mockConsole({
      "/v1/approvals?": () => json({ type: "forbidden", title: "Forbidden", detail: "approval.decide required", status: 403 }, 403),
      "/releases": () => json({ items: [] }),
    });
    const c = renderApp("/");
    await screen.findByText("Approver role required to view the inbox.");
    await screen.findByText("All releases Ready in acme.");
    await axeCheck(c);
  });

  it("never claims all-releases-ready when the releases fetch fails", async () => {
    mockConsole({
      "/v1/approvals?": () => json({ approvals: [], next_page_token: "" }),
      "/releases": () => json({ type: "upstream", title: "Registry unavailable", detail: "releases list failed", status: 503 }, 503),
    });
    const c = renderApp("/");
    await screen.findByText(/Releases unavailable: Registry unavailable/);
    expect(screen.queryByText(/All releases Ready/)).toBeNull();
    await axeCheck(c);
  });
});
