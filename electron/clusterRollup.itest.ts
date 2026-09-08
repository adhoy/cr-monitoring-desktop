/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the cluster roll-up (§41): a cluster row can summarise its cells by a
 * distribution (median / P10 / P90 of the per-cell KPI) instead of the pooled
 * `SUM(a)/SUM(b)` weighted total, while volume KPIs stay on the total.
 *
 * The premise, in one fixture: a cluster where one cell carries almost all the
 * traffic. The weighted figure is that cell's number wearing the cluster's name;
 * the median says what a typical cell in the cluster actually looks like. Both
 * are true, and they are far apart — which is the whole reason for the toggle.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollup-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
beforeAll(() => registerDuckDBHandlers())

const cell = (id: number, name: string) =>
  `"eNodeB Function Name=E_SITE_A, Local Cell ID=${id}, Cell Name=${name}, eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD"`

const writeCsv = (rows: string[]) => {
  const p = path.join(dir, `c-${Math.random().toString(36).slice(2)}.csv`)
  fs.writeFileSync(p, ['Start Time,Cell,ok,att,bytes', ...rows].join('\n'))
  authorizePath(p)
  return p
}

/** A ratio KPI — the shape where pooling and a distribution diverge. */
const CSSR = {
  kpi_id: 'cssr',
  kpi_name: 'CSSR',
  display_name: 'CSSR',
  sql_formula: 'SUM([ok]) / SUM([att]) * 100',
  unit: '%',
  direction: 'UP' as const,
  order: 0,
}

/** A volume KPI — pinned to the weighted total, whatever the roll-up. */
const PAYLOAD = {
  kpi_id: 'payload',
  kpi_name: 'Payload',
  display_name: 'DL Payload',
  sql_formula: 'SUM([bytes])',
  unit: 'GB',
  direction: 'UP' as const,
  order: 1,
  weighted: true,
}

const WIN = { startTs: new Date(2026, 4, 24, 1).getTime(), endTs: new Date(2026, 4, 24, 3).getTime() }

/**
 * Five cells in cluster C1. Per-cell CSSR over the window:
 *   A 10%   B 90%   C 50%   D 99%   E 5/9000 ≈ 0.056%
 * …except cell E carries 9000 attempts, so it owns the pooled ratio.
 *   weighted = (10+90+50+99+5) / (100+100+100+100+9000) × 100 ≈ 2.702%
 *   median   = 50%
 *   p10 = interpolated at 0.1×(5-1) = 0.4 between 0.056 and 10 → ≈ 4.033%
 *   p90 = interpolated at 0.9×(5-1) = 3.6 between 90 and 99   → 95.4%
 */
const FIXTURE = [
  `"5/24/2026  1:00:00 AM",${cell(1, 'CELL_A')},10,100,7`,
  `"5/24/2026  1:00:00 AM",${cell(2, 'CELL_B')},90,100,7`,
  `"5/24/2026  1:00:00 AM",${cell(3, 'CELL_C')},50,100,7`,
  `"5/24/2026  1:00:00 AM",${cell(4, 'CELL_D')},99,100,7`,
  `"5/24/2026  1:00:00 AM",${cell(5, 'CELL_E')},5,9000,7`,
]
const CELL_LIST = [1, 2, 3, 4, 5].map((id) => ({
  enodeb_id: '155034',
  cell_id: String(id),
  ne_name: 'E_SITE_A',
  clusters: ['C1'],
  clusterSlots: ['C1'],
}))

const query = (rollup: string, kpis: any[] = [CSSR]) =>
  call('kpi:query', {
    requestId: `q-${rollup}-${Math.random()}`,
    kpis,
    before: WIN,
    after: WIN,
    scopeFilter: 'cluster',
    scopeSel: [],
    cluster: 'all',
    clusterRollup: rollup,
  })

const rowOf = (res: any, kpiId: string) => res.tableRows.find((r: any) => r.kpiId === kpiId)

describe('cluster roll-up: distribution across cells', () => {
  beforeAll(async () => {
    const csv = writeCsv(FIXTURE)
    await call('kpi:parse', { requestId: 'p1', cellFilePaths: [csv], enodebFilePaths: [], cellList: CELL_LIST })
  })

  it('weighted stays the pre-§41 pooled ratio', async () => {
    const row = rowOf(await query('weighted'), 'cssr')
    expect(row.before).toBeCloseTo(2.7021, 3)
    // No population to report when there is no distribution.
    expect(row.nBefore).toBeUndefined()
  })

  it('median describes the typical cell, not the biggest one', async () => {
    const row = rowOf(await query('median'), 'cssr')
    expect(row.before).toBeCloseTo(50, 6)
    expect(row.nBefore).toBe(5)
    expect(row.nAfter).toBe(5)
  })

  it('p10 and p90 bracket the cluster', async () => {
    expect(rowOf(await query('p10'), 'cssr').before).toBeCloseTo(4.0333, 3)
    expect(rowOf(await query('p90'), 'cssr').before).toBeCloseTo(95.4, 3)
  })

  it('negative control: the weighted figure really is a different number', async () => {
    // If these ever converged, every assertion above would pass for the wrong
    // reason — the roll-up could be silently ignored and nothing would fail.
    const w = rowOf(await query('weighted'), 'cssr').before
    const m = rowOf(await query('median'), 'cssr').before
    expect(Math.abs(w - m)).toBeGreaterThan(40)
  })

  it('keeps volume KPIs on the weighted total inside the same query', async () => {
    const res = await query('median', [CSSR, PAYLOAD])
    // The ratio KPI takes the median…
    expect(rowOf(res, 'cssr').before).toBeCloseTo(50, 6)
    // …while the payload is still the cluster's SUM (5 cells × 7), not the
    // median cell's 7. The two halves run as separate queries and merge.
    expect(rowOf(res, 'payload').before).toBeCloseTo(35, 6)
    expect(rowOf(res, 'payload').nBefore).toBeUndefined()
  })

  it('leaves cell scope alone — the row IS the member there', async () => {
    const res: any = await call('kpi:query', {
      requestId: 'q-cell',
      kpis: [CSSR],
      before: WIN,
      after: WIN,
      scopeFilter: 'cell',
      scopeSel: [],
      cluster: 'all',
      clusterRollup: 'median',
    })
    // Cell E keeps its own ratio; a median over one cell would also be 0.056,
    // but the point is that no second level was introduced — five rows, one
    // per cell, exactly as under the weighted roll-up.
    expect(res.tableRows).toHaveLength(5)
    const e = res.tableRows.find((r: any) => r.scope.includes('CELL_E'))
    expect(e.before).toBeCloseTo(0.0556, 3)
    expect(e.nBefore).toBeUndefined()
  })

  it('an unknown roll-up degrades to weighted rather than failing', async () => {
    // The IPC bridge does not enforce types; `safeRollup` is what stands there.
    const row = rowOf(await query('p50' as any), 'cssr')
    expect(row.before).toBeCloseTo(2.7021, 3)
  })
})

describe('chart summaries follow the same roll-up as the table (§39)', () => {
  beforeAll(async () => {
    const csv = writeCsv(FIXTURE)
    await call('kpi:parse', { requestId: 'p2', cellFilePaths: [csv], enodebFilePaths: [], cellList: CELL_LIST })
  })

  it('the header pill equals the table row under median', async () => {
    const res = await query('median')
    const row = rowOf(res, 'cssr')
    expect(res.overlaySeries['cssr'].beforeAgg).toBeCloseTo(row.before, 9)
    expect(res.overlaySeries['cssr'].afterAgg).toBeCloseTo(row.after, 9)
  })

  it('a cluster-chip refresh keeps the pill on the median', async () => {
    const row = rowOf(await query('median'), 'cssr')
    const o: any = await call('kpi:chartOverlay', {
      requestId: 'o1',
      kpis: [CSSR],
      scopeFilter: 'cluster',
      scopeSel: [],
      cluster: 'C1',
      before: WIN,
      after: WIN,
      clusterRollup: 'median',
    })
    expect(o.overlaySeries['cssr'].beforeAgg).toBeCloseTo(row.before, 9)
    // Negative control: drop the roll-up from the payload — as a caller that
    // forgot to forward it would — and the pill falls back to the pooled ratio,
    // which is the §39 mismatch reappearing under a new name.
    const stale: any = await call('kpi:chartOverlay', {
      requestId: 'o2',
      kpis: [CSSR],
      scopeFilter: 'cluster',
      scopeSel: [],
      cluster: 'C1',
      before: WIN,
      after: WIN,
    })
    expect(stale.overlaySeries['cssr'].beforeAgg).not.toBeCloseTo(row.before, 3)
  })

  it('the timeline line is the per-hour median across cells', async () => {
    const t: any = await call('kpi:chartTimeline', {
      requestId: 't1',
      kpis: [CSSR],
      scopeFilter: 'cluster',
      scopeSel: [],
      cluster: 'C1',
      range: WIN,
      clusterRollup: 'median',
    })
    // One hour in the fixture, five cells → the median of their ratios.
    expect(t.timelineData['cssr'].datasets[0].data).toEqual([50])
  })
})
