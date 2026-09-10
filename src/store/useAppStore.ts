import { create } from "zustand";
import type {
  AggOp,
  CellListRow,
  KpiFormula,
  LogEntry,
  OverlaySeriesMap,
  ScopeFilter,
  TableRow,
  TimelineDataMap,
  EntityTrendDataMap,
  DayCompareDataMap,
  Granularity,
  DailyMode,
  RangeMode,
  ClusterRollup,
} from "@/types";
import type { Theme } from "@/design/tokens";
import { parseCellList, parseKpiFormulas, autoKpiFormulas, aggSql } from "@/utils/configFiles";
import { validateKpiFormulas } from "@/utils/formulaValidation";
import { kpiMissingMap } from "@/utils/kpiCoverage";
import { dtWindow, dtLocalToTs, tsToDtLocal, shiftDaysLocal, dayStartOf, dayEndOf, dayLabel } from "@/utils/timeRange";
import { generateDemoCsv, DEMO_FORMULAS } from "@/utils/demoData";
import { getIpcClient } from "@/ipc/ipcClient";

interface FileInfo {
  name: string;
  rowCount: number;
}
interface DateRange {
  start: string;
  end: string;
}
/**
 * Default look-back for `RangeMode` "auto": the same weekday one week earlier —
 * the usual before/after baseline for network KPIs, since it holds the weekday
 * traffic shape fixed. In auto mode the Before inputs are read-only, so there is
 * exactly one source of truth and no contradictory state to reconcile.
 */
const DEFAULT_OFFSET_DAYS = 7;

/** Before = After shifted back `days` calendar days (wall-clock time kept). */
function derivedBefore(after: DateRange, days: number): DateRange {
  return { start: shiftDaysLocal(after.start, -days), end: shiftDaysLocal(after.end, -days) };
}
interface ChartPanel {
  id: string;
  kpiId: string;
  /**
   * Optional second KPI plotted on a right-hand Y axis (Timeline mode only).
   * Null/absent = single-series panel, which keeps the Before/After gradient
   * colouring. See §36 — a second series takes the colour channel over.
   */
  kpiId2?: string | null;
}
type AppState = "empty" | "parsing" | "ready" | "calculating" | "results" | "error";
/**
 * `trend` is the same chart surface as `chart`, drawn without any Before/After
 * framing — no period bands, no BEFORE/AFTER labels, no Before/After/Δ pills
 * (§42). It deliberately shares `chartPanels`/`chartMode`/`timelineRange` with
 * `chart`: the two views differ only in what they annotate, so a panel set-up
 * made in one is the one you want when you switch to the other.
 */
type ViewMode = "table" | "chart" | "split" | "trend";
/**
 * `entity` is the per-object trend (§44): one KPI, one line per cell / eNodeB /
 * cluster the scope names, instead of the single aggregate line `timeline`
 * draws. It shares the panel set and `timelineRange` with the other modes.
 */
type ChartMode = "timeline" | "dayCompare" | "entity";

let _panelCtr = 0;
const newPanelId = () => `panel-${++_panelCtr}`;

interface Store {
  // App-level UI
  appState: AppState;
  loadStep: number;
  /** KPI aggregation progress (0–100) and the current stage label. */
  queryProgress: number;
  queryStage: string;
  error: { message: string; detail?: string } | null;
  viewMode: ViewMode;
  theme: Theme;
  sidebarCollapsed: boolean;
  dsOpen: boolean;
  /** Raw-data export page overlay open/closed. */
  rawExportOpen: boolean;

  // Inputs
  files: {
    cell: FileInfo[] | null;
    enodeb: FileInfo[] | null;
    cellList: FileInfo | null;
    formula: FileInfo | null;
  };
  cellFiles: { name: string; filePath: string }[];
  enodebFiles: { name: string; filePath: string }[];
  /** Per-file streaming parse progress (0–100), keyed by file name. */
  parseProgress: Record<string, number>;
  cellListRows: CellListRow[];
  formulas: KpiFormula[];
  parsed: boolean;

  // Parsed metadata
  availClusters: string[];
  availENBs: string[];
  availCells: string[];
  /** Unique cell count per cluster (for the Scope → Clusters list). */
  clusterCellCounts: Record<string, number>;
  /** entity_cell → clusters it belongs to (cell-scope cluster filter). */
  cellClusterIndex: Record<string, string[]>;
  counterColumns: string[];
  rowCount: number;
  /** Parsed data extent (epoch ms), for defaulting the raw-export day range. */
  dataMinTs: number | null;
  dataMaxTs: number | null;

  // Config
  beforeRange: DateRange;
  afterRange: DateRange;
  /** Manual vs. auto-derived Before window (see RangeMode). */
  rangeMode: RangeMode;
  /** Calendar days Before sits behind After when `rangeMode === "auto"`. */
  autoOffsetDays: number;
  timelineRange: DateRange;
  /** Selected day-start ts (local midnight) for the Day-Compare chart mode. */
  selDays: number[];
  scopeFilter: ScopeFilter;
  selClusters: string[];
  selENBs: string[];
  selCells: string[];
  selKPIs: string[];
  /** Time granularity: per-hour (default) or rolled up to daily buckets. */
  granularity: Granularity;
  /** Daily roll-up mode (only meaningful when granularity === "daily"). */
  dailyMode: DailyMode;
  /** Reference KPI id whose per-day peak defines the busy hour. */
  busyHourKpiId: string;
  /**
   * How a cluster row summarises its cells (§41). `weighted` is the historical
   * pooled total; median/p10/p90 describe the spread across cells instead.
   * Only takes effect at `scopeFilter === "cluster"`.
   */
  clusterRollup: ClusterRollup;

  // Results
  tableRows: TableRow[];
  overlaySeries: OverlaySeriesMap;
  displayOverlay: OverlaySeriesMap;
  timelineDataMap: TimelineDataMap;
  /** Per-object series for chartMode 'entity' (§44), keyed by KPI id. */
  entityTrendMap: EntityTrendDataMap;
  dayCompareDataMap: DayCompareDataMap;
  clusterMap: Record<string, string>;
  beforeHours: number;
  afterHours: number;

  // Charts
  chartPanels: ChartPanel[];
  chartMode: ChartMode;
  activeCluster: string;

  // Status
  generating: boolean;
  logs: LogEntry[];

  // Actions
  toggleTheme: () => void;
  setViewMode: (v: ViewMode) => void;
  setSidebar: (collapsed: boolean) => void;
  setDsOpen: (open: boolean) => void;
  setRawExportOpen: (open: boolean) => void;
  /** Append a counter CSV (by OS path) chosen via the Electron file dialog. */
  addCounterFilePath: (type: "cell" | "enodeb", name: string, filePath: string) => void;
  /** Remove one counter file by index, or all when index is omitted. */
  removeCounterFile: (type: "cell" | "enodeb", index?: number) => void;
  /** Read + parse a Cell List / Formula KPI config CSV from an OS path. */
  loadConfigFile: (type: "cellList" | "formula", name: string, filePath: string) => Promise<void>;
  /** Clear a loaded Cell List / Formula KPI config file. */
  removeConfigFile: (type: "cellList" | "formula") => void;
  /** Clear every file input + parsed results, back to a blank slate. */
  resetInputs: () => void;
  loadDemo: () => Promise<void>;
  setBeforeRange: (field: "start" | "end", v: string) => void;
  setAfterRange: (field: "start" | "end", v: string) => void;
  setRangeMode: (mode: RangeMode) => void;
  setAutoOffsetDays: (days: number) => void;
  setTimelineRange: (field: "start" | "end", v: string) => void;
  /** Replace the set of days compared in the Day-Compare chart mode. */
  setSelDays: (days: number[]) => void;
  setScopeFilter: (v: ScopeFilter) => void;
  setSelClusters: (v: string[]) => void;
  setSelENBs: (v: string[]) => void;
  setSelCells: (v: string[]) => void;
  setSelKPIs: (v: string[]) => void;
  /** Switch hourly/daily; re-applies to table + chart when already showing results. */
  setGranularity: (v: Granularity) => void;
  /** Switch daily normal/busy-hour; re-applies when already showing results. */
  setDailyMode: (v: DailyMode) => void;
  /** Pick the busy-hour reference KPI; re-applies when already showing results. */
  setBusyHourKpi: (kpiId: string) => void;
  /** Change the aggregation operator of one auto-generated KPI (no-formula mode). */
  setKpiAgg: (kpiId: string, agg: AggOp) => void;
  /** Switch the cluster roll-up; re-applies when already showing results. */
  setClusterRollup: (v: ClusterRollup) => void;
  /** Pin one KPI to the weighted total (or release it) under a distribution roll-up. */
  setKpiWeighted: (kpiId: string, weighted: boolean) => void;
  /** Phase 1: stream + enrich the counter files into the worker (no aggregation). */
  parseFiles: () => Promise<void>;
  /** Phase 2: aggregate KPIs over the configured ranges (re-runnable without re-parse). */
  calculate: () => Promise<void>;
  setActiveCluster: (c: string) => Promise<void>;
  setChartMode: (m: ChartMode) => Promise<void>;
  addPanel: () => Promise<void>;
  removePanel: (id: string) => void;
  updatePanel: (id: string, kpiId: string) => Promise<void>;
  /** Set/clear a panel's secondary (right-axis) KPI; null clears it. */
  updatePanelKpi2: (id: string, kpiId2: string | null) => Promise<void>;
  log: (level: LogEntry["level"], message: string) => void;
}

function scopeSelOf(s: Store): string[] {
  return s.scopeFilter === "cluster" ? s.selClusters : s.scopeFilter === "enodeb" ? s.selENBs : s.selCells;
}

/** Resolve the busy-hour reference formula: the chosen id, else the first
 *  selected KPI, else the first available. May be any formula (need not be
 *  selected for the comparison). */
function busyRefOf(s: Store): KpiFormula | null {
  const byId = s.formulas.find((f) => f.kpi_id === s.busyHourKpiId);
  if (byId) return byId;
  const sel = s.formulas.filter((f) => s.selKPIs.includes(f.kpi_id));
  return sel[0] ?? s.formulas[0] ?? null;
}

/** counter → chosen operator, harvested from current auto KPIs (survives re-parse). */
function prevAggOf(formulas: KpiFormula[]): Record<string, AggOp> {
  const m: Record<string, AggOp> = {};
  for (const f of formulas) if (f.auto && f.counter && f.agg) m[f.counter] = f.agg;
  return m;
}

/**
 * Re-apply the user's weighted/distribution overrides after auto KPIs are
 * rebuilt (§41). Same intent as `prevAggOf`: a re-parse must not silently throw
 * away a classification the user corrected by hand — the name heuristic would
 * quietly reinstate its own answer and the numbers would move without a cause
 * the user can see. Keyed on the source counter, which survives the rebuild.
 */
function keepWeightedOverrides(next: KpiFormula[], prev: KpiFormula[]): KpiFormula[] {
  const byCounter = new Map<string, boolean>();
  for (const f of prev) if (f.auto && f.counter) byCounter.set(f.counter, !!f.weighted);
  return next.map((f) =>
    f.counter && byCounter.has(f.counter) ? { ...f, weighted: byCounter.get(f.counter) } : f
  );
}

export const useAppStore = create<Store>((set, get) => ({
  appState: "empty",
  loadStep: 0,
  queryProgress: 0,
  queryStage: "",
  error: null,
  viewMode: "table",
  theme: "dark",
  sidebarCollapsed: false,
  dsOpen: false,
  rawExportOpen: false,

  files: { cell: null, enodeb: null, cellList: null, formula: null },
  cellFiles: [],
  enodebFiles: [],
  parseProgress: {},
  cellListRows: [],
  formulas: [],
  parsed: false,

  availClusters: [],
  availENBs: [],
  availCells: [],
  clusterCellCounts: {},
  cellClusterIndex: {},
  counterColumns: [],
  rowCount: 0,
  dataMinTs: null,
  dataMaxTs: null,

  beforeRange: { start: "2025-01-15T00:00", end: "2025-01-15T23:00" },
  afterRange: { start: "2025-01-16T00:00", end: "2025-01-16T23:00" },
  rangeMode: "manual",
  autoOffsetDays: DEFAULT_OFFSET_DAYS,
  timelineRange: { start: "2025-01-15T00:00", end: "2025-01-16T23:00" },
  selDays: [],
  scopeFilter: "cluster",
  selClusters: [],
  selENBs: [],
  selCells: [],
  selKPIs: [],
  granularity: "hourly",
  dailyMode: "normal",
  busyHourKpiId: "",
  clusterRollup: "weighted",

  tableRows: [],
  overlaySeries: {},
  displayOverlay: {},
  timelineDataMap: {},
  entityTrendMap: {},
  dayCompareDataMap: {},
  clusterMap: {},
  beforeHours: 0,
  afterHours: 0,

  chartPanels: [],
  chartMode: "timeline",
  activeCluster: "all",

  generating: false,
  logs: [],

  log: (level, message) => set((s) => ({ logs: [...s.logs, { level, message, ts: Date.now() }] })),

  toggleTheme: () =>
    set((s) => {
      const next: Theme = s.theme === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      return { theme: next };
    }),

  setViewMode: (v) => set({ viewMode: v }),
  setSidebar: (collapsed) => set({ sidebarCollapsed: collapsed }),
  setDsOpen: (open) => set({ dsOpen: open }),
  setRawExportOpen: (open) => set({ rawExportOpen: open }),

  // Counter files are referenced by OS path (chosen via the native dialog); the
  // heavy CSV read happens in the DuckDB main process, not here.
  addCounterFilePath: (type, name, filePath) => {
    const filesKey = type === "cell" ? "cellFiles" : "enodebFiles";
    set((s) => ({
      [filesKey]: [...s[filesKey], { name, filePath }],
      files: { ...s.files, [type]: [...(s.files[type] ?? []), { name, rowCount: 0 }] },
      parseProgress: { ...s.parseProgress, [name]: 0 },
      // New counter file → must re-parse before calculating.
      parsed: false,
      appState: "empty",
      error: null,
    }) as Partial<Store>);
  },

  removeCounterFile: (type, index) => {
    set((s) => {
      const filesKey = type === "cell" ? "cellFiles" : "enodebFiles";
      const kept = index == null ? [] : s[filesKey].filter((_, i) => i !== index);
      const metas = index == null ? null : (s.files[type] ?? []).filter((_, i) => i !== index);
      return {
        [filesKey]: kept,
        files: { ...s.files, [type]: metas && metas.length ? metas : null },
        parsed: false,
        appState: "empty",
        error: null,
      } as Partial<Store>;
    });
  },

  loadConfigFile: async (type, name, filePath) => {
    try {
      const text = await getIpcClient().readTextFile(filePath);
      if (type === "formula") {
        const { rows, errors } = parseKpiFormulas(text);
        errors.forEach((e) => get().log("warning", `${name}: ${e}`));
        // Early heads-up in the log; Generate re-checks and blocks on these.
        for (const issue of validateKpiFormulas(rows)) {
          get().log("warning", `${name}: KPI "${issue.name}" — ${issue.issues.join("; ")}`);
        }
        const used = rows.length ? rows : get().formulas;
        set({ formulas: used, selKPIs: used.map((k) => k.kpi_id) });
        set((s) => ({ files: { ...s.files, formula: { name, rowCount: used.length } } }));
      } else {
        const { rows, errors } = parseCellList(text);
        errors.forEach((e) => get().log("warning", `${name}: ${e}`));
        set({ cellListRows: rows, parsed: false, appState: "empty", error: null });
        set((s) => ({ files: { ...s.files, cellList: { name, rowCount: rows.length } } }));
      }
    } catch (err) {
      set({ error: { message: `Failed to read ${name}`, detail: (err as Error).message }, appState: "error" });
    }
  },

  removeConfigFile: (type) => {
    set((s) => ({ files: { ...s.files, [type]: null } }));
    if (type === "cellList") {
      set({ cellListRows: [], parsed: false, appState: "empty", error: null });
    } else {
      // Dropping the Formula file falls back to auto KPIs. If data is already
      // parsed we can rebuild them in place (cluster grouping is unaffected by
      // the formula, so no re-parse is needed); otherwise clear and wait.
      const s = get();
      if (s.parsed && s.counterColumns.length) {
        const auto = keepWeightedOverrides(autoKpiFormulas(s.counterColumns, prevAggOf(s.formulas)), s.formulas);
        set({ formulas: auto, selKPIs: auto.slice(0, 15).map((k) => k.kpi_id) });
      } else {
        set({ formulas: [], selKPIs: [] });
      }
    }
  },

  resetInputs: () =>
    set({
      cellFiles: [],
      enodebFiles: [],
      files: { cell: null, enodeb: null, cellList: null, formula: null },
      parseProgress: {},
      cellListRows: [],
      formulas: [],
      parsed: false,
      availClusters: [],
      availENBs: [],
      availCells: [],
      clusterCellCounts: {},
      cellClusterIndex: {},
      counterColumns: [],
      rowCount: 0,
      dataMinTs: null,
      dataMaxTs: null,
      selClusters: [],
      selENBs: [],
      selCells: [],
      selKPIs: [],
      tableRows: [],
      overlaySeries: {},
      displayOverlay: {},
      timelineDataMap: {},
      entityTrendMap: {},
      dayCompareDataMap: {},
      clusterMap: {},
      chartPanels: [],
      activeCluster: "all",
      error: null,
      appState: "empty",
    }),

  loadDemo: async () => {
    const { text, rowCount } = generateDemoCsv();
    // DuckDB reads from disk, so materialise the demo CSV to a temp file first.
    const filePath = await getIpcClient().writeTempFile("cell_kpi_demo.csv", text);
    set({
      cellFiles: [{ name: "cell_kpi_demo.csv", filePath }],
      enodebFiles: [],
      parseProgress: {},
      cellListRows: [],
      formulas: DEMO_FORMULAS,
      selKPIs: DEMO_FORMULAS.map((f) => f.kpi_id),
      files: {
        cell: [{ name: "cell_kpi_demo.csv", rowCount }],
        enodeb: null,
        cellList: { name: "cell_list_demo.csv", rowCount: 18 },
        formula: { name: "formula_kpi_demo.csv", rowCount: DEMO_FORMULAS.length },
      },
      beforeRange: { start: "2025-01-15T00:00", end: "2025-01-15T23:00" },
      afterRange: { start: "2025-01-16T00:00", end: "2025-01-16T23:00" },
      timelineRange: { start: "2025-01-15T00:00", end: "2025-01-16T23:00" },
      scopeFilter: "cluster",
      selClusters: [],
      selENBs: [],
      selCells: [],
      activeCluster: "all",
      parsed: false,
      appState: "empty",
      error: null,
    });
    // Demo flow runs both phases back-to-back: parse → auto-range → calculate.
    await get().parseFiles();
    if (get().parsed) await get().calculate();
  },

  // Manual mode: Before is edited directly. Auto mode: the Before inputs are
  // disabled, so this only ever runs from the manual path.
  setBeforeRange: (field, v) => set((s) => ({ beforeRange: { ...s.beforeRange, [field]: v } })),
  setAfterRange: (field, v) =>
    set((s) => {
      const afterRange = { ...s.afterRange, [field]: v };
      return s.rangeMode === "auto"
        ? { afterRange, beforeRange: derivedBefore(afterRange, s.autoOffsetDays) }
        : { afterRange };
    }),
  // Switching to auto re-derives immediately, so the panel never shows a stale
  // hand-typed Before under an "Auto" label.
  setRangeMode: (mode) =>
    set((s) => (mode === "auto" ? { rangeMode: mode, beforeRange: derivedBefore(s.afterRange, s.autoOffsetDays) } : { rangeMode: mode })),
  setAutoOffsetDays: (days) =>
    set((s) => {
      const autoOffsetDays = Math.min(Math.max(Math.round(days) || 1, 1), 365);
      return s.rangeMode === "auto"
        ? { autoOffsetDays, beforeRange: derivedBefore(s.afterRange, autoOffsetDays) }
        : { autoOffsetDays };
    }),
  setTimelineRange: (field, v) => {
    set((s) => ({ timelineRange: { ...s.timelineRange, [field]: v } }));
    const m = get().chartMode;
    if (m === "timeline" || m === "entity") void refreshChart(get, set);
  },
  setSelDays: (days) => {
    set({ selDays: [...days].sort((a, b) => a - b) });
    if (get().chartMode === "dayCompare") void refreshDayCompare(get, set);
  },

  setScopeFilter: (v) => set({ scopeFilter: v, selClusters: [], selENBs: [], selCells: [] }),
  setSelClusters: (v) => set({ selClusters: v }),
  setSelENBs: (v) => set({ selENBs: v }),
  setSelCells: (v) => set({ selCells: v }),
  setSelKPIs: (v) => set({ selKPIs: v }),

  // Daily/busy-hour toggles re-apply to BOTH the table and the chart, so when
  // results are already on screen we re-run Calculate (which also refreshes the
  // timeline) to keep them consistent. Otherwise just store the choice.
  setGranularity: (v) => {
    set({ granularity: v });
    if (get().appState === "results") void get().calculate();
  },
  setDailyMode: (v) => {
    set({ dailyMode: v });
    if (get().appState === "results" && get().granularity === "daily") void get().calculate();
  },
  setBusyHourKpi: (kpiId) => {
    set({ busyHourKpiId: kpiId });
    const s = get();
    if (s.appState === "results" && s.granularity === "daily" && s.dailyMode === "busyHour") void s.calculate();
  },

  setKpiAgg: (kpiId, agg) =>
    set((s) => ({
      formulas: s.formulas.map((f) =>
        f.kpi_id === kpiId && f.auto && f.counter
          ? { ...f, agg, sql_formula: aggSql(f.counter, agg) }
          : f
      ),
    })),

  // Same contract as the granularity toggles above: the roll-up drives the table
  // AND the chart, so re-run Calculate rather than let the two disagree (§39).
  setClusterRollup: (v) => {
    set({ clusterRollup: v });
    if (get().appState === "results" && get().scopeFilter === "cluster") void get().calculate();
  },
  setKpiWeighted: (kpiId, weighted) => {
    set((s) => ({ formulas: s.formulas.map((f) => (f.kpi_id === kpiId ? { ...f, weighted } : f)) }));
    const s = get();
    if (s.appState === "results" && s.scopeFilter === "cluster" && s.clusterRollup !== "weighted") {
      void s.calculate();
    }
  },

  // ── Phase 1: PARSE ──────────────────────────────────────────────────────
  parseFiles: async () => {
    const s = get();
    if (!s.cellFiles.length && !s.enodebFiles.length) {
      s.log("error", "Upload at least one counter file (Cell or eNodeB).");
      return;
    }

    // Pre-flight: verify the KPI Formula file's format BEFORE any raw counter
    // CSV is read into DuckDB, so a malformed formula fails fast with a pointed
    // message instead of an opaque engine error after a long parse. Auto KPIs
    // (no Formula file) are machine-generated and skip this.
    if (s.files.formula) {
      const issues = validateKpiFormulas(s.formulas);
      if (issues.length) {
        issues.forEach((i) => s.log("error", `KPI Formula "${i.name}": ${i.issues.join("; ")}`));
        set({
          error: {
            message: `KPI Formula file has ${issues.length} invalid formula(s) — fix the file and re-upload.`,
            detail: issues.map((i) => `• ${i.name}: ${i.issues.join("; ")}`).join("\n"),
          },
          appState: "error",
        });
        return;
      }
    }

    set({ appState: "parsing", error: null, generating: true, parseProgress: {} });

    try {
      const ipc = getIpcClient();
      const res = await ipc.parse(
        {
          cellFilePaths: s.cellFiles.map((f) => f.filePath),
          enodebFilePaths: s.enodebFiles.map((f) => f.filePath),
          cellList: s.cellListRows,
        },
        (progress, fileName) => {
          set((state) => ({ parseProgress: { ...state.parseProgress, [fileName]: progress } }));
        }
      );
      res.logs.forEach((l) => set((st) => ({ logs: [...st.logs, l] })));

      // Reconcile displayed row counts with the real per-file totals.
      const metaByName = new Map([...res.cellMeta, ...res.enodebMeta].map((m) => [m.fileName, m.rowCount]));
      const reconcile = (list: FileInfo[] | null) =>
        list?.map((fi) => ({ ...fi, rowCount: metaByName.get(fi.name) ?? fi.rowCount })) ?? null;

      const patch: Partial<Store> = {
        availClusters: res.clusters,
        availENBs: res.enodebs,
        availCells: res.cells,
        clusterCellCounts: res.clusterCellCounts,
        cellClusterIndex: res.cellClusterIndex,
        counterColumns: res.counterColumns,
        rowCount: res.rowCount,
        dataMinTs: res.minTs,
        dataMaxTs: res.maxTs,
        files: { ...get().files, cell: reconcile(get().files.cell), enodeb: reconcile(get().files.enodeb) },
        parsed: true,
        // Data lives in the worker now; wait for the user to confirm/adjust ranges.
        appState: "ready",
      };

      // Auto-populate date ranges from the data extent so the user does not
      // have to type them: Timeline = [min, max]; Before = first half,
      // After = second half (split at the midpoint, non-overlapping).
      if (res.minTs != null && res.maxTs != null && res.maxTs > res.minTs) {
        const HOUR = 3_600_000;
        const minH = res.minTs - (res.minTs % HOUR);
        const maxH = res.maxTs - (res.maxTs % HOUR);
        let midH = Math.floor((minH + maxH) / 2 / HOUR) * HOUR;
        // Keep both periods non-empty and non-overlapping.
        if (midH <= minH) midH = minH + HOUR;
        if (midH >= maxH) midH = maxH - HOUR;
        patch.afterRange = { start: tsToDtLocal(midH + HOUR), end: tsToDtLocal(maxH) };
        // Auto mode keeps its own rule (After − N days) rather than the split,
        // so the ranges the user sees always match the toggle they picked. The
        // derived window can land before the data starts (short dataset, long
        // offset); the sidebar flags that instead of silently re-splitting.
        patch.beforeRange =
          get().rangeMode === "auto"
            ? derivedBefore(patch.afterRange, get().autoOffsetDays)
            : { start: tsToDtLocal(minH), end: tsToDtLocal(midH) };
        patch.timelineRange = { start: tsToDtLocal(minH), end: tsToDtLocal(maxH) };
      }

      // No Formula file → synthesize one KPI per counter column so the user can
      // Calculate from raw data alone (AVG by default; the operator is editable
      // per KPI in the sidebar). Cluster grouping is independent: it follows the
      // Cell List when present, else a single "All Cells" cluster. The first 15
      // KPIs are pre-selected to keep the table/charts light; all remain in the
      // panel. Operators the user already picked survive the re-parse.
      if (!s.files.formula) {
        const auto = keepWeightedOverrides(autoKpiFormulas(res.counterColumns, prevAggOf(s.formulas)), s.formulas);
        patch.formulas = auto;
        patch.selKPIs = auto.slice(0, 15).map((k) => k.kpi_id);
        s.log("info", `No Formula file — generated ${auto.length} KPI(s) from counter columns.`);
      }
      set(patch);
    } catch (err) {
      set({ error: { message: "Parsing failed", detail: (err as Error).message }, appState: "error" });
    } finally {
      set({ generating: false });
    }
  },

  // ── Phase 2: CALCULATE (re-runnable, no re-parse) ───────────────────────
  calculate: async () => {
    const s = get();
    if (!s.parsed) {
      s.log("error", "Parse files first (click Generate).");
      return;
    }
    if (!s.selKPIs.length) {
      s.log("error", "Select at least one KPI.");
      return;
    }

    const before = dtWindow(s.beforeRange.start, s.beforeRange.end);
    const after = dtWindow(s.afterRange.start, s.afterRange.end);
    if (!before || !after) {
      s.log("error", "Invalid time range.");
      set({ error: { message: "Invalid time range." }, appState: "error" });
      return;
    }
    if (s.beforeRange.end >= s.afterRange.start) {
      s.log("error", "Before and After ranges must not overlap.");
      set({ error: { message: "Before and After ranges must not overlap." }, appState: "error" });
      return;
    }

    set({ appState: "calculating", error: null, generating: true, queryProgress: 0, queryStage: "Initializing..." });

    try {
      const ipc = getIpcClient();
      const kpis = s.formulas.filter((f) => s.selKPIs.includes(f.kpi_id));

      // Warn about selected KPIs whose formula references counters missing from
      // the parsed CSV — they will aggregate to empty. The sidebar offers a way
      // to take them out before this point; this is the record-keeping fallback.
      const missingMap = kpiMissingMap(kpis, s.counterColumns);
      for (const k of kpis) {
        const miss = missingMap[k.kpi_id];
        if (miss?.length) {
          s.log("warning", `KPI "${k.display_name}" has no counter data: ${miss.join(", ")} — result will be empty.`);
        }
      }

      // Busy-hour reference KPI (only when daily/busy-hour). Pin the resolved id
      // back to the store so the sidebar dropdown shows the actual reference.
      const busyHourKpi =
        s.granularity === "daily" && s.dailyMode === "busyHour" ? busyRefOf(s) : null;
      if (busyHourKpi && busyHourKpi.kpi_id !== s.busyHourKpiId) {
        set({ busyHourKpiId: busyHourKpi.kpi_id });
      }

      const result = await ipc.query(
        {
          scopeFilter: s.scopeFilter,
          scopeSel: scopeSelOf(s),
          kpis,
          before: { startTs: before.startTs, endTs: before.endTs },
          after: { startTs: after.startTs, endTs: after.endTs },
          granularity: s.granularity,
          dailyMode: s.dailyMode,
          busyHourKpi,
          clusterRollup: s.clusterRollup,
        },
        (progress, stage) => set({ queryProgress: progress, queryStage: stage })
      );
      result.logs.forEach((l) => set((st) => ({ logs: [...st.logs, l] })));

      const firstKpi = kpis.find((k) => result.overlaySeries[k.kpi_id]) ?? kpis[0];
      // Default the Day-Compare selection to the Before- and After-period days
      // so it lines up with the comparison the user just configured.
      const defaultDays = Array.from(
        new Set(
          [dtLocalToTs(s.beforeRange.start), dtLocalToTs(s.afterRange.start)]
            .filter((t): t is number => t != null)
            .map(dayStartOf)
        )
      ).sort((a, b) => a - b);
      set({
        tableRows: result.tableRows,
        overlaySeries: result.overlaySeries,
        displayOverlay: result.overlaySeries,
        clusterMap: result.clusterMap,
        beforeHours: result.beforeHours,
        afterHours: result.afterHours,
        timelineDataMap: {},
        entityTrendMap: {},
        dayCompareDataMap: {},
        selDays: defaultDays,
        chartPanels: [{ id: newPanelId(), kpiId: firstKpi?.kpi_id ?? kpis[0]?.kpi_id ?? "" }],
        chartMode: "timeline",
        activeCluster: "all",
        appState: "results",
      });

      // Timeline is now the default chart mode, so compute its series up front
      // (overlaySeries above still feeds the Before/After/Δ summary pills).
      await refreshTimeline(get, set);

      if (result.beforeHours !== result.afterHours) {
        s.log(
          "warning",
          `Warning: Before (${result.beforeHours}) and After (${result.afterHours}) hour counts are unbalanced.`
        );
      }
    } catch (err) {
      set({ error: { message: "Computation failed", detail: (err as Error).message }, appState: "error" });
    } finally {
      set({ generating: false });
    }
  },

  setActiveCluster: async (c) => {
    set({ activeCluster: c });
    await refreshOverlay(get, set);
    await refreshChart(get, set);
  },

  setChartMode: async (m) => {
    set({ chartMode: m });
    await refreshChart(get, set);
  },

  addPanel: async () => {
    const s = get();
    const used = s.chartPanels.map((p) => p.kpiId);
    const next = s.formulas.find((f) => s.selKPIs.includes(f.kpi_id) && !used.includes(f.kpi_id)) ??
      s.formulas.find((f) => s.selKPIs.includes(f.kpi_id)) ?? s.formulas[0];
    set({ chartPanels: [...s.chartPanels, { id: newPanelId(), kpiId: next?.kpi_id ?? "" }] });
    await refreshChart(get, set);
  },

  removePanel: (id) => set((s) => ({ chartPanels: s.chartPanels.filter((p) => p.id !== id) })),

  updatePanel: async (id, kpiId) => {
    set((s) => ({ chartPanels: s.chartPanels.map((p) => (p.id === id ? { ...p, kpiId } : p)) }));
    await refreshChart(get, set);
  },

  updatePanelKpi2: async (id, kpiId2) => {
    set((s) => ({ chartPanels: s.chartPanels.map((p) => (p.id === id ? { ...p, kpiId2 } : p)) }));
    // Day Compare ignores the second KPI, so only the timeline needs refetching.
    if (get().chartMode === "timeline") await refreshTimeline(get, set);
  },
}));

/* ------------------------------------------------------------------ */
/* Chart recompute helpers (kept outside the store object)             */
/* ------------------------------------------------------------------ */

type GetFn = () => Store;
type SetFn = (partial: Partial<Store>) => void;

async function refreshOverlay(get: GetFn, set: SetFn) {
  const s = get();
  if (s.activeCluster === "all") {
    set({ displayOverlay: s.overlaySeries });
    return;
  }
  const kpis = s.formulas.filter((f) => s.selKPIs.includes(f.kpi_id));
  const before = dtWindow(s.beforeRange.start, s.beforeRange.end);
  const after = dtWindow(s.afterRange.start, s.afterRange.end);
  if (!before || !after) return;
  try {
    const res = await getIpcClient().chartOverlay({
      kpis,
      scopeFilter: s.scopeFilter,
      scopeSel: scopeSelOf(s),
      cluster: s.activeCluster,
      before: { startTs: before.startTs, endTs: before.endTs },
      after: { startTs: after.startTs, endTs: after.endTs },
      // Keep the re-aggregation on the same hours the table used.
      granularity: s.granularity,
      dailyMode: s.dailyMode,
      busyHourKpi: busyRefOf(s),
      clusterRollup: s.clusterRollup,
    });
    set({ displayOverlay: res.overlaySeries });
  } catch {
    /* ignore */
  }
}

async function refreshTimeline(get: GetFn, set: SetFn) {
  const s = get();
  const range = dtWindow(s.timelineRange.start, s.timelineRange.end);
  if (!range) return;
  // Both slots: a dual-axis panel needs its right-axis KPI fetched too.
  const panelKpiIds = Array.from(
    new Set(s.chartPanels.flatMap((p) => (p.kpiId2 ? [p.kpiId, p.kpiId2] : [p.kpiId])))
  );
  const kpis = s.formulas.filter((f) => panelKpiIds.includes(f.kpi_id));
  if (!kpis.length) {
    set({ timelineDataMap: {} });
    return;
  }
  const busyHourKpi =
    s.granularity === "daily" && s.dailyMode === "busyHour" ? busyRefOf(s) : null;
  try {
    const res = await getIpcClient().chartTimeline({
      kpis,
      scopeFilter: s.scopeFilter,
      scopeSel: scopeSelOf(s),
      cluster: s.activeCluster,
      range: { startTs: range.startTs, endTs: range.endTs },
      granularity: s.granularity,
      dailyMode: s.dailyMode,
      busyHourKpi,
      clusterRollup: s.clusterRollup,
    });
    set({ timelineDataMap: res.timelineData });
  } catch {
    /* ignore */
  }
}

/**
 * Per-object trend (§44): one KPI split into one line per cell / eNodeB /
 * cluster. Sends the same window and filters as `refreshTimeline` — only the
 * grouping differs, and the main process derives that from the scope. Panels
 * carry one KPI here (no right-axis slot), so only `kpiId` is collected.
 */
async function refreshEntityTrend(get: GetFn, set: SetFn) {
  const s = get();
  const range = dtWindow(s.timelineRange.start, s.timelineRange.end);
  if (!range) return;
  const panelKpiIds = Array.from(new Set(s.chartPanels.map((p) => p.kpiId)));
  const kpis = s.formulas.filter((f) => panelKpiIds.includes(f.kpi_id));
  if (!kpis.length) {
    set({ entityTrendMap: {} });
    return;
  }
  const busyHourKpi =
    s.granularity === "daily" && s.dailyMode === "busyHour" ? busyRefOf(s) : null;
  try {
    const res = await getIpcClient().chartEntityTrend({
      kpis,
      scopeFilter: s.scopeFilter,
      scopeSel: scopeSelOf(s),
      cluster: s.activeCluster,
      range: { startTs: range.startTs, endTs: range.endTs },
      granularity: s.granularity,
      dailyMode: s.dailyMode,
      busyHourKpi,
      clusterRollup: s.clusterRollup,
    });
    set({ entityTrendMap: res.entityTrendData });
  } catch {
    /* ignore */
  }
}

/**
 * Re-fetch whatever the active chart mode draws. Single dispatch point so a new
 * mode cannot be forgotten at one of the several places that invalidate charts
 * (range change, cluster chip, panel add/edit).
 */
async function refreshChart(get: GetFn, set: SetFn) {
  const mode = get().chartMode;
  if (mode === "dayCompare") await refreshDayCompare(get, set);
  else if (mode === "entity") await refreshEntityTrend(get, set);
  else await refreshTimeline(get, set);
}

async function refreshDayCompare(get: GetFn, set: SetFn) {
  const s = get();
  const panelKpiIds = Array.from(new Set(s.chartPanels.map((p) => p.kpiId)));
  const kpis = s.formulas.filter((f) => panelKpiIds.includes(f.kpi_id));
  if (!kpis.length || !s.selDays.length) {
    set({ dayCompareDataMap: {} });
    return;
  }
  const days = [...s.selDays]
    .sort((a, b) => a - b)
    .map((ds) => ({ startTs: ds, endTs: dayEndOf(ds), label: dayLabel(ds) }));
  try {
    const res = await getIpcClient().chartDayCompare({
      kpis,
      scopeFilter: s.scopeFilter,
      scopeSel: scopeSelOf(s),
      cluster: s.activeCluster,
      days,
      clusterRollup: s.clusterRollup,
    });
    set({ dayCompareDataMap: res.dayCompareData });
  } catch {
    /* ignore */
  }
}
