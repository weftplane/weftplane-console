import { type ReactNode } from "react";
import { vizSeriesVar } from "@weftplane/design-tokens";

export interface BarDatum {
  label: string;
  value: number;
}

/**
 * Horizontal bar list for group-by rollups (lens usage/cost). Rows are a real
 * list with text values — readable without the ChartFrame table; color is
 * never the only encoding (position + text carry the data). The fill is an
 * SVG rect with presentation attributes, not an inline style: the enforced
 * `style-src 'self'` CSP drops style attributes, so a style-prop bar would
 * silently render full-width and transparent in any deployed console.
 */
export function BarSeries(props: {
  data: BarDatum[];
  format?: (value: number) => string;
  /** Fixed series color index; defaults to per-row rotation. */
  colorIndex?: number;
}): ReactNode {
  const max = Math.max(...props.data.map((d) => Math.max(d.value, 0)), 0);
  const format = props.format ?? ((v: number) => String(v));
  return (
    <ul className="wfp-viz-bars" role="list">
      {props.data.map((d, i) => {
        const pct = max > 0 ? (Math.max(d.value, 0) / max) * 100 : 0;
        return (
          <li key={d.label}>
            <span className="wfp-viz-bar-label">{d.label}</span>
            <svg className="wfp-viz-bar-track" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              <rect className="wfp-viz-bar-track-bg" x="0" y="0" width="100" height="10" />
              <rect className="wfp-viz-bar-fill" x="0" y="0" width={pct.toFixed(2)} height="10" fill={vizSeriesVar(props.colorIndex ?? i)} />
            </svg>
            <span className="wfp-viz-bar-value">{format(d.value)}</span>
          </li>
        );
      })}
    </ul>
  );
}
