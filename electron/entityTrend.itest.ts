/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the per-object trend (§44): `kpi:chartEntityTrend` draws ONE KPI as one
 * line per object, where "object" is decided by the scope — the cells under the
 * selected eNodeBs, the selected cells, or the selected clusters.
 *
 * The fixture is deliberately lopsided (10% / 90% / 20% cells on one site) so a
 * silent regression cannot pass: if the handler ever collapsed the cells back
 * into the site aggregate, the numbers would land on 40 and the negative control
 * below would fail.
 *
 * NOT part of `npm test`: needs a compiled duckdb binding, which CI has no
 * budget to build (CLAUDE.md §34). Run with `npm run test:integration`.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, Function>()
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: Function) => handlers.set(ch, fn) } }))

import { authorizePath } from './pathGuard'
import { registerDuckDBHandlers } from './duckdb-handler'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trend-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
beforeAll(() => registerDuckDBHandlers())

/** Ericsson-style compound Cell string — the shape `parseCompoundCell` expects. */
const cell = (enbId: string, site: string, id: number) =>
  `"eNodeB Function Name=${site}, Local Cell ID=${id}, Cell Name=${site}_C${id}, eNodeB ID=${enbId}, Cell FDD TDD indication=CELL_FDD"`

const writeCsv = (rows: string[]) => {
  const p = path.join(dir, `c-${Math.random().toString(36).slice(2)}.csv`)
  fs.writeFileSync(p, ['Start Time,Cell,ok,att', ...rows].join('\n'))
  authorizePath(p)
  return p
}

const CSSR = {
  kpi_id: 'cssr',
  kpi_name: 'CSSR',
  display_name: 'CSSR',
  sql_formula: 'SUM([ok]) / SUM([att]) * 100',
  unit: '%',
  direction: 'UP' as const,
  order: 0,
}

/* ------------------------------------------------------------------ *
 * Fixture: two sites, five cells, three hours across two days.
 *
 * Site A (eNodeB 155034) cells 1/2/3 → cluster C1
 * Site B (eNodeB 155035) cells 1/2   → cluster C2
 *
 * Local Cell ID 1 exists on BOTH sites — which is exactly why a line is
 * labelled `eNodeBID_CI` and not by the Local Cell ID alone.
 *
 * Per-cell CSSR (att is always 100):
 *   hour            A_1  A_2  A_3   B_1  B_2
 *   5/24 01:00       10   90   20     30   70
 *   5/24 02:00       12   92   22     32   72
 *   5/25 01:00       14   94   24     34   74
 *
 * Site A pooled  = (10+90+20)/300 = 40%   ← matches no single cell
 * C1 pooled      = 40%, C1 median = 20%   ← the roll-up must be visible
 * C2 pooled      = (30+70)/200   = 50%
 * ------------------------------------------------------------------ */
const hourRows = (stamp: string, a: [number, number, number], b: [number, number]) => [
  `"${stamp}",${cell('155034', 'E_SITE_A', 1)},${a[0]},100`,
  `"${stamp}",${cell('155034', 'E_SITE_A', 2)},${a[1]},100`,
  `"${stamp}",${cell('155034', 'E_SITE_A', 3)},${a[2]},100`,
  `"${stamp}",${cell('155035', 'E_SITE_B', 1)},${b[0]},100`,
  `"${stamp}",${cell('155035', 'E_SITE_B', 2)},${b[1]},100`,
]

const FIXTURE = [
  ...hourRows('5/24/2026  1:00:00 AM', [10, 90, 20], [30, 70]),
  ...hourRows('5/24/2026  2:00:00 AM', [12, 92, 22], [32, 72]),
  ...hourRows('5/25/2026  1:00:00 AM', [14, 94, 24], [34, 74]),
]

const CELL_LIST = [
  ...[1, 2, 3].map((id) => ({ enodeb_id: '155034', cell_id: String(id), ne_name: 'E_SITE_A', clusters: ['C1'], clusterSlots: ['C1'] })),
  ...[1, 2].map((id) => ({ enodeb_id: '155035', cell_id: String(id), ne_name: 'E_SITE_B', clusters: ['C2'], clusterSlots: ['C2'] })),
]

/** The two hours of 5/24 — the window the hourly assertions use. */
const WIN = { startTs: new Date(2026, 4, 24, 1).getTime(), endTs: new Date(2026, 4, 24, 3).getTime() }
/** Both days, for the daily-granularity assertions. */
const WIN2 = { startTs: new Date(2026, 4, 24).getTime(), endTs: new Date(2026, 4, 26).getTime() }

const trend = (req: any) =>
  call('kpi:chartEntityTrend', {
    requestId: `t-${Math.random()}`,
    kpis: [CSSR],
    cluster: 'all',
    range: WIN,
    ...req,
  }).then((r: any) => r.entityTrendData['cssr'])

const labelsOf = (d: any) => d.datasets.map((s: any) => s.label)
const dataOf = (d: any, label: string) => d.datasets.find((s: any) => s.label === label)?.data

describe('per-object trend: one line per object', () => {
  beforeAll(async () => {
    const csv = writeCsv(FIXTURE)
    await call('kpi:parse', { requestId: 'p1', cellFilePaths: [csv], enodebFilePaths: [], cellList: CELL_LIST })
  })

  it('splits a selected eNodeB into its own cells, labelled eNodeBID_CI', async () => {
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A'] })
    expect(d.level).toBe('cell')
    expect(labelsOf(d)).toEqual(['155034_1', '155034_2', '155034_3'])
    expect(d.total).toBe(3)
    // Each line is that cell's own hourly value, not the site's.
    expect(dataOf(d, '155034_1')).toEqual([10, 12])
    expect(dataOf(d, '155034_2')).toEqual([90, 92])
    expect(dataOf(d, '155034_3')).toEqual([20, 22])
    expect(d.labels).toEqual([WIN.startTs, WIN.startTs + 3600_000])
  })

  it('negative control: the site aggregate is not any of those lines', async () => {
    // The Timeline over the same scope/window is the pooled site figure (40%).
    // If the trend ever grouped by eNodeB instead of by cell, some line would
    // carry that number — and no line may.
    const t: any = await call('kpi:chartTimeline', {
      requestId: 'tl1',
      kpis: [CSSR],
      scopeFilter: 'enodeb',
      scopeSel: ['E_SITE_A'],
      cluster: 'all',
      range: WIN,
    })
    expect(t.timelineData['cssr'].datasets[0].data).toEqual([40, 42])

    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A'] })
    for (const ds of d.datasets) expect(ds.data[0]).not.toBe(40)
  })

  it('keeps same-numbered cells on different sites apart', async () => {
    // Local Cell ID 1 exists on both sites; the compound label is what makes
    // them two lines instead of one merged average.
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A', 'E_SITE_B'] })
    expect(labelsOf(d)).toContain('155034_1')
    expect(labelsOf(d)).toContain('155035_1')
    expect(dataOf(d, '155034_1')).toEqual([10, 12])
    expect(dataOf(d, '155035_1')).toEqual([30, 32])
  })

  it('cell scope draws only the ticked cells', async () => {
    const d = await trend({ scopeFilter: 'cell', scopeSel: ['E_SITE_A_C2'] })
    expect(labelsOf(d)).toEqual(['155034_2'])
    expect(dataOf(d, '155034_2')).toEqual([90, 92])
  })

  it('cluster scope draws one line per cluster, pooled the usual way', async () => {
    const d = await trend({ scopeFilter: 'cluster', scopeSel: ['C1', 'C2'] })
    expect(d.level).toBe('cluster')
    expect(labelsOf(d)).toEqual(['C1', 'C2'])
    expect(dataOf(d, 'C1')).toEqual([40, 42])
    expect(dataOf(d, 'C2')).toEqual([50, 52])
  })

  it('follows the cluster roll-up at cluster scope (§41)', async () => {
    // Cells 10/90/20 → pooled 40, median 20. Distribution roll-ups must reach
    // this chart too, or a Median table would sit beside a weighted line.
    const d = await trend({ scopeFilter: 'cluster', scopeSel: ['C1'], clusterRollup: 'median' })
    expect(dataOf(d, 'C1')).toEqual([20, 22])
  })

  it('honours the cluster chip on top of the scope selection', async () => {
    const d = await trend({ scopeFilter: 'cell', scopeSel: [], cluster: 'C2' })
    expect(labelsOf(d)).toEqual(['155035_1', '155035_2'])
  })

  it('daily granularity gives one point per local day per object', async () => {
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A'], range: WIN2, granularity: 'daily' })
    expect(d.labels).toEqual([new Date(2026, 4, 24).getTime(), new Date(2026, 4, 25).getTime()])
    // Day 1 pools that cell's two hours (10+12)/200 → 11; day 2 has one hour.
    const vals = dataOf(d, '155034_1')
    expect(vals).toHaveLength(2)
    expect(vals[0]).toBeCloseTo(11, 9)
    expect(vals[1]).toBeCloseTo(14, 9)
  })

  it('an unmatched selection returns no series instead of failing', async () => {
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_NO_SUCH_SITE'] })
    expect(d.datasets).toEqual([])
    expect(d.total).toBe(0)
    expect(d.labels).toEqual([])
  })

  it('treats a hostile selection value as a plain string', async () => {
    // scopeSel crosses the IPC bridge untyped and is interpolated into the
    // WHERE via sqlStr; a quote in it must stay data, not close the literal.
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ["E_SITE_A'; DROP TABLE cell_counters; --"] })
    expect(d.datasets).toEqual([])
    // The table is still there afterwards.
    const ok = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A'] })
    expect(ok.datasets).toHaveLength(3)
  })

  it('an unknown scope degrades to every cluster, not to an error', async () => {
    const d = await trend({ scopeFilter: 'nonsense' as any, scopeSel: [] })
    expect(d.level).toBe('cluster')
    expect(labelsOf(d).sort()).toEqual(['C1', 'C2'])
  })
})

describe('multi-cluster cells vote in every cluster they belong to (§21)', () => {
  beforeAll(async () => {
    const csv = writeCsv(FIXTURE)
    await call('kpi:parse', {
      requestId: 'p2',
      cellFilePaths: [csv],
      enodebFilePaths: [],
      // Cell 155034_3 is in C1 AND C2 — this is what turns on the JOIN path.
      cellList: [
        { enodeb_id: '155034', cell_id: '1', ne_name: 'E_SITE_A', clusters: ['C1'], clusterSlots: ['C1'] },
        { enodeb_id: '155034', cell_id: '2', ne_name: 'E_SITE_A', clusters: ['C1'], clusterSlots: ['C1'] },
        { enodeb_id: '155034', cell_id: '3', ne_name: 'E_SITE_A', clusters: ['C1', 'C2'], clusterSlots: ['C1', 'C2'] },
        { enodeb_id: '155035', cell_id: '1', ne_name: 'E_SITE_B', clusters: ['C2'], clusterSlots: ['C2'] },
        { enodeb_id: '155035', cell_id: '2', ne_name: 'E_SITE_B', clusters: ['C2'], clusterSlots: ['C2'] },
      ],
    })
  })

  it('counts the shared cell in both cluster lines', async () => {
    const d = await trend({ scopeFilter: 'cluster', scopeSel: ['C1', 'C2'] })
    expect(labelsOf(d)).toEqual(['C1', 'C2'])
    // C1 unchanged: 10+90+20 over 300 = 40.
    expect(dataOf(d, 'C1')?.[0]).toBeCloseTo(40, 9)
    // C2 now also carries cell A_3 (20/100): (30+70+20)/300 = 40.
    expect(dataOf(d, 'C2')?.[0]).toBeCloseTo(40, 9)
  })

  it('still breaks an eNodeB into cells while a cluster chip is active', async () => {
    const d = await trend({ scopeFilter: 'enodeb', scopeSel: ['E_SITE_A'], cluster: 'C2' })
    // Only the cell that is actually in C2 survives the chip.
    expect(labelsOf(d)).toEqual(['155034_3'])
    expect(dataOf(d, '155034_3')).toEqual([20, 22])
  })
})

describe('series cap', () => {
  const BIG_N = 25
  beforeAll(async () => {
    const rows: string[] = []
    for (let id = 1; id <= BIG_N; id++) {
      rows.push(`"5/24/2026  1:00:00 AM",${cell('155034', 'E_SITE_A', id)},${id},100`)
    }
    const csv = writeCsv(rows)
    await call('kpi:parse', {
      requestId: 'p3',
      cellFilePaths: [csv],
      enodebFilePaths: [],
      cellList: Array.from({ length: BIG_N }, (_, i) => ({
        enodeb_id: '155034',
        cell_id: String(i + 1),
        ne_name: 'E_SITE_A',
        clusters: ['C1'],
        clusterSlots: ['C1'],
      })),
    })
  })

  it('draws at most 20 lines and reports how many it left out', async () => {
    const d = await trend({ scopeFilter: 'cell', scopeSel: [] })
    expect(d.datasets).toHaveLength(20)
    expect(d.total).toBe(BIG_N)
    // Deterministic (name-ordered) and collision-free, since the colour is the
    // only thing telling one line from another.
    expect(new Set(labelsOf(d)).size).toBe(20)
    expect(labelsOf(d)).toEqual([...labelsOf(d)].sort())
  })
})
