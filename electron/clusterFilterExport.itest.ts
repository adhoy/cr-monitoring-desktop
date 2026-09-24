/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the raw export's cluster filter (§45): `clusters` limits the export to the
 * cells (or eNodeBs) that belong to the picked clusters.
 *
 * The rule under test is "belongs to ANY picked cluster", and the fixture is built
 * so the easy wrong implementations fail loudly:
 *   - filtering on `entity_cluster` (a cell's FIRST cluster only) exports nothing
 *     for CORE, which every member holds in its second Cluster column;
 *   - filtering through the multi-cluster JOIN without EXISTS writes a cell that
 *     is in two picked clusters twice;
 *   - computing the busy hour over the filtered rows moves CL_Y's row to hour 1,
 *     the cluster's own peak, instead of the network's hour 2.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clusterfilter-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

const write = (name: string, text: string) => {
  const p = path.join(dir, name)
  fs.writeFileSync(p, text)
  authorizePath(p)
  return p
}

/**
 * Every listed cell has a second cluster, so the engine takes the JOIN path.
 * CORE only ever appears in column 2; KAB'X carries a quote a naive literal
 * would break on. CELL_C77 / eNodeB 155077 are absent (outside cluster, §21).
 */
const CELL_LIST_MULTI = [
  'eNodeB ID,Local Cell ID,NE Name,Cluster 1,Cluster 2',
  '155034,53,E_SITE_A,CL_X,CORE',
  "155034,54,E_SITE_A,CL_X,KAB'X",
  '155099,99,E_SITE_B,CL_Y,CORE',
].join('\n')

const CELL_LIST_SINGLE = [
  'eNodeB ID,Local Cell ID,NE Name,Cluster',
  '155034,53,E_SITE_A,CL_X',
  '155034,54,E_SITE_A,CL_X',
  '155099,99,E_SITE_B,CL_Y',
].join('\n')

const cell = (site: string, enb: string, id: string, name: string) =>
  `"eNodeB Function Name=${site}, Local Cell ID=${id}, Cell Name=${name}, eNodeB ID=${enb}, Cell FDD TDD indication=CELL_FDD"`

/**
 * Network SUM(att): hour 1 = 1210, hour 2 = 1300 → the network busy hour is 2.
 * CELL_B99 (CL_Y) alone peaks at hour 1 (200 vs 100).
 */
const COUNTERS = [
  'Start Time,Cell,att',
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},100`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '54', 'CELL_A54')},900`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_B', '155099', '99', 'CELL_B99')},200`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_C', '155077', '77', 'CELL_C77')},10`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},200`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_A', '155034', '54', 'CELL_A54')},1000`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_B', '155099', '99', 'CELL_B99')},100`,
].join('\n')

const ENODEB = [
  'Start Time,eNodeB ID,NE Name,x_enb',
  '"5/24/2026  1:00:00 AM",155034,E_SITE_A,1',
  '"5/24/2026  1:00:00 AM",155099,E_SITE_B,2',
  '"5/24/2026  1:00:00 AM",155077,E_SITE_C,3',
  '"5/24/2026  2:00:00 AM",155034,E_SITE_A,4',
  '"5/24/2026  2:00:00 AM",155099,E_SITE_B,5',
].join('\n')

const ATT_KPI = {
  kpi_id: 'att',
  display_name: 'ATT',
  unit: '',
  direction: 'UP' as const,
  order: 0,
  sql_formula: 'SUM([att])',
}

/** Read an export back as header + row objects (fixture values hold no commas). */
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

async function parse(cellListText: string, withEnodeb: boolean) {
  const { rows: cellList } = parseCellList(cellListText)
  await call('kpi:parse', {
    requestId: 'parse',
    cellFilePaths: [write('counters.csv', COUNTERS)],
    enodebFilePaths: withEnodeb ? [write('enodeb.csv', ENODEB)] : [],
    cellList,
  })
}

/** `CELL_A53@1` — one cell-hour, order-free. */
const cellHours = (rows: Record<string, string>[]) => rows.map((r) => `${r.CellName}@${r.Hour}`).sort()
const enbHours = (rows: Record<string, string>[]) => rows.map((r) => `${r.eNodeB_ID}@${r.Hour}`).sort()

beforeAll(async () => {
  registerDuckDBHandlers()
  await parse(CELL_LIST_MULTI, true)
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('cluster filter — per-cell export, multi-cluster membership', () => {
  it('without a filter exports every cell-hour (baseline)', async () => {
    const { rows } = await exportRaw({})
    expect(rows).toHaveLength(7)
  })

  it('keeps only the cells of the picked cluster, with their Cluster columns intact', async () => {
    const { header, rows } = await exportRaw({ clusters: ['CL_X'] })
    expect(cellHours(rows)).toEqual(['CELL_A53@1', 'CELL_A53@2', 'CELL_A54@1', 'CELL_A54@2'])
    // The filter narrows rows; it does not rewrite them — the shape and the
    // positional cluster columns (§37) are the unfiltered export's.
    expect(header.slice(0, 8)).toEqual(['Date', 'Hour', 'CellName', 'eNodeB_ID', 'NE_Name', 'CI', 'Cluster_1', 'Cluster_2'])
    const a53 = rows.find((r) => r.CellName === 'CELL_A53')!
    expect([a53.Cluster_1, a53.Cluster_2]).toEqual(['CL_X', 'CORE'])
  })

  it("matches a cluster held only in a cell's second column", async () => {
    // Negative control for filtering on entity_cluster (first cluster only):
    // that reading exports zero rows here.
    const { rows } = await exportRaw({ clusters: ['CORE'] })
    expect(cellHours(rows)).toEqual(['CELL_A53@1', 'CELL_A53@2', 'CELL_B99@1', 'CELL_B99@2'])
  })

  it('writes a cell in two picked clusters once, not once per cluster', async () => {
    const { rows } = await exportRaw({ clusters: ['CL_X', 'CORE'] })
    expect(cellHours(rows)).toEqual([
      'CELL_A53@1', 'CELL_A53@2', 'CELL_A54@1', 'CELL_A54@2', 'CELL_B99@1', 'CELL_B99@2',
    ])
  })

  it('equals the unfiltered export restricted to rows showing a picked cluster', async () => {
    // The whole contract in one assertion: every row of a filtered file is a row of
    // the unfiltered file, byte-for-byte, and nothing that qualifies is left out.
    const all = await exportRaw({})
    for (const picked of [['CL_X'], ['CORE'], ['CL_Y', "KAB'X"]]) {
      const { rows } = await exportRaw({ clusters: picked })
      const expected = all.rows.filter((r) => picked.some((p) => r.Cluster_1 === p || r.Cluster_2 === p))
      expect(rows).toEqual(expected)
    }
  })

  it('combines with KPI columns (GROUP BY ALL) without changing their values', async () => {
    // The Formula-file path aggregates with GROUP BY ALL; the EXISTS filter sits in
    // its WHERE and must neither multiply the single-row groups nor fail to bind.
    const all = await exportRaw({ kpis: [ATT_KPI] })
    const { header, rows } = await exportRaw({ kpis: [ATT_KPI], clusters: ['CORE'] })
    expect(header).toContain('ATT')
    // Order-free: the export sorts by ts only, and GROUP BY ALL leaves rows that
    // share an hour in hash order.
    const key = (r: Record<string, string>) => `${r.Hour}|${r.CellName}`
    const byKey = (a: Record<string, string>, b: Record<string, string>) => key(a).localeCompare(key(b))
    expect([...rows].sort(byKey)).toEqual(
      all.rows.filter((r) => r.CellName === 'CELL_A53' || r.CellName === 'CELL_B99').sort(byKey)
    )
    for (const r of rows) expect(Number(r.ATT)).toBe(Number(r.att))
  })

  it('handles a legitimate cluster name containing a quote', async () => {
    const { rows } = await exportRaw({ clusters: ["KAB'X"] })
    expect(cellHours(rows)).toEqual(['CELL_A54@1', 'CELL_A54@2'])
  })

  it('can export just the outside-cluster bucket', async () => {
    const { rows } = await exportRaw({ clusters: ['outside cluster'] })
    expect(cellHours(rows)).toEqual(['CELL_C77@1'])
    expect(rows[0].Cluster_1).toBe('Outside Cluster 1')
  })

  it('fails closed: an empty, unknown or malformed filter exports no rows', async () => {
    for (const clusters of [[], ['NOPE'], 'CL_X', { 0: 'CL_X' }, [42]]) {
      const { header, rows } = await exportRaw({ clusters })
      expect(header).toContain('CellName') // still a well-formed file
      expect(rows).toHaveLength(0)
    }
  })

  it('treats a hostile cluster name as a literal', async () => {
    const { rows } = await exportRaw({ clusters: ["x') OR 1=1 --", "'; DROP TABLE cell_counters; --"] })
    expect(rows).toHaveLength(0)
    // The table is still there and still whole.
    expect((await exportRaw({})).rows).toHaveLength(7)
  })

  it('keeps the busy hour network-wide', async () => {
    const all = await exportRaw({ busyHour: true, busyHourKpi: ATT_KPI })
    expect(cellHours(all.rows)).toEqual(['CELL_A53@2', 'CELL_A54@2', 'CELL_B99@2'])

    // CL_Y's own peak is hour 1 (att 200). Hour 2 is the network's, so the row is
    // the same one the unfiltered busy-hour file carries.
    const { rows } = await exportRaw({ busyHour: true, busyHourKpi: ATT_KPI, clusters: ['CL_Y'] })
    expect(rows).toEqual(all.rows.filter((r) => r.CellName === 'CELL_B99'))
    expect(rows[0].Hour).toBe('2')
    expect(Number(rows[0].att)).toBe(100)
  })
})

describe('cluster filter — per-cluster export', () => {
  it('writes only the picked clusters, through the JOIN', async () => {
    const { rows } = await exportRaw({ level: 'cluster', clusters: ['CORE'] })
    expect(rows.map((r) => `${r.Cluster}@${r.Hour}`).sort()).toEqual(['CORE@1', 'CORE@2'])
    const h1 = rows.find((r) => r.Hour === '1')!
    expect(Number(h1.Cell_Count)).toBe(2) // A53 + B99
    expect(Number(h1.att)).toBeCloseTo(300, 6) // SUM(100, 200)
  })

  it('leaves the other cluster rows exactly as the unfiltered export has them', async () => {
    const all = await exportRaw({ level: 'cluster' })
    const { rows } = await exportRaw({ level: 'cluster', clusters: ['CL_X', 'outside cluster'] })
    expect(rows).toEqual(all.rows.filter((r) => r.Cluster === 'CL_X' || r.Cluster === 'outside cluster'))
    expect(rows).toHaveLength(3)
  })
})

describe('cluster filter — per-eNodeB export', () => {
  it("uses the eNodeB's full membership, not the first cluster stored in its row", async () => {
    // enodeb_counters keeps one cluster per eNodeB (CL_X / CL_Y here); CORE and
    // KAB'X exist only in the export lookup. Filtering the stored column would
    // export nothing for either.
    expect(enbHours((await exportRaw({ source: 'enodeb', clusters: ['CORE'] })).rows)).toEqual([
      '155034@1', '155034@2', '155099@1', '155099@2',
    ])
    expect(enbHours((await exportRaw({ source: 'enodeb', clusters: ["KAB'X"] })).rows)).toEqual(['155034@1', '155034@2'])
  })

  it('selects the outside-cluster eNodeB, and nothing for an unknown cluster', async () => {
    expect(enbHours((await exportRaw({ source: 'enodeb', clusters: ['outside cluster'] })).rows)).toEqual(['155077@1'])
    expect((await exportRaw({ source: 'enodeb', clusters: ['NOPE'] })).rows).toHaveLength(0)
  })
})

describe('cluster filter — single-cluster Cell List (no JOIN)', () => {
  beforeAll(async () => {
    await parse(CELL_LIST_SINGLE, false)
  })

  it('filters on the one cluster each cell has', async () => {
    expect(cellHours((await exportRaw({ clusters: ['CL_Y'] })).rows)).toEqual(['CELL_B99@1', 'CELL_B99@2'])
    expect((await exportRaw({ clusters: ['CL_X', 'CL_Y'] })).rows).toHaveLength(6)
    expect(cellHours((await exportRaw({ clusters: ['outside cluster'] })).rows)).toEqual(['CELL_C77@1'])
  })

  it('filters the per-cluster export the same way', async () => {
    const { rows } = await exportRaw({ level: 'cluster', clusters: ['CL_X'] })
    expect(rows.map((r) => `${r.Cluster}@${r.Hour}`).sort()).toEqual(['CL_X@1', 'CL_X@2'])
    expect(Number(rows.find((r) => r.Hour === '2')!.att)).toBeCloseTo(1200, 6)
  })
})
