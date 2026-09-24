import { app, BrowserWindow, ipcMain, dialog, session } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import v8 from 'v8'
import { pathToFileURL } from 'url'
import { registerDuckDBHandlers } from './duckdb-handler'
import { authorizePath, assertAuthorizedPath } from './pathGuard'
import { safeCsvName } from './security'

// Raise the main-process V8 heap ceiling before any large parse allocates. The
// parse pipeline streams in chunks so the heap should stay small, but the V8
// default (~4 GB) is a hard crash ("out of memory") if anything does grow —
// give it half of physical RAM, clamped to 4–16 GB. Note this must be
// setFlagsFromString: app.commandLine js-flags do not reach the main process,
// whose V8 is already initialised by the time this file runs.
const heapMb = Math.min(16384, Math.max(4096, Math.floor(os.totalmem() / (1024 * 1024) / 2)))
v8.setFlagsFromString(`--max-old-space-size=${heapMb}`)

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

/** The one document the packaged app is ever allowed to display. */
function appIndexUrl(): string {
  return pathToFileURL(path.join(__dirname, '../dist/index.html')).href
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    title: 'KPI Monitor',
    show: false,
  })

  win.once('ready-to-show', () => win.show())

  // Hardening: the renderer only ever shows local app content. Deny popups and
  // pin navigation to the single app document, so an injected link/script cannot
  // load another page that would have access to the powerful preload IPC.
  //
  // This used to allow ANY `file://` URL in production, which let a renderer
  // navigate to an arbitrary local file — and if that file were HTML (e.g. one
  // an attacker had already dropped on disk), it would load with the preload
  // bridge attached, promoting a renderer bug into filesystem access. The
  // allowlist is now exactly one URL.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = isDev ? url.startsWith('http://localhost:5173') : url === appIndexUrl()
    if (!allowed) e.preventDefault()
  })

  if (isDev) {
    win.loadURL('http://localhost:5173')
    win.webContents.openDevTools()
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'))
  }
}

// IPC: app version (from package.json), so the renderer can show it without
// hardcoding — single source of truth.
ipcMain.handle('app:getVersion', () => app.getVersion())

/*
 * Native dialogs are described entirely here, in the main process. The renderer
 * picks one of a fixed set of `kind`s and may suggest a file *name* — it can no
 * longer supply raw Electron dialog options.
 *
 * Why: a dialog authorises whatever path comes back (see pathGuard), so whoever
 * controls the dialog's appearance partly controls what the user authorises. The
 * old code forwarded the renderer's `options` object straight to Electron, so a
 * compromised renderer could open a picker titled "Select Cell List" whose
 * `defaultPath` was already sitting in `C:\Users\…\.ssh` — one careless OK and
 * that private key became readable through kpi:readTextFile. Fixing the title,
 * the filters and the starting directory in main removes that lever; the user
 * always sees a dialog that matches what the app legitimately does.
 */
const CSV_FILTERS = [
  { name: 'CSV Files', extensions: ['csv'] },
  { name: 'All Files', extensions: ['*'] },
]

// Maps, not object literals: `kind` arrives across the IPC bridge untyped, and a
// plain-object lookup would happily resolve inherited keys — `OPEN_DIALOGS
// ['constructor']` is truthy and would sail past an existence check. A Map only
// ever answers for keys actually put in it.
type OpenKind = 'counter' | 'cellList' | 'formula'
const OPEN_DIALOGS = new Map<OpenKind, Electron.OpenDialogOptions>([
  [
    'counter',
    { title: 'Select Counter CSV', filters: CSV_FILTERS, properties: ['openFile', 'multiSelections'] },
  ],
  ['cellList', { title: 'Select Cell List CSV', filters: CSV_FILTERS, properties: ['openFile'] }],
  ['formula', { title: 'Select KPI Formula CSV', filters: CSV_FILTERS, properties: ['openFile'] }],
])

type SaveKind = 'rawExport' | 'chartExport'
const SAVE_DIALOG_TITLES = new Map<SaveKind, string>([
  ['rawExport', 'Save Raw Data CSV'],
  ['chartExport', 'Export Chart CSV'],
])

/* -- Last-used folder per picker --------------------------- */
/**
 * Where each picker opens. Counter CSVs usually sit several folders deep on a
 * share; re-navigating there on every upload is the friction this removes.
 *
 * Deliberately main-process state. §33.7 moved dialog options here precisely
 * because a renderer able to steer `defaultPath` can park a picker inside the
 * user's .ssh folder and turn one careless OK into a readable private key.
 * Every directory below is derived from a path the user already chose in a
 * native dialog — the renderer never supplies one, and never sees these.
 *
 * Persisted to a small JSON in `userData` so the folder survives a restart: the
 * "first run" exception is the first launch ever, not every launch. A UI
 * convenience only — it stores directory paths, never counter or config data,
 * so §2 still holds (DuckDB stays `:memory:`, config CSVs re-read per session).
 */
type DirMemory = Partial<Record<OpenKind | 'last', string>>
/** The only keys ever read out of the file — no arbitrary key reaches the object. */
const DIR_KEYS: (OpenKind | 'last')[] = ['counter', 'cellList', 'formula', 'last']

const dirMemoryFile = () => path.join(app.getPath('userData'), 'dialog-dirs.json')
let dirMemory: DirMemory | null = null

/** Read the remembered folders once per run (lazily: `userData` needs a ready app). */
function loadDirMemory(): DirMemory {
  if (dirMemory) return dirMemory
  const mem: DirMemory = {}
  dirMemory = mem
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(dirMemoryFile(), 'utf-8'))
    if (raw && typeof raw === 'object') {
      for (const k of DIR_KEYS) {
        const v = (raw as Record<string, unknown>)[k]
        if (typeof v === 'string' && v) mem[k] = v
      }
    }
  } catch {
    /* First run, or the file is missing/corrupt — start from the OS default. */
  }
  return mem
}

/** Only offer a remembered folder that is still there: shares get unmounted. */
function usableDir(dir: string | undefined): string | undefined {
  if (!dir) return undefined
  try {
    return fs.statSync(dir).isDirectory() ? dir : undefined
  } catch {
    return undefined
  }
}

/** Record the folder a pick came from, for this role and as the global fallback. */
function rememberDir(kind: OpenKind, filePath: string): void {
  const dir = path.dirname(path.resolve(filePath))
  const mem = loadDirMemory()
  if (mem[kind] === dir && mem.last === dir) return
  mem[kind] = dir
  mem.last = dir
  try {
    fs.writeFileSync(dirMemoryFile(), JSON.stringify(mem), 'utf-8')
  } catch {
    /* Best effort: a read-only profile must not break file picking. */
  }
}

// IPC: native file picker. Chosen paths are authorised so they can later be read
// back via kpi:readTextFile (config CSVs) or parsed by DuckDB.
ipcMain.handle('kpi:openFileDialog', async (_event, kind: OpenKind) => {
  const spec = OPEN_DIALOGS.get(kind)
  // Unknown or inherited keys never get past this Map lookup, so `kind` is one
  // of the three real roles by the time it indexes the folder memory below.
  if (!spec) throw new Error(`Unknown file dialog kind: ${String(kind)}`)
  const mem = loadDirMemory()
  // This role's own last folder first, then wherever the user last picked
  // anything — so a first-ever Cell List pick still lands next to the counter
  // CSVs rather than in Documents. With neither (first run), Electron falls
  // back to the OS default.
  const defaultPath = usableDir(mem[kind]) ?? usableDir(mem.last)
  const result = await dialog.showOpenDialog(defaultPath ? { ...spec, defaultPath } : spec)
  if (!result.canceled) {
    result.filePaths.forEach(authorizePath)
    if (result.filePaths[0]) rememberDir(kind, result.filePaths[0])
  }
  return result
})

// IPC: native "save as" picker (raw-data / chart export target). The chosen path
// is authorised so kpi:writeTextFile / kpi:exportRaw may write to it.
ipcMain.handle('kpi:openSaveDialog', async (_event, kind: SaveKind, suggestedName: unknown) => {
  const title = SAVE_DIALOG_TITLES.get(kind)
  if (!title) throw new Error(`Unknown save dialog kind: ${String(kind)}`)
  const result = await dialog.showSaveDialog({
    title,
    defaultPath: safeCsvName(suggestedName, 'export.csv'),
    filters: CSV_FILTERS,
  })
  if (!result.canceled && result.filePath) authorizePath(result.filePath)
  return result
})

// IPC: read a small text file (Cell List / Formula KPI config CSVs) from disk.
// Restricted to paths the user picked in a dialog, so this is not an arbitrary
// file-read primitive for a compromised renderer.
ipcMain.handle('kpi:readTextFile', async (_event, filePath: string) => {
  assertAuthorizedPath(filePath)
  return fs.promises.readFile(filePath, 'utf-8')
})

// IPC: materialise generated text (e.g. demo CSV) to a temp file and return its
// path, so it can be fed to DuckDB's read_csv_auto like any other counter file.
ipcMain.handle('kpi:writeTempFile', async (_event, name: string, content: string) => {
  const dir = path.join(os.tmpdir(), 'kpi-monitor')
  await fs.promises.mkdir(dir, { recursive: true })
  // Strip any directory components so `name` cannot traverse out of the temp dir
  // (e.g. "../../evil.exe"), then constrain it to a plain `*.csv` name. The only
  // caller is the demo-data flow, which feeds the result to DuckDB's CSV reader;
  // without the extension guard this endpoint would let a compromised renderer
  // drop arbitrary bytes under any name (say `.bat` or `.dll`) into the temp
  // directory — a convenient staging spot for a second-stage payload.
  const safeName = safeCsvName(name, 'demo.csv')
  const filePath = path.join(dir, safeName)
  await fs.promises.writeFile(filePath, content, 'utf-8')
  // The demo pipeline feeds this temp path straight back into kpi:parse, so
  // authorise it like a dialog-picked file.
  authorizePath(filePath)
  return filePath
})

// IPC: write text content to a user-chosen path (per-chart CSV export). The
// chart datasets are small enough to build in the renderer and write in one go.
// Restricted to a dialog-authorised path so this is not an arbitrary file-write
// primitive for a compromised renderer.
ipcMain.handle('kpi:writeTextFile', async (_event, filePath: string, content: string) => {
  assertAuthorizedPath(filePath)
  await fs.promises.writeFile(filePath, content, 'utf-8')
  return filePath
})

app.whenReady().then(() => {
  // Content-Security-Policy for the packaged app. This mirrors the <meta> CSP in
  // index.html, which is the authoritative one: onHeadersReceived is not a
  // dependable carrier for `file://` documents, so the header alone could leave
  // production with no policy at all. Keeping both means the policy holds however
  // the document is served. Dev is left untouched so Vite HMR keeps working.
  //
  // Every asset is local now (fonts are bundled via @fontsource), so there are no
  // remote origins in the policy at all.
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; " +
              "script-src 'self'; " +
              "style-src 'self' 'unsafe-inline'; " +
              "font-src 'self'; " +
              "img-src 'self' data:; " +
              "connect-src 'self'; " +
              "object-src 'none'; " +
              "base-uri 'none'; " +
              "form-action 'none'; " +
              "frame-src 'none'",
          ],
        },
      })
    })
  }
  registerDuckDBHandlers()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
