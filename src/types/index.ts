/**
 * Shared domain types for the KPI Monitoring desktop app.
 * Mirrors the virtual DuckDB schema (CELL_COUNTERS / ENODEB_COUNTERS) and the
 * dashboard data shapes from the Claude Design handoff.
 *
 * NOTE: the Web-Worker message protocol from the browser version is gone — the
 * heavy work now runs in the Electron main process over IPC (see src/ipc).
 */

/** A single enriched Cell-level counter row (the CELL_COUNTERS virtual table). */
export interface CellCounterRow {
  /** Epoch milliseconds — pre-parsed so filtering does not re-parse. */
  ts: number;
  cell_name: string;
  cell_id: string;
  enodeb_id: string;
  enodeb_name: string;
  cell_type: string;
  cluster: string;
  [counter: string]: number | string;
}

export interface EnodebCounterRow {
  ts: number;
  enodeb_id: string;
  ne_name: string;
  [counter: string]: number | string;
}

/** A row from the user-provided Cell List mapping file (CELL_LIST). */
export interface CellListRow {
  cell_id: string;
  enodeb_id: string;
  ne_name: string;
  /** All clusters this cell belongs to (from `cluster` / `cluster_1`..`cluster_5`). */
  clusters: string[];
  /**
   * The same clusters kept in their ORIGINAL column position: index `i` is the
   * Cell List's `Cluster_{i+1}` column, `""` where that column was blank. The
   * raw export writes `Cluster_1..N` from these slots, so a blank (or an extra
   * un-numbered `Cluster` column) can no longer pull later clusters one column
   * to the left/right. `clusters` stays the compact list used for membership.
   */
  clusterSlots: string[];
}

/**
 * How the Before comparison window is chosen.
 * `manual` — both windows are picked by hand.
 * `auto`   — Before is DERIVED from After by shifting back N calendar days, so
 *            "After = 30 Aug 13:00" gives "Before = 23 Aug 13:00" (N = 7).
 */
export type RangeMode = "manual" | "auto";

/** Aggregation operator for auto-generated (no-formula-file) KPIs. */
export type AggOp = "SUM" | "AVG" | "MAX" | "MIN";

/**
 * Raw-export roll-up level (§43).
 * `entity`  — one row per cell (or eNodeB) per hour: the historical export.
 * `cluster` — those rows grouped into one row per cluster per hour, each counter
 *             aggregated with the operator its KPI uses in the sidebar.
 */
export type ExportLevel = "entity" | "cluster";

/** A KPI formula definition (KPI_FORMULAS). */
export interface KpiFormula {
  /** Stable id used as the React key / chart key. Defaults to kpi_name. */
  kpi_id: string;
  kpi_name: string;
  display_name: string;
  sql_formula: string;
  /** Unit suffix shown in the table/chart, e.g. "%", "Mbps". May be empty. */
  unit: string;
  direction: "UP" | "DOWN";
  /** Original 0-based position in the uploaded formula CSV (for stable ordering). */
  order: number;
  /** True for KPIs synthesized from counters when no Formula file is loaded. */
  auto?: boolean;
  /** Source counter column (auto KPIs only) — used to rebuild sql when agg changes. */
  counter?: string;
  /** Chosen aggregation operator (auto KPIs only; defaults to AVG). */
  agg?: AggOp;
  /**
   * Keep this KPI on the weighted total even when the cluster roll-up is set to
   * median/P10/P90 (§41). True for volume KPIs — traffic, payload, Erlang — where
   * "the median cell's payload" answers nothing anyone asked; the cluster wants
   * the sum. Seeded from the KPI name by `isVolumeKpi`, overridable per KPI.
   */
  weighted?: boolean;
}

/**
 * How a cluster row summarises the cells beneath it.
 * `weighted` — one pooled `SUM(a)/SUM(b)` over every cell-hour (the default, and
 *              the only behaviour before §41).
 * `median` / `p10` / `p90` — evaluate the KPI per cell over the whole window,
 *              then take that statistic across the cells in the cluster.
 */
export type ClusterRollup = "weighted" | "median" | "p10" | "p90";

/** Scope granularity for grouping (the sidebar scope radio). */
export type ScopeFilter = "all" | "cluster" | "enodeb" | "cell";

/** Time granularity of the analysis: per-hour (default) or rolled up to days. */
export type Granularity = "hourly" | "daily";

/** Daily roll-up mode: whole-day aggregate, or each day's busy (peak) hour. */
export type DailyMode = "normal" | "busyHour";

/** Trend classification for the table's trend badge. */
export type Trend = "pos" | "neg" | "ntrl";

/** Counter file role. */
export type CounterKind = "cell" | "enodeb";

/** Lightweight metadata about a parsed file for the upload UI. */
export interface ParsedFileMeta {
  fileName: string;
  rowCount: number;
  columns: string[];
  preview: Record<string, unknown>[];
  minTs: number | null;
  maxTs: number | null;
}

/** A single before/after comparison row for the data table. */
export interface TableRow {
  scope: string;
  kpiId: string;
  kpiName: string;
  /** Original position of the KPI in the formula CSV (for stable ordering). */
  kpiOrder: number;
  unit: string;
  before: number;
  after: number;
  delta: number;
  deltaPct: number;
  trend: Trend;
  /**
   * Size of the population the distribution roll-up was taken over — the number
   * of cells (or eNodeBs) with data in that window. Only set when the roll-up is
   * median/P10/P90 (§41), and worth showing: a median over 4 cells and one over
   * 400 read identically in the table but are not the same claim. The two windows
   * can differ, because a cell with no rows in a window is not in its population.
   */
  nBefore?: number;
  nAfter?: number;
}

/** Overlay (Before vs After) datetime series for one KPI. */
export interface OverlaySeries {
  /** Epoch-ms labels (union of before + after timestamps), sorted ascending. */
  labels: number[];
  beforeData: (number | null)[];
  afterData: (number | null)[];
  /**
   * The window's single scope-wide value — the same aggregation the table runs
   * (one `SUM(a)/SUM(b)` over every row in the window), NOT the flat mean of
   * the per-hour arrays above. For a ratio KPI those differ: averaging hourly
   * ratios weights a quiet hour the same as the busiest one, which is why the
   * header pills used to disagree with the table row next to them.
   */
  beforeAgg: number | null;
  afterAgg: number | null;
  unit: string;
  name: string;
}

export type OverlaySeriesMap = Record<string, OverlaySeries>;

/** Timeline (multi-series by scope entity) data for one KPI. */
export interface TimelineData {
  labels: number[];
  datasets: { label: string; data: (number | null)[] }[];
  unit: string;
  name: string;
}

export type TimelineDataMap = Record<string, TimelineData>;

/**
 * Per-object trend for ONE KPI (§44): every dataset is one cell, eNodeB or
 * cluster drawn as its own line, instead of the single scope-wide aggregate the
 * Timeline draws. Shares `labels` (epoch-ms, or day-start ts at daily
 * granularity) across all series so a gap in one cannot shift another.
 */
export interface EntityTrendData {
  labels: number[];
  datasets: { label: string; data: (number | null)[] }[];
  unit: string;
  name: string;
  /** What one line stands for, so the panel can name the objects it drew. */
  level: "cell" | "enodeb" | "cluster";
  /** Objects the filter matched before the display cap — `total > datasets.length`
   *  means the panel is showing a subset, and says so. */
  total: number;
}

export type EntityTrendDataMap = Record<string, EntityTrendData>;

/**
 * Hour-of-day comparison for one KPI: each selected day is a series whose
 * `data[h]` is the KPI value at hour-of-day `h` (0–23) on that day.
 */
export interface DayCompareData {
  /** Always [0..23]. */
  hours: number[];
  datasets: { label: string; dayTs: number; data: (number | null)[] }[];
  unit: string;
  name: string;
}

export type DayCompareDataMap = Record<string, DayCompareData>;

/** Severity levels for the in-UI processing log. */
export type LogLevel = "info" | "warning" | "error";

export interface LogEntry {
  level: LogLevel;
  message: string;
  ts: number;
}

/** An hour-granular [start, end) window (endTs exclusive). */
export interface TimeWindow {
  startTs: number;
  endTs: number;
}

/* ------------------------------------------------------------------ */
/* Electron preload bridge                                             */
/* ------------------------------------------------------------------ */

export interface OpenDialogResult {
  canceled: boolean;
  filePaths: string[];
}

export interface SaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

/**
 * The file roles the app can ask the user to pick. The renderer names a role and
 * the main process decides how the dialog looks — it never accepts raw Electron
 * dialog options, since a dialog's outcome becomes an authorised filesystem path.
 */
export type FileDialogKind = "counter" | "cellList" | "formula";
export type SaveDialogKind = "rawExport" | "chartExport";

export interface ElectronAPI {
  appVersion: () => Promise<string>;
  openFileDialog: (kind: FileDialogKind) => Promise<OpenDialogResult>;
  openSaveDialog: (
    kind: SaveDialogKind,
    suggestedName?: string,
  ) => Promise<SaveDialogResult>;
  readTextFile: (filePath: string) => Promise<string>;
  writeTempFile: (name: string, content: string) => Promise<string>;
  writeTextFile: (filePath: string, content: string) => Promise<string>;
  parse: (req: unknown) => Promise<unknown>;
  query: (req: unknown) => Promise<unknown>;
  chartOverlay: (req: unknown) => Promise<unknown>;
  chartTimeline: (req: unknown) => Promise<unknown>;
  chartEntityTrend: (req: unknown) => Promise<unknown>;
  chartDayCompare: (req: unknown) => Promise<unknown>;
  exportRaw: (req: unknown) => Promise<unknown>;
  onParseProgress: (cb: (ev: unknown, data: { progress: number; fileName: string }) => void) => void;
  onQueryProgress: (cb: (ev: unknown, data: { progress: number; stage: string }) => void) => void;
  onPerfTiming: (cb: (ev: unknown, data: { timings: Record<string, number> }) => void) => void;
  onExportProgress: (cb: (ev: unknown, data: { progress: number; rowsWritten: number }) => void) => void;
  removeAllListeners: (channel: string) => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
