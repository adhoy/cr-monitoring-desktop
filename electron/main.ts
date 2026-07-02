import { app, BrowserWindow, ipcMain, dialog } from 'electron'
import path from 'path'
import fs from 'fs'
import os from 'os'
import { registerDuckDBHandlers } from './duckdb-handler'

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

// IPC: native file picker.
ipcMain.handle('kpi:openFileDialog', async (_event, options: Electron.OpenDialogOptions) => {
  const result = await dialog.showOpenDialog(options)
  return result
})

// IPC: native "save as" picker (raw-data export target path).
ipcMain.handle('kpi:openSaveDialog', async (_event, options: Electron.SaveDialogOptions) => {
  const result = await dialog.showSaveDialog(options)
  return result
})

// IPC: read a small text file (Cell List / Formula KPI config CSVs) from disk.
ipcMain.handle('kpi:readTextFile', async (_event, filePath: string) => {
  return fs.promises.readFile(filePath, 'utf-8')
})

// IPC: materialise generated text (e.g. demo CSV) to a temp file and return its
// path, so it can be fed to DuckDB's read_csv_auto like any other counter file.
ipcMain.handle('kpi:writeTempFile', async (_event, name: string, content: string) => {
  const dir = path.join(os.tmpdir(), 'kpi-monitor')
  await fs.promises.mkdir(dir, { recursive: true })
  const filePath = path.join(dir, name)
  await fs.promises.writeFile(filePath, content, 'utf-8')
  return filePath
})

// IPC: write text content to a user-chosen path (per-chart CSV export). The
// chart datasets are small enough to build in the renderer and write in one go.
ipcMain.handle('kpi:writeTextFile', async (_event, filePath: string, content: string) => {
  await fs.promises.writeFile(filePath, content, 'utf-8')
  return filePath
})

app.whenReady().then(() => {
  registerDuckDBHandlers()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
