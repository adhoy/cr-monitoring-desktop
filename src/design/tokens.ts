/**
 * Design tokens — CSS-variable based so they respond to the light/dark theme.
 * Ported from the Claude Design handoff (`tokens.js`). Use via inline styles:
 *   style={{ color: T.c.text, padding: T.sp.lg }}
 */
export const T = {
  c: {
    bg: "var(--c-bg)",
    surface: "var(--c-surface)",
    surface2: "var(--c-surface2)",
    surfHov: "var(--c-surfHov)",
    border: "var(--c-border)",
    border2: "var(--c-border2)",
    text: "var(--c-text)",
    textSub: "var(--c-textSub)",
    textMuted: "var(--c-textMuted)",
    accent: "var(--c-accent)",
    accentBg: "var(--c-accentBg)",
    accentLt: "var(--c-accentLt)",
    accentDk: "var(--c-accentDk)",
    accentRing: "var(--c-accentRing)",
    pos: "var(--c-pos)",
    posBg: "var(--c-posBg)",
    posBdr: "var(--c-posBdr)",
    neg: "var(--c-neg)",
    negBg: "var(--c-negBg)",
    negBdr: "var(--c-negBdr)",
    ntrl: "var(--c-ntrl)",
    ntrlBg: "var(--c-ntrlBg)",
    ntrlBdr: "var(--c-ntrlBdr)",
    chartA: "var(--c-chartA)",
    chartB: "var(--c-chartB)",
    chartGrid: "var(--c-chartGrid)",
    sidebar: "var(--c-sidebar)",
  },
  f: {
    sans: "'IBM Plex Sans', system-ui, -apple-system, sans-serif",
    mono: "'IBM Plex Mono', 'Courier New', monospace",
  },
  sz: {
    xs: "11px",
    sm: "12px",
    base: "13px",
    md: "14px",
    lg: "16px",
    xl: "18px",
    xxl: "22px",
    xxxl: "28px",
  },
  sp: {
    xs: "4px",
    sm: "8px",
    md: "12px",
    lg: "16px",
    xl: "24px",
    xxl: "32px",
  },
  r: { sm: "3px", md: "5px", lg: "8px", xl: "12px", full: "9999px" },
  sh: {
    sm: "0 1px 3px rgba(0,0,0,0.08)",
    md: "0 2px 8px rgba(0,0,0,0.10)",
    lg: "0 4px 16px rgba(0,0,0,0.14)",
  },
} as const;

/** The chart series palette (timeline multi-series), from KPIChart.jsx. */
export const CHART_PALETTE = [
  "#3B82F6",
  "#F59E0B",
  "#10B981",
  "#8B5CF6",
  "#EF4444",
  "#06B6D4",
  "#84CC16",
  "#F97316",
  "#EC4899",
  "#14B8A6",
];

/** Resolve a CSS variable (e.g. "--c-chartA") to its current hex value. */
export function resolveVar(name: string): string {
  if (typeof window === "undefined") return "#888";
  return (
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || "#888"
  );
}

export type Theme = "light" | "dark";
