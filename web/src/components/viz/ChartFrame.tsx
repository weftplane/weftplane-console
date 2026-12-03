import { type ReactNode } from "react";

export interface ChartTable {
  head: string[];
  rows: Array<Array<string | number>>;
  caption?: string;
}

/**
 * Shared chart scaffolding: every visualization renders inside a
 * figure whose data is available as a real <table> — charts are decoration,
 * the table is the accessible content (never color alone). The markup stays
 * screen-reader-native, so no role="img" is needed on the container.
 */
export function ChartFrame(props: {
  title: string;
  description?: string;
  table: ChartTable;
  children: ReactNode;
}): ReactNode {
  return (
    <figure className="wfp-viz-frame">
      {props.children}
      <figcaption>{props.description ? `${props.title} — ${props.description}` : props.title}</figcaption>
      <details className="wfp-viz-table">
        <summary>Data table</summary>
        <table>
          {props.table.caption ? <caption>{props.table.caption}</caption> : null}
          <thead>
            <tr>
              {props.table.head.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.table.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
