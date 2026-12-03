export const themes = ["light", "dark", "contrast"] as const;
export type Theme = (typeof themes)[number];

export const semanticTokens = [
  "surface",
  "surface-raised",
  "surface-sunken",
  "ink",
  "ink-muted",
  "ink-inverse",
  "accent",
  "accent-strong",
  "accent-soft",
  "border-subtle",
  "focus-ring",
  "status-success",
  "status-danger",
  "status-warning",
  "status-neutral",
] as const;
export type SemanticToken = (typeof semanticTokens)[number];

export const defaultTheme: Theme = window.matchMedia?.("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
}

export const vizCategoricalCount = 5;
export const vizSequentialSteps = 5;

export function vizSeriesVar(index: number): string {
  const n = ((index % vizCategoricalCount) + vizCategoricalCount) % vizCategoricalCount;
  return `var(--wfp-viz-cat-${n + 1})`;
}

export function vizSequentialVar(step: number): string {
  const n = Math.min(Math.max(step, 0), vizSequentialSteps - 1);
  return `var(--wfp-viz-seq-${n + 1})`;
}
