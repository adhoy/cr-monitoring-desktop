/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the raw export's `Cluster_1..N` columns to the Cell List's own cluster
 * columns, position for position. Before the positional-slot fix the values
 * were compacted into a dense list, so a plain `Cluster` column next to
 * `Cluster 1..4` pushed every numbered cluster one column right (Cluster 2's
 * value surfaced under `Cluster_3`) and a blank column pulled the next one left.
 *
 * NOT part of `npm test`: needs a compiled duckdb binding, which CI has no
 * budget to build (CLAUDE.md §34). Run with `npm run test:integration`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, Function>()
vi.mock('electron', () => ({
  ipcMain: { handle: (ch: string, fn: Function) => handlers.set(ch, fn) },
}))

import { authorizePath } from './pathGuard'
import { registerDuckDBHandlers } from './duckdb-handler'
import { parseCellList } from '../src/utils/configFiles'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clusterslots-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

const write = (name: string, text: string) => {
  const p = path.join(dir, name)
  fs.writeFileSync(p, text)
  authorizePath(p)
  return p
}

// Cell List with the exact shape that mis-exported: a plain `Cluster` column
// next to Cluster 1..4, plus a cell whose Cluster 2 is blank.
const CELL_LIST = [
  'eNodeB ID,Local Cell ID,NE Name,Cluster,Cluster 1,Cluster 2,Cluster 3,Cluster 4',
  '155034,53,E_SITE_A,CORE,C1,C2,C3,C4',
  '155034,54,E_SITE_A,CORE,D1,,D3,',
].join('\n')

const COUNTERS = [
  'Start Time,Cell,L.Traffic.User.Avg',
  '"5/24/2026  1:00:00 AM","eNodeB Function Name=E_SITE_A, Local Cell ID=53, Cell Name=CELL_A53, eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD",10',
  '"5/24/2026  1:00:00 AM","eNodeB Function Name=E_SITE_A, Local Cell ID=54, Cell Name=CELL_A54, eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD",20',
  '"5/24/2026  1:00:00 AM","eNodeB Function Name=E_SITE_B, Local Cell ID=99, Cell Name=CELL_B99, eNodeB ID=155099, Cell FDD TDD indication=CELL_FDD",30',
].join('\n')

beforeAll(() => registerDuckDBHandlers())
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('raw export Cluster_1..N mirrors the Cell List columns', () => {
  it('writes each cluster into its own Cell List column', async () => {
    const csvPath = write('counters.csv', COUNTERS)
    const { rows: cellList } = parseCellList(CELL_LIST)

    await call('kpi:parse', {
      requestId: '1',
      cellFilePaths: [csvPath],
      enodebFilePaths: [],
      cellList,
    })

    const out = path.join(dir, 'export.csv')
    authorizePath(out)
    await call('kpi:exportRaw', {
      requestId: '2',
      startTs: 0,
      endTs: 4e12,
      source: 'cell',
      filePath: out,
    })

    const lines = fs.readFileSync(out, 'utf-8').trim().split('\n')
    const header = lines[0].split(',')
    const body = lines.slice(1).map((l) => l.split(','))
    const col = (name: string) => header.indexOf(name)
    const rowOf = (cell: string) => body.find((r) => r[col('CellName')] === cell)!
    const clustersOf = (cell: string) =>
      [1, 2, 3, 4, 5].map((n) => (col(`Cluster_${n}`) >= 0 ? rowOf(cell)[col(`Cluster_${n}`)] : undefined))

    // 5 columns: 4 numbered Cell List columns + the plain `Cluster` after them.
    expect(header.filter((h) => h.startsWith('Cluster_'))).toEqual([
      'Cluster_1', 'Cluster_2', 'Cluster_3', 'Cluster_4', 'Cluster_5',
    ])
    // Cluster 2's value stays in Cluster_2 — it used to slide into Cluster_3.
    expect(clustersOf('CELL_A53')).toEqual(['C1', 'C2', 'C3', 'C4', 'CORE'])
    // A blank Cell List column stays blank instead of pulling D3 left.
    expect(clustersOf('CELL_A54')).toEqual(['D1', '', 'D3', '', 'CORE'])
    // A cell absent from the Cell List is still flagged in every column.
    expect(clustersOf('CELL_B99')).toEqual([
      'Outside Cluster 1', 'Outside Cluster 2', 'Outside Cluster 3', 'Outside Cluster 4', 'Outside Cluster 5',
    ])
  })
})
