import type {
  CellListRow,
  KpiFormula,
  LogEntry,
  OverlaySeriesMap,
  ScopeFilter,
  TableRow,
  TimelineDataMap,
  EntityTrendDataMap,
  DayCompareDataMap,
  ParsedFileMeta,
  TimeWindow,
  Granularity,
  DailyMode,
  ClusterRollup,
  FileDialogKind,
  SaveDialogKind,
  ExportLevel,
  AggOp,
} from '@/types'

type ProgressFn = (progress: number, label: string) => void

export interface ParseParams {
  cellFilePaths: string[]
  enodebFilePaths: string[]
  cellList: CellListRow[]
}

export interface ParseResult {
  cellMeta: ParsedFileMeta[]
  enodebMeta: ParsedFileMeta[]
  counterColumns: string[]
  clusters: string[]
  enodebs: string[]
  cells: string[]
  /** Unique cell count per cluster (cells present in the data). */
  clusterCellCounts: Record<string, number>
  /** entity_cell → clusters it belongs to (for the cell-scope cluster filter). */
  cellClusterIndex: Record<string, string[]>
  rowCount: number
  minTs: number | null
  maxTs: number | null
  logs: LogEntry[]
}

export interface QueryParams {
  scopeFilter: ScopeFilter
  scopeSel: string[]
  kpis: KpiFormula[]
  before: TimeWindow
  after: TimeWindow
  granularity?: Granularity
  dailyMode?: DailyMode
  busyHourKpi?: KpiFormula | null
  /** Cluster roll-up (§41); only takes effect at scopeFilter='cluster'. */
  clusterRollup?: ClusterRollup
}

export interface QueryResult {
  tableRows: TableRow[]
  overlaySeries: OverlaySeriesMap
  clusterMap: Record<string, string>
  beforeHours: number
  afterHours: number
  logs: LogEntry[]
}

export interface ExportRawParams {
  startTs: number
  endTs: number
  source: 'cell' | 'enodeb'
  filePath: string
  /** Restrict to each day's network busy hour (one row/day at the peak hour). */
  busyHour?: boolean
  busyHourKpi?: KpiFormula | null
  /** KPI formulas (Formula file loaded) → one column per KPI ahead of counters. */
  kpis?: KpiFormula[]
  /** Roll-up level (§43): one row per entity per hour, or per cluster per hour. */
  level?: ExportLevel
  /**
   * Counter → aggregation operator for the cluster roll-up, mirroring the
   * operator each auto-KPI uses in the sidebar (§26). Only read at
   * `level === 'cluster'`; anything missing falls back to SUM.
   */
  counterAgg?: Record<string, AggOp>
  /**
   * (§45) Export only the cells (or eNodeBs) that belong to these clusters. Omit
   * for every row; an empty array exports nothing.
   */
  clusters?: string[]
}

export interface ExportRawResult {
  rowCount: number
  columns: number
  filePath: string
  logs: LogEntry[]
}

/**
 * Promise-based wrapper around the Electron main-process DuckDB engine. The
 * surface mirrors the old `workerClient` so the store needs only minimal changes.
 */
class IpcClient {
  async parse(params: ParseParams, onProgress?: ProgressFn): Promise<ParseResult> {
    const requestId = crypto.randomUUID()
    if (onProgress) {
      window.electronAPI.removeAllListeners('kpi:parseProgress')
      window.electronAPI.onParseProgress((_ev, data) => onProgress(data.progress, data.fileName))
    }
    const res = await window.electronAPI.parse({ requestId, ...params })
    window.electronAPI.removeAllListeners('kpi:parseProgress')
    return res as ParseResult
  }

  async query(params: QueryParams, onProgress?: ProgressFn): Promise<QueryResult> {
    const requestId = crypto.randomUUID()
    if (onProgress) {
      window.electronAPI.removeAllListeners('kpi:queryProgress')
      window.electronAPI.onQueryProgress((_ev, data) => onProgress(data.progress, data.stage))
    }
    window.electronAPI.removeAllListeners('kpi:perfTiming')
    window.electronAPI.onPerfTiming((_ev, data) => {
      // eslint-disable-next-line no-console
      console.log('[KPI Generate] PERF_TIMING:', data.timings)
      // eslint-disable-next-line no-console
      console.table(data.timings)
    })
    const res = await window.electronAPI.query({ requestId, ...params })
    window.electronAPI.removeAllListeners('kpi:queryProgress')
    window.electronAPI.removeAllListeners('kpi:perfTiming')
    return res as QueryResult
  }

  async chartOverlay(params: {
    kpis: KpiFormula[]
    scopeFilter: ScopeFilter
    scopeSel: string[]
    cluster: string
    before: TimeWindow
    after: TimeWindow
    // Busy-hour mode must narrow this re-aggregation the same way the table is.
    granularity?: Granularity
    dailyMode?: DailyMode
    busyHourKpi?: KpiFormula | null
    // …and so must the cluster roll-up, for the same reason (§39/§41).
    clusterRollup?: ClusterRollup
  }): Promise<{ overlaySeries: OverlaySeriesMap }> {
    const res = await window.electronAPI.chartOverlay({ requestId: crypto.randomUUID(), ...params })
    return res as { overlaySeries: OverlaySeriesMap }
  }

  async chartTimeline(params: {
    kpis: KpiFormula[]
    scopeFilter: ScopeFilter
    scopeSel: string[]
    cluster: string
    range: TimeWindow
    granularity?: Granularity
    dailyMode?: DailyMode
    busyHourKpi?: KpiFormula | null
    clusterRollup?: ClusterRollup
  }): Promise<{ timelineData: TimelineDataMap }> {
    const res = await window.electronAPI.chartTimeline({ requestId: crypto.randomUUID(), ...params })
    return res as { timelineData: TimelineDataMap }
  }

  /**
   * Per-object trend (§44): the same range and filters as `chartTimeline`, but
   * returned as one series per cell / eNodeB / cluster instead of a single
   * aggregate line. The main process decides which of those an object is, from
   * the scope — and caps how many it returns.
   */
  async chartEntityTrend(params: {
    kpis: KpiFormula[]
    scopeFilter: ScopeFilter
    scopeSel: string[]
    cluster: string
    range: TimeWindow
    granularity?: Granularity
    dailyMode?: DailyMode
    busyHourKpi?: KpiFormula | null
    clusterRollup?: ClusterRollup
  }): Promise<{ entityTrendData: EntityTrendDataMap }> {
    const res = await window.electronAPI.chartEntityTrend({ requestId: crypto.randomUUID(), ...params })
    return res as { entityTrendData: EntityTrendDataMap }
  }

  async chartDayCompare(params: {
    kpis: KpiFormula[]
    scopeFilter: ScopeFilter
    scopeSel: string[]
    cluster: string
    days: { startTs: number; endTs: number; label: string }[]
    clusterRollup?: ClusterRollup
  }): Promise<{ dayCompareData: DayCompareDataMap }> {
    const res = await window.electronAPI.chartDayCompare({ requestId: crypto.randomUUID(), ...params })
    return res as { dayCompareData: DayCompareDataMap }
  }

  /** Stream enriched raw rows for a day range to a CSV file on disk. */
  async exportRaw(
    params: ExportRawParams,
    onProgress?: (progress: number, rowsWritten: number) => void
  ): Promise<ExportRawResult> {
    const requestId = crypto.randomUUID()
    if (onProgress) {
      window.electronAPI.removeAllListeners('kpi:exportProgress')
      window.electronAPI.onExportProgress((_ev, data) => onProgress(data.progress, data.rowsWritten))
    }
    const res = await window.electronAPI.exportRaw({ requestId, ...params })
    window.electronAPI.removeAllListeners('kpi:exportProgress')
    return res as ExportRawResult
  }

  /** App version from package.json (via main process) — single source of truth. */
  appVersion(): Promise<string> {
    return window.electronAPI.appVersion()
  }

  /**
   * Native open dialog for one of the app's fixed file roles. Title, filters and
   * starting directory are decided by the main process — see the rationale in
   * electron/main.ts; the renderer deliberately has no say in how the picker
   * looks, because whatever the user picks becomes an authorised path.
   */
  openFileDialog(kind: FileDialogKind): Promise<{ canceled: boolean; filePaths: string[] }> {
    return window.electronAPI.openFileDialog(kind)
  }

  /** Native "save as" dialog → chosen target path (or canceled). `suggestedName`
   *  is a hint only: main reduces it to a bare `*.csv` basename. */
  openSaveDialog(
    kind: SaveDialogKind,
    suggestedName?: string,
  ): Promise<{ canceled: boolean; filePath?: string }> {
    return window.electronAPI.openSaveDialog(kind, suggestedName)
  }

  /** Read a small config CSV (Cell List / Formula KPI) from a local path. */
  readTextFile(filePath: string): Promise<string> {
    return window.electronAPI.readTextFile(filePath)
  }

  /** Materialise generated text to a temp file and return its path (demo data). */
  writeTempFile(name: string, content: string): Promise<string> {
    return window.electronAPI.writeTempFile(name, content)
  }

  /** Write text content to a user-chosen path (per-chart CSV export). */
  writeTextFile(filePath: string, content: string): Promise<string> {
    return window.electronAPI.writeTextFile(filePath, content)
  }
}

let instance: IpcClient | null = null
export function getIpcClient(): IpcClient {
  if (!instance) instance = new IpcClient()
  return instance
}
