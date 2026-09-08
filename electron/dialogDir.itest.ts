/**
 * Integration test — the real `kpi:openFileDialog` handler from `main.ts`,
 * with Electron's `app`/`dialog` mocked.
 *
 * Pins the remembered-folder behaviour: the picker opens where the user last
 * chose a file for that role (falling back to wherever they last picked
 * anything), and only falls back to the OS default on a genuinely first run.
 *
 * Lives with the `*.itest.ts` set rather than `npm test` because importing
 * `main.ts` pulls in `duckdb-handler`, which needs a compiled duckdb binding
 * (CLAUDE.md §34). Run with `npm run test:integration`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, Function>()
/** Every dialog spec main.ts handed to Electron, in call order. */
const opened: Electron.OpenDialogOptions[] = []
/** What the next showOpenDialog call pretends the user picked. */
let picked: string[] = []

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'dialogdir-userdata-'))

vi.mock('electron', () => ({
  app: {
    getPath: () => userData,
    getVersion: () => '0.0.0-test',
    isPackaged: false,
    // Never resolve: the window/session setup inside whenReady is irrelevant here.
    whenReady: () => new Promise(() => {}),
    on: () => {},
    quit: () => {},
  },
  BrowserWindow: class {},
  ipcMain: { handle: (ch: string, fn: Function) => handlers.set(ch, fn) },
  dialog: {
    showOpenDialog: async (opts: Electron.OpenDialogOptions) => {
      opened.push(opts)
      return picked.length ? { canceled: false, filePaths: picked } : { canceled: true, filePaths: [] }
    },
    showSaveDialog: async () => ({ canceled: true }),
  },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => {} } } },
}))

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dialogdir-'))
const mkFile = (sub: string, name: string) => {
  const dir = path.join(work, sub)
  fs.mkdirSync(dir, { recursive: true })
  const p = path.join(dir, name)
  fs.writeFileSync(p, 'x')
  return p
}

const open = async (kind: string, pick: string[]) => {
  picked = pick
  return handlers.get('kpi:openFileDialog')!({}, kind)
}
const lastDefaultPath = () => opened[opened.length - 1]?.defaultPath

beforeAll(async () => {
  await import('./main')
})
beforeEach(() => {
  opened.length = 0
})
afterAll(() => {
  for (const d of [work, userData]) fs.rmSync(d, { recursive: true, force: true })
})

describe('file picker remembers the last folder', () => {
  it('opens at the OS default on a first ever run, then at the last folder used', async () => {
    const counterA = mkFile('counters', 'a.csv')

    // First run: nothing remembered → no defaultPath, Electron decides.
    await open('counter', [counterA])
    expect(lastDefaultPath()).toBeUndefined()

    // Second click on the same role → its folder.
    await open('counter', [mkFile('counters', 'b.csv')])
    expect(lastDefaultPath()).toBe(path.join(work, 'counters'))
  })

  it('falls back to the globally last folder for a role picked for the first time', async () => {
    // Cell List has never been picked, but counters were — land next to them
    // rather than in Documents.
    await open('cellList', [mkFile('config', 'cells.csv')])
    expect(lastDefaultPath()).toBe(path.join(work, 'counters'))

    // Now Cell List has its own memory, and it wins over the global one.
    await open('counter', [mkFile('counters', 'c.csv')])
    await open('cellList', [])
    expect(lastDefaultPath()).toBe(path.join(work, 'config'))
  })

  it('keeps the folder across a restart (the exception is the first launch only)', async () => {
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'dialog-dirs.json'), 'utf-8'))).toMatchObject({
      counter: path.join(work, 'counters'),
      cellList: path.join(work, 'config'),
      last: path.join(work, 'counters'),
    })

    // Simulate the restart for real: a fresh module registry means main.ts runs
    // again with an empty in-memory cache, so this exercises the read-back path
    // rather than the copy still sitting in the first run's closure.
    vi.resetModules()
    opened.length = 0
    await import('./main')
    await open('cellList', [])
    expect(lastDefaultPath()).toBe(path.join(work, 'config'))
  })

  it('ignores a remembered folder that no longer exists', async () => {
    await open('formula', [mkFile('temporary', 'g.csv')])
    // A later pick elsewhere moves the global fallback off the doomed folder.
    await open('counter', [mkFile('counters', 'd.csv')])
    fs.rmSync(path.join(work, 'temporary'), { recursive: true, force: true })

    // The formula slot now points at a deleted folder → fall through to `last`.
    await open('formula', [])
    expect(lastDefaultPath()).toBe(path.join(work, 'counters'))
  })

  it('falls back to the OS default when every remembered folder is gone', async () => {
    // Both the role slot and the global fallback point at the same folder here,
    // so losing it leaves nothing to offer — better than pointing at a stale path.
    await open('formula', [mkFile('vanishing', 'v.csv')])
    fs.rmSync(path.join(work, 'vanishing'), { recursive: true, force: true })
    await open('formula', [])
    expect(lastDefaultPath()).toBeUndefined()
  })

  it('does not remember anything when the user cancels', async () => {
    await open('counter', [])
    const before = fs.readFileSync(path.join(userData, 'dialog-dirs.json'), 'utf-8')
    await open('counter', [])
    expect(fs.readFileSync(path.join(userData, 'dialog-dirs.json'), 'utf-8')).toBe(before)
  })

  it('rejects an unknown dialog kind', async () => {
    await expect(open('constructor', [])).rejects.toThrow(/Unknown file dialog kind/)
  })
})
