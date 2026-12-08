// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { getTrace, queryTraces } from "../api/lens.js";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// protojson omits default-valued fields: a clean span has NO errorType, a
// root span has NO parentSpanId, and 64-bit-ish numerics ride as strings.
// The decode layer must restore the declared LensSpan shape or renderers
// like isErr (`errorType !== ""`) and root detection (`parentSpanId === ""`)
// misfire on real lens wire data.
describe("lens decode normalization", () => {
  it("restores omitted defaults and coerces numeric strings in queryTraces", async () => {
    const wire = {
      spans: [
        {
          traceId: "t".repeat(32),
          spanId: "root1",
          name: "agent.run",
          spanKind: 1,
          statusCode: "1",
          durationNs: "1500000000",
          ts: "2026-12-08T09:00:00Z",
        },
        {
          traceId: "t".repeat(32),
          spanId: "child1",
          parentSpanId: "root1",
          name: "llm.call",
          spanKind: 1,
          statusCode: "2",
          statusMessage: "upstream 429",
          durationNs: "900000000",
          ts: "2026-12-08T09:00:01Z",
          model: "claude-sonnet-4-5",
          errorType: "upstream_429",
        },
      ],
    };
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json(wire))));
    const page = await queryTraces("01a2547a-d4c1-7000-893f-e830f5c0e0e0", {});
    expect(page.spans).toHaveLength(2);
    const [root, child] = page.spans;
    expect(root.parentSpanId).toBe("");
    expect(root.errorType).toBe("");
    expect(root.statusCode).toBe(1);
    expect(child.parentSpanId).toBe("root1");
    expect(child.errorType).toBe("upstream_429");
    expect(child.statusCode).toBe(2);
  });

  it("coerces statusCode in getTrace and tolerates omitted spans", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json({ spans: [{ traceId: "x", spanId: "y", name: "mcp.call", spanKind: 1, statusCode: "1", ts: "2026-12-08T09:00:00Z" }] }))));
    const page = await getTrace("w", "x");
    expect(page.spans[0].statusCode).toBe(1);
    expect(page.spans[0].parentSpanId).toBe("");
    expect(page.spans[0].errorType).toBe("");

    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json({}))));
    const empty = await getTrace("w", "x");
    expect(empty.spans).toEqual([]);
  });

  it("passes numeric statusCode through and preserves other page fields", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json({
      spans: [{ traceId: "x", spanId: "y", name: "agent.run", spanKind: 1, statusCode: 2, ts: "2026-12-08T09:00:00Z", errorType: "e" }],
      nextPageToken: "tok",
    }))));
    const page = await queryTraces("w", {});
    expect(page.spans[0].statusCode).toBe(2);
    expect(page.spans[0].errorType).toBe("e");
    expect(page.nextPageToken).toBe("tok");

    // Malformed numeric strings fall back to 0, never NaN.
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(json({ spans: [{ traceId: "x", spanId: "y", name: "n", spanKind: 1, statusCode: "2x", ts: "2026-12-08T09:00:00Z" }] }))));
    const garbage = await queryTraces("w", {});
    expect(garbage.spans[0].statusCode).toBe(0);
  });
});
