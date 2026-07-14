import { app, BrowserWindow, ipcMain, dialog, session } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import v8 from 'v8'
import { registerDuckDBHandlers } from './duckdb-handler'
import { authorizePath, assertAuthorizedPath } from './pathGuard'

// Raise the main-process V8 heap ceiling before any large parse allocates. The
// parse pipeline streams in chunks so the heap should stay small, but the V8
// default (~4 GB) is a hard crash ("out of memory") if anything does grow —
// give it half of physical RAM, clamped to 4–16 GB. Note this must be
// setFlagsFromString: app.commandLine js-flags do not reach the main process,
// whose V8 is already initialised by the time this file runs.
const heapMb = Math.min(16384, Math.max(4096, Math.floor(os.totalmem() / (1024 * 1024) / 2)))
v8.setFlagsFromString(`--max-old-space-size=${heapMb}`)

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged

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
  // block navigation away from the app origin, so an injected link/script cannot
  // load a remote page that would have access to the powerful preload IPC.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    const allowed = isDev ? url.startsWith('http://localhost:5173') : url.startsWith('file://')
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

// IPC: native file picker. Chosen paths are authorised so they can later be read
// back via kpi:readTextFile (config CSVs) or parsed by DuckDB.
ipcMain.handle('kpi:openFileDialog', async (_event, options: Electron.OpenDialogOptions) => {
  const result = await dialog.showOpenDialog(options)
  if (!result.canceled) result.filePaths.forEach(authorizePath)
  return result
})

// IPC: native "save as" picker (raw-data export target path). The chosen path is
// authorised so kpi:writeTextFile / kpi:exportRaw may write to it.
ipcMain.handle('kpi:openSaveDialog', async (_event, options: Electron.SaveDialogOptions) => {
  const result = await dialog.showSaveDialog(options)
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
  // (e.g. "../../evil.exe"). Only a plain file name is used.
  const safeName = path.basename(name)
  if (!safeName || safeName === '.' || safeName === '..') throw new Error('Invalid temp file name')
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
  // Content-Security-Policy for the packaged app (loaded over file://). Dev is
  // left untouched so Vite HMR keeps working. Scripts/styles are all local and
  // bundled; only Google Fonts are fetched cross-origin (style + font).
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; " +
              "script-src 'self'; " +
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
              "font-src 'self' https://fonts.gstatic.com; " +
              "img-src 'self' data:; " +
              "connect-src 'self'",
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
