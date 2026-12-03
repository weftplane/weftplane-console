// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { vizSeriesVar } from "@weftplane/design-tokens";
import { BarSeries } from "../components/viz/BarSeries.js";
import { ChartFrame } from "../components/viz/ChartFrame.js";
import { Sparkline } from "../components/viz/Sparkline.js";

async function axeCheck(container: HTMLElement): Promise<void> {
  const axe = (await import("axe-core")).default;
  const results = await axe.run(container, { resultTypes: ["violations"] });
  const blocking = results.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
  expect(blocking.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

afterEach(cleanup);

describe("ChartFrame", () => {
  it("renders caption and data-table fallback", () => {
    render(
      <ChartFrame
        title="Token usage by model"
        table={{ head: ["model", "tokens"], rows: [["claude", 1200], ["haiku", 300]] }}
      >
        <div data-testid="chart" />
      </ChartFrame>,
    );
    expect(screen.getByText("Token usage by model")).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "tokens" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "1200" })).toBeTruthy();
  });

  it("is axe-clean", async () => {
    const { container } = render(
      <ChartFrame title="Cost" table={{ head: ["a"], rows: [[1], [2]] }}>
        <div />
      </ChartFrame>,
    );
    await axeCheck(container);
  });
});

describe("BarSeries", () => {
  it("renders labels, relative widths, and formatted values", () => {
    render(<BarSeries data={[{ label: "gpt", value: 900 }, { label: "claude", value: 300 }]} format={(v) => `${v} tok`} />);
    expect(screen.getByText("gpt")).toBeTruthy();
    expect(screen.getByText("900 tok")).toBeTruthy();
    expect(screen.getByText("300 tok")).toBeTruthy();
    const fills = document.querySelectorAll<SVGRectElement>(".wfp-viz-bar-fill");
    expect(fills).toHaveLength(2);
    expect(fills[0].getAttribute("width")).toBe("100.00");
    expect(fills[1].getAttribute("width")).toBe("33.33");
  });

  it("is axe-clean and colors rotate through the categorical ramp", async () => {
    const { container } = render(<BarSeries data={[{ label: "a", value: 1 }, { label: "b", value: 2 }]} />);
    const fills = document.querySelectorAll<SVGRectElement>(".wfp-viz-bar-fill");
    expect(fills[0].getAttribute("fill")).toBe(vizSeriesVar(0));
    expect(fills[1].getAttribute("fill")).toBe(vizSeriesVar(1));
    await axeCheck(container);
  });

  it("carries no style attributes (CSP style-src 'self' drops them)", () => {
    render(<BarSeries data={[{ label: "a", value: 1 }]} />);
    for (const el of document.querySelectorAll(".wfp-viz-bars, .wfp-viz-bars *")) {
      expect(el.getAttribute("style")).toBeNull();
    }
  });
});

describe("Sparkline", () => {
  it("renders a decorative svg for 2+ points and nothing below", () => {
    const { container: withPts } = render(<Sparkline points={[1, 3, 2]} />);
    expect(withPts.querySelector("svg[aria-hidden='true']")).toBeTruthy();
    const { container: noPts } = render(<Sparkline points={[1]} />);
    expect(noPts.querySelector("svg")).toBeNull();
  });

  it("is axe-clean", async () => {
    const { container } = render(
      <p>
        Requests last hour: 42 <Sparkline points={[4, 9, 7, 12]} />
      </p>,
    );
    await axeCheck(container);
  });
});

describe("series color helper", () => {
  it("wraps negative and overflow indices", () => {
    expect(vizSeriesVar(0)).toBe("var(--wfp-viz-cat-1)");
    expect(vizSeriesVar(5)).toBe("var(--wfp-viz-cat-1)");
    expect(vizSeriesVar(-1)).toBe("var(--wfp-viz-cat-5)");
  });
});
