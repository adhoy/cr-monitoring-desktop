import { contextBridge, ipcRenderer } from 'electron'

// Preload runs in an isolated context and cannot import from src/, so the IPC
// payload shapes are described with local interfaces here.
interface ParseReq {
  requestId: string
  cellFilePaths: string[]
  enodebFilePaths: string[]
  cellList: unknown[]
}
interface QueryReq {
  requestId: string
  scopeFilter: string
  scopeSel: string[]
  kpis: unknown[]
  before: { startTs: number; endTs: number }
  after: { startTs: number; endTs: number }
  granularity?: string
  dailyMode?: string
  busyHourKpi?: unknown
}
interface ChartOverlayReq {
  requestId: string
  kpis: unknown[]
  scopeFilter: string
  scopeSel: string[]
  cluster: string
  before: { startTs: number; endTs: number }
  after: { startTs: number; endTs: number }
}
interface ChartTimelineReq {
  requestId: string
  kpis: unknown[]
  scopeFilter: string
  scopeSel: string[]
  cluster: string
  range: { startTs: number; endTs: number }
  granularity?: string
  dailyMode?: string
  busyHourKpi?: unknown
}
interface ChartEntityTrendReq {
  requestId: string
  kpis: unknown[]
  scopeFilter: string
  scopeSel: string[]
  cluster: string
  range: { startTs: number; endTs: number }
  granularity?: string
  dailyMode?: string
  busyHourKpi?: unknown
}
interface ChartDayCompareReq {
  requestId: string
  kpis: unknown[]
  scopeFilter: string
  scopeSel: string[]
  cluster: string
  days: { startTs: number; endTs: number; label: string }[]
}
interface ExportRawReq {
  requestId: string
  startTs: number
  endTs: number
  source: string
  filePath: string
  busyHour?: boolean
  busyHourKpi?: unknown
  clusters?: string[]
}

contextBridge.exposeInMainWorld('electronAPI', {
  appVersion: () => ipcRenderer.invoke('app:getVersion'),
  // Dialogs are addressed by `kind` only — titles, filters and the starting
  // directory live in the main process, so the renderer cannot dress up a picker
  // to trick the user into authorising a sensitive path (see main.ts).
  openFileDialog: (kind: 'counter' | 'cellList' | 'formula') =>
    ipcRenderer.invoke('kpi:openFileDialog', kind),
  openSaveDialog: (kind: 'rawExport' | 'chartExport', suggestedName?: string) =>
    ipcRenderer.invoke('kpi:openSaveDialog', kind, suggestedName),
  readTextFile: (filePath: string) => ipcRenderer.invoke('kpi:readTextFile', filePath),
  writeTempFile: (name: string, content: string) =>
    ipcRenderer.invoke('kpi:writeTempFile', name, content),
  writeTextFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('kpi:writeTextFile', filePath, content),
  parse: (req: ParseReq) => ipcRenderer.invoke('kpi:parse', req),
  query: (req: QueryReq) => ipcRenderer.invoke('kpi:query', req),
  chartOverlay: (req: ChartOverlayReq) => ipcRenderer.invoke('kpi:chartOverlay', req),
  chartTimeline: (req: ChartTimelineReq) => ipcRenderer.invoke('kpi:chartTimeline', req),
  chartEntityTrend: (req: ChartEntityTrendReq) => ipcRenderer.invoke('kpi:chartEntityTrend', req),
  chartDayCompare: (req: ChartDayCompareReq) => ipcRenderer.invoke('kpi:chartDayCompare', req),
  exportRaw: (req: ExportRawReq) => ipcRenderer.invoke('kpi:exportRaw', req),
  onParseProgress: (cb: (event: Electron.IpcRendererEvent, data: { progress: number; fileName: string }) => void) =>
    ipcRenderer.on('kpi:parseProgress', cb),
  onExportProgress: (cb: (event: Electron.IpcRendererEvent, data: { progress: number; rowsWritten: number }) => void) =>
    ipcRenderer.on('kpi:exportProgress', cb),
  onQueryProgress: (cb: (event: Electron.IpcRendererEvent, data: { progress: number; stage: string }) => void) =>
    ipcRenderer.on('kpi:queryProgress', cb),
  onPerfTiming: (cb: (event: Electron.IpcRendererEvent, data: { timings: Record<string, number> }) => void) =>
    ipcRenderer.on('kpi:perfTiming', cb),
  removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),
})
