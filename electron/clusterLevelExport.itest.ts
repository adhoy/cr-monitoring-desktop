/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the cluster-level raw export (§43): one row per cluster per hour, each
 * counter aggregated with the operator its KPI uses in the sidebar, and each KPI
 * column evaluated over the cluster's cells rather than a single row.
 *
 * The negative controls matter more than the positives here. Two failures would
 * otherwise pass unnoticed: an export that silently ignores `counterAgg` (every
 * counter summed), and a KPI column that averages per-cell ratios instead of
 * pooling them — so the fixture is built so those two answers are numerically
 * far from the right one.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clusterlevel-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

const write = (name: string, text: string) => {
  const p = path.join(dir, name)
  fs.writeFileSync(p, text)
  authorizePath(p)
  return p
}

/** Two clusters plus a cell deliberately left out of the list (§21 bucket). */
const CELL_LIST = [
  'eNodeB ID,Local Cell ID,NE Name,Cluster',
  '155034,53,E_SITE_A,CL_X',
  '155034,54,E_SITE_A,CL_X',
  '155099,99,E_SITE_B,CL_Y',
].join('\n')

const cell = (site: string, enb: string, id: string, name: string) =>
  `"eNodeB Function Name=${site}, Local Cell ID=${id}, Cell Name=${name}, eNodeB ID=${enb}, Cell FDD TDD indication=CELL_FDD"`

/**
 * CL_X's two cells are deliberately lopsided (att 100 vs 900) so the weighted
 * CSSR (54%) is nowhere near the mean of the per-cell ratios (70%), and AVG(att)
 * (500) is nowhere near SUM(att) (1000).
 */
const COUNTERS = [
  'Start Time,Cell,att,succ,users',
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},100,90,5`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '54', 'CELL_A54')},900,450,15`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_B', '155099', '99', 'CELL_B99')},200,100,8`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_C', '155077', '77', 'CELL_C77')},10,1,2`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},200,180,6`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_A', '155034', '54', 'CELL_A54')},800,400,14`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_B', '155099', '99', 'CELL_B99')},100,50,4`,
].join('\n')

const KPIS = [
  {
    kpi_id: 'cssr',
    display_name: 'CSSR',
    unit: '%',
    direction: 'UP' as const,
    order: 0,
    sql_formula: 'SUM([succ]) / NULLIF(SUM([att]), 0) * 100',
  },
]

/** Read an export back as header + row objects. */
function readCsv(file: string) {
  const lines = fs.readFileSync(file, 'utf-8').trim().split('\n')
  const header = lines[0].split(',')
  const rows = lines.slice(1).map((l) => {
    const cells = l.split(',')
    return Object.fromEntries(header.map((h, i) => [h, cells[i]])) as Record<string, string>
  })
  return { header, rows }
}

let outIdx = 0
async function exportRaw(req: Record<string, unknown>) {
  const out = path.join(dir, `export-${++outIdx}.csv`)
  authorizePath(out)
  await call('kpi:exportRaw', {
    requestId: String(outIdx),
    startTs: 0,
    endTs: 4e12,
    source: 'cell',
    filePath: out,
    ...req,
  })
  return readCsv(out)
}

beforeAll(async () => {
  registerDuckDBHandlers()
  const { rows: cellList } = parseCellList(CELL_LIST)
  await call('kpi:parse', {
    requestId: 'parse',
    cellFilePaths: [write('counters.csv', COUNTERS)],
    enodebFilePaths: [],
    cellList,
  })
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const num = (v: string) => Number(v)

describe('cluster-level raw export (§43)', () => {
  it('emits one row per cluster per hour, with the group size', async () => {
    const { header, rows } = await exportRaw({ level: 'cluster' })

    expect(header.slice(0, 4)).toEqual(['Date', 'Hour', 'Cluster', 'Cell_Count'])
    // The per-entity identity block and the positional Cluster_1..N columns (§37)
    // have no meaning once the row IS a cluster.
    expect(header).not.toContain('CellName')
    expect(header.some((h) => h.startsWith('Cluster_'))).toBe(false)

    // Hour 1 has all three buckets; hour 2 has no CELL_C77 row at all.
    expect(rows.map((r) => `${r.Hour}/${r.Cluster}`).sort()).toEqual([
      '1/CL_X', '1/CL_Y', '1/outside cluster', '2/CL_X', '2/CL_Y',
    ])

    const at = (hour: string, cluster: string) =>
      rows.find((r) => r.Hour === hour && r.Cluster === cluster)!
    // Cell_Count counts the cells that actually reported in that hour.
    expect(num(at('1', 'CL_X').Cell_Count)).toBe(2)
    expect(num(at('1', 'CL_Y').Cell_Count)).toBe(1)
    expect(num(at('1', 'outside cluster').Cell_Count)).toBe(1)
  })

  it('aggregates each counter with the operator chosen for its KPI', async () => {
    const { rows } = await exportRaw({
      level: 'cluster',
      counterAgg: { att: 'AVG', succ: 'SUM' }, // `users` is left unset → SUM
    })
    const x1 = rows.find((r) => r.Hour === '1' && r.Cluster === 'CL_X')!

    expect(num(x1.att)).toBeCloseTo(500, 6) // AVG(100, 900)
    expect(num(x1.succ)).toBeCloseTo(540, 6) // SUM(90, 450)
    expect(num(x1.users)).toBeCloseTo(20, 6) // no operator set → SUM(5, 15)

    const x2 = rows.find((r) => r.Hour === '2' && r.Cluster === 'CL_X')!
    expect(num(x2.att)).toBeCloseTo(500, 6) // AVG(200, 800)
    expect(num(x2.succ)).toBeCloseTo(580, 6)
  })

  it('negative control: without counterAgg every counter is summed', async () => {
    // If the operator map were ignored, the test above would still pass on any
    // counter whose AVG happens to equal its SUM. Pin the difference: the same
    // cluster-hour must read 1000 here and 500 there.
    const { rows } = await exportRaw({ level: 'cluster' })
    const x1 = rows.find((r) => r.Hour === '1' && r.Cluster === 'CL_X')!
    expect(num(x1.att)).toBeCloseTo(1000, 6) // SUM(100, 900)
    expect(num(x1.users)).toBeCloseTo(20, 6)
  })

  it('rejects an unknown operator instead of putting it in the SQL', async () => {
    // safeAgg's fallback, end to end: a bogus operator lands on SUM rather than
    // failing the export — or, far worse, reaching DuckDB as text.
    const { rows } = await exportRaw({
      level: 'cluster',
      counterAgg: { att: "MEDIAN(x); COPY (SELECT 1) TO 'pwn.csv'; --", succ: 'avg' },
    })
    const x1 = rows.find((r) => r.Hour === '1' && r.Cluster === 'CL_X')!
    expect(num(x1.att)).toBeCloseTo(1000, 6) // → SUM
    expect(num(x1.succ)).toBeCloseTo(540, 6) // lowercase 'avg' is not the enum → SUM
    expect(fs.existsSync(path.join(process.cwd(), 'pwn.csv'))).toBe(false)
  })

  it('evaluates a KPI column over the cluster, not per cell', async () => {
    const { rows } = await exportRaw({ level: 'cluster', kpis: KPIS })
    const x1 = rows.find((r) => r.Hour === '1' && r.Cluster === 'CL_X')!

    // Pooled: (90 + 450) / (100 + 900) = 54%. The mean of the per-cell ratios
    // would be (90 + 50) / 2 = 70% — the §39 mistake, one level down.
    expect(num(x1.CSSR)).toBeCloseTo(54, 6)
    expect(num(x1.CSSR)).not.toBeCloseTo(70, 1)

    expect(num(rows.find((r) => r.Hour === '2' && r.Cluster === 'CL_X')!.CSSR)).toBeCloseTo(58, 6)
    expect(num(rows.find((r) => r.Hour === '1' && r.Cluster === 'CL_Y')!.CSSR)).toBeCloseTo(50, 6)
    expect(num(rows.find((r) => r.Hour === '1' && r.Cluster === 'outside cluster')!.CSSR)).toBeCloseTo(10, 6)
  })

  it('leaves the per-entity export untouched', async () => {
    // Both the default and an unrecognised level must land on the historical
    // shape — one row per cell per hour, with the positional cluster columns.
    for (const level of [undefined, 'CLUSTER', 'cell']) {
      const { header, rows } = await exportRaw({ level })
      expect(header).toContain('CellName')
      expect(header).toContain('Cluster_1')
      expect(rows).toHaveLength(7) // 4 cells in hour 1 + 3 in hour 2
    }
  })
})

describe('cluster-level export with multi-cluster cells', () => {
  it('counts a cell that belongs to two clusters in both rows', async () => {
    // A second cluster column makes CELL_A53 a member of CL_X and CL_Z, which
    // switches the engine to the JOIN path (§21) — the export has to follow it,
    // or a cluster defined only in column 2 would silently export nothing.
    const { rows: cellList } = parseCellList(
      [
        'eNodeB ID,Local Cell ID,NE Name,Cluster 1,Cluster 2',
        '155034,53,E_SITE_A,CL_X,CL_Z',
        '155034,54,E_SITE_A,CL_X,',
      ].join('\n')
    )
    await call('kpi:parse', {
      requestId: 'parse-multi',
      cellFilePaths: [write('counters.csv', COUNTERS)],
      enodebFilePaths: [],
      cellList,
    })

    const { rows } = await exportRaw({ level: 'cluster', kpis: KPIS })
    const at = (hour: string, cluster: string) =>
      rows.find((r) => r.Hour === hour && r.Cluster === cluster)!

    expect(num(at('1', 'CL_X').Cell_Count)).toBe(2)
    expect(num(at('1', 'CL_X').att)).toBeCloseTo(1000, 6)
    // CELL_A53 votes in CL_Z as well, on its own.
    expect(num(at('1', 'CL_Z').Cell_Count)).toBe(1)
    expect(num(at('1', 'CL_Z').att)).toBeCloseTo(100, 6)
    expect(num(at('1', 'CL_Z').CSSR)).toBeCloseTo(90, 6)
  })
})
