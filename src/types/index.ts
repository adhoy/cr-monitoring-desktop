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
}

/** Aggregation operator for auto-generated (no-formula-file) KPIs. */
export type AggOp = "SUM" | "AVG" | "MAX" | "MIN";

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
}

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
}

/** Overlay (Before vs After) datetime series for one KPI. */
export interface OverlaySeries {
  /** Epoch-ms labels (union of before + after timestamps), sorted ascending. */
  labels: number[];
  beforeData: (number | null)[];
  afterData: (number | null)[];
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
