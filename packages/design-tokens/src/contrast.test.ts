import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("./tokens.css", import.meta.url)), "utf8");

type Theme = { name: string; vars: Map<string, string> };

function parseThemes(): Theme[] {
  const themes: Theme[] = [];
  const re = /(:root|\[data-theme="(\w+)"\]) \{([^}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const name = m[2] ?? "light";
    if (name === "light") continue; // handled via :root below
    const vars = new Map<string, string>();
    for (const line of m[3].split(";")) {
      const mm = line.match(/(--wfp-[\w-]+):\s*([^;]+)/);
      if (mm) vars.set(mm[1], mm[2].trim());
    }
    themes.push({ name, vars });
  }
  const root = css.match(/:root \{([^}]*)\}/);
  if (root) {
    const vars = new Map<string, string>();
    for (const line of root[1].split(";")) {
      const mm = line.match(/(--wfp-[\w-]+):\s*([^;]+)/);
      if (mm) vars.set(mm[1], mm[2].trim());
    }
    themes.unshift({ name: "light", vars });
  }
  return themes;
}

function resolve(varName: string, theme: Theme, base?: Map<string, string>): string {
  const raw = theme.vars.get(varName) ?? base?.get(varName);
  if (!raw) throw new Error(`${varName} missing in ${theme.name}`);
  const ref = raw.match(/^var\((--wfp-[\w-]+)\)$/);
  if (ref) return resolve(ref[1], theme, base);
  return raw;
}

function toRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const textPairs: Array<[string, string]> = [
  ["ink", "surface"],
  ["ink", "surface-raised"],
  ["ink-muted", "surface"],
  ["ink-muted", "surface-raised"],
  ["accent", "surface"],
  ["accent-strong", "surface"],
  ["status-success", "surface"],
  ["status-danger", "surface"],
  ["status-warning", "surface"],
  ["status-neutral", "surface"],
];

const uiPairs: Array<[string, string]> = [
  ["border-subtle", "surface"],
  ["focus-ring", "surface"],
];

describe("token contrast", () => {
  const themes = parseThemes();
  const light = themes.find((t) => t.name === "light");
  it.each(themes)("theme $name passes AA", (theme) => {
    for (const [fg, bg] of textPairs) {
      const ratio = contrast(resolve(`--wfp-${fg}`, theme, light?.vars), resolve(`--wfp-${bg}`, theme, light?.vars));
      expect(ratio, `${fg} on ${bg} in ${theme.name} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [fg, bg] of uiPairs) {
      const ratio = contrast(resolve(`--wfp-${fg}`, theme, light?.vars), resolve(`--wfp-${bg}`, theme, light?.vars));
      expect(ratio, `${fg} on ${bg} in ${theme.name} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
    }
  });

  it("defines all themes", () => {
    const names = parseThemes().map((t) => t.name);
    expect(names).toEqual(["light", "dark", "contrast"]);
  });
});

function hue(hex: string): number {
  const [r, g, b] = toRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

describe("data-viz tokens", () => {
  const themes = parseThemes();
  const light = themes.find((t) => t.name === "light");
  const catCount = 5;

  it.each(themes)("series marks pass 3:1 against surface and track in $name", (theme) => {
    for (let i = 1; i <= catCount; i++) {
      const mark = resolve(`--wfp-viz-cat-${i}`, theme, light?.vars);
      for (const bg of ["--wfp-surface", "--wfp-viz-track"]) {
        const ratio = contrast(mark, resolve(bg, theme, light?.vars));
        expect(ratio, `cat-${i} vs ${bg} in ${theme.name} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it.each(themes)("categorical hues are pairwise separated in $name", (theme) => {
    const hues: number[] = [];
    for (let i = 1; i <= catCount; i++) hues.push(hue(resolve(`--wfp-viz-cat-${i}`, theme, light?.vars)));
    for (let i = 0; i < hues.length; i++) {
      for (let j = i + 1; j < hues.length; j++) {
        expect(hueDistance(hues[i], hues[j]), `cat-${i + 1} vs cat-${j + 1} in ${theme.name}`).toBeGreaterThanOrEqual(20);
      }
    }
  });

  it("sequential ramp is luminance-ordered per theme", () => {
    for (const theme of themes) {
      const lums = [1, 2, 3, 4, 5].map((s) => luminance(resolve(`--wfp-viz-seq-${s}`, theme, light?.vars)));
      const diffs = lums.slice(1).map((l, i) => l - lums[i]);
      const monotonic = diffs.every((d) => d < 0) || diffs.every((d) => d > 0);
      expect(monotonic, `seq ramp in ${theme.name}: ${lums.map((l) => l.toFixed(3)).join(",")}`).toBe(true);
    }
  });
});
