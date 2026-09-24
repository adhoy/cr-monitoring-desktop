import { useId, useMemo, useRef, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { T, CHART_PALETTE, SERIES_PALETTE, resolveVar } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { getIpcClient } from "@/ipc/ipcClient";
import { enumerateDays, dayLabel, dtWindow } from "@/utils/timeRange";
import { csvEsc } from "@/utils/csvExport";
import type { TimelineData, DayCompareData, EntityTrendData, TimeWindow } from "@/types";

const { c, f, sz, sp, r } = T;

type ChartMode = "timeline" | "dayCompare" | "entity";

/** What one line stands for in `entity` mode, for the panel's own wording. */
const LEVEL_NOUN: Record<EntityTrendData["level"], [string, string]> = {
  cell: ["cell", "cells"],
  enodeb: ["eNodeB", "eNodeBs"],
  cluster: ["cluster", "clusters"],
};

/**
 * Rows a per-object tooltip prints before collapsing the rest into "+N more".
 * Twenty lines crossing one instant is a wall of numbers, and the ones a reader
 * is hunting for — the outliers — are at the ends of the sorted list anyway.
 */
const TOOLTIP_ROWS = 12;

/** Mark type for the Timeline panel. Session-local, per panel (like `sizes`). */
type ChartType = "line" | "bar" | "area";

/** Bars are capped so a dense range leaves air between marks, never a solid block. */
const BAR_MAX_W = 24;

/** Panel sizing for the resizable chart cards (session-local, in px). */
const PANEL_DEFAULT_H = 320;
const PANEL_MIN_W = 280;
const PANEL_MIN_H = 180;
const PANEL_GAP = 12;
/** Per-panel size override; `w === null` means "follow the column layout". */
type PanelSize = { w: number | null; h: number };

/** Format epoch ms → "MM/DD HH:MM" (local). */
const fmtTs = (ts: number) => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Format hour-of-day (0–23) → "HH:00". */
const fmtHour = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Format epoch ms → "MM/DD" (local) — daily-granularity timeline x-axis. */
const fmtDay = (ts: number) => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}/${p(d.getDate())}`;
};

const unitSuffix = (u: string) => (u === "%" ? "%" : u === "Mbps" ? " Mbps" : "");

/* ── CSV export helpers ──────────────────────────────────── */

/** Quote a CSV field when it contains a delimiter, quote, or newline. */

/** Full local datetime "M/D/YYYY H:MM" for timeline CSV rows. */
const fmtTsFull = (ts: number) => {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Sanitise a KPI name into a safe default filename stem. */
const safeName = (s: string) => s.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "") || "chart";

/**
 * Timeline data → CSV: one row per hour (Datetime, value[, value2]). A dual-axis
 * panel exports both KPIs as separate columns, joined on the timestamp — the
 * axes are only a display concern, the rows are the same instants.
 */
function timelineCsv(data: TimelineData, data2?: TimelineData): string {
  const colName = (d: TimelineData) => (d.unit ? `${d.name} (${d.unit})` : d.name);
  const series = data.datasets[0];
  const by2 = new Map<number, number | null>();
  data2?.labels.forEach((t, i) => by2.set(t, data2.datasets[0]?.data[i] ?? null));
  const header = ["Datetime", colName(data), ...(data2 ? [colName(data2)] : [])].map(csvEsc).join(",");
  const rows = data.labels.map((t, i) => {
    const v = series?.data[i];
    const cells: (string | number)[] = [fmtTsFull(t), v == null ? "" : v];
    if (data2) {
      const v2 = by2.get(t);
      cells.push(v2 == null ? "" : v2);
    }
    return cells.map(csvEsc).join(",");
  });
  return [header, ...rows].join("\n") + "\n";
}

/**
 * Per-object data → CSV: one row per instant, one column per object. Same shape
 * the chart draws, so a reader can rebuild the panel in a spreadsheet.
 */
function entityTrendCsv(data: EntityTrendData, daily: boolean): string {
  const fmtStamp = daily ? (t: number) => fmtDay(t) : fmtTsFull;
  const header = ["Datetime", ...data.datasets.map((d) => d.label)].map(csvEsc).join(",");
  const rows = data.labels.map((t, i) => {
    const cells = [fmtStamp(t), ...data.datasets.map((d) => (d.data[i] == null ? "" : d.data[i]))];
    return cells.map(csvEsc).join(",");
  });
  return [header, ...rows].join("\n") + "\n";
}

/** Day-Compare data → CSV: one row per hour-of-day, one column per selected day. */
function dayCompareCsv(data: DayCompareData): string {
  const header = ["Hour", ...data.datasets.map((d) => d.label)].map(csvEsc).join(",");
  const rows = data.hours.map((h, i) => {
    const cells = [fmtHour(h), ...data.datasets.map((d) => (d.data[i] == null ? "" : d.data[i]))];
    return cells.map(csvEsc).join(",");
  });
  return [header, ...rows].join("\n") + "\n";
}

interface ResolvedColors {
  chartA: string;
  chartB: string;
  grid: string;
  surface: string;
  border: string;
  text: string;
  textSub: string;
  textMuted: string;
}

function useColors(theme: string): ResolvedColors {
  return useMemo(
    () => ({
      chartA: resolveVar("--c-chartA"),
      chartB: resolveVar("--c-chartB"),
      grid: resolveVar("--c-chartGrid"),
      surface: resolveVar("--c-surface"),
      border: resolveVar("--c-border"),
      text: resolveVar("--c-text"),
      textSub: resolveVar("--c-textSub"),
      textMuted: resolveVar("--c-textMuted"),
    }),
    [theme]
  );
}

/* ── ChartModeToggle ─────────────────────────────────────── */
function ChartModeToggle({ mode, onChange }: { mode: ChartMode; onChange: (m: ChartMode) => void }) {
  return (
    <div style={{ display: "flex", border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: "hidden", background: c.surface2 }}>
      {(
        [
          ["timeline", "Timeline", "One aggregate line across the whole scope"],
          ["dayCompare", "Day Compare", "One line per selected day, on a 0–23 hour axis"],
          [
            "entity",
            "Per Object",
            "One KPI split into one line per object: the cells under the selected eNodeBs, the selected cells, or the selected clusters",
          ],
        ] as const
      ).map(([id, lbl, tip]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          title={tip}
          style={{
            padding: "4px 12px",
            border: "none",
            background: mode === id ? c.surface : "transparent",
            color: mode === id ? c.text : c.textMuted,
            fontFamily: f.sans,
            fontSize: sz.xs,
            fontWeight: mode === id ? 600 : 400,
            cursor: "pointer",
            transition: "all 0.12s",
            whiteSpace: "nowrap",
            boxShadow: mode === id ? "0 1px 3px rgba(0,0,0,0.06)" : "none",
          }}
        >
          {lbl}
        </button>
      ))}
    </div>
  );
}

/* ── TimelinePicker ──────────────────────────────────────── */
function TimelinePicker() {
  const { timelineRange, setTimelineRange } = useAppStore();
  const dtStyle: React.CSSProperties = {
    fontFamily: f.mono,
    fontSize: sz.xs,
    color: c.text,
    background: c.surface2,
    border: `1px solid ${c.border}`,
    borderRadius: r.md,
    padding: "4px 6px",
    outline: "none",
    cursor: "pointer",
  };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: sp.xs }}>
      <span style={{ fontSize: sz.xs, color: c.textMuted, flexShrink: 0 }}>Range</span>
      <input type="datetime-local" value={timelineRange.start} onChange={(e) => setTimelineRange("start", e.target.value)} style={dtStyle} />
      <span style={{ color: c.textMuted, fontSize: sz.xs }}>→</span>
      <input type="datetime-local" value={timelineRange.end} onChange={(e) => setTimelineRange("end", e.target.value)} style={dtStyle} />
    </div>
  );
}

/* ── DaysPicker (multi-select day chooser for Day-Compare) ── */
function DaysPicker() {
  const { dataMinTs, dataMaxTs, selDays, setSelDays } = useAppStore();
  const [open, setOpen] = useState(false);

  const availDays = useMemo(
    () => (dataMinTs != null && dataMaxTs != null ? enumerateDays(dataMinTs, dataMaxTs) : []),
    [dataMinTs, dataMaxTs]
  );
  const selSet = useMemo(() => new Set(selDays), [selDays]);

  const toggleDay = (d: number) => {
    const next = selSet.has(d) ? selDays.filter((x) => x !== d) : [...selDays, d];
    setSelDays(next);
  };

  const summary =
    selDays.length === 0
      ? "none"
      : selDays
          .slice()
          .sort((a, b) => a - b)
          .slice(0, 3)
          .map(dayLabel)
          .join(", ") + (selDays.length > 3 ? ` +${selDays.length - 3}` : "");

  const btn: React.CSSProperties = {
    fontFamily: f.mono,
    fontSize: sz.xs,
    color: c.text,
    background: c.surface2,
    border: `1px solid ${c.border}`,
    borderRadius: r.md,
    padding: "4px 8px",
    outline: "none",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    whiteSpace: "nowrap",
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: sp.xs, position: "relative" }}>
      <span style={{ fontSize: sz.xs, color: c.textMuted, flexShrink: 0 }}>Days</span>
      <button onClick={() => setOpen((v) => !v)} style={btn} title="Select days to compare">
        {summary} <span style={{ fontSize: "9px", color: c.textMuted }}>▾</span>
      </button>

      {open && (
        <>
          {/* outside-click catcher */}
          <div style={{ position: "fixed", inset: 0, zIndex: 40 }} onClick={() => setOpen(false)} />
          <div
            style={{
              position: "absolute",
              top: "calc(100% + 4px)",
              left: 0,
              zIndex: 41,
              background: c.surface,
              border: `1px solid ${c.border}`,
              borderRadius: r.lg,
              boxShadow: "0 8px 24px rgba(0,0,0,0.14)",
              padding: sp.sm,
              minWidth: "160px",
              maxHeight: "260px",
              overflowY: "auto",
            }}
          >
            <div style={{ display: "flex", gap: sp.xs, marginBottom: sp.xs }}>
              <button
                onClick={() => setSelDays(availDays)}
                style={{ flex: 1, fontSize: sz.xs, padding: "3px 6px", borderRadius: r.sm, border: `1px solid ${c.border}`, background: c.surface2, color: c.textSub, cursor: "pointer", fontFamily: f.sans }}
              >
                All
              </button>
              <button
                onClick={() => setSelDays([])}
                style={{ flex: 1, fontSize: sz.xs, padding: "3px 6px", borderRadius: r.sm, border: `1px solid ${c.border}`, background: c.surface2, color: c.textSub, cursor: "pointer", fontFamily: f.sans }}
              >
                Clear
              </button>
            </div>
            {availDays.length === 0 && (
              <div style={{ fontSize: sz.xs, color: c.textMuted, padding: "4px 6px" }}>No data.</div>
            )}
            {availDays.map((d) => {
              const on = selSet.has(d);
              return (
                <label
                  key={d}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "4px 6px",
                    borderRadius: r.sm,
                    cursor: "pointer",
                    fontSize: sz.sm,
                    fontFamily: f.mono,
                    color: on ? c.text : c.textSub,
                    background: on ? c.accentLt : "transparent",
                  }}
                >
                  <input type="checkbox" checked={on} onChange={() => toggleDay(d)} style={{ cursor: "pointer" }} />
                  {dayLabel(d)}
                </label>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ── StatPill ────────────────────────────────────────────── */
function StatPill({ label, value, color, bold }: { label: string; value: string; color: string; bold?: boolean }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "4px",
        padding: "2px 8px",
        borderRadius: r.full,
        background: c.surface2,
        border: `1px solid ${c.border}`,
      }}
    >
      <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: color, flexShrink: 0 }} />
      <span style={{ fontSize: sz.xs, color: c.textMuted }}>{label}</span>
      <span style={{ fontSize: sz.xs, fontFamily: f.mono, color, fontWeight: bold ? 700 : 600 }}>{value}</span>
    </div>
  );
}

/** Legend swatch: identifies which series a header control belongs to. */
function SeriesDot({ color }: { color: string }) {
  return (
    <span
      style={{ width: "8px", height: "8px", borderRadius: "50%", background: color, flexShrink: 0 }}
    />
  );
}

type YDomain = [number | "auto", number | "auto"];

/** Round a raw [min,max] outward to padded, "nice" bounds for readable ticks. */
function niceDomain(min: number, max: number): [number, number] {
  if (min === max) {
    const pad = Math.abs(min) > 1e-9 ? Math.abs(min) * 0.1 : 1;
    return [min - pad, max + pad];
  }
  const pad = (max - min) * 0.1;
  let lo = min - pad;
  let hi = max + pad;
  const rawStep = (hi - lo) / 5;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const step = (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  return [lo, hi];
}

/**
 * Y-axis domain for the given series. When `fit` is on, auto-zoom to the data's
 * own min/max (padded + rounded) so small KPI variations are visible; otherwise
 * fall back to a 0-based axis. `%` units never go below 0.
 */
function yDomainOf(fit: boolean, unit: string, ...series: ((number | null)[] | undefined)[]): YDomain {
  if (!fit) return [0, "auto"];
  let min = Infinity;
  let max = -Infinity;
  for (const arr of series) {
    if (!arr) continue;
    for (const v of arr) {
      if (v == null || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (min === Infinity) return [0, "auto"];
  const [lo, hi] = niceDomain(min, max);
  return [unit === "%" ? Math.max(0, lo) : lo, hi];
}

/* ── YAxisToggle ─────────────────────────────────────────── */
function YAxisToggle({ fit, onChange }: { fit: boolean; onChange: (fit: boolean) => void }) {
  return (
    <div style={{ display: "flex", border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: "hidden", background: c.surface2 }}>
      {([[true, "Y: Auto-fit"], [false, "Y: 0-based"]] as const).map(([id, lbl]) => (
        <button
          key={String(id)}
          onClick={() => onChange(id)}
          title={id ? "Zoom Y axis to the data range" : "Start Y axis at zero"}
          style={{
            padding: "4px 12px",
            border: "none",
            background: fit === id ? c.surface : "transparent",
            color: fit === id ? c.text : c.textMuted,
            fontFamily: f.sans,
            fontSize: sz.xs,
            fontWeight: fit === id ? 600 : 400,
            cursor: "pointer",
            transition: "all 0.12s",
            whiteSpace: "nowrap",
            boxShadow: fit === id ? "0 1px 3px rgba(0,0,0,0.06)" : "none",
          }}
        >
          {lbl}
        </button>
      ))}
    </div>
  );
}

/* ── ColumnsToggle ───────────────────────────────────────── */
function ColumnsToggle({ cols, onChange }: { cols: 1 | 2; onChange: (c: 1 | 2) => void }) {
  return (
    <div style={{ display: "flex", border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: "hidden", background: c.surface2 }}>
      {([[1, "1 Column"], [2, "2 Columns"]] as const).map(([id, lbl]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          title={id === 1 ? "One chart per row" : "Two charts per row"}
          style={{
            padding: "4px 12px",
            border: "none",
            background: cols === id ? c.surface : "transparent",
            color: cols === id ? c.text : c.textMuted,
            fontFamily: f.sans,
            fontSize: sz.xs,
            fontWeight: cols === id ? 600 : 400,
            cursor: "pointer",
            transition: "all 0.12s",
            whiteSpace: "nowrap",
            boxShadow: cols === id ? "0 1px 3px rgba(0,0,0,0.06)" : "none",
          }}
        >
          {lbl}
        </button>
      ))}
    </div>
  );
}

/* ── ChartTypeSelect (per-panel mark type) ───────────────── */
const CHART_TYPES: [ChartType, string][] = [
  ["line", "Line"],
  ["bar", "Bar"],
  ["area", "Area"],
];

function ChartTypeSelect({ value, onChange }: { value: ChartType; onChange: (t: ChartType) => void }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as ChartType)}
      title="Mark type for this chart"
      style={{
        fontFamily: f.sans,
        fontSize: sz.xs,
        color: c.textSub,
        background: c.surface2,
        border: `1px solid ${c.border}`,
        borderRadius: r.md,
        padding: "4px 6px",
        cursor: "pointer",
        outline: "none",
        flexShrink: 0,
      }}
    >
      {CHART_TYPES.map(([id, lbl]) => (
        <option key={id} value={id}>
          {lbl}
        </option>
      ))}
    </select>
  );
}

/* ── TimelineChart (aggregate trend, one or two KPIs) ────────
 * Draws one aggregate series (`data`) — and optionally a second KPI (`data2`) on
 * a right-hand Y axis — as a line, bar or area each. The two modes colour the
 * chart differently, because there is only one colour channel and they need it
 * for different jobs:
 *
 *   SINGLE (data2 absent): colour encodes the PERIOD. chartA inside the sidebar's
 *     Before window, chartB inside After, neutral elsewhere — a horizontal
 *     gradient stroke whose hard stops sit at the window edges (§23).
 *   DUAL (data2 present): colour encodes the KPI — chartA for the left-axis KPI,
 *     chartB for the right-axis one. The period framing survives only as the
 *     background bands, which turn NEUTRAL grey so blue/amber unambiguously mean
 *     "KPI 1 / KPI 2" and never get read as "Before / After" (§36).
 *
 * Within single mode the colour is applied two different ways, because the mark's
 * geometry decides what a gradient means. Line and area are ONE path spanning
 * exactly domMin..domMax, so an `objectBoundingBox` gradient paints them
 * correctly. Bars are one <rect> per point, and that same gradient would be
 * squeezed into each bar individually — every bar would come out an identical
 * mini-rainbow. Bars therefore get a flat per-point <Cell> fill from `colorAt`.
 *
 *   PLAIN (Trend view, §42): no period framing at all — no bands, no labels, no
 *     gradient. A single series is drawn flat in chartA, so the mark encodes the
 *     data and nothing else. Dual mode is unaffected apart from losing the
 *     bands, since its colours already meant "KPI 1 / KPI 2". */
function TimelineChart({
  data,
  data2,
  rc,
  yFit,
  type,
  type2,
  beforeWin,
  afterWin,
  daily,
  plain,
}: {
  data: TimelineData;
  /** Second KPI, drawn against a right-hand axis. Absent = single-series panel. */
  data2?: TimelineData;
  rc: ResolvedColors;
  yFit: boolean;
  type: ChartType;
  type2: ChartType;
  beforeWin: TimeWindow | null;
  afterWin: TimeWindow | null;
  /** Daily granularity: x-axis ticks/tooltip show dates (1 point per day). */
  daily?: boolean;
  /** Trend view: drop the Before/After bands, labels and period colouring. */
  plain?: boolean;
}) {
  const uid = useId().replace(/[:]/g, "");
  const gradId = "tl-" + uid;
  // Hatch patterns for the dual-mode period bands (see the bands block below).
  const hatchB = "hb-" + uid;
  const hatchA = "ha-" + uid;
  const fmtX = daily ? fmtDay : fmtTs;
  const series = data.datasets[0]; // single aggregate series
  const series2 = data2?.datasets[0];
  const dual = !!data2;

  // Both KPIs come from the same chartTimeline call over the same range, so their
  // labels normally match — but merge on ts rather than assume it, so a KPI with
  // gaps can't shift the other one's points.
  const chartData = useMemo(() => {
    const m = new Map<number, { t: number; value: number | null; value2: number | null }>();
    data.labels.forEach((t, i) => m.set(t, { t, value: series?.data[i] ?? null, value2: null }));
    data2?.labels.forEach((t, i) => {
      const row = m.get(t) ?? { t, value: null, value2: null };
      row.value2 = series2?.data[i] ?? null;
      m.set(t, row);
    });
    return [...m.values()].sort((a, b) => a.t - b.t);
  }, [data, data2, series, series2]);

  // A bar encodes magnitude by its length from the baseline, so a zoomed Y axis
  // would make it lie (98% vs 99% rendered as a 10x difference). Bars always sit
  // on zero regardless of the Auto-fit toggle; line/area still honour it. Each
  // axis decides independently — a bar on the right can't force the left to zero.
  const yDomain = yDomainOf(type === "bar" ? false : yFit, data.unit, series?.data);
  const yDomain2 = yDomainOf(type2 === "bar" ? false : yFit, data2?.unit ?? "", series2?.data);

  // Clamp the Before/After windows to the visible time domain.
  const domMin = data.labels.length ? data.labels[0] : 0;
  const domMax = data.labels.length ? data.labels[data.labels.length - 1] : 0;
  const span = domMax - domMin;
  const frac = (x: number) => (span > 0 ? Math.min(1, Math.max(0, (x - domMin) / span)) : 0);
  const clampBand = (w: TimeWindow | null): [number, number] | null => {
    if (!w) return null;
    const x1 = Math.max(w.startTs, domMin);
    const x2 = Math.min(w.endTs, domMax);
    return x2 > x1 ? [x1, x2] : null;
  };
  // The Trend view has no periods to mark, so both bands collapse to null — the
  // ReferenceAreas, the hatch patterns and the gradient stops all fall away with
  // them, and the mark below is painted flat instead.
  const bBand = plain ? null : clampBand(beforeWin);
  const aBand = plain ? null : clampBand(afterWin);

  // Gradient stops along the line's bounding box (which spans exactly
  // domMin..domMax), giving hard colour edges at each window's start/end.
  const NEUTRAL = rc.text;
  const stops: { o: number; c: string }[] = [{ o: 0, c: NEUTRAL }];
  const addBand = (band: [number, number] | null, color: string) => {
    if (!band) return;
    const o0 = frac(band[0]);
    const o1 = frac(band[1]);
    stops.push({ o: o0, c: NEUTRAL }, { o: o0, c: color }, { o: o1, c: color }, { o: o1, c: NEUTRAL });
  };
  addBand(bBand, rc.chartA);
  addBand(aBand, rc.chartB);
  stops.push({ o: 1, c: NEUTRAL });

  // Flat per-point colour for bars — the same three periods the gradient paints.
  const inBand = (band: [number, number] | null, t: number) => !!band && t >= band[0] && t <= band[1];
  const colorAt = (t: number) => (inBand(bBand, t) ? rc.chartA : inBand(aBand, t) ? rc.chartB : NEUTRAL);

  // Units keyed by series name, so the shared tooltip can suffix each row with
  // the right unit (a dual panel mixes e.g. "%" and "GB").
  const unitOf: Record<string, string> = { [data.name]: data.unit };
  if (data2) unitOf[data2.name] = data2.unit;

  /** One series' mark. `flat` = dual mode (colour means KPI, so no gradient). */
  const renderMark = (
    key: "value" | "value2",
    mk: ChartType,
    axisId: "left" | "right",
    name: string,
    flat?: string
  ) => {
    const paint = flat ?? `url(#${gradId})`;
    const common = { yAxisId: axisId, dataKey: key, name, isAnimationActive: false as const };
    if (mk === "bar") {
      return (
        <Bar {...common} maxBarSize={BAR_MAX_W} radius={[4, 4, 0, 0]} fill={flat}>
          {/* Single mode only: per-point period colour (see the header comment). */}
          {!flat && chartData.map((d) => <Cell key={d.t} fill={colorAt(d.t)} />)}
        </Bar>
      );
    }
    const strokeProps = {
      type: "monotone" as const,
      stroke: paint,
      strokeWidth: 2,
      dot: false as const,
      activeDot: { r: 4, stroke: rc.text, fill: rc.surface },
      connectNulls: false,
    };
    return mk === "area" ? (
      <Area {...common} {...strokeProps} fill={paint} fillOpacity={0.1} />
    ) : (
      <Line {...common} {...strokeProps} />
    );
  };

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={chartData} margin={{ top: 16, right: 12, left: 0, bottom: 8 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
            {stops.map((s, i) => (
              <stop key={i} offset={`${(s.o * 100).toFixed(3)}%`} stopColor={s.c} />
            ))}
          </linearGradient>
          {/* Dual mode: the period bands can no longer be told apart by hue, so
              they use the texture channel instead — one hatch at 45° and its
              135° mirror, tone-on-tone. Direction carries "Before vs After"
              without spending any colour, which the two series now own. */}
          {dual &&
            !plain &&
            ([
              [hatchB, 45],
              [hatchA, 135],
            ] as const).map(([pid, deg]) => (
              <pattern
                key={pid}
                id={pid}
                width="7"
                height="7"
                patternUnits="userSpaceOnUse"
                patternTransform={`rotate(${deg})`}
              >
                <rect width="7" height="7" fill={NEUTRAL} fillOpacity={0.035} />
                <line x1="0" y1="0" x2="0" y2="7" stroke={NEUTRAL} strokeWidth="1" strokeOpacity={0.13} />
              </pattern>
            ))}
        </defs>
        <CartesianGrid stroke={rc.grid} vertical={false} />
        <XAxis
          dataKey="t"
          type="number"
          scale="linear"
          domain={["dataMin", "dataMax"]}
          tickFormatter={fmtX}
          tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.textMuted }}
          stroke={rc.border}
          minTickGap={28}
        />
        <YAxis
          yAxisId="left"
          domain={yDomain}
          allowDataOverflow
          tick={{ fontSize: 10, fontFamily: f.mono, fill: dual ? rc.chartA : rc.textMuted }}
          stroke={dual ? rc.chartA : rc.border}
          tickFormatter={(v: number) => (data.unit === "%" ? `${v.toFixed(1)}%` : v.toFixed(1))}
          width={52}
        />
        {/* Right axis exists only in dual mode; tinted to match its own series so
            a reader can tell at a glance which scale a mark is measured against. */}
        {dual && data2 && (
          <YAxis
            yAxisId="right"
            orientation="right"
            domain={yDomain2}
            allowDataOverflow
            tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.chartB }}
            stroke={rc.chartB}
            tickFormatter={(v: number) => (data2.unit === "%" ? `${v.toFixed(1)}%` : v.toFixed(1))}
            width={52}
          />
        )}
        <Tooltip
          contentStyle={{ background: rc.surface, border: `1px solid ${rc.border}`, borderRadius: 8, fontSize: 11, fontFamily: f.mono }}
          labelStyle={{ color: rc.text }}
          labelFormatter={(t) => fmtX(Number(t))}
          formatter={(v, name) => {
            const num = typeof v === "number" ? v : Number(v);
            const label = String(name);
            const u = unitOf[label] ?? data.unit;
            return [Number.isFinite(num) ? `${num.toFixed(2)}${unitSuffix(u)}` : "—", label];
          }}
        />
        {/* Faint period bands (declared before the marks so they sit behind). In
            dual mode they go neutral — blue/amber now mean KPI 1 / KPI 2, and
            tinting the bands those same colours would re-assert "Before/After". */}
        {bBand && (
          <ReferenceArea
            yAxisId="left"
            x1={bBand[0]}
            x2={bBand[1]}
            fill={dual ? `url(#${hatchB})` : rc.chartA}
            fillOpacity={dual ? 1 : 0.08}
            stroke={dual ? NEUTRAL : "none"}
            strokeOpacity={dual ? 0.22 : undefined}
            strokeDasharray={dual ? "4 4" : undefined}
            label={dual ? { value: "BEFORE", position: "insideTopLeft", fill: rc.textMuted, fontSize: 9 } : undefined}
          />
        )}
        {aBand && (
          <ReferenceArea
            yAxisId="left"
            x1={aBand[0]}
            x2={aBand[1]}
            fill={dual ? `url(#${hatchA})` : rc.chartB}
            fillOpacity={dual ? 1 : 0.08}
            stroke={dual ? NEUTRAL : "none"}
            strokeOpacity={dual ? 0.22 : undefined}
            strokeDasharray={dual ? "4 4" : undefined}
            label={dual ? { value: "AFTER", position: "insideTopLeft", fill: rc.textMuted, fontSize: 9 } : undefined}
          />
        )}
        {renderMark("value", type, "left", data.name, dual || plain ? rc.chartA : undefined)}
        {dual && data2 && renderMark("value2", type2, "right", data2.name, rc.chartB)}
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/* ── EntityTrendChart (one KPI, one line per object) ─────────
 * The Timeline collapses the whole scope into a single aggregate line, which is
 * the right read for "how is the network doing" and the wrong one for "which of
 * these is dragging": a cell that halved disappears into the average of its
 * neighbours. Here every object keeps its own line.
 *
 * Colour is the only channel identifying a series, so it is the one thing that
 * must not collide — hence SERIES_PALETTE (20 entries, matching the engine's
 * series cap) rather than the 10-colour CHART_PALETTE. There is no Before/After
 * framing in this mode at all, in either tab: period colouring would need the
 * same channel the objects are using. */
interface EntityTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: { name?: string; value?: number | string | null; color?: string }[];
  unit: string;
  daily: boolean;
  rc: ResolvedColors;
}

/** Sorted, capped tooltip — see TOOLTIP_ROWS for why it is not the default one. */
function EntityTooltip({ active, label, payload, unit, daily, rc }: EntityTooltipProps) {
  if (!active || !payload?.length) return null;
  const rows = payload
    .filter((p) => p.value != null && Number.isFinite(Number(p.value)))
    .sort((a, b) => Number(b.value) - Number(a.value));
  if (!rows.length) return null;
  const shown = rows.slice(0, TOOLTIP_ROWS);
  return (
    <div
      style={{
        background: rc.surface,
        border: `1px solid ${rc.border}`,
        borderRadius: 8,
        padding: "6px 8px",
        fontSize: 11,
        fontFamily: f.mono,
      }}
    >
      <div style={{ color: rc.text, marginBottom: "4px" }}>
        {(daily ? fmtDay : fmtTs)(Number(label))}
      </div>
      {shown.map((p, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: "6px", lineHeight: 1.5 }}>
          <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: p.color, flexShrink: 0 }} />
          <span style={{ color: rc.textSub }}>{p.name}</span>
          <span style={{ color: rc.text, marginLeft: "auto" }}>
            {Number(p.value).toFixed(2)}
            {unitSuffix(unit)}
          </span>
        </div>
      ))}
      {rows.length > shown.length && (
        <div style={{ color: rc.textMuted, marginTop: "3px" }}>+{rows.length - shown.length} more</div>
      )}
    </div>
  );
}

function EntityTrendChart({
  data,
  rc,
  yFit,
  daily,
}: {
  data: EntityTrendData;
  rc: ResolvedColors;
  yFit: boolean;
  daily?: boolean;
}) {
  // Series are addressed by index (`s0`, `s1`, …) rather than by their label:
  // Recharts reads a dataKey as a property path, so a cluster name containing a
  // dot would silently resolve to nothing.
  const chartData = useMemo(
    () =>
      data.labels.map((t, i) => {
        const row: Record<string, number | null> = { t };
        data.datasets.forEach((ds, di) => {
          row[`s${di}`] = ds.data[i] ?? null;
        });
        return row;
      }),
    [data]
  );
  const yDomain = yDomainOf(yFit, data.unit, ...data.datasets.map((ds) => ds.data));
  const colorOf = (i: number) => SERIES_PALETTE[i % SERIES_PALETTE.length];

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={chartData} margin={{ top: 16, right: 12, left: 0, bottom: 8 }}>
            <CartesianGrid stroke={rc.grid} vertical={false} />
            <XAxis
              dataKey="t"
              type="number"
              scale="linear"
              domain={["dataMin", "dataMax"]}
              tickFormatter={daily ? fmtDay : fmtTs}
              tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.textMuted }}
              stroke={rc.border}
              minTickGap={28}
            />
            <YAxis
              domain={yDomain}
              allowDataOverflow
              tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.textMuted }}
              stroke={rc.border}
              tickFormatter={(v: number) => (data.unit === "%" ? `${v.toFixed(1)}%` : v.toFixed(1))}
              width={52}
            />
            <Tooltip content={<EntityTooltip unit={data.unit} daily={!!daily} rc={rc} />} />
            {data.datasets.map((ds, i) => (
              <Line
                key={ds.label}
                type="monotone"
                dataKey={`s${i}`}
                name={ds.label}
                stroke={colorOf(i)}
                strokeWidth={1.75}
                dot={false}
                activeDot={{ r: 3 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>

      {/* Legend lives outside the plot: with up to 20 objects Recharts' own
          legend would eat most of the panel height, and it cannot scroll. */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "4px 10px",
          maxHeight: "58px",
          overflowY: "auto",
          paddingTop: sp.xs,
          borderTop: `1px solid ${c.border}`,
          flexShrink: 0,
        }}
      >
        {data.datasets.map((ds, i) => (
          <span
            key={ds.label}
            title={ds.label}
            style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: sz.xs, fontFamily: f.mono, color: c.textSub }}
          >
            <span style={{ width: "8px", height: "8px", borderRadius: "2px", background: colorOf(i), flexShrink: 0 }} />
            {ds.label}
          </span>
        ))}
      </div>
    </div>
  );
}

/* ── DayCompareChart ─────────────────────────────────────── */
function DayCompareChart({ data, rc, yFit }: { data: DayCompareData; rc: ResolvedColors; yFit: boolean }) {
  const chartData = data.hours.map((h, i) => {
    const point: Record<string, number | null> = { h };
    for (const ds of data.datasets) point[ds.label] = ds.data[i];
    return point;
  });
  const yDomain = yDomainOf(yFit, data.unit, ...data.datasets.map((ds) => ds.data));
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={chartData} margin={{ top: 16, right: 12, left: 0, bottom: 8 }}>
        <CartesianGrid stroke={rc.grid} vertical={false} />
        <XAxis
          dataKey="h"
          type="number"
          scale="linear"
          domain={[0, 23]}
          ticks={[0, 3, 6, 9, 12, 15, 18, 21, 23]}
          tickFormatter={fmtHour}
          tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.textMuted }}
          stroke={rc.border}
          minTickGap={16}
        />
        <YAxis
          domain={yDomain}
          allowDataOverflow
          tick={{ fontSize: 10, fontFamily: f.mono, fill: rc.textMuted }}
          stroke={rc.border}
          tickFormatter={(v: number) => (data.unit === "%" ? `${v.toFixed(1)}%` : v.toFixed(1))}
          width={52}
        />
        <Tooltip
          contentStyle={{ background: rc.surface, border: `1px solid ${rc.border}`, borderRadius: 8, fontSize: 11, fontFamily: f.mono }}
          labelStyle={{ color: rc.text }}
          labelFormatter={(h) => fmtHour(Number(h))}
          formatter={(v, name) => {
            const num = typeof v === "number" ? v : Number(v);
            return [Number.isFinite(num) ? `${num.toFixed(2)}${unitSuffix(data.unit)}` : "—", String(name)];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11, fontFamily: f.sans }} align="right" verticalAlign="top" iconType="circle" />
        {data.datasets.map((ds, i) => (
          <Line
            key={ds.label}
            type="monotone"
            dataKey={ds.label}
            stroke={CHART_PALETTE[i % CHART_PALETTE.length]}
            strokeWidth={2}
            dot={{ r: 2 }}
            activeDot={{ r: 5 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/* ── ChartPanel ──────────────────────────────────────────── */
function ChartPanel({
  id,
  kpiId,
  kpiId2,
  canClose,
  rc,
  yFit,
  chartType,
  chartType2,
  onChartType,
  cols,
  size,
  onResize,
  onResetSize,
  plain,
}: {
  id: string;
  kpiId: string;
  kpiId2?: string | null;
  canClose: boolean;
  rc: ResolvedColors;
  yFit: boolean;
  chartType: ChartType;
  chartType2: ChartType;
  onChartType: (id: string, t: ChartType, slot: 1 | 2) => void;
  cols: 1 | 2;
  size?: PanelSize;
  onResize: (id: string, w: number, h: number) => void;
  onResetSize: (id: string) => void;
  /** Trend view: no Before/After pills in the header, no bands in the plot. */
  plain?: boolean;
}) {
  const { formulas, selKPIs, chartMode, displayOverlay, timelineDataMap, entityTrendMap, dayCompareDataMap, beforeRange, afterRange, granularity, updatePanel, updatePanelKpi2, removePanel } =
    useAppStore();
  const rootRef = useRef<HTMLDivElement>(null);

  // Before/After windows for the Timeline tint bands (same ranges the B/A
  // aggregation uses). `dtWindow` returns null for an invalid/empty range.
  const beforeWin = useMemo(() => dtWindow(beforeRange.start, beforeRange.end), [beforeRange.start, beforeRange.end]);
  const afterWin = useMemo(() => dtWindow(afterRange.start, afterRange.end), [afterRange.start, afterRange.end]);

  // Free corner-drag resize: seed from the panel's *rendered* rect (so it works
  // whether or not it was resized before), then track pointer deltas on window
  // listeners (robust if the pointer leaves the small handle while dragging).
  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const startW = rect.width;
    const startH = rect.height;
    const prevUserSelect = document.body.style.userSelect;
    const prevCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "nwse-resize";
    const onMove = (ev: PointerEvent) => {
      onResize(
        id,
        Math.max(PANEL_MIN_W, startW + (ev.clientX - startX)),
        Math.max(PANEL_MIN_H, startH + (ev.clientY - startY))
      );
    };
    const onUp = () => {
      document.body.style.userSelect = prevUserSelect;
      document.body.style.cursor = prevCursor;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Width follows the column layout until the user drags (then it's pinned px).
  // Height is always an explicit px so the corner handle can change it freely.
  const widthStyle: React.CSSProperties =
    size?.w != null
      ? { flex: "0 0 auto", width: `${size.w}px` }
      : { flex: cols === 2 ? `1 1 calc(50% - ${PANEL_GAP / 2}px)` : "1 1 100%" };

  // Only offer the currently selected KPIs (plus this panel's own value, so the
  // control never goes blank if its KPI was just deselected).
  const kpiOptions = formulas.filter((fm) => selKPIs.includes(fm.kpi_id) || fm.kpi_id === kpiId);
  // Slot 2 must not offer the KPI already on the left axis — the same KPI twice
  // is two identical curves on two scales, which is only ever confusing.
  const kpiOptions2 = formulas.filter(
    (fm) => (selKPIs.includes(fm.kpi_id) || fm.kpi_id === kpiId2) && fm.kpi_id !== kpiId
  );
  const seriesData = displayOverlay[kpiId];
  const timelineData = timelineDataMap[kpiId];
  const entityData = entityTrendMap[kpiId];
  const dayCompareData = dayCompareDataMap[kpiId];
  // Dual axis is a Timeline-only affordance (Day Compare already spends its
  // colour channel on one series per selected day).
  const dual = chartMode === "timeline" && !!kpiId2 && kpiId2 !== kpiId;
  const timelineData2 = dual && kpiId2 ? timelineDataMap[kpiId2] : undefined;
  const seriesData2 = dual && kpiId2 ? displayOverlay[kpiId2] : undefined;

  // Window aggregates straight from the engine — the SAME number the table row
  // shows. Do NOT go back to averaging beforeData/afterData: the flat mean of
  // per-hour points weights every hour equally, so for a ratio KPI it drifts
  // away from the table (a 10-packet hour counting as much as a 9000-packet one).
  const bAgg = seriesData?.beforeAgg ?? null;
  const aAgg = seriesData?.afterAgg ?? null;
  const diff = bAgg != null && aAgg != null ? aAgg - bAgg : null;
  const unit = seriesData?.unit ?? timelineData?.unit ?? entityData?.unit ?? dayCompareData?.unit ?? "";
  const fmtV = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}${unitSuffix(unit)}`);
  const fmtD = (v: number | null) => {
    if (v == null) return "—";
    const s = v > 0 ? "+" : "";
    return unit === "%" ? `${s}${v.toFixed(3)}pp` : `${s}${v.toFixed(2)}`;
  };

  // Same Before→After delta for the right-axis KPI, formatted with its own unit.
  const bAgg2 = seriesData2?.beforeAgg ?? null;
  const aAgg2 = seriesData2?.afterAgg ?? null;
  const diff2 = bAgg2 != null && aAgg2 != null ? aAgg2 - bAgg2 : null;
  const unit2 = seriesData2?.unit ?? timelineData2?.unit ?? "";
  const fmtD2 = (v: number | null) => {
    if (v == null) return "—";
    const s = v > 0 ? "+" : "";
    return unit2 === "%" ? `${s}${v.toFixed(3)}pp` : `${s}${v.toFixed(2)}`;
  };

  const noData =
    chartMode === "dayCompare"
      ? !dayCompareData?.datasets.length
      : chartMode === "entity"
        ? !entityData?.datasets.length
        : !timelineData?.labels.length;

  // Export the data currently shown in this panel to a user-chosen CSV path.
  // The chart datasets are already in the renderer.
  const exportCsv = async () => {
    if (noData) return;
    const daily = granularity === "daily";
    const { csv, stem, suffix } =
      chartMode === "dayCompare"
        ? { csv: dayCompareData ? dayCompareCsv(dayCompareData) : null, stem: dayCompareData?.name, suffix: "daycompare" }
        : chartMode === "entity"
          ? { csv: entityData ? entityTrendCsv(entityData, daily) : null, stem: entityData?.name, suffix: "per_object" }
          : {
              csv: timelineData ? timelineCsv(timelineData, dual ? timelineData2 : undefined) : null,
              stem: timelineData?.name,
              suffix: "timeline",
            };
    if (!csv) return;
    const ipc = getIpcClient();
    const { canceled, filePath } = await ipc.openSaveDialog(
      "chartExport",
      `${safeName(stem ?? "chart")}_${suffix}.csv`,
    );
    if (canceled || !filePath) return;
    await ipc.writeTextFile(filePath, csv);
  };

  return (
    <div
      ref={rootRef}
      style={{
        display: "flex",
        flexDirection: "column",
        border: `1px solid ${c.border}`,
        borderRadius: r.lg,
        overflow: "hidden",
        position: "relative",
        background: c.surface,
        height: `${size?.h ?? PANEL_DEFAULT_H}px`,
        minWidth: `${PANEL_MIN_W}px`,
        minHeight: `${PANEL_MIN_H}px`,
        ...widthStyle,
      }}
    >
      {/* Panel header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: sp.sm,
          padding: `${sp.sm} ${sp.xl}`,
          borderBottom: `1px solid ${c.border}`,
          flexShrink: 0,
          flexWrap: "wrap",
        }}
      >
        {/* Slot 1 (left axis). In dual mode the swatch is this panel's legend —
            two series must never be identified by colour alone, and putting the
            key here instead of inside the chart costs no plot height. */}
        <div style={{ display: "flex", alignItems: "center", gap: sp.xs }}>
          {dual && <SeriesDot color={rc.chartA} />}
          <select
            value={kpiId}
            onChange={(e) => updatePanel(id, e.target.value)}
            title={dual ? "Left-axis KPI" : undefined}
            style={{
              fontFamily: f.sans,
              fontSize: sz.sm,
              color: c.text,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              padding: "4px 8px",
              cursor: "pointer",
              outline: "none",
            }}
          >
            {kpiOptions.map((fm) => (
              <option key={fm.kpi_id} value={fm.kpi_id}>
                {fm.display_name}
              </option>
            ))}
          </select>
          {/* Mark type applies to the Timeline chart only — see KPIChart. */}
          {chartMode === "timeline" && (
            <ChartTypeSelect value={chartType} onChange={(t) => onChartType(id, t, 1)} />
          )}
        </div>

        {/* Slot 2 (right axis) — Timeline only. "none" collapses back to a
            single-series panel and restores the Before/After colouring. */}
        {chartMode === "timeline" && (
          <div style={{ display: "flex", alignItems: "center", gap: sp.xs }}>
            {dual && <SeriesDot color={rc.chartB} />}
            <select
              value={kpiId2 ?? ""}
              onChange={(e) => updatePanelKpi2(id, e.target.value || null)}
              title="Second KPI, plotted against a right-hand Y axis"
              style={{
                fontFamily: f.sans,
                fontSize: sz.sm,
                color: dual ? c.text : c.textMuted,
                background: c.surface2,
                border: `1px solid ${c.border}`,
                borderRadius: r.md,
                padding: "4px 8px",
                cursor: "pointer",
                outline: "none",
              }}
            >
              <option value="">＋ 2nd KPI (right axis)</option>
              {kpiOptions2.map((fm) => (
                <option key={fm.kpi_id} value={fm.kpi_id}>
                  {fm.display_name}
                </option>
              ))}
            </select>
            {dual && <ChartTypeSelect value={chartType2} onChange={(t) => onChartType(id, t, 2)} />}
          </div>
        )}

        {/* Single: the full Before/After/Δ trio. Dual: one Δ per KPI, since six
            pills would crowd out everything else in the header. The Trend view
            shows neither — the whole point of it is a chart with no B/A read-out. */}
        {!plain && chartMode === "timeline" && seriesData && !dual && (
          <div style={{ display: "flex", gap: sp.xs, alignItems: "center", flexWrap: "wrap" }}>
            <StatPill label="Before" value={fmtV(bAgg)} color={rc.chartA} />
            <StatPill label="After" value={fmtV(aAgg)} color={rc.chartB} />
            <StatPill label="Δ" value={fmtD(diff)} bold color={diff == null ? c.ntrl : diff > 0 ? c.pos : c.neg} />
          </div>
        )}
        {!plain && chartMode === "timeline" && dual && (
          <div style={{ display: "flex", gap: sp.xs, alignItems: "center", flexWrap: "wrap" }}>
            {seriesData && <StatPill label="Δ₁" value={fmtD(diff)} bold color={rc.chartA} />}
            {seriesData2 && <StatPill label="Δ₂" value={fmtD2(diff2)} bold color={rc.chartB} />}
          </div>
        )}
        {chartMode === "timeline" && timelineData?.labels.length ? (
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>
            {timelineData.labels.length} points
          </span>
        ) : null}
        {/* The Auto-fit toggle is deliberately ignored for bars; say so, or it
            just looks like the toggle is broken on this panel. */}
        {chartMode === "timeline" && yFit && (chartType === "bar" || (dual && chartType2 === "bar")) ? (
          <span
            style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}
            title="Bars encode value by length, so a bar series' axis stays at zero even with Auto-fit on."
          >
            {dual && chartType === "bar" && chartType2 === "bar"
              ? "Y: 0-based (both)"
              : dual
                ? `Y: 0-based (${chartType === "bar" ? "left" : "right"})`
                : "Y: 0-based"}
          </span>
        ) : null}
        {chartMode === "dayCompare" && dayCompareData?.datasets.length ? (
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>
            {dayCompareData.datasets.length} days · hourly
          </span>
        ) : null}
        {/* Say how many objects are drawn AND how many matched: a chart capped
            at 20 out of 4626 is a different claim from one showing all of them. */}
        {chartMode === "entity" && entityData?.datasets.length ? (
          <span
            style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}
            title={
              entityData.total > entityData.datasets.length
                ? "Too many objects to draw legibly — narrow the Scope selection to see the rest."
                : undefined
            }
          >
            {entityData.datasets.length}{" "}
            {LEVEL_NOUN[entityData.level][entityData.datasets.length === 1 ? 0 : 1]}
            {entityData.total > entityData.datasets.length ? ` of ${entityData.total}` : ""}
            {entityData.labels.length ? ` · ${entityData.labels.length} points` : ""}
          </span>
        ) : null}

        <div style={{ flex: 1 }} />
        <button
          onClick={exportCsv}
          disabled={noData}
          title="Export this chart's data as CSV"
          style={{
            padding: "3px 10px",
            borderRadius: r.md,
            background: c.surface2,
            border: `1px solid ${c.border}`,
            color: noData ? c.textMuted : c.textSub,
            fontFamily: f.sans,
            fontSize: sz.xs,
            fontWeight: 600,
            cursor: noData ? "not-allowed" : "pointer",
            opacity: noData ? 0.5 : 1,
            whiteSpace: "nowrap",
            flexShrink: 0,
          }}
        >
          ⤓ CSV
        </button>
        {canClose && (
          <button
            onClick={() => removePanel(id)}
            style={{
              background: "none",
              border: `1px solid ${c.border}`,
              cursor: "pointer",
              color: c.textMuted,
              width: "22px",
              height: "22px",
              borderRadius: r.sm,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: "14px",
              fontFamily: f.sans,
              flexShrink: 0,
            }}
          >
            ×
          </button>
        )}
      </div>

      {/* Canvas */}
      <div style={{ flex: 1, padding: `${sp.md} ${sp.xl}`, minHeight: 0, position: "relative" }}>
        {noData ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: c.textMuted,
              fontSize: sz.sm,
              gap: sp.sm,
              flexDirection: "column",
            }}
          >
            <span style={{ fontSize: "20px" }}>📊</span>
            <span>
              {chartMode === "dayCompare"
                ? "Select days to compare."
                : chartMode === "entity"
                  ? "No objects in range — pick cells, eNodeBs or clusters in Scope, then Calculate."
                  : "Select a date range to view data."}
            </span>
          </div>
        ) : chartMode === "dayCompare" && dayCompareData ? (
          <DayCompareChart data={dayCompareData} rc={rc} yFit={yFit} />
        ) : chartMode === "entity" && entityData ? (
          <EntityTrendChart data={entityData} rc={rc} yFit={yFit} daily={granularity === "daily"} />
        ) : timelineData ? (
          <TimelineChart
            data={timelineData}
            data2={dual ? timelineData2 : undefined}
            rc={rc}
            yFit={yFit}
            type={chartType}
            type2={chartType2}
            beforeWin={beforeWin}
            afterWin={afterWin}
            daily={granularity === "daily"}
            plain={plain}
          />
        ) : null}
      </div>

      {/* Corner resize handle (drag = width+height, double-click = reset) */}
      <div
        onPointerDown={startResize}
        onDoubleClick={() => onResetSize(id)}
        title="Drag to resize · double-click to reset"
        style={{
          position: "absolute",
          right: 0,
          bottom: 0,
          width: "18px",
          height: "18px",
          cursor: "nwse-resize",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "flex-end",
          color: c.textMuted,
          zIndex: 5,
          touchAction: "none",
        }}
      >
        <span style={{ fontSize: "11px", lineHeight: 1, marginRight: "1px", userSelect: "none" }}>◢</span>
      </div>
    </div>
  );
}

/* ── KPIChart (multi-panel) ──────────────────────────────────
 * `plain` is the Trend view (§42): identical toolbar, panels, modes and data —
 * only the Before/After annotations are dropped. It shares the store's panel
 * set with the Chart view on purpose, so the layout you build in one is the one
 * you get in the other; the per-panel size/mark state is local either way. */
export function KPIChart({ plain = false }: { plain?: boolean }) {
  const { chartPanels, chartMode, theme, setChartMode, addPanel } = useAppStore();
  const rc = useColors(theme);
  const [yFit, setYFit] = useState(true);
  const [cols, setCols] = useState<1 | 2>(1);
  // Per-panel size overrides (session-local), keyed by panel id.
  const [sizes, setSizes] = useState<Record<string, PanelSize>>({});
  // Per-panel Timeline mark type (session-local, same lifetime as `sizes`), keyed
  // per axis slot so a dual panel can mix e.g. bars on the right with a line on
  // the left. Day Compare stays line-only: it draws one series per selected day,
  // and bars would split each hour's band across N days into unreadable slivers.
  const [types, setTypes] = useState<Record<string, ChartType>>({});
  const typeKey = (id: string, slot: 1 | 2) => (slot === 1 ? id : `${id}#2`);
  const handleChartType = (id: string, t: ChartType, slot: 1 | 2) =>
    setTypes((s) => ({ ...s, [typeKey(id, slot)]: t }));
  const handleResize = (id: string, w: number, h: number) => setSizes((s) => ({ ...s, [id]: { w, h } }));
  const handleResetSize = (id: string) =>
    setSizes((s) => {
      if (!(id in s)) return s;
      const next = { ...s };
      delete next[id];
      return next;
    });

  if (!chartPanels.length) {
    return (
      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: c.textMuted, fontSize: sz.sm }}>
        No chart panels. Generate a report first.
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Global toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: sp.sm,
          flexWrap: "wrap",
          padding: `${sp.sm} ${sp.xl}`,
          borderBottom: `1px solid ${c.border}`,
          background: c.surface,
          flexShrink: 0,
        }}
      >
        <ChartModeToggle mode={chartMode} onChange={setChartMode} />
        <YAxisToggle fit={yFit} onChange={setYFit} />
        <ColumnsToggle cols={cols} onChange={setCols} />
        {/* Per Object plots the same time range as the Timeline. */}
        {chartMode !== "dayCompare" && <TimelinePicker />}
        {chartMode === "dayCompare" && <DaysPicker />}
        <div style={{ flex: 1 }} />
        <button
          onClick={() => addPanel()}
          style={{
            padding: "4px 12px",
            borderRadius: r.md,
            background: c.accentLt,
            border: `1px solid ${c.accentRing}`,
            color: c.accent,
            fontFamily: f.sans,
            fontSize: sz.xs,
            fontWeight: 600,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          ＋ Add Chart
        </button>
      </div>

      {/* Panels */}
      <div
        style={{
          flex: 1,
          overflowY: "auto",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          alignContent: "flex-start",
          gap: `${PANEL_GAP}px`,
          padding: `${PANEL_GAP}px`,
        }}
      >
        {chartPanels.map((panel) => (
          <ChartPanel
            key={panel.id}
            id={panel.id}
            kpiId={panel.kpiId}
            kpiId2={panel.kpiId2}
            canClose={chartPanels.length > 1}
            rc={rc}
            yFit={yFit}
            chartType={types[typeKey(panel.id, 1)] ?? "line"}
            chartType2={types[typeKey(panel.id, 2)] ?? "bar"}
            onChartType={handleChartType}
            cols={cols}
            size={sizes[panel.id]}
            onResize={handleResize}
            onResetSize={handleResetSize}
            plain={plain}
          />
        ))}
      </div>
    </div>
  );
}
