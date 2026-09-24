/**
 * Integration test — real DuckDB, real IPC handlers.
 *
 * Pins which CSV headers count as counters (§46). The key detection reads an
 * identity column under several spellings (`eNodeB ID` / `eNodeB_ID`, `Cell Name`
 * / `cell_name`, …); every spelling it reads must also be excluded from the
 * counter list, or the column is read as identity AND kept as a counter. Such a
 * junk counter then flows everywhere counters flow: it is inherited into
 * cell_counters, summed in the cluster-level export (§43), offered as an auto-KPI
 * (§26), and written as an extra column in every raw export.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'identitycols-'))
const ev = { sender: { send: () => {} } } as any
const call = (ch: string, req: any) => handlers.get(ch)!(ev, req)

let fileIdx = 0
/** Unique name per fixture, so the per-file parse cache (§24) never serves a stale one. */
const write = (text: string) => {
  const p = path.join(dir, `in-${++fileIdx}.csv`)
  fs.writeFileSync(p, text)
  authorizePath(p)
  return p
}

const CELL_LIST = [
  'eNodeB ID,Local Cell ID,NE Name,Cluster',
  '155034,53,E_SITE_A,CL_X',
  '155099,99,E_SITE_B,CL_Y',
].join('\n')

const cell = (site: string, enb: string, id: string, name: string) =>
  `"eNodeB Function Name=${site}, Local Cell ID=${id}, Cell Name=${name}, eNodeB ID=${enb}, Cell FDD TDD indication=CELL_FDD"`

const COUNTERS = [
  'Start Time,Cell,att',
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},100`,
  `"5/24/2026  1:00:00 AM",${cell('E_SITE_B', '155099', '99', 'CELL_B99')},200`,
  `"5/24/2026  2:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},300`,
].join('\n')

/** eNodeB file whose identity headers use the given spellings. */
const enodebCsv = (enbHeader: string, neHeader: string) =>
  [
    `Start Time,${enbHeader},${neHeader},x_enb`,
    '"5/24/2026  1:00:00 AM",155034,E_SITE_A,1',
    '"5/24/2026  1:00:00 AM",155099,E_SITE_B,2',
    '"5/24/2026  2:00:00 AM",155034,E_SITE_A,4',
  ].join('\n')

async function parse(cellCsv: string, enbCsv?: string) {
  const { rows: cellList } = parseCellList(CELL_LIST)
  return call('kpi:parse', {
    requestId: 'parse',
    cellFilePaths: [write(cellCsv)],
    enodebFilePaths: enbCsv ? [write(enbCsv)] : [],
    cellList,
  })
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

beforeAll(() => {
  registerDuckDBHandlers()
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('eNodeB file headed `eNodeB ID` / `NE Name`', () => {
  let parsed: any
  beforeAll(async () => {
    parsed = await parse(COUNTERS, enodebCsv('eNodeB ID', 'NE Name'))
  })

  it('does not report the eNodeB ID column as a counter', () => {
    // Exact list: the parse result is what the sidebar turns into auto-KPIs.
    expect(parsed.counterColumns).toEqual(['att', 'x_enb'])
  })

  it('writes no `eNodeB ID` counter column in the cell export, and still inherits', async () => {
    const { header, rows } = await exportRaw({})
    expect(header).toEqual(['Date', 'Hour', 'CellName', 'eNodeB_ID', 'NE_Name', 'CI', 'Cluster_1', 'att', 'x_enb'])
    // The column stopped being a counter but is still the inheritance key: the
    // eNodeB counter reaches its cells, per hour.
    const at = (name: string, hour: string) => rows.find((r) => r.CellName === name && r.Hour === hour)!
    expect(Number(at('CELL_A53', '1').x_enb)).toBe(1)
    expect(Number(at('CELL_B99', '1').x_enb)).toBe(2)
    expect(Number(at('CELL_A53', '2').x_enb)).toBe(4)
    expect(at('CELL_A53', '1').eNodeB_ID).toBe('155034')
  })

  it('writes the ID only as identity in the eNodeB export', async () => {
    const { header, rows } = await exportRaw({ source: 'enodeb' })
    expect(header).toEqual(['Date', 'Hour', 'eNodeB_ID', 'NE_Name', 'Cluster_1', 'x_enb'])
    expect(rows.map((r) => `${r.eNodeB_ID}@${r.Hour}`).sort()).toEqual(['155034@1', '155034@2', '155099@1'])
  })

  it('does not sum eNodeB IDs in the cluster-level export', async () => {
    const { header, rows } = await exportRaw({ level: 'cluster' })
    expect(header).toEqual(['Date', 'Hour', 'Cluster', 'Cell_Count', 'att', 'x_enb'])
    const x1 = rows.find((r) => r.Cluster === 'CL_X' && r.Hour === '1')!
    expect(Number(x1.att)).toBe(100)
  })
})

describe('eNodeB file headed `eNodeB_ID` / `NE_Name`', () => {
  it('does not report either identity column as a counter', async () => {
    const parsed = await parse(COUNTERS, enodebCsv('eNodeB_ID', 'NE_Name'))
    expect(parsed.counterColumns).toEqual(['att', 'x_enb'])
    const { header } = await exportRaw({ source: 'enodeb' })
    expect(header).toEqual(['Date', 'Hour', 'eNodeB_ID', 'NE_Name', 'Cluster_1', 'x_enb'])
  })
})

describe('cell file without a `Cell` compound (separate identity columns)', () => {
  // resolveCell's fallback reads each of these; none may double as a counter.
  it('reads the spaced spellings as identity only', async () => {
    const parsed = await parse(
      [
        'Start Time,Cell Name,Local Cell ID,eNodeB ID,eNodeB Function Name,Cell FDD TDD indication,att',
        '"5/24/2026  1:00:00 AM",CELL_A53,53,155034,E_SITE_A,CELL_FDD,100',
        '"5/24/2026  1:00:00 AM",CELL_B99,99,155099,E_SITE_B,CELL_FDD,200',
      ].join('\n')
    )
    expect(parsed.counterColumns).toEqual(['att'])
    const { header, rows } = await exportRaw({})
    expect(header).toEqual(['Date', 'Hour', 'CellName', 'eNodeB_ID', 'NE_Name', 'CI', 'Cluster_1', 'att'])
    // …and the identity still resolves, so the Cell List match still happens.
    const a53 = rows.find((r) => r.CellName === 'CELL_A53')!
    expect([a53.eNodeB_ID, a53.CI, a53.NE_Name, a53.Cluster_1]).toEqual(['155034', '53', 'E_SITE_A', 'CL_X'])
  })

  it('reads the compact / underscore spellings as identity only', async () => {
    const parsed = await parse(
      [
        'Timestamp,cell_name,cellid,enodebid,enodeb_name,cell_type,att',
        '"5/24/2026  1:00:00 AM",CELL_A53,53,155034,E_SITE_A,CELL_FDD,100',
      ].join('\n')
    )
    expect(parsed.counterColumns).toEqual(['att'])
    const { rows } = await exportRaw({})
    expect([rows[0].CellName, rows[0].eNodeB_ID, rows[0].CI, rows[0].Cluster_1]).toEqual(['CELL_A53', '155034', '53', 'CL_X'])
  })
})

describe('Huawei export header layout', () => {
  it('does not keep the `Period (min)` granularity column as a counter', async () => {
    // Column order and spelling copied from a real PRS export; the set used to
    // hold only `period(min)`, without the space.
    const parsed = await parse(
      [
        'Start Time,Period (min),NE Name,Cell,L.E-RAB.FailEst.TNL (None),LTE_RRC_BEYOND_SR (%)',
        `"5/24/2026  1:00:00 AM",60,E_SITE_A,${cell('E_SITE_A', '155034', '53', 'CELL_A53')},3,99.5`,
      ].join('\n')
    )
    expect(parsed.counterColumns).toEqual(['L.E-RAB.FailEst.TNL (None)', 'LTE_RRC_BEYOND_SR (%)'])
  })
})

describe('legitimate counters', () => {
  it('are excluded only on an exact identity name, never on a shared word', async () => {
    const legit = ['L.Cell.Unavail.Dur.Sys', 'Cell Unavail Time', 'eNodeB ID Changes', 'NE Name Changes', 'Local Cell ID Count']
    const parsed = await parse(
      [
        `Start Time,Cell,${legit.join(',')}`,
        `"5/24/2026  1:00:00 AM",${cell('E_SITE_A', '155034', '53', 'CELL_A53')},1,2,3,4,5`,
      ].join('\n'),
      [`Start Time,eNodeB ID,NE Name,${legit.join(',')}`, '"5/24/2026  1:00:00 AM",155034,E_SITE_A,6,7,8,9,10'].join('\n')
    )
    expect(parsed.counterColumns).toEqual([...legit].sort())
  })
})
