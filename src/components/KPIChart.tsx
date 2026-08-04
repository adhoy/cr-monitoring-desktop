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
import { T, CHART_PALETTE, resolveVar } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { getIpcClient } from "@/ipc/ipcClient";
import { enumerateDays, dayLabel, dtWindow } from "@/utils/timeRange";
import { csvEsc } from "@/utils/csvExport";
import type { TimelineData, DayCompareData, TimeWindow } from "@/types";

const { c, f, sz, sp, r } = T;

type ChartMode = "timeline" | "dayCompare";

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

/** Timeline data → CSV: one row per hour (Datetime, value). */
function timelineCsv(data: TimelineData): string {
  const series = data.datasets[0];
  const valueCol = data.unit ? `${data.name} (${data.unit})` : data.name;
  const header = ["Datetime", valueCol].map(csvEsc).join(",");
  const rows = data.labels.map((t, i) => {
    const v = series?.data[i];
    return [fmtTsFull(t), v == null ? "" : v].map(csvEsc).join(",");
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
      {([["timeline", "Timeline"], ["dayCompare", "Day Compare"]] as const).map(([id, lbl]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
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

const avg = (arr?: (number | null)[]) => {
  const v = (arr ?? []).filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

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

/* ── TimelineChart (aggregate trend, B/A-coloured mark) ──────
 * One aggregate series over the whole timeline range, drawn as a line, bar or
 * area (`type`). Its colour switches by the sidebar's Before / After windows:
 * chartA inside Before, chartB inside After, neutral elsewhere. Faint tint bands
 * + a boundary marker reinforce the periods.
 *
 * The colour is applied two different ways, because the mark's geometry decides
 * what a gradient means. Line and area are ONE path spanning exactly
 * domMin..domMax, so an `objectBoundingBox` gradient with hard stops at the
 * window edges paints them correctly. Bars are one <rect> per point, and that
 * same gradient would be squeezed into each bar individually — every bar would
 * come out an identical mini-rainbow. Bars therefore get a flat per-point <Cell>
 * fill from `colorAt`, which is also more literal: one bar, one period. */
function TimelineChart({
  data,
  rc,
  yFit,
  type,
  beforeWin,
  afterWin,
  daily,
}: {
  data: TimelineData;
  rc: ResolvedColors;
  yFit: boolean;
  type: ChartType;
  beforeWin: TimeWindow | null;
  afterWin: TimeWindow | null;
  /** Daily granularity: x-axis ticks/tooltip show dates (1 point per day). */
  daily?: boolean;
}) {
  const gradId = "tl-" + useId().replace(/[:]/g, "");
  const fmtX = daily ? fmtDay : fmtTs;
  const series = data.datasets[0]; // single aggregate series
  const chartData = data.labels.map((t, i) => ({ t, value: series?.data[i] ?? null }));
  // A bar encodes magnitude by its length from the baseline, so a zoomed Y axis
  // would make it lie (98% vs 99% rendered as a 10x difference). Bars always sit
  // on zero regardless of the Auto-fit toggle; line/area still honour it.
  const yDomain = yDomainOf(type === "bar" ? false : yFit, data.unit, series?.data);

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
  const bBand = clampBand(beforeWin);
  const aBand = clampBand(afterWin);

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

  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={chartData} margin={{ top: 16, right: 12, left: 0, bottom: 8 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
            {stops.map((s, i) => (
              <stop key={i} offset={`${(s.o * 100).toFixed(3)}%`} stopColor={s.c} />
            ))}
          </linearGradient>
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
          labelFormatter={(t) => fmtX(Number(t))}
          formatter={(v) => {
            const num = typeof v === "number" ? v : Number(v);
            return [Number.isFinite(num) ? `${num.toFixed(2)}${unitSuffix(data.unit)}` : "—", data.name];
          }}
        />
        {/* Faint B/A tint bands (declared before the line so they sit behind) */}
        {bBand && <ReferenceArea x1={bBand[0]} x2={bBand[1]} fill={rc.chartA} fillOpacity={0.08} stroke="none" />}
        {aBand && <ReferenceArea x1={aBand[0]} x2={aBand[1]} fill={rc.chartB} fillOpacity={0.08} stroke="none" />}
        {type === "bar" ? (
          <Bar
            dataKey="value"
            name={data.name}
            maxBarSize={BAR_MAX_W}
            radius={[4, 4, 0, 0]}
            isAnimationActive={false}
          >
            {chartData.map((d) => (
              <Cell key={d.t} fill={colorAt(d.t)} />
            ))}
          </Bar>
        ) : type === "area" ? (
          <Area
            type="monotone"
            dataKey="value"
            name={data.name}
            stroke={`url(#${gradId})`}
            strokeWidth={2}
            fill={`url(#${gradId})`}
            fillOpacity={0.1}
            dot={false}
            activeDot={{ r: 4, stroke: rc.text, fill: rc.surface }}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : (
          <Line
            type="monotone"
            dataKey="value"
            name={data.name}
            stroke={`url(#${gradId})`}
            strokeWidth={2}
            dot={false}
            activeDot={{ r: 4, stroke: rc.text, fill: rc.surface }}
            connectNulls={false}
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </ResponsiveContainer>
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
  canClose,
  rc,
  yFit,
  chartType,
  onChartType,
  cols,
  size,
  onResize,
  onResetSize,
}: {
  id: string;
  kpiId: string;
  canClose: boolean;
  rc: ResolvedColors;
  yFit: boolean;
  chartType: ChartType;
  onChartType: (id: string, t: ChartType) => void;
  cols: 1 | 2;
  size?: PanelSize;
  onResize: (id: string, w: number, h: number) => void;
  onResetSize: (id: string) => void;
}) {
  const { formulas, selKPIs, chartMode, displayOverlay, timelineDataMap, dayCompareDataMap, beforeRange, afterRange, granularity, updatePanel, removePanel } =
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
  const seriesData = displayOverlay[kpiId];
  const timelineData = timelineDataMap[kpiId];
  const dayCompareData = dayCompareDataMap[kpiId];

  const bAvg = avg(seriesData?.beforeData);
  const aAvg = avg(seriesData?.afterData);
  const diff = bAvg != null && aAvg != null ? aAvg - bAvg : null;
  const unit = seriesData?.unit ?? timelineData?.unit ?? dayCompareData?.unit ?? "";
  const fmtV = (v: number | null) => (v == null ? "—" : `${v.toFixed(2)}${unitSuffix(unit)}`);
  const fmtD = (v: number | null) => {
    if (v == null) return "—";
    const s = v > 0 ? "+" : "";
    return unit === "%" ? `${s}${v.toFixed(3)}pp` : `${s}${v.toFixed(2)}`;
  };

  const noData =
    chartMode === "dayCompare" ? !dayCompareData?.datasets.length : !timelineData?.labels.length;

  // Export the data currently shown in this panel (timeline or day-compare) to a
  // user-chosen CSV path. The chart datasets are already in the renderer.
  const exportCsv = async () => {
    if (noData) return;
    const isDay = chartMode === "dayCompare";
    const csv = isDay
      ? dayCompareData
        ? dayCompareCsv(dayCompareData)
        : null
      : timelineData
        ? timelineCsv(timelineData)
        : null;
    if (!csv) return;
    const baseName = (isDay ? dayCompareData?.name : timelineData?.name) ?? "chart";
    const ipc = getIpcClient();
    const { canceled, filePath } = await ipc.openSaveDialog(
      "chartExport",
      `${safeName(baseName)}_${isDay ? "daycompare" : "timeline"}.csv`,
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
        <select
          value={kpiId}
          onChange={(e) => updatePanel(id, e.target.value)}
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

        {/* Mark type applies to the Timeline (B/A) chart only — see KPIChart. */}
        {chartMode === "timeline" && (
          <ChartTypeSelect value={chartType} onChange={(t) => onChartType(id, t)} />
        )}

        {chartMode === "timeline" && seriesData && (
          <div style={{ display: "flex", gap: sp.xs, alignItems: "center", flexWrap: "wrap" }}>
            <StatPill label="Before" value={fmtV(bAvg)} color={rc.chartA} />
            <StatPill label="After" value={fmtV(aAvg)} color={rc.chartB} />
            <StatPill label="Δ" value={fmtD(diff)} bold color={diff == null ? c.ntrl : diff > 0 ? c.pos : c.neg} />
          </div>
        )}
        {chartMode === "timeline" && timelineData?.labels.length ? (
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>
            {timelineData.labels.length} points
          </span>
        ) : null}
        {/* The Auto-fit toggle is deliberately ignored for bars; say so, or it
            just looks like the toggle is broken on this panel. */}
        {chartMode === "timeline" && chartType === "bar" && yFit ? (
          <span
            style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}
            title="Bars encode value by length, so this panel's Y axis stays at zero even with Auto-fit on."
          >
            Y: 0-based
          </span>
        ) : null}
        {chartMode === "dayCompare" && dayCompareData?.datasets.length ? (
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>
            {dayCompareData.datasets.length} days · hourly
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
                : "Select a date range to view data."}
            </span>
          </div>
        ) : chartMode === "dayCompare" && dayCompareData ? (
          <DayCompareChart data={dayCompareData} rc={rc} yFit={yFit} />
        ) : timelineData ? (
          <TimelineChart
            data={timelineData}
            rc={rc}
            yFit={yFit}
            type={chartType}
            beforeWin={beforeWin}
            afterWin={afterWin}
            daily={granularity === "daily"}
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

/* ── KPIChart (multi-panel) ──────────────────────────────── */
export function KPIChart() {
  const { chartPanels, chartMode, theme, setChartMode, addPanel } = useAppStore();
  const rc = useColors(theme);
  const [yFit, setYFit] = useState(true);
  const [cols, setCols] = useState<1 | 2>(1);
  // Per-panel size overrides (session-local), keyed by panel id.
  const [sizes, setSizes] = useState<Record<string, PanelSize>>({});
  // Per-panel Timeline mark type (session-local, same lifetime as `sizes`).
  // Day Compare stays line-only: it draws one series per selected day, and bars
  // would split each hour's band across N days into unreadable slivers.
  const [types, setTypes] = useState<Record<string, ChartType>>({});
  const handleChartType = (id: string, t: ChartType) => setTypes((s) => ({ ...s, [id]: t }));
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
        {chartMode === "timeline" && <TimelinePicker />}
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
            canClose={chartPanels.length > 1}
            rc={rc}
            yFit={yFit}
            chartType={types[panel.id] ?? "line"}
            onChartType={handleChartType}
            cols={cols}
            size={sizes[panel.id]}
            onResize={handleResize}
            onResetSize={handleResetSize}
          />
        ))}
      </div>
    </div>
  );
}
