// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signals } from "../api/client.js";
import { App } from "../App.js";

const GATE_APPROVAL = {
  id: "01a27aad-09db-7aab-9146-b8d5dbb4f511",
  changeDigest: "sha256:aab235729c85cef459477d79418dcd3c6710e6d35e71204",
  subjectKind: "AgentRelease",
  subjectNs: "wp-default-wp-demo-06aa2934",
  subjectName: "sample-agent-alpha",
  workspace: "01a2662f-7014-7000-a73e-09df0443b00f",
  requestedBy: "system:serviceaccount:weftplane-system:weftplane-core",
  requiredApprovers: [{ type: "user", id: "sa/core" }],
  approvalsRequired: 1,
  status: "pending",
  expiresAt: "2026-12-16T17:08:10.331864Z",
  createdAt: "2026-12-15T17:08:10.331864Z",
  snapshottedObject: {
    apiVersion: "agents.weftplane.io/v1alpha1",
    kind: "AgentRelease",
    metadata: {
      name: "sample-agent-alpha",
      namespace: "wp-default-wp-demo-06aa2934",
      generation: 1,
      creationTimestamp: "2026-12-15T17:08:10Z",
      annotations: {
        "annotations.weftplane.io/artifact-name": "sample-agent-alpha",
        "annotations.weftplane.io/artifact-type": "agent",
        "annotations.weftplane.io/digest": "sha256:6fa8d85f2cdd674daeb6d291a6d45e7494c68df0c89498b250718817650f8096",
      },
    },
    spec: {
      artifact: {
        repository: "oci.homelab.lan/default/weftplane/agent/sample-agent-alpha",
        digest: "sha256:6fa8d85f2cdd674daeb6d291a6d45e7494c68df0c89498b250718817650f8096",
        version: "0.1.1",
      },
      runtime: { adapter: "kagent", replicas: 1, serviceAccountName: "default" },
    },
  },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/auth/config")) return Promise.resolve(json({ idpEnabled: false, pickupEnabled: true }));
    if (url.includes("/auth/session")) return Promise.resolve(json({ accessToken: "fake.jwt.token", expiresAt: new Date(Date.now() + 900_000).toISOString() }));
    if (url.includes("/v1/whoami")) return Promise.resolve(json({ principal: { type: "user", id: "u1" }, bindings: [{ id: "b1", scope: "workspace", workspace: "default", role: "approver" }] }));
    if (url.includes("/v1/workspaces")) return Promise.resolve(json({ items: [{ id: "w1", name: "default", status: "active", createdAt: "2026-01-01T00:00:00Z" }] }));
    if (url.includes("/v1/approvals?")) return Promise.resolve(json({ approvals: [GATE_APPROVAL] }));
    return Promise.resolve(json({ type: "not-found", title: "no", status: 404 }, 404));
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  signals.setDegraded(null);
  signals.setRetry(null);
});

describe("approvals inbox (Gate proto shape)", () => {
  it("renders rows from the protojson approval wire form", async () => {
    render(
      <MemoryRouter initialEntries={["/approvals"]}>
        <App />
      </MemoryRouter>,
    );
    expect((await screen.findAllByText("sample-agent-alpha")).length).toBeGreaterThan(0);
    expect(screen.getByText("wp-default-wp-demo-06aa2934")).toBeTruthy();
    expect(screen.getByText("wp-demo")).toBeTruthy();
  });
});
