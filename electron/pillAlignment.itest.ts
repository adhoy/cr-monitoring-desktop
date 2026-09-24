/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins the chart header's Before/After pills to the SAME number the table row
 * shows. They used to be the flat mean of the per-hour series, which for a
 * ratio KPI (`SUM(a)/SUM(b)`) weights a quiet hour exactly like the busiest
 * one and therefore drifted away from the table's weighted aggregate.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pillalign-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
beforeAll(() => registerDuckDBHandlers())

/** A ratio KPI — the shape where weighted and unweighted means diverge. */
const KPI = {
  kpi_id: 'ppd',
  display_name: 'Packet Processing Delay',
  kpi_name: 'Packet Processing Delay',
  sql_formula: 'SUM([delay_time]) / SUM([packets])',
  unit: 'ms',
  direction: 'DOWN' as const,
  order: 0,
}

const cell = (id: number, name: string) =>
  `"eNodeB Function Name=E_SITE_A, Local Cell ID=${id}, Cell Name=${name}, eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD"`

/** Deliberately lopsided hours: light+fast, then heavy+slow. */
const writeCsv = (rows: string[]) => {
  const p = path.join(dir, `c${rows.length}-${Math.random().toString(36).slice(2)}.csv`)
  fs.writeFileSync(p, ['Start Time,Cell,delay_time,packets', ...rows].join('\n'))
  authorizePath(p)
  return p
}

const WIN = { startTs: new Date(2026, 4, 24, 1).getTime(), endTs: new Date(2026, 4, 24, 3).getTime() }

describe('chart pills use the table aggregation, not a flat hourly mean', () => {
  it('matches the table row exactly (single cluster)', async () => {
    const csv = writeCsv([
      `"5/24/2026  1:00:00 AM",${cell(53, 'CELL_A')},100,10`,
      `"5/24/2026  2:00:00 AM",${cell(53, 'CELL_A')},9000,90`,
    ])
    await call('kpi:parse', { requestId: '1', cellFilePaths: [csv], enodebFilePaths: [], cellList: [] })

    const res: any = await call('kpi:query', {
      requestId: '2',
      kpis: [KPI],
      before: WIN,
      after: WIN,
      scopeFilter: 'all',
      scopeSel: [],
      cluster: 'all',
    })

    const row = res.tableRows[0]
    const series = res.overlaySeries['ppd']
    // Ratio of sums over the window: (100+9000)/(10+90).
    expect(row.before).toBeCloseTo(91, 6)
    expect(series.beforeAgg).toBe(row.before)
    expect(series.afterAgg).toBe(row.after)
    // The line itself is untouched — still one honest point per hour.
    expect(series.beforeData).toEqual([10, 100])
    // ...and that is precisely why the old flat mean disagreed.
    const flatMean = series.beforeData.reduce((a: number, b: number) => a + b, 0) / series.beforeData.length
    expect(flatMean).toBeCloseTo(55, 6)
    expect(flatMean).not.toBeCloseTo(row.before, 3)
  })

  it('matches the selected cluster row after a cluster-chip refresh', async () => {
    const csv = writeCsv([
      `"5/24/2026  1:00:00 AM",${cell(53, 'CELL_A')},100,10`,
      `"5/24/2026  2:00:00 AM",${cell(53, 'CELL_A')},9000,90`,
      `"5/24/2026  1:00:00 AM",${cell(54, 'CELL_B')},500,50`,
      `"5/24/2026  2:00:00 AM",${cell(54, 'CELL_B')},400,200`,
    ])
    const cellList = [
      { enodeb_id: '155034', cell_id: '53', ne_name: 'E_SITE_A', clusters: ['C1'], clusterSlots: ['C1'] },
      { enodeb_id: '155034', cell_id: '54', ne_name: 'E_SITE_A', clusters: ['C2'], clusterSlots: ['C2'] },
    ]
    await call('kpi:parse', { requestId: '3', cellFilePaths: [csv], enodebFilePaths: [], cellList })

    const q: any = await call('kpi:query', {
      requestId: '4',
      kpis: [KPI],
      before: WIN,
      after: WIN,
      scopeFilter: 'cluster',
      scopeSel: [],
      cluster: 'all',
    })
    const rowOf = (cl: string) => q.tableRows.find((r: any) => r.scope === cl)

    // Selecting a cluster chip re-runs kpi:chartOverlay for that cluster only.
    for (const cl of ['C1', 'C2']) {
      const o: any = await call('kpi:chartOverlay', {
        requestId: `5-${cl}`,
        kpis: [KPI],
        scopeFilter: 'cluster',
        scopeSel: [],
        cluster: cl,
        before: WIN,
        after: WIN,
      })
      expect(o.overlaySeries['ppd'].beforeAgg).toBe(rowOf(cl).before)
      expect(o.overlaySeries['ppd'].afterAgg).toBe(rowOf(cl).after)
    }
    // The two clusters really are different, so this is not a trivial pass.
    expect(rowOf('C1').before).not.toBeCloseTo(rowOf('C2').before, 3)
  })

  it('narrows to the peak hour in Daily → Busy Hour mode', async () => {
    // Two days, three hours each; the peak of the reference KPI is hour 2 on
    // day 1 and hour 3 on day 2.
    const csv = writeCsv([
      `"5/24/2026  1:00:00 AM",${cell(53, 'CELL_A')},100,10`,
      `"5/24/2026  2:00:00 AM",${cell(53, 'CELL_A')},9000,90`,
      `"5/24/2026  3:00:00 AM",${cell(53, 'CELL_A')},200,20`,
      `"5/25/2026  1:00:00 AM",${cell(53, 'CELL_A')},300,30`,
      `"5/25/2026  2:00:00 AM",${cell(53, 'CELL_A')},150,15`,
      `"5/25/2026  3:00:00 AM",${cell(53, 'CELL_A')},8000,40`,
    ])
    await call('kpi:parse', { requestId: '6', cellFilePaths: [csv], enodebFilePaths: [], cellList: [] })

    const win = { startTs: new Date(2026, 4, 24).getTime(), endTs: new Date(2026, 4, 26).getTime() }
    const daily = { granularity: 'daily' as const, dailyMode: 'busyHour' as const, busyHourKpi: KPI }
    const q: any = await call('kpi:query', {
      requestId: '7', kpis: [KPI], before: win, after: win,
      scopeFilter: 'all', scopeSel: [], cluster: 'all', ...daily,
    })
    const o: any = await call('kpi:chartOverlay', {
      requestId: '8', kpis: [KPI], scopeFilter: 'all', scopeSel: [], cluster: 'all',
      before: win, after: win, ...daily,
    })

    // Busy hours only: (9000 + 8000) / (90 + 40) — the off-peak hours are out.
    expect(q.tableRows[0].before).toBeCloseTo((9000 + 8000) / (90 + 40), 6)
    // Without the busy-hour filter reaching chartOverlay, this pill would have
    // summarised all six hours while the table showed only the two peaks.
    expect(o.overlaySeries['ppd'].beforeAgg).toBe(q.tableRows[0].before)
    expect(o.overlaySeries['ppd'].beforeData).toHaveLength(2)
  })
})
