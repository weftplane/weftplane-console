// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const NOW = "2026-01-01T00:00:00Z";
const USER = {
  id: "u1",
  issuer: "https://idp.example",
  subject: "sub-1",
  email: "ada@example.com",
  displayName: "Ada",
  status: "active",
  lastLoginAt: NOW,
  createdAt: NOW,
};
const GROUP = {
  id: "g1",
  source: "local",
  name: "platform-admins",
  members: [{ userId: "u1" }],
  createdAt: NOW,
};
const PROJECT = {
  id: "p1",
  workspaceId: "w1",
  name: "main",
  namespace: "wp-acme-main",
  status: "active",
  createdAt: NOW,
};
const SERVICE_ACCOUNT = {
  id: "sa1",
  workspaceId: "w1",
  name: "ci-deployer",
  description: "CI",
  status: "active",
  createdAt: NOW,
};
const PLATFORM_BINDING = {
  id: "pb1",
  scope: "platform",
  role: { name: "admin" },
  subject: { type: "user", id: "u1" },
  createdAt: NOW,
};
const WORKSPACE_BINDING = {
  id: "wb1",
  scope: "workspace",
  workspace: "acme",
  workspaceId: "w1",
  role: { customRoleId: "cr1" },
  subject: { type: "group", id: "g1" },
  createdAt: NOW,
};
const PROJECT_BINDING = {
  id: "prb1",
  scope: "project",
  workspace: "acme",
  workspaceId: "w1",
  project: "main",
  projectId: "p1",
  role: { name: "deployer" },
  subject: { type: "user", id: "u3" },
  createdAt: NOW,
};
const CUSTOM_ROLE = {
  id: "cr1",
  name: "release-manager",
  rules: [{ action: "deploy", effect: "allow" }],
  version: 2,
  createdAt: NOW,
};

let fetchMock: ReturnType<typeof vi.fn>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function mockConsole(): void {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "acme", role: "viewer" }] }));
    if (url.endsWith("/v1/workspaces")) return Promise.resolve(json({ items: [{ id: "w1", name: "acme", status: "active", createdAt: NOW }] }));
    if (url.includes("/v1/users")) return Promise.resolve(json({ items: [USER] }));
    if (url.includes("/v1/groups")) return Promise.resolve(json({ items: [GROUP] }));
    if (url.includes("/v1/platform/role_bindings")) {
      return Promise.resolve(json({ items: [PLATFORM_BINDING] }, method === "POST" ? 201 : 200));
    }
    if (url.includes("/v1/workspaces/acme/projects/main/role_bindings")) {
      return Promise.resolve(json({ items: [PROJECT_BINDING] }, method === "POST" ? 201 : 200));
    }
    if (url.includes("/v1/workspaces/acme/projects")) return Promise.resolve(json({ items: [PROJECT] }));
    if (url.includes("/v1/workspaces/acme/role_bindings")) {
      return Promise.resolve(json({ items: [WORKSPACE_BINDING] }, method === "POST" ? 201 : 200));
    }
    if (url.includes("/v1/workspaces/acme/roles")) return Promise.resolve(json({ items: [CUSTOM_ROLE] }));
    if (url.includes("/service_accounts/sa1/tokens")) return Promise.resolve(json({ items: [] }));
    if (url.includes("/v1/workspaces/acme/service_accounts")) return Promise.resolve(json({ items: [SERVICE_ACCOUNT] }));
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

describe("policy packs", () => {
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
    const auditLinks = screen.getAllByRole("link", { name: "Audit" });
    expect(auditLinks.some((a) => a.getAttribute("href") === "/audit")).toBe(true);
  });

  it("validates CEL syntax parse-only and never calls a policy API", async () => {
    const c = renderApp("/policies");
    await screen.findByText("Policy packs");
    expect(screen.getAllByText("CEL syntax OK (parse-only; never evaluated in browser)").length).toBe(3);
    const expr = screen.getByLabelText(/Rule 1 CEL expression/i) as HTMLTextAreaElement;
    fireEvent.change(expr, { target: { value: "wp.digestPinned((" } });
    expect((await screen.findAllByText(/CEL syntax error:/)).length).toBeGreaterThan(0);
    fireEvent.change(expr, { target: { value: "wp.digestPinned() && wp.signatureVerified()" } });
    await waitFor(() => expect(screen.queryByText(/CEL syntax error:/)).toBeNull());
    expect(screen.getAllByText("CEL syntax OK (parse-only; never evaluated in browser)").length).toBe(3);
    const policyCalls = fetchMock.mock.calls.filter(([u]) => /\/v1\/policies/.test(String(u)));
    expect(policyCalls).toEqual([]);
    await axeCheck(c);
  });

  it("authors a pack draft with snippets, JSON preview, and disabled Save", async () => {
    const c = renderApp("/policies");
    await screen.findByText("Policy packs");
    fireEvent.click(screen.getByRole("button", { name: "Insert wp.digestPinned into rule 1" }));
    const expr = screen.getByLabelText(/Rule 1 CEL expression/i) as HTMLTextAreaElement;
    expect(expr.value).toBe("wp.signatureVerified() && wp.digestPinned()");
    const preview = screen.getByText(/"kind": "AgentPolicy"/);
    expect(preview.tagName).toBe("PRE");
    expect(preview.textContent).toContain('"apiVersion": "agents.weftplane.io/v1alpha1"');
    expect(preview.textContent).toContain('"expression": "wp.signatureVerified() && wp.digestPinned()"');
    expect(preview.textContent).not.toContain('"severity"');
    expect(preview.textContent).not.toContain('"approval"');
    expect(preview.textContent).toContain('"action": "deny"');
    expect(screen.getByText("Pack JSON preview")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Insert wp\./ })).toHaveLength(8);
    const planned = screen.getByRole("button", { name: "wp.slsaAtLeast is planned and not insertable" }) as HTMLButtonElement;
    expect(planned.disabled).toBe(true);
    expect(screen.getByText(/not registered in Gate and are not insertable/)).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save pack (disabled)" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toContain("OQ-console-01");
    expect(screen.getAllByText(/OQ-console-01/).length).toBeGreaterThanOrEqual(1);
    expect(fetchMock.mock.calls.filter(([u]) => /\/v1\/policies/.test(String(u)))).toEqual([]);
    await axeCheck(c);
  });
});

describe("admin IAM shells", () => {
  it("loads and manages workspace service accounts through the BFF", async () => {
    const c = renderApp("/admin/service-accounts");
    await screen.findByText("Service accounts");
    await screen.findByText("ci-deployer");
    expect(screen.getByText(/revealed exactly once/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "API tokens — ci-deployer" })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/v1/workspaces/acme/service_accounts"))).toBe(true);
    await axeCheck(c);
  });

  it("loads projects through the BFF", async () => {
    const c = renderApp("/admin/projects");
    await screen.findByText("Projects admin");
    await screen.findByText("wp-acme-main");
    expect(screen.getByText("main")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/v1/workspaces/acme/projects"))).toBe(true);
    await axeCheck(c);
  });

  it("loads users, groups, bindings, and custom roles through the BFF", async () => {
    const c = renderApp("/admin/users");
    await screen.findByText("Users and groups");
    await screen.findAllByText("Ada");
    expect(screen.getByText("release-manager")).toBeTruthy();
    expect(screen.getByText("user:u1")).toBeTruthy();
    expect(screen.getByText("group:g1")).toBeTruthy();
    expect(screen.getAllByText("platform-admins").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("cr1").length).toBeGreaterThanOrEqual(1);
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    for (const path of [
      "/v1/users",
      "/v1/groups",
      "/v1/platform/role_bindings",
      "/v1/workspaces/acme/role_bindings",
      "/v1/workspaces/acme/projects/main/role_bindings",
      "/v1/workspaces/acme/roles",
    ]) {
      expect(urls.some((u) => u.includes(path))).toBe(true);
    }
    await axeCheck(c);
  });

  it("creates workspace bindings at workspace scope and project bindings at the project endpoint", async () => {
    const c = renderApp("/admin/users");
    await screen.findByText("Users and groups");
    await screen.findByRole("option", { name: "main" });

    const subjectInputs = screen.getAllByLabelText("Subject ID") as HTMLInputElement[];
    fireEvent.change(subjectInputs[0], { target: { value: "u1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create workspace binding" }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) => String(u).endsWith("/v1/workspaces/acme/role_bindings") && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        scope: "workspace",
        role: { name: "viewer" },
        subject: { type: "user", id: "u1" },
      });
    });

    await waitFor(() => expect((screen.getAllByLabelText("Subject ID")[1] as HTMLInputElement).value).toBe(""));
    fireEvent.change(screen.getAllByLabelText("Subject ID")[1], { target: { value: "u2" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project binding" }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, init]) => String(u).endsWith("/v1/workspaces/acme/projects/main/role_bindings") && init?.method === "POST",
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        scope: "project",
        role: { name: "viewer" },
        subject: { type: "user", id: "u2" },
      });
      const workspaceBodies = fetchMock.mock.calls
        .filter(([u, init]) => String(u).endsWith("/v1/workspaces/acme/role_bindings") && init?.method === "POST")
        .map(([, init]) => JSON.parse(String(init?.body)));
      expect(workspaceBodies.every((b) => b.scope === "workspace" && !("project" in b))).toBe(true);
    });
    await axeCheck(c);
  });

  it("routes clusters and webhooks to the overview fallback", async () => {
    renderApp("/admin/clusters");
    await screen.findByRole("heading", { name: "Overview" });
    cleanup();
    renderApp("/admin/webhooks");
    await screen.findByRole("heading", { name: "Overview" });
  });
});
