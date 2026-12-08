// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, setAccessToken, setUnauthenticatedHandler } from "../api/client.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// api() mutates one shared headers object across attempts, so snapshot the
// serialized headers inside the mock, exactly as real fetch would see them.
function recordingFetch(responses: Response[]): { fetch: ReturnType<typeof vi.fn>; seen: Headers[] } {
  const seen: Headers[] = [];
  let n = 0;
  const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return Promise.resolve(responses[Math.min(n++, responses.length - 1)]);
  });
  return { fetch, seen };
}

afterEach(() => {
  setAccessToken(null);
  setUnauthenticatedHandler(async () => false);
  vi.unstubAllGlobals();
});

describe("api 401 retry", () => {
  it("retries with the authorization header refreshed by onUnauthenticated", async () => {
    setAccessToken("old-token");
    const { fetch, seen } = recordingFetch([
      json({ type: "unauthenticated", title: "unauthenticated" }, 401),
      json({ items: [] }),
    ]);
    vi.stubGlobal("fetch", fetch);
    setUnauthenticatedHandler(async () => {
      setAccessToken("new-token");
      return true;
    });

    const doc = await api<{ items: unknown[] }>("/v1/workspaces");

    expect(doc).toEqual({ items: [] });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(seen[0].get("authorization")).toBe("Bearer old-token");
    expect(seen[1].get("authorization")).toBe("Bearer new-token");
  });

  it("drops the authorization header on retry when refresh leaves no token", async () => {
    setAccessToken("old-token");
    const { fetch, seen } = recordingFetch([
      json({ type: "unauthenticated", title: "unauthenticated" }, 401),
      json({ items: [] }),
    ]);
    vi.stubGlobal("fetch", fetch);
    setUnauthenticatedHandler(async () => {
      setAccessToken(null);
      return true;
    });

    await api("/v1/workspaces");

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(seen[1].get("authorization")).toBeNull();
  });

  it("keeps one idempotency key across the retry", async () => {
    setAccessToken("old-token");
    const { fetch, seen } = recordingFetch([
      json({ type: "unauthenticated", title: "unauthenticated" }, 401),
      json({ ok: true }),
    ]);
    vi.stubGlobal("fetch", fetch);
    setUnauthenticatedHandler(async () => {
      setAccessToken("new-token");
      return true;
    });

    await api("/v1/deploy", { method: "POST", body: { name: "x" } });

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(seen[0].get("idempotency-key")).toBeTruthy();
    expect(seen[1].get("idempotency-key")).toBe(seen[0].get("idempotency-key"));
    expect(seen[1].get("authorization")).toBe("Bearer new-token");
  });
});
