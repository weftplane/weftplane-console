import { type ReactNode } from "react";
import { vizSeriesVar } from "@weftplane/design-tokens";

const W = 100;
const H = 28;
const PAD = 2;

/**
 * Inline trend line. Purely decorative — the accessible value is the
 * caller's text, so the SVG is aria-hidden. Fewer than two points renders
 * nothing (a line needs two).
 */
export function Sparkline(props: { points: number[]; colorIndex?: number }): ReactNode {
  const pts = props.points;
  if (pts.length < 2) return null;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const xy = pts.map((v, i) => {
    const x = PAD + (i / (pts.length - 1)) * (W - 2 * PAD);
    const y = H - PAD - ((v - min) / span) * (H - 2 * PAD);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  const color = vizSeriesVar(props.colorIndex ?? 0);
  return (
    <svg
      className="wfp-viz-spark"
      viewBox={`0 0 ${W} ${H}`}
      width={W}
      height={H}
      aria-hidden="true"
      focusable="false"
    >
      <polygon points={`${PAD},${H - PAD} ${xy.join(" ")} ${W - PAD},${H - PAD}`} fill={color} fillOpacity={0.15} stroke="none" />
      <polyline points={xy.join(" ")} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
