// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken, signals } from "../api/client.js";
import { clearPendingLink } from "../api/link.js";
import { sha256Digest, textToBase64 } from "../api/publish.js";
import { App } from "../App.js";

const NOW = "2026-11-25T10:00:00Z";
const AB = "ab".repeat(32);
const CD = "cd".repeat(32);
const EF = "ef".repeat(32);
const FUTURE_ISO = new Date(Date.now() + 15 * 60_000).toISOString();
const FUTURE_EXP = Math.floor(Date.now() / 1000) + 900;

function b64url(value: unknown): string {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const TOKEN = `${b64url({ alg: "none" })}.${b64url({ sid: "s1", exp: FUTURE_EXP })}.sig`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const WHOAMI = {
  principal: { type: "user", id: "u1", displayName: "Ada", email: "ada@example.test" },
  bindings: [
    { id: "b1", scope: "workspace", workspace: "acme", role: { name: "admin" }, subject: { type: "user", id: "u1" }, createdAt: NOW },
  ],
};

const WORKSPACES = [
  { id: "w1", name: "acme", status: "active", createdAt: NOW },
  { id: "w2", name: "beta", status: "active", createdAt: NOW },
];

type Handler = (url: string, method: string, init?: RequestInit) => Response | undefined;

let fetchMock: ReturnType<typeof vi.fn>;
let requests: Array<{ url: string; method: string; init?: RequestInit }>;

function mockConsole(authed: boolean, handler?: Handler): void {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("?")[0];
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push({ url, method, init });
    const custom = handler?.(url, method, init);
    if (custom) return Promise.resolve(custom);
    if (path === "/auth/config") return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true, client: "console" }));
    if (path === "/auth/session") {
      return Promise.resolve(
        authed
          ? json({ accessToken: TOKEN, expiresAt: FUTURE_ISO, principal: WHOAMI.principal })
          : json({ type: "unauthenticated", title: "No console session" }, 401),
      );
    }
    if (path === "/auth/session/pickup") return Promise.resolve(json({ accessToken: TOKEN, expiresAt: FUTURE_ISO }));
    if (path === "/auth/logout") return Promise.resolve(json({}));
    if (url.includes("/v1/whoami")) return Promise.resolve(json(WHOAMI));
    if (path === "/v1/workspaces" && method === "GET") return Promise.resolve(json({ items: WORKSPACES }));
    return Promise.resolve(json({ type: "not-found", title: "Route not in the BFF closed set" }, 404));
  });
}

function renderApp(route: string): HTMLElement {
  const { container } = render(
    <MemoryRouter initialEntries={[route]}>
      <App />
    </MemoryRouter>,
  );
  return container;
}

function parseBody(init?: RequestInit): unknown {
  return init?.body ? JSON.parse(String(init.body)) : undefined;
}

beforeEach(() => {
  fetchMock = vi.fn();
  requests = [];
  vi.stubGlobal("fetch", fetchMock);
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // private-mode: nothing persisted
  }
  clearPendingLink();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signals.setDegraded(null);
  signals.setRetry(null);
  setAccessToken(null);
  clearPendingLink();
  try {
    window.localStorage.clear();
    window.sessionStorage.clear();
  } catch {
    // private-mode: nothing persisted
  }
});

describe("deep link handoff", () => {
  it("saves an anonymous destination for sign-in pickup and navigates there after login", async () => {
    mockConsole(false, (url, method) => {
      const path = url.split("?")[0];
      if (path === "/link/exchange" && method === "POST") {
        return json({ workspace: "beta", view: "/lens/usage", subject: "u1", exp: FUTURE_EXP });
      }
      if (path === "/v1/lens/usage" && method === "POST") return json({ groups: [] });
      return undefined;
    });
    renderApp("/link?slt=one-time-token");
    await screen.findByRole("heading", { name: "Sign in to Weftplane Console" });
    expect(screen.getByText(/Deep link pending/)).toBeTruthy();
    const pending = JSON.parse(window.sessionStorage.getItem("console.link.pending") ?? "{}") as Record<string, unknown>;
    expect(pending.workspace).toBe("beta");
    expect(pending.view).toBe("/lens/usage");
    expect(JSON.stringify(pending)).not.toContain("one-time-token");

    fireEvent.change(screen.getByLabelText("Token"), { target: { value: "id-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with ID token" }));
    await screen.findByRole("heading", { name: "Token usage" });
    const picker = screen.getByLabelText("Workspace") as HTMLSelectElement;
    expect(picker.value).toBe("beta");
    const usageCall = requests.find((r) => r.url === "/v1/lens/usage" && r.method === "POST");
    expect(parseBody(usageCall?.init)).toMatchObject({ workspace: "beta" });
    expect(requests.some((r) => r.url.split("?")[0] === "/auth/session/pickup" && r.method === "POST")).toBe(true);
    expect(window.sessionStorage.getItem("console.link.pending")).toBeNull();
  });

  it("prompts for a workspace switch instead of navigating across workspaces", async () => {
    mockConsole(true, (url, method) => {
      const path = url.split("?")[0];
      if (path === "/link/exchange" && method === "POST") {
        return json({ workspace: "beta", view: "/lens/usage", subject: "u1", exp: FUTURE_EXP });
      }
      if (path === "/v1/lens/usage" && method === "POST") return json({ groups: [] });
      return undefined;
    });
    renderApp("/link?slt=switch-token");
    await screen.findByRole("heading", { name: "Switch workspace?" });
    expect(screen.getByText(/currently in/)).toBeTruthy();
    expect(screen.getByText("acme")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Switch workspace and continue" }));
    await screen.findByRole("heading", { name: "Token usage" });
    expect((screen.getByLabelText("Workspace") as HTMLSelectElement).value).toBe("beta");
    const usageCall = requests.find((r) => r.url === "/v1/lens/usage" && r.method === "POST");
    expect(parseBody(usageCall?.init)).toMatchObject({ workspace: "beta" });
  });
});

describe("sessions", () => {
  it("revokes the current session after confirmation and signs out", async () => {
    let revoked = false;
    mockConsole(true, (url, method) => {
      const path = url.split("?")[0];
      if (path === "/v1/auth/sessions" && method === "GET") {
        return json({
          items: [
            { id: "s1", client: "console", deviceLabel: "laptop", createdAt: NOW, lastRefreshedAt: NOW, expiresAt: FUTURE_ISO },
            { id: "s2", client: "cli", deviceLabel: "desktop", createdAt: NOW, lastRefreshedAt: NOW, expiresAt: FUTURE_ISO },
          ],
        });
      }
      if (path === "/v1/auth/sessions/s1" && method === "DELETE") {
        revoked = true;
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    renderApp("/settings/sessions");
    await screen.findByText("laptop");
    expect(screen.getByText("current")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Revoke session s1" }));
    expect(requests.some((r) => r.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await screen.findByRole("heading", { name: "Sign in to Weftplane Console" });
    expect(revoked).toBe(true);
    const deleteCall = requests.find((r) => r.url === "/v1/auth/sessions/s1" && r.method === "DELETE");
    expect(deleteCall).toBeTruthy();
    expect(requests.some((r) => r.url.split("?")[0] === "/auth/logout" && r.method === "POST")).toBe(true);
  });
});

describe("workspace admin", () => {
  it("requires the typed workspace name before deleting and reports the grace period", async () => {
    let deleted = false;
    mockConsole(true, (url, method) => {
      const path = url.split("?")[0];
      if (path === "/v1/workspaces" && method === "GET") {
        const items = deleted
          ? [{ ...WORKSPACES[0], status: "deleting", updatedAt: NOW }, WORKSPACES[1]]
          : WORKSPACES;
        return json({ items });
      }
      if (path === "/v1/workspaces/acme" && method === "DELETE") {
        deleted = true;
        return new Response(null, { status: 204 });
      }
      return undefined;
    });
    renderApp("/admin/workspaces");
    await screen.findByRole("button", { name: "Delete workspace acme" });
    fireEvent.click(screen.getByRole("button", { name: "Delete workspace acme" }));
    const panel = screen.getByRole("group", { name: "Confirm deletion of acme" });
    const confirm = within(panel).getByRole("button", { name: "Confirm delete" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Type acme to confirm deletion"), { target: { value: "acme" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await screen.findByText(/marked deleting/);
    expect(screen.getByText(/7-day grace period/)).toBeTruthy();
    const deleteCall = requests.find((r) => r.url === "/v1/workspaces/acme" && r.method === "DELETE");
    expect(deleteCall).toBeTruthy();
    expect(parseBody(deleteCall?.init)).toBeUndefined();
  });
});

describe("deploy new", () => {
  it("submits a digest-pinned release with secretKeyRef values", async () => {
    mockConsole(true, (url, method) => {
      const path = url.split("?")[0];
      if (path === "/v1/artifacts" && method === "GET") {
        return json({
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
          facets: {},
          nextCursor: null,
        });
      }
      if (path === "/v1/resolve" && method === "GET") {
        return json({
          artifactId: "a1",
          versionId: "v1",
          version: "1.2.0",
          digest: `sha256:${AB}`,
          repo: "ghcr.io/weftplane/agents/sre-assistant",
          policyState: "clear",
        });
      }
      if (path === "/v1/workspaces/acme/releases" && method === "POST") {
        return json({
          id: "r1",
          name: "my-release",
          namespace: "wp-acme-main",
          workspace: "acme",
          project: "main",
          artifact: { type: "agent", name: "sre-assistant", digest: `sha256:${AB}`, repository: "ghcr.io/weftplane/agents/sre-assistant" },
          runtime: { adapter: "kagent", replicas: 2 },
          revision: 1,
          createdAt: NOW,
        });
      }
      return undefined;
    });
    renderApp("/deploy/new");
    await screen.findByText("sre-assistant");
    fireEvent.click(screen.getByRole("button", { name: "Select artifact agent/sre-assistant" }));
    await screen.findByText("Pinned digest");
    fireEvent.change(screen.getByLabelText(/Project/), { target: { value: "main" } });
    fireEvent.change(screen.getByLabelText(/Release name/), { target: { value: "my-release" } });
    fireEvent.change(screen.getByLabelText(/Replicas/), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText(/Runtime adapter/), { target: { value: "kagent" } });
    expect(screen.queryByLabelText(/Cluster/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add value" }));
    fireEvent.change(screen.getByLabelText("Value 1 key"), { target: { value: "apiKey" } });
    fireEvent.change(screen.getByLabelText("Value 1 source"), { target: { value: "secretKeyRef" } });
    fireEvent.change(screen.getByLabelText("Value 1 secret name"), { target: { value: "model-credentials" } });
    fireEvent.change(screen.getByLabelText("Value 1 secret key"), { target: { value: "api-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Deploy release" }));
    await screen.findByRole("heading", { name: "Release created" });
    const post = requests.find((r) => r.url === "/v1/workspaces/acme/releases" && r.method === "POST");
    expect(post).toBeTruthy();
    expect(parseBody(post?.init)).toEqual({
      project: "main",
      name: "my-release",
      artifact: { type: "agent", name: "sre-assistant", digest: `sha256:${AB}` },
      target: { replicas: 2 },
      runtime: { adapter: "kagent" },
      values: { apiKey: { secretKeyRef: { name: "model-credentials", key: "api-key" } } },
    });
    expect(JSON.stringify(parseBody(post?.init))).not.toContain("secret-value");
    expect(JSON.stringify(parseBody(post?.init))).not.toContain('"cluster"');
    expect(screen.getByRole("link", { name: "wp-acme-main/my-release" })).toBeTruthy();
  });
});

describe("publish", () => {
  it("validates, pushes, reports, polls, and commits with policy pending", async () => {
    const instructions = "You are a helpful release assistant.";
    const instructionsDigest = await sha256Digest(new TextEncoder().encode(instructions));
    const commitResult = {
      sessionId: "sess-1",
      artifactId: "a1",
      digest: `sha256:${AB}`,
      policyPending: true,
      policyState: "pending",
      version: "2.0.0",
    };
    mockConsole(true, (url, method, init) => {
      const path = url.split("?")[0];
      if (path === "/publish/session" && method === "POST") {
        return json(
          {
            session: { id: "sess-1", state: "validating", specDigest: `sha256:${EF}` },
            report: { referrals: [] },
            pushPlan: { repo: "localhost:5000/agents/demo-agent", versionTag: "2.0.0" },
          },
          201,
        );
      }
      if (path === "/publish/push" && method === "POST") {
        return json({
          sessionId: "sess-1",
          manifestDigest: `sha256:${CD}`,
          configDigest: `sha256:${EF}`,
          versionTag: "2.0.0",
          repo: "localhost:5000/agents/demo-agent",
          layers: [],
        });
      }
      if (path === "/v1/publish/sessions/sess-1/manifest" && method === "PUT") {
        return json({ session: { id: "sess-1", state: "validating", manifestDigest: `sha256:${CD}` } });
      }
      if (path === "/v1/publish/sessions/sess-1" && method === "GET") {
        return json({ session: { id: "sess-1", state: "committed", manifestDigest: `sha256:${CD}` } });
      }
      if (path === "/publish/commit" && method === "POST") {
        void init;
        return json(commitResult, 201);
      }
      return undefined;
    });
    renderApp("/publish");
    await screen.findByText("Publish artifact");
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "demo-agent" } });
    fireEvent.change(screen.getByLabelText(/^Version/), { target: { value: "2.0.0" } });
    fireEvent.change(screen.getByLabelText(/Layer 1 text content/), { target: { value: instructions } });
    await waitFor(() => {
      const descriptor = screen.getByLabelText(/Descriptor JSON/) as HTMLTextAreaElement;
      expect(descriptor.value).toContain(instructionsDigest);
    });
    fireEvent.click(screen.getByRole("button", { name: "Validate and push" }));
    await screen.findByRole("heading", { name: "Publish committed" });
    expect(screen.getByText(/Policy pre-check is pending/)).toBeTruthy();
    expect(screen.getByText("pending")).toBeTruthy();

    const sessionCall = requests.find((r) => r.url === "/publish/session" && r.method === "POST");
    const sessionBody = parseBody(sessionCall?.init) as {
      workspace: string;
      type: string;
      name: string;
      version: string;
      descriptor: { spec: { instructionsDigest: string; name: string; version: string } };
    };
    expect(sessionBody.workspace).toBe("acme");
    expect(sessionBody.type).toBe("agent");
    expect(sessionBody.name).toBe("demo-agent");
    expect(sessionBody.version).toBe("2.0.0");
    expect(sessionBody.descriptor.spec.name).toBe("demo-agent");
    expect(sessionBody.descriptor.spec.version).toBe("2.0.0");
    expect(sessionBody.descriptor.spec.instructionsDigest).toBe(instructionsDigest);

    const pushCall = requests.find((r) => r.url === "/publish/push" && r.method === "POST");
    const pushBody = parseBody(pushCall?.init) as {
      sessionId: string;
      descriptor: unknown;
      layers: Array<{ mediaType: string; contentBase64: string }>;
    };
    expect(pushBody.sessionId).toBe("sess-1");
    expect(pushBody.descriptor).toEqual(sessionBody.descriptor);
    expect(pushBody.layers).toEqual([
      {
        mediaType: "application/vnd.weftplane.agent.instructions.v1+markdown",
        contentBase64: textToBase64(instructions),
      },
    ]);

    const manifestCall = requests.find((r) => r.url.startsWith("/v1/publish/sessions/sess-1/manifest"));
    expect(manifestCall?.url).toContain("workspace=acme");
    expect(manifestCall?.method).toBe("PUT");
    expect(parseBody(manifestCall?.init)).toEqual({ manifestDigest: `sha256:${CD}` });
    const pollCall = requests.find((r) => r.url.startsWith("/v1/publish/sessions/sess-1?"));
    expect(pollCall?.url).toContain("workspace=acme");
    expect(pollCall?.method).toBe("GET");
    const commitCall = requests.find((r) => r.url === "/publish/commit" && r.method === "POST");
    expect(parseBody(commitCall?.init)).toEqual({ workspace: "acme", sessionId: "sess-1" });
    expect(screen.getByRole("link", { name: "Open artifact" }).getAttribute("href")).toBe("/catalog/agent/demo-agent");
  }, 10_000);
});
