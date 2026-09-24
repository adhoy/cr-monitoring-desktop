import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import fs from 'fs'
import os from 'os'
import path from 'path'
// duckdb is a CommonJS native addon; its bundled types are loose, so the
// connection/rows are handled as `any` here. All SQL is built in this file.
import Database from 'duckdb'
import { assertAuthorizedPath } from './pathGuard'
import {
  sqlStr,
  quoteIdent,
  autoQuoteFormula,
  isSafeQuotedFormula,
  finiteNum,
  safeWin,
  safeScope,
  safeRollup,
  rollupExpr,
  safeExportLevel,
  safeAgg,
  aggExpr,
  safeNameList,
  csvEsc,
  type ScopeFilter,
  type ClusterRollup,
  type AggOp,
} from './security'

/* ------------------------------------------------------------------ */
/* DuckDB connection + promise wrappers                                */
/* ------------------------------------------------------------------ */

let db: any = null
let conn: any = null

/** (Re)create a fresh in-memory database + connection, discarding old state. */
function resetDb(): any {
  db = new (Database as any).Database(':memory:')
  conn = db.connect()
  // Security hardening: stop DuckDB from auto-installing/loading extensions such
  // as httpfs. This removes the network vector a malicious KPI formula could use
  // to exfiltrate data (e.g. read_csv('https://…')). Core CSV parsing does not
  // need any extension, so this does not affect read_csv_auto below. Best-effort:
  // if the settings are unknown to this build we still proceed (the formula
  // allowlist remains the primary guard).
  try {
    conn.exec('SET autoinstall_known_extensions=false; SET autoload_known_extensions=false;', () => {})
  } catch {
    /* ignore — allowlist is the primary defence */
  }
  // Memory guard: cap DuckDB's native memory at ~half of physical RAM and give
  // it a temp directory so oversized CSV imports/aggregations spill to disk
  // instead of exhausting RAM. The database itself stays :memory: — nothing
  // persists across sessions; DuckDB cleans its spill files up by itself.
  try {
    fs.mkdirSync(SPILL_DIR, { recursive: true })
    const memMb = Math.max(1024, Math.floor(os.totalmem() / (1024 * 1024) / 2))
    conn.exec(`SET memory_limit='${memMb}MB'; SET temp_directory='${SPILL_DIR.replace(/\\/g, '/').replace(/'/g, "''")}';`, () => {})
  } catch {
    /* best-effort — without it DuckDB falls back to its own 80%-of-RAM default */
  }
  return conn
}

/** On-disk spill area for DuckDB when memory_limit is exceeded (non-persistent). */
const SPILL_DIR = path.join(os.tmpdir(), 'kpi-monitor', 'duckdb-spill')

function getConn(): any {
  if (!conn) resetDb()
  return conn
}

function allP(c: any, sql: string, params: unknown[] = []): Promise<any[]> {
  return new Promise((resolve, reject) => {
    c.all(sql, ...params, (err: Error | null, rows: any[]) => {
      if (err) reject(err)
      else resolve(rows ?? [])
    })
  })
}

function execP(c: any, sql: string): Promise<void> {
  return new Promise((resolve, reject) => {
    c.exec(sql, (err: Error | null) => {
      if (err) reject(err)
      else resolve()
    })
  })
}

/* ------------------------------------------------------------------ */
/* Small ported helpers (no imports from src/)                         */
/* ------------------------------------------------------------------ */

const HOUR = 3_600_000

/**
 * Bucket label for cells/eNodeBs that are NOT defined in the Cell List. Used as
 * the single aggregation cluster (entity_cluster); the raw export spells it out
 * per column as "Outside Cluster 1..N" (see handleExportRaw).
 */
const OUTSIDE_CLUSTER = 'outside cluster'

/**
 * Default cluster when NO Cell List is provided at all (raw-data-only flow):
 * every cell/eNodeB is grouped into this single cluster, so cluster-scope
 * aggregation averages across the whole raw dataset. Distinct from
 * OUTSIDE_CLUSTER, which means "a Cell List exists but this entity isn't in it".
 */
const ALL_CLUSTER = 'All Cells'

interface LogEntry {
  level: 'info' | 'warning' | 'error'
  message: string
  ts: number
}
function log(logs: LogEntry[], level: LogEntry['level'], message: string) {
  logs.push({ level, message, ts: Date.now() })
}

const NULL_TOKENS = new Set(['nil', 'null', '(null)', 'n/a', 'na', '#n/a', 'none', 'nan', '-', '--'])
function isNullLike(s: string): boolean {
  return s === '' || NULL_TOKENS.has(s.toLowerCase())
}
/** Raw CSV value → finite number, or null. */
function numOrNull(v: unknown): number | null {
  if (v == null) return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim()
  if (isNullLike(s)) return null
  const cleaned = s.replace(/,/g, '')
  if (/^-?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(cleaned)) {
    const n = Number(cleaned)
    if (Number.isFinite(n)) return n
  }
  return null
}
/** Coerce SQL output to a finite number or null (handles NaN / Infinity). */
function cleanNumber(v: unknown): number | null {
  if (v == null) return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function parseTimestamp(raw: unknown): number | null {
  if (raw == null) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  const s = String(raw).trim()
  if (!s) return null
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i)
  if (m) {
    let hour = parseInt(m[4], 10)
    const ampm = m[7]?.toUpperCase()
    if (ampm === 'PM' && hour < 12) hour += 12
    if (ampm === 'AM' && hour === 12) hour = 0
    const d = new Date(parseInt(m[3], 10), parseInt(m[1], 10) - 1, parseInt(m[2], 10), hour, parseInt(m[5], 10), m[6] ? parseInt(m[6], 10) : 0)
    return Number.isNaN(d.getTime()) ? null : d.getTime()
  }
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}
/** Local midnight (start of day) for the day containing `ts` — DST-safe, mirrors
 *  the renderer's `dayStartOf`. Used to group hours into days for busy-hour. */
function localDayStart(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime()
}
/** Local midnight of the day AFTER `dayStart` (exclusive end; DST-safe). */
function localDayEnd(dayStart: number): number {
  const d = new Date(dayStart)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime()
}
/** Every local day-start ts from `startTs` up to (excluding) `endTsExclusive`. */
function enumLocalDays(startTs: number, endTsExclusive: number): number[] {
  const out: number[] = []
  let d = new Date(localDayStart(startTs))
  while (d.getTime() < endTsExclusive) {
    out.push(d.getTime())
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0)
  }
  return out
}

interface ParsedCell {
  cell_name: string
  cell_id: string
  enodeb_id: string
  enodeb_name: string
  cell_type: string
}

/**
 * Radio access technology of a Cell counter file, detected once per file from
 * which compound identity column is present:
 *   - `4g` → `Cell` column   (Ericsson eNodeB compound, the original format)
 *   - `5g` → `NRDUCELL` column (gNodeB NR DU Cell compound)
 *   - `2g` → `GCELL` column   (GSM cell label; LAC/CI live in separate columns)
 * In every case the join keys against the Cell List stay the same logical pair
 * (`enodeb_id` + `cell_id`); only where those values come from differs.
 */
type System = '4g' | '5g' | '2g'
function detectSystem(lower: Record<string, string>): System {
  if (lower['nrducell']) return '5g'
  if (lower['gcell']) return '2g'
  return '4g'
}

/** Split an Ericsson/Huawei-style "Key=Value, Key=Value" compound into a map. */
function parseKvPairs(value: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const part of value.split(', ')) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    map[part.slice(0, eq).trim()] = part.slice(eq + 1).trim()
  }
  return map
}

/** Parse the 4G `Cell` compound string (eNodeB Function Name=…, Local Cell ID=…). */
function parseCompoundCell(value: string): ParsedCell | null {
  if (!value || value.indexOf('=') === -1) return null
  const map = parseKvPairs(value)
  const result: ParsedCell = {
    cell_name: map['Cell Name'] ?? '',
    cell_id: map['Local Cell ID'] ?? '',
    enodeb_id: map['eNodeB ID'] ?? '',
    enodeb_name: map['eNodeB Function Name'] ?? '',
    cell_type: map['Cell FDD TDD indication'] ?? '',
  }
  if (!result.cell_id && !result.cell_name && !result.enodeb_id) return null
  return result
}

/**
 * Parse the 5G `NRDUCELL` compound string, e.g.:
 *   "gNodeB Function Name=…, NR DU Cell ID=24, NR DU Cell Name=C_…, gNodeB ID=5149797, Cell ID=24"
 * Maps gNodeB ID → enodeb_id and Cell ID → cell_id so the Cell List join key
 * (enodeb_id + cell_id) is identical to 4G.
 */
function parseNrCell(value: string): ParsedCell | null {
  if (!value || value.indexOf('=') === -1) return null
  const map = parseKvPairs(value)
  const result: ParsedCell = {
    cell_name: map['NR DU Cell Name'] ?? '',
    cell_id: map['Cell ID'] ?? '',
    enodeb_id: map['gNodeB ID'] ?? '',
    enodeb_name: map['gNodeB Function Name'] ?? '',
    cell_type: '',
  }
  if (!result.cell_id && !result.cell_name && !result.enodeb_id) return null
  return result
}

/** Extract the GSM cell name from the 2G `GCELL` compound (LABEL=…, CellIndex=…, CGI=…). */
function parse2gCellName(value: string): string {
  if (!value || value.indexOf('=') === -1) return ''
  return parseKvPairs(value)['LABEL'] ?? ''
}

function pick(row: Record<string, unknown>, lower: Record<string, string>, candidates: string[]): unknown {
  for (const c of candidates) {
    const key = lower[c]
    if (key !== undefined) return row[key]
  }
  return undefined
}
function str(v: unknown): string {
  return v == null ? '' : String(v).trim()
}
function resolveCell(row: Record<string, unknown>, lower: Record<string, string>, neName: string, system: System): ParsedCell | null {
  if (system === '5g') {
    const raw = pick(row, lower, ['nrducell'])
    if (typeof raw === 'string') {
      const parsed = parseNrCell(raw)
      if (parsed) {
        if (!parsed.enodeb_name && neName) parsed.enodeb_name = neName
        return parsed
      }
    }
    return null
  }
  if (system === '2g') {
    // Cell name comes from GCELL's LABEL; the join keys come from the separate
    // LAC (→ enodeb_id) and CI (→ cell_id) columns.
    const raw = pick(row, lower, ['gcell'])
    const cellName = typeof raw === 'string' ? parse2gCellName(raw) : ''
    const enodeb_id = str(pick(row, lower, ['lac']))
    const cell_id = str(pick(row, lower, ['ci']))
    if (!cellName && !enodeb_id && !cell_id) return null
    return { cell_name: cellName, cell_id, enodeb_id, enodeb_name: neName, cell_type: '2G' }
  }
  const cellRaw = pick(row, lower, ['cell'])
  if (typeof cellRaw === 'string') {
    const parsed = parseCompoundCell(cellRaw)
    if (parsed) {
      if (!parsed.enodeb_name && neName) parsed.enodeb_name = neName
      return parsed
    }
  }
  const fallback: ParsedCell = {
    cell_name: str(pick(row, lower, ['cell_name', 'cell name'])),
    cell_id: str(pick(row, lower, ['cell_id', 'local cell id', 'cellid'])),
    enodeb_id: str(pick(row, lower, ['enodeb_id', 'enodeb id', 'enodebid'])),
    enodeb_name: str(pick(row, lower, ['enodeb_name', 'enodeb function name', 'ne name'])) || neName,
    cell_type: str(pick(row, lower, ['cell_type', 'cell fdd tdd indication'])),
  }
  if (!fallback.cell_id && !fallback.cell_name && !fallback.enodeb_id) return null
  return fallback
}

/** lowercase-key → original-key index, built once per file (columns are stable). */
function colsLowerIndex(columns: string[]): Record<string, string> {
  const idx: Record<string, string> = {}
  for (const c of columns) idx[c.toLowerCase().trim()] = c
  return idx
}
function findTimeKey(lower: Record<string, string>): string | undefined {
  return lower['start time'] ?? lower['timestamp'] ?? lower['time'] ?? lower['date']
}

/**
 * Lowercased header names that are never counters. Every spelling the key
 * detection reads (findTimeKey, detectSystem/resolveCell, the eNodeB-file
 * lookups) belongs here: one that is read as identity but missing from this set
 * is ALSO kept as a counter — inherited into cell_counters, summed in the
 * cluster-level export and offered as an auto-KPI (§46). Matching is on the
 * exact name, so a counter that merely contains one of these words stays.
 */
const NON_COUNTER = new Set([
  'start time', 'timestamp', 'time', 'date', 'period(min)', 'period', 'ne name', 'cell', 'cell_id', 'enodeb_id', 'cluster',
  // Huawei PRS exports spell the granularity column with a space.
  'period (min)',
  // 5G (NRDUCELL) / 2G (GCELL) identity columns — these carry cell/eNodeB
  // identity, not measurements, so they must never be treated as counters.
  'nrducell', 'gcell', 'lac', 'ci',
  // eNodeB counter files: `eNodeB ID` / `NE_Name` spellings of the key.
  'enodeb id', 'ne_name',
  // resolveCell's 4G fallback, for cell files without a `Cell` compound column.
  'cell_name', 'cell name', 'local cell id', 'cellid', 'enodebid',
  'enodeb_name', 'enodeb function name', 'cell_type', 'cell fdd tdd indication',
])
const META_FIELDS = new Set([
  'ts', 'cell_name', 'cell_id', 'enodeb_id', 'enodeb_name', 'ne_name', 'cell_type', 'cluster', 'entity_cell', 'entity_enodeb', 'entity_cluster',
])

// Formula/identifier/CSV sanitising and IPC input validation live in
// `security.ts` — see the header there for why the boundary is kept in one
// testable module rather than inline here.

/* ------------------------------------------------------------------ */
/* Cell List index (cluster lookup)                                    */
/* ------------------------------------------------------------------ */

interface CellListRow {
  cell_id: string
  enodeb_id: string
  ne_name: string
  clusters: string[]
  /** Clusters at their original Cluster_1..N column position ('' = blank). */
  clusterSlots?: string[]
}

/**
 * Merge a row's positional cluster slots into an accumulator, keeping column
 * identity: slot i always stays slot i. A second Cell List row for the same
 * cell fills only the slots still empty; a genuinely different value in an
 * already-taken slot is appended after the last slot rather than dropped.
 */
function mergeSlots(map: Map<string, string[]>, key: string, slots: string[]) {
  let acc = map.get(key)
  if (!acc) map.set(key, (acc = []))
  slots.forEach((v, i) => {
    if (!v) return
    while (acc!.length <= i) acc!.push('')
    if (!acc![i]) acc![i] = v
    else if (acc![i] !== v && !acc!.includes(v)) acc!.push(v)
  })
}

function buildCellListIndex(cellList: CellListRow[]) {
  // byCompound: exact (eNodeB ID + Local Cell ID) → clusters, used for cell files.
  // byEnodebId / byNeName: eNodeB-level keys, used only for eNodeB files.
  // (A by-Local-Cell-ID map was removed: that ID is not globally unique.)
  const byCompound = new Map<string, string[]>()
  const byEnodebId = new Map<string, string[]>()
  const byNeName = new Map<string, string[]>()
  // Positional twins of the three maps above: same keys, but the clusters keep
  // the Cluster_N column they came from. Only the raw export reads these — the
  // compact lists still drive membership/aggregation, unchanged.
  const slotsByCompound = new Map<string, string[]>()
  const slotsByEnodebId = new Map<string, string[]>()
  const slotsByNeName = new Map<string, string[]>()
  // How many Cluster_N columns the Cell List defines — the export emits that
  // many columns even if no single cell happens to fill the last one.
  let slotCount = 0
  for (const r of cellList) {
    const cl = (r.clusters ?? []).filter(Boolean)
    if (!cl.length) continue
    // A Cell List parsed by an older renderer has no slots — fall back to the
    // compact list, i.e. exactly the previous behaviour.
    const sl = r.clusterSlots?.length ? r.clusterSlots : cl
    if (sl.length > slotCount) slotCount = sl.length
    if (r.enodeb_id && r.cell_id) {
      byCompound.set(`${r.enodeb_id}|${r.cell_id}`, cl)
      mergeSlots(slotsByCompound, `${r.enodeb_id}|${r.cell_id}`, sl)
    }
    if (r.enodeb_id) {
      byEnodebId.set(r.enodeb_id, cl)
      mergeSlots(slotsByEnodebId, r.enodeb_id, sl)
    }
    if (r.ne_name) {
      byNeName.set(r.ne_name, cl)
      mergeSlots(slotsByNeName, r.ne_name, sl)
    }
  }
  return { byCompound, byEnodebId, byNeName, slotsByCompound, slotsByEnodebId, slotsByNeName, slotCount }
}
// NOTE: cluster lookup is now an EXACT (eNodeB ID + Local Cell ID) match against
// `byCompound` (cells) or `byEnodebId`/`byNeName` (eNodeB files), inlined in
// handleParse. The previous loose fallback chain via Local Cell ID was removed —
// Local Cell IDs are not globally unique and wrongly absorbed unlisted cells.

/* ------------------------------------------------------------------ */
/* Bulk insert (dynamic columns, chunked multi-row INSERT)             */
/* ------------------------------------------------------------------ */

interface ColumnDef {
  name: string
  type: 'DOUBLE' | 'VARCHAR'
}

async function createTable(c: any, table: string, columns: ColumnDef[]) {
  await execP(c, `DROP TABLE IF EXISTS ${table}`)
  const cols = columns.map((col) => `${quoteIdent(col.name)} ${col.type}`).join(', ')
  await execP(c, `CREATE TABLE ${table} (${cols})`)
}

async function insertRows(c: any, table: string, columns: ColumnDef[], rows: Record<string, unknown>[]) {
  if (!rows.length) return
  const C = columns.length
  // DuckDB has no SQLite-style ~999 parameter cap, so batch far larger than the
  // old `900 / C` (which collapsed to ~4 rows/statement for ~200-column data and
  // produced ~100k separate auto-committed INSERTs). Bigger chunks + a single
  // surrounding transaction cut statement count and commits by ~20-100x.
  const rowsPerChunk = Math.max(1, Math.floor(16000 / C))
  const placeholderRow = `(${columns.map(() => '?').join(',')})`
  await execP(c, 'BEGIN TRANSACTION')
  try {
    for (let i = 0; i < rows.length; i += rowsPerChunk) {
      const chunk = rows.slice(i, i + rowsPerChunk)
      const sql = `INSERT INTO ${table} VALUES ${chunk.map(() => placeholderRow).join(',')}`
      const params: unknown[] = []
      for (const row of chunk) {
        for (const col of columns) {
          const v = row[col.name]
          if (col.type === 'DOUBLE') params.push(v == null ? null : v)
          else params.push(v == null ? null : String(v))
        }
      }
      await allP(c, sql, params)
    }
    await execP(c, 'COMMIT')
  } catch (err) {
    await execP(c, 'ROLLBACK').catch(() => {})
    throw err
  }
}

/* ------------------------------------------------------------------ */
/* Module state preserved between IPC calls                            */
/* ------------------------------------------------------------------ */

const state = {
  hasCell: false,
  hasEnodeb: false,
  hasMultiCluster: false,
  counterColumns: [] as string[],
  // Raw-export support: per-table counter sets and full cell↔clusters mapping
  // (cell_counters only stores the *first* cluster, so the raw export needs the
  // complete list to emit Cluster_1..Cluster_N columns).
  cellTableCounters: [] as string[],
  enodebTableCounters: [] as string[],
  // Positional: index i = the Cell List's Cluster_{i+1} column ('' if blank),
  // so the export reproduces that file's own cluster layout.
  cellClusterMap: new Map<string, string[]>(), // `${enodeb_id}|${cell_id}` → cluster slots
  enodebClusterMap: new Map<string, string[]>(), // `${enodeb_id}` → cluster slots
  maxClusterCols: 1,
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:parse                                                  */
/* ------------------------------------------------------------------ */

interface EnrichedRow {
  [k: string]: number | string | null
}

/**
 * Target number of cell values (rows × columns) per enrichment chunk. Sizes the
 * chunks so wide files get proportionally fewer rows per chunk. This is what
 * keeps the JS heap flat on large files: the whole CSV lives in DuckDB
 * (spillable native memory) and only one chunk of raw + enriched rows exists
 * in JS at any moment — the old flow materialised the entire CSV as one giant
 * JS array and OOM-crashed the main process.
 */
const CHUNK_TARGET_VALUES = 2_000_000
const RAW_TABLE = 'raw_import'

/** Import a CSV into a DuckDB staging table instead of the JS heap. `__rn`
 *  provides a stable row order for chunked reads and "last row wins" merging. */
async function importCsv(c: any, filePath: string): Promise<{ columns: string[]; rowCount: number }> {
  const p = filePath.replace(/\\/g, '/').replace(/'/g, "''")
  await execP(c, `DROP TABLE IF EXISTS ${RAW_TABLE}`)
  await execP(
    c,
    `CREATE TEMP TABLE ${RAW_TABLE} AS SELECT row_number() OVER () AS __rn, * FROM read_csv_auto('${p}', header=true, all_varchar=true)`
  )
  const desc = await allP(c, `DESCRIBE ${RAW_TABLE}`)
  const columns = desc.map((d: any) => String(d.column_name)).filter((n) => n !== '__rn')
  const rowCount = Number((await allP(c, `SELECT COUNT(*) AS n FROM ${RAW_TABLE}`))[0]?.n ?? 0)
  return { columns, rowCount }
}

async function dropRawTable(c: any) {
  try {
    await execP(c, `DROP TABLE IF EXISTS ${RAW_TABLE}`)
  } catch {
    /* next resetDb wipes it anyway */
  }
}

/** CSV-escape one staged value: null → unquoted empty (read back as NULL),
 *  '' → `""` (kept as empty string via allow_quoted_nulls=false), and quotes/
 *  commas/newlines quoted per RFC 4180. */
function stageCsvVal(v: unknown): string {
  if (v == null) return ''
  const s = String(v)
  if (s === '') return '""'
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

let stageFileSeq = 0

/**
 * Insert enriched rows into a staging table in chunks, assigning a globally
 * monotonic `seq` (upload order) used by the SQL merge for last-wins dedup.
 * Each chunk is written to a temp CSV and ingested by DuckDB's native reader —
 * ~8× faster than the parameterized multi-VALUES INSERT (measured: 5.7s vs 43s
 * per 100k×65 rows). Explicit `columns={…}` pins names/types (no sniffing).
 */
async function stageRows(c: any, table: string, cols: ColumnDef[], rows: EnrichedRow[], seqRef: { v: number }) {
  if (!rows.length) return
  fs.mkdirSync(SPILL_DIR, { recursive: true })
  const tmp = path.join(SPILL_DIR, `stage_${process.pid}_${++stageFileSeq}.csv`)
  const tmpSql = tmp.replace(/\\/g, '/').replace(/'/g, "''")
  const colSpec = cols.map((col) => `'${col.name.replace(/'/g, "''")}': '${col.type}'`).join(', ')
  const header = cols.map((col) => stageCsvVal(col.name)).join(',')
  const chunk = Math.max(1000, Math.floor(CHUNK_TARGET_VALUES / Math.max(1, cols.length)))
  try {
    for (let i = 0; i < rows.length; i += chunk) {
      const lines = [header]
      for (const r of rows.slice(i, i + chunk)) {
        const seq = ++seqRef.v
        lines.push(cols.map((col) => (col.name === 'seq' ? String(seq) : stageCsvVal(r[col.name]))).join(','))
      }
      fs.writeFileSync(tmp, lines.join('\n'))
      await execP(c, `INSERT INTO ${table} SELECT * FROM read_csv('${tmpSql}', header=true, columns={${colSpec}}, allow_quoted_nulls=false)`)
    }
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* already gone */
    }
  }
}

/* ------------------------------------------------------------------ */
/* Per-file parse cache (incremental re-parse)                         */
/* ------------------------------------------------------------------ */

/** Distinct cell/eNodeB → its full cluster list, replayed at combine time. */
interface ClusterContrib {
  enodeb_id: string
  key2: string // cell_id (cell files) or ne_name (eNodeB files)
  clusters: string[]
  /** Same clusters at their Cluster_1..N column position (raw export). */
  slots: string[]
}
/**
 * Max cached cell-values (rows × columns) per file. Files above this are NOT
 * kept in the incremental-parse cache — they are re-read + re-enriched on every
 * parse instead of pinning the whole dataset in the JS heap (the old unbounded
 * cache was one of the out-of-memory culprits on large raw files).
 */
const CACHE_MAX_VALUES = 2_000_000

const CELL_META: ColumnDef[] = [
  { name: 'ts', type: 'DOUBLE' },
  { name: 'cell_name', type: 'VARCHAR' },
  { name: 'cell_id', type: 'VARCHAR' },
  { name: 'enodeb_id', type: 'VARCHAR' },
  { name: 'enodeb_name', type: 'VARCHAR' },
  { name: 'cell_type', type: 'VARCHAR' },
  { name: 'cluster', type: 'VARCHAR' },
  { name: 'entity_cell', type: 'VARCHAR' },
  { name: 'entity_enodeb', type: 'VARCHAR' },
  { name: 'entity_cluster', type: 'VARCHAR' },
]
const ENB_META: ColumnDef[] = [
  { name: 'ts', type: 'DOUBLE' },
  { name: 'enodeb_id', type: 'VARCHAR' },
  { name: 'ne_name', type: 'VARCHAR' },
  { name: 'cluster', type: 'VARCHAR' },
  { name: 'entity_enodeb', type: 'VARCHAR' },
  { name: 'entity_cluster', type: 'VARCHAR' },
]

/** Staging schema for one file: seq + meta + that file's counter columns. */
function stagingCols(kind: 'cell' | 'enodeb', counterCols: string[]): ColumnDef[] {
  return [
    { name: 'seq', type: 'DOUBLE' },
    ...(kind === 'cell' ? CELL_META : ENB_META),
    ...counterCols.map((n) => ({ name: n, type: 'DOUBLE' as const })),
  ]
}

interface FileParse {
  fileName: string
  columns: string[]
  preview: Record<string, unknown>[]
  /** Enriched rows, kept ONLY for small files (re-staged from cache on the next
   *  parse). null → too large to cache; re-read + re-enriched every parse. */
  rows: EnrichedRow[] | null
  counterCols: string[]
  clusterContribs: ClusterContrib[]
  fMin: number
  fMax: number
  validCount: number
  badTs: number
  badCell: number
  /** false if the CSV could not be read — such results are never cached. */
  ok: boolean
}
interface CacheEntry {
  mtimeMs: number
  size: number
  /** Cluster assignment depends on the Cell List, so its signature gates reuse. */
  cellListSig: string
  kind: 'cell' | 'enodeb'
  data: FileParse
}
/** Keyed by OS path; survives across parses (data lives in JS heap, not DuckDB). */
const fileParseCache = new Map<string, CacheEntry>()

/** Fast 32-bit string hash (djb2) for the Cell List signature. */
function hashStr(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return String(h >>> 0)
}
function statOf(filePath: string): { mtimeMs: number; size: number } | null {
  try {
    const st = fs.statSync(filePath)
    return { mtimeMs: st.mtimeMs, size: st.size }
  } catch {
    return null
  }
}

/**
 * Read + enrich one Cell counter CSV, streaming chunk-by-chunk from a DuckDB
 * import table straight into `stagingTable`. Duplicate-key merging and eNodeB
 * inheritance happen later in SQL (see buildCellMergeSql), so no per-file row
 * map is held in JS. Enriched rows are additionally collected for the parse
 * cache only while the file stays under CACHE_MAX_VALUES.
 */
async function enrichCellFile(
  c: any,
  filePath: string,
  fileName: string,
  idx: ReturnType<typeof buildCellListIndex>,
  hasCellList: boolean,
  logs: LogEntry[],
  emit: (p: number, f: string) => void,
  stagingTable: string,
  seqRef: { v: number },
): Promise<FileParse> {
  let badTs = 0
  let badCell = 0
  let validCount = 0
  let fMin = Infinity
  let fMax = -Infinity
  let columns: string[] = []
  let preview: Record<string, unknown>[] = []
  let ok = true
  let cacheRows: EnrichedRow[] | null = []
  const contribMap = new Map<string, ClusterContrib>()
  const counterColsSet = new Set<string>()
  try {
    emit(2, fileName)
    const imp = await importCsv(c, filePath)
    columns = imp.columns
    emit(20, fileName)
    const lower = colsLowerIndex(columns)
    const timeKey = findTimeKey(lower)
    const neKey = lower['ne name']
    const clusterKey = lower['cluster']
    // Radio technology is fixed per file (4G/5G/2G), detected from its columns.
    const system = detectSystem(lower)
    log(logs, 'info', `${fileName}: detected ${system.toUpperCase()} cell format.`)
    const counterCols = columns.filter((col) => {
      const lc = col.toLowerCase()
      return !NON_COUNTER.has(lc) && !META_FIELDS.has(lc)
    })
    for (const col of counterCols) counterColsSet.add(col)
    const sCols = stagingCols('cell', counterCols)
    await createTable(c, stagingTable, sCols)
    const cacheWeight = counterCols.length + 12
    const chunkRows = Math.max(1000, Math.floor(CHUNK_TARGET_VALUES / Math.max(1, columns.length)))
    for (let off = 0; off < imp.rowCount; off += chunkRows) {
      const raws = await allP(c, `SELECT * FROM ${RAW_TABLE} WHERE __rn > ${off} AND __rn <= ${off + chunkRows} ORDER BY __rn`)
      if (!preview.length) preview = raws.slice(0, 5).map(({ __rn, ...rest }) => rest)
      const out: EnrichedRow[] = []
      for (const raw of raws) {
        const ts = timeKey ? parseTimestamp(raw[timeKey]) : null
        if (ts == null) {
          badTs++
          continue
        }
        const neName = neKey ? String(raw[neKey] ?? '').trim() : ''
        const cell = resolveCell(raw, lower, neName, system)
        if (!cell) {
          badCell++
          continue
        }
        const rowCluster = clusterKey ? String(raw[clusterKey] ?? '').trim() : ''
        const listClusters = hasCellList
          ? idx.byCompound.get(`${cell.enodeb_id}|${cell.cell_id}`) ?? []
          : rowCluster
            ? [rowCluster]
            : []
        const cellCl = listClusters.length ? listClusters : [hasCellList ? OUTSIDE_CLUSTER : ALL_CLUSTER]
        const cluster = cellCl[0]
        const cellKey = `${cell.enodeb_id}|${cell.cell_id}`
        // Positional list for the export's Cluster_1..N columns; falls back to
        // the compact one for cells with no Cell List entry (outside cluster).
        const cellSlots = listClusters.length
          ? idx.slotsByCompound.get(`${cell.enodeb_id}|${cell.cell_id}`) ?? cellCl
          : cellCl
        if (!contribMap.has(cellKey)) contribMap.set(cellKey, { enodeb_id: cell.enodeb_id, key2: cell.cell_id, clusters: cellCl, slots: cellSlots })

        const row: EnrichedRow = {
          ts,
          cell_name: cell.cell_name,
          cell_id: cell.cell_id,
          enodeb_id: cell.enodeb_id,
          enodeb_name: cell.enodeb_name,
          cell_type: cell.cell_type,
          cluster,
          entity_cell: cell.cell_name || cell.cell_id || '(unknown cell)',
          entity_enodeb: cell.enodeb_name || cell.enodeb_id || '(unknown eNodeB)',
          entity_cluster: cluster,
        }
        for (const col of counterCols) row[col] = numOrNull(raw[col])
        out.push(row)
        validCount++
        if (ts < fMin) fMin = ts
        if (ts > fMax) fMax = ts
      }
      await stageRows(c, stagingTable, sCols, out, seqRef)
      if (cacheRows) {
        if ((cacheRows.length + out.length) * cacheWeight > CACHE_MAX_VALUES) cacheRows = null
        else cacheRows.push(...out)
      }
      emit(20 + Math.floor(78 * Math.min(1, (off + chunkRows) / Math.max(1, imp.rowCount))), fileName)
    }
  } catch (err) {
    ok = false
    log(logs, 'error', `${fileName}: failed to read CSV — ${(err as Error).message}`)
  }
  await dropRawTable(c)
  if (badTs) log(logs, 'warning', `${fileName}: ${badTs} rows skipped (unrecognized timestamp).`)
  if (badCell) log(logs, 'warning', `${fileName}: ${badCell} rows skipped (unrecognized Cell column).`)
  log(logs, 'info', `${fileName}: ${validCount} valid Cell rows processed.`)
  if (ok && !cacheRows) log(logs, 'info', `${fileName}: too large for the incremental-parse cache (will re-parse next time).`)
  return {
    fileName,
    columns,
    preview,
    rows: ok ? cacheRows : null,
    counterCols: Array.from(counterColsSet),
    clusterContribs: Array.from(contribMap.values()),
    fMin,
    fMax,
    validCount,
    badTs,
    badCell,
    ok,
  }
}

/** Read + enrich one eNodeB counter CSV — same chunked streaming as enrichCellFile. */
async function enrichEnodebFile(
  c: any,
  filePath: string,
  fileName: string,
  idx: ReturnType<typeof buildCellListIndex>,
  hasCellList: boolean,
  logs: LogEntry[],
  emit: (p: number, f: string) => void,
  stagingTable: string,
  seqRef: { v: number },
): Promise<FileParse> {
  let badTs = 0
  let validCount = 0
  let fMin = Infinity
  let fMax = -Infinity
  let columns: string[] = []
  let preview: Record<string, unknown>[] = []
  let ok = true
  let cacheRows: EnrichedRow[] | null = []
  const contribMap = new Map<string, ClusterContrib>()
  const counterColsSet = new Set<string>()
  try {
    emit(2, fileName)
    const imp = await importCsv(c, filePath)
    columns = imp.columns
    emit(20, fileName)
    const lower = colsLowerIndex(columns)
    const timeKey = findTimeKey(lower)
    const enbKey = lower['enodeb id'] ?? lower['enodeb_id']
    const neKey = lower['ne name'] ?? lower['ne_name']
    const clusterKey = lower['cluster']
    const counterCols = columns.filter((col) => {
      const lc = col.toLowerCase()
      return !NON_COUNTER.has(lc) && !META_FIELDS.has(lc)
    })
    for (const col of counterCols) counterColsSet.add(col)
    const sCols = stagingCols('enodeb', counterCols)
    await createTable(c, stagingTable, sCols)
    const cacheWeight = counterCols.length + 8
    const chunkRows = Math.max(1000, Math.floor(CHUNK_TARGET_VALUES / Math.max(1, columns.length)))
    for (let off = 0; off < imp.rowCount; off += chunkRows) {
      const raws = await allP(c, `SELECT * FROM ${RAW_TABLE} WHERE __rn > ${off} AND __rn <= ${off + chunkRows} ORDER BY __rn`)
      if (!preview.length) preview = raws.slice(0, 5).map(({ __rn, ...rest }) => rest)
      const out: EnrichedRow[] = []
      for (const raw of raws) {
        const ts = timeKey ? parseTimestamp(raw[timeKey]) : null
        if (ts == null) {
          badTs++
          continue
        }
        const enodeb_id = enbKey ? String(raw[enbKey] ?? '').trim() : ''
        const ne_name = neKey ? String(raw[neKey] ?? '').trim() : ''
        const rowCluster = clusterKey ? String(raw[clusterKey] ?? '').trim() : ''
        const listClusters = hasCellList
          ? idx.byEnodebId.get(enodeb_id) || idx.byNeName.get(ne_name) || []
          : rowCluster
            ? [rowCluster]
            : []
        const enbCl = listClusters.length ? listClusters : [hasCellList ? OUTSIDE_CLUSTER : ALL_CLUSTER]
        const cluster = enbCl[0]
        const enbSlots = listClusters.length
          ? idx.slotsByEnodebId.get(enodeb_id) ?? idx.slotsByNeName.get(ne_name) ?? enbCl
          : enbCl
        if (!contribMap.has(enodeb_id)) contribMap.set(enodeb_id, { enodeb_id, key2: ne_name, clusters: enbCl, slots: enbSlots })

        const row: EnrichedRow = {
          ts,
          enodeb_id,
          ne_name,
          cluster,
          entity_enodeb: ne_name || enodeb_id || '(unknown eNodeB)',
          entity_cluster: cluster,
        }
        for (const col of counterCols) row[col] = numOrNull(raw[col])
        out.push(row)
        validCount++
        if (ts < fMin) fMin = ts
        if (ts > fMax) fMax = ts
      }
      await stageRows(c, stagingTable, sCols, out, seqRef)
      if (cacheRows) {
        if ((cacheRows.length + out.length) * cacheWeight > CACHE_MAX_VALUES) cacheRows = null
        else cacheRows.push(...out)
      }
      emit(20 + Math.floor(78 * Math.min(1, (off + chunkRows) / Math.max(1, imp.rowCount))), fileName)
    }
  } catch (err) {
    ok = false
    log(logs, 'error', `${fileName}: failed to read CSV — ${(err as Error).message}`)
  }
  await dropRawTable(c)
  if (badTs) log(logs, 'warning', `${fileName}: ${badTs} rows skipped (unrecognized timestamp).`)
  log(logs, 'info', `${fileName}: ${validCount} valid eNodeB rows processed.`)
  if (ok && !cacheRows) log(logs, 'info', `${fileName}: too large for the incremental-parse cache (will re-parse next time).`)
  return {
    fileName,
    columns,
    preview,
    rows: ok ? cacheRows : null,
    counterCols: Array.from(counterColsSet),
    clusterContribs: Array.from(contribMap.values()),
    fMin,
    fMax,
    validCount,
    badTs,
    badCell: 0,
    ok,
  }
}

/**
 * Resolve one counter file to its parsed result, reusing the cache when the file
 * is unchanged (same path + mtime + size) and the Cell List signature matches.
 * This is what lets an already-parsed file be skipped when a *different* file is
 * re-uploaded (the user's incremental-parse scenario).
 */
async function getFileParse(
  c: any,
  kind: 'cell' | 'enodeb',
  filePath: string,
  idx: ReturnType<typeof buildCellListIndex>,
  hasCellList: boolean,
  cellListSig: string,
  logs: LogEntry[],
  emit: (p: number, f: string) => void,
  stagingTable: string,
  seqRef: { v: number },
): Promise<FileParse> {
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath
  const st = statOf(filePath)
  const cached = fileParseCache.get(filePath)
  if (
    st &&
    cached &&
    cached.kind === kind &&
    cached.mtimeMs === st.mtimeMs &&
    cached.size === st.size &&
    cached.cellListSig === cellListSig &&
    cached.data.rows
  ) {
    // Cache hit: skip CSV read + enrichment, just re-stage the cached rows
    // (DuckDB was reset, so the staging table must be rebuilt each parse).
    const sCols = stagingCols(kind, cached.data.counterCols)
    await createTable(c, stagingTable, sCols)
    await stageRows(c, stagingTable, sCols, cached.data.rows, seqRef)
    emit(100, fileName)
    log(logs, 'info', `${fileName}: served from cache (not re-parsed).`)
    return cached.data
  }
  const data =
    kind === 'cell'
      ? await enrichCellFile(c, filePath, fileName, idx, hasCellList, logs, emit, stagingTable, seqRef)
      : await enrichEnodebFile(c, filePath, fileName, idx, hasCellList, logs, emit, stagingTable, seqRef)
  emit(100, fileName)
  // Only small files are cached (rows non-null); large ones re-parse next time
  // rather than pinning the whole dataset in the JS heap.
  if (st && data.ok && data.rows) fileParseCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, cellListSig, kind, data })
  else fileParseCache.delete(filePath)
  return data
}

/* ------------------------------------------------------------------ */
/* SQL merge of staged files (replaces the old in-JS combine step)     */
/* ------------------------------------------------------------------ */

interface StagedFile {
  table: string
  cols: Set<string>
}

/** UNION ALL over the per-file staging tables, padding counters a file lacks
 *  with typed NULLs so every branch exposes the same column list. */
function unionStagingSql(kind: 'cell' | 'enodeb', files: StagedFile[], counters: string[]): string {
  const meta = (kind === 'cell' ? CELL_META : ENB_META).map((m) => quoteIdent(m.name)).join(', ')
  return files
    .map((f, i) => {
      const cs = counters
        .map((cn) => (f.cols.has(cn) ? quoteIdent(cn) : `CAST(NULL AS DOUBLE) AS ${quoteIdent(cn)}`))
        .join(', ')
      return `SELECT ${i} AS file_idx, seq, ${meta}${cs ? ', ' + cs : ''} FROM ${f.table}`
    })
    .join(' UNION ALL ')
}

/** Indexes of the files whose CSV contains this counter column. */
function filesWith(files: StagedFile[], counter: string): number[] {
  const out: number[] = []
  files.forEach((f, i) => {
    if (f.cols.has(counter)) out.push(i)
  })
  return out
}

/**
 * Merged value of one counter for a (key) group: the row with the highest seq
 * among files that contain the column wins — even when its value is NULL. This
 * mirrors the old JS combine (`existing[col] = row[col]` overwrites per file in
 * upload order). The `{'v': …}` struct wrapper is what lets arg_max return that
 * row's value instead of skipping NULLs (verified against DuckDB v1.4.4).
 */
function mergedCounterExpr(counter: string, fileIdxs: number[], alias: string): string {
  return `(arg_max({'v': ${quoteIdent(counter)}}, seq) FILTER (WHERE file_idx IN (${fileIdxs.join(',')}))).v AS ${quoteIdent(alias)}`
}

/** 1 when any file containing this counter has a row in the group (i.e. the old
 *  JS row property was SET, possibly to null) — NULL otherwise (→ inherit). */
function setFlagExpr(fileIdxs: number[], alias: string): string {
  return `MAX(CASE WHEN file_idx IN (${fileIdxs.join(',')}) THEN 1 END) AS ${quoteIdent(alias)}`
}

/** First-seen (lowest seq) value — old combine kept meta from the first row. */
function firstMetaExpr(name: string): string {
  return `(arg_min({'v': ${quoteIdent(name)}}, seq)).v AS ${quoteIdent(name)}`
}

function buildEnodebMergeSql(files: StagedFile[], counters: string[]): string {
  const metaSel = ['ne_name', 'cluster', 'entity_enodeb', 'entity_cluster'].map(firstMetaExpr)
  const counterSel = counters.map((cn) => mergedCounterExpr(cn, filesWith(files, cn), cn))
  return `CREATE TABLE enodeb_counters AS
    SELECT ts, enodeb_id, ${[...metaSel, ...counterSel].join(', ')}
    FROM (${unionStagingSql('enodeb', files, counters)})
    GROUP BY enodeb_id, ts`
}

/**
 * Final cell_counters: per (enodeb_id, cell_id, ts) group, first-seen meta,
 * last-file-wins counters, and eNodeB→cell inheritance for counters no cell
 * file set (JS used `cell[k] === undefined`; here a NULL set-flag) via a
 * LEFT JOIN on enodeb_id + floored hour — same key as the old JS map.
 */
function buildCellMergeSql(
  files: StagedFile[],
  cellCounters: string[],
  enbCounters: string[],
  allCounters: string[],
  hasEnodebStage: boolean,
): string {
  const inherit = hasEnodebStage && enbCounters.length > 0
  const enbSet = new Set(enbCounters)
  const cellIdx = new Map(cellCounters.map((cn, i) => [cn, i]))
  const metaSel = ['cell_name', 'enodeb_name', 'cell_type', 'cluster', 'entity_cell', 'entity_enodeb', 'entity_cluster'].map(firstMetaExpr)
  const flagValSel = cellCounters.flatMap((cn, i) => {
    const fi = filesWith(files, cn)
    return [setFlagExpr(fi, `__s${i}`), mergedCounterExpr(cn, fi, `__v${i}`)]
  })
  const g = `SELECT enodeb_id, cell_id, ts, ${[...metaSel, ...flagValSel].join(', ')}
    FROM (${unionStagingSql('cell', files, cellCounters)})
    GROUP BY enodeb_id, cell_id, ts`
  const eh = inherit
    ? `, eh AS (SELECT enodeb_id, FLOOR(ts / 3600000) * 3600000 AS tsh,
        ${enbCounters.map((cn) => `(arg_max({'v': ${quoteIdent(cn)}}, ts)).v AS ${quoteIdent(cn)}`).join(', ')}
        FROM enodeb_counters GROUP BY enodeb_id, FLOOR(ts / 3600000) * 3600000)`
    : ''
  const outCounters = allCounters.map((cn) => {
    const q = quoteIdent(cn)
    const i = cellIdx.get(cn)
    if (i !== undefined && enbSet.has(cn) && inherit)
      return `CASE WHEN g.${quoteIdent(`__s${i}`)} = 1 THEN g.${quoteIdent(`__v${i}`)} ELSE e.${q} END AS ${q}`
    if (i !== undefined) return `g.${quoteIdent(`__v${i}`)} AS ${q}`
    if (enbSet.has(cn) && inherit) return `e.${q} AS ${q}`
    return `CAST(NULL AS DOUBLE) AS ${q}`
  })
  const metaOut = CELL_META.map((m) => `g.${quoteIdent(m.name)}`).join(', ')
  return `CREATE TABLE cell_counters AS WITH g AS (${g})${eh}
    SELECT ${metaOut}${outCounters.length ? ', ' + outCounters.join(', ') : ''}
    FROM g${inherit ? ` LEFT JOIN eh e ON g.enodeb_id = e.enodeb_id AND FLOOR(g.ts / 3600000) * 3600000 = e.tsh` : ''}`
}

async function handleParse(event: IpcMainInvokeEvent, req: {
  requestId: string
  cellFilePaths: string[]
  enodebFilePaths: string[]
  cellList: CellListRow[]
}) {
  const logs: LogEntry[] = []
  // Every counter file must be a path the user authorised via a native dialog
  // (or the demo temp file); a compromised renderer cannot make DuckDB read an
  // arbitrary local CSV it never picked.
  for (const p of [...(req.cellFilePaths ?? []), ...(req.enodebFilePaths ?? [])]) assertAuthorizedPath(p)
  const c = resetDb()
  const idx = buildCellListIndex(req.cellList ?? [])
  // When a Cell List is loaded it is the sole source of truth for cluster
  // membership (exact match). Only when none is provided do we fall back to the
  // counter CSV's own `cluster` column.
  const hasCellList = (req.cellList?.length ?? 0) > 0
  // Cluster assignment depends on the Cell List, so changing it invalidates every
  // cached file; an unchanged Cell List keeps prior files cached.
  const cellListSig = hashStr(JSON.stringify(req.cellList ?? []))

  // Drop cache entries for files no longer referenced (removed/replaced).
  const activePaths = new Set([...req.cellFilePaths, ...req.enodebFilePaths])
  for (const k of Array.from(fileParseCache.keys())) if (!activePaths.has(k)) fileParseCache.delete(k)

  const emit = (progress: number, fileName: string) =>
    event.sender.send('kpi:parseProgress', { progress, fileName })

  const cellCounterCols = new Set<string>()
  const enodebCounterCols = new Set<string>()
  const clusters = new Set<string>()
  const enodebs = new Set<string>()
  const cells = new Set<string>()
  const cellMeta: unknown[] = []
  const enodebMeta: unknown[] = []
  let globalMin = Infinity
  let globalMax = -Infinity

  // Cell↔cluster mapping (for multi-cluster JOIN) + per-cell distinct tracking.
  const cellClusters: { enodeb_id: string; cell_id: string; cluster: string }[] = []
  const ccSeen = new Set<string>()
  const cellClusterSet = new Map<string, Set<string>>()
  // Positional twin of cellClusterSet, keyed the same way — feeds the raw
  // export's Cluster_1..N columns (membership below stays order-insensitive).
  const cellSlotMap = new Map<string, string[]>()
  state.hasMultiCluster = false
  const addCellCluster = (enodeb_id: string, cell_id: string, cluster: string) => {
    if (!cluster) return
    clusters.add(cluster)
    const cellKey = `${enodeb_id}|${cell_id}`
    let set = cellClusterSet.get(cellKey)
    if (!set) cellClusterSet.set(cellKey, (set = new Set()))
    set.add(cluster)
    if (set.size > 1) state.hasMultiCluster = true
    const key = `${cellKey}|${cluster}`
    if (ccSeen.has(key)) return
    ccSeen.add(key)
    cellClusters.push({ enodeb_id, cell_id, cluster })
  }
  for (const r of req.cellList ?? []) {
    for (const cl of r.clusters ?? []) addCellCluster(r.enodeb_id, r.cell_id, cl)
    mergeSlots(cellSlotMap, `${r.enodeb_id}|${r.cell_id}`, r.clusterSlots?.length ? r.clusterSlots : r.clusters ?? [])
  }

  // ---- Cell counter files (each streamed into its own staging table; the
  // ---- merge/dedup/inheritance happens in SQL over those tables) ----
  const seqRef = { v: 0 }
  const cellStaged: StagedFile[] = []
  for (let i = 0; i < req.cellFilePaths.length; i++) {
    const filePath = req.cellFilePaths[i]
    const table = `stg_cell_${i}`
    const fr = await getFileParse(c, 'cell', filePath, idx, hasCellList, cellListSig, logs, emit, table, seqRef)
    if (fr.ok) cellStaged.push({ table, cols: new Set(fr.counterCols) })
    for (const col of fr.counterCols) cellCounterCols.add(col)
    for (const ct of fr.clusterContribs) {
      for (const cl of ct.clusters) addCellCluster(ct.enodeb_id, ct.key2, cl)
      mergeSlots(cellSlotMap, `${ct.enodeb_id}|${ct.key2}`, ct.slots?.length ? ct.slots : ct.clusters)
    }
    if (fr.fMin < globalMin) globalMin = fr.fMin
    if (fr.fMax > globalMax) globalMax = fr.fMax
    cellMeta.push({
      fileName: fr.fileName,
      rowCount: fr.validCount,
      columns: fr.columns,
      preview: fr.preview,
      minTs: Number.isFinite(fr.fMin) ? fr.fMin : null,
      maxTs: Number.isFinite(fr.fMax) ? fr.fMax : null,
    })
  }

  // ---- eNodeB counter files (each streamed into its own staging table) ----
  const enbStaged: StagedFile[] = []
  // All clusters seen per eNodeB (for the raw export's Cluster_1..N columns).
  const enbClusterSet = new Map<string, Set<string>>()
  const enbSlotMap = new Map<string, string[]>()
  for (let i = 0; i < req.enodebFilePaths.length; i++) {
    const filePath = req.enodebFilePaths[i]
    const table = `stg_enb_${i}`
    const fr = await getFileParse(c, 'enodeb', filePath, idx, hasCellList, cellListSig, logs, emit, table, seqRef)
    if (fr.ok) enbStaged.push({ table, cols: new Set(fr.counterCols) })
    for (const col of fr.counterCols) enodebCounterCols.add(col)
    for (const ct of fr.clusterContribs) {
      let eset = enbClusterSet.get(ct.enodeb_id)
      if (!eset) enbClusterSet.set(ct.enodeb_id, (eset = new Set()))
      for (const cl of ct.clusters) {
        clusters.add(cl)
        eset.add(cl)
      }
      mergeSlots(enbSlotMap, ct.enodeb_id, ct.slots?.length ? ct.slots : ct.clusters)
    }
    if (fr.fMin < globalMin) globalMin = fr.fMin
    if (fr.fMax > globalMax) globalMax = fr.fMax
    enodebMeta.push({
      fileName: fr.fileName,
      rowCount: fr.validCount,
      columns: fr.columns,
      preview: fr.preview,
      minTs: Number.isFinite(fr.fMin) ? fr.fMin : null,
      maxTs: Number.isFinite(fr.fMax) ? fr.fMax : null,
    })
  }

  // ---- Build final tables in SQL: dedup within a file (last row wins), merge
  // ---- across files (last file wins per counter), eNodeB→cell inheritance.
  // ---- Nothing row-shaped is held in the JS heap here.
  const counterColumns = Array.from(new Set([...cellCounterCols, ...enodebCounterCols])).sort()
  state.counterColumns = counterColumns

  // Persist raw-export lookups (counter sets per table + full cluster lists).
  state.cellTableCounters = counterColumns
  state.enodebTableCounters = Array.from(enodebCounterCols).sort()
  // Export lookups are the POSITIONAL maps: a cell with clusters only in the
  // Cell List's Cluster_3 and Cluster_5 columns must export them there, not
  // compacted into Cluster_1/Cluster_2. Cells absent from both maps (outside
  // every cluster) fall back to the membership set so nothing regresses.
  state.cellClusterMap = new Map(
    Array.from(cellClusterSet, ([k, v]) => [k, cellSlotMap.get(k) ?? Array.from(v)])
  )
  state.enodebClusterMap = new Map(
    Array.from(enbClusterSet, ([k, v]) => [k, enbSlotMap.get(k) ?? Array.from(v)])
  )
  // One export column per Cluster_N column the Cell List defines (clamped 1..5),
  // widened if a merge pushed an extra distinct cluster past the last slot.
  let maxCl = idx.slotCount || 1
  for (const v of state.cellClusterMap.values()) if (v.length > maxCl) maxCl = v.length
  for (const v of state.enodebClusterMap.values()) if (v.length > maxCl) maxCl = v.length
  state.maxClusterCols = Math.min(Math.max(maxCl, 1), 5)

  const cellCountersSorted = Array.from(cellCounterCols).sort()
  const enbCountersSorted = Array.from(enodebCounterCols).sort()
  const cellColumns: ColumnDef[] = [
    ...CELL_META,
    ...counterColumns.map((n) => ({ name: n, type: 'DOUBLE' as const })),
  ]
  const enbColumns: ColumnDef[] = [
    ...ENB_META,
    ...enbCountersSorted.map((n) => ({ name: n, type: 'DOUBLE' as const })),
  ]

  // enodeb_counters first — the cell merge's inheritance JOIN reads from it.
  await execP(c, 'DROP TABLE IF EXISTS enodeb_counters')
  if (enbStaged.length) await execP(c, buildEnodebMergeSql(enbStaged, enbCountersSorted))
  else await createTable(c, 'enodeb_counters', enbColumns)

  await execP(c, 'DROP TABLE IF EXISTS cell_counters')
  if (cellStaged.length) {
    await execP(c, buildCellMergeSql(cellStaged, cellCountersSorted, enbCountersSorted, counterColumns, enbStaged.length > 0))
  } else {
    await createTable(c, 'cell_counters', cellColumns)
  }

  // Staging tables served their purpose — free the native memory now.
  for (let i = 0; i < req.cellFilePaths.length; i++) await execP(c, `DROP TABLE IF EXISTS stg_cell_${i}`)
  for (let i = 0; i < req.enodebFilePaths.length; i++) await execP(c, `DROP TABLE IF EXISTS stg_enb_${i}`)

  const cellRowCount = Number((await allP(c, 'SELECT COUNT(*) AS n FROM cell_counters'))[0]?.n ?? 0)
  const enbRowCount = Number((await allP(c, 'SELECT COUNT(*) AS n FROM enodeb_counters'))[0]?.n ?? 0)
  state.hasCell = cellRowCount > 0
  state.hasEnodeb = enbRowCount > 0

  if (cellRowCount && enbRowCount) {
    const m = await allP(
      c,
      `SELECT COUNT(*) AS n FROM cell_counters co WHERE EXISTS (
         SELECT 1 FROM enodeb_counters e
         WHERE e.enodeb_id = co.enodeb_id
           AND FLOOR(e.ts / 3600000) * 3600000 = FLOOR(co.ts / 3600000) * 3600000)`
    )
    const merged = Number(m[0]?.n ?? 0)
    if (merged) log(logs, 'info', `eNodeB counter inheritance applied to ${merged} Cell rows.`)
  }

  // cell_clusters only needed for the multi-cluster JOIN path.
  await createTable(c, 'cell_clusters', [
    { name: 'enodeb_id', type: 'VARCHAR' },
    { name: 'cell_id', type: 'VARCHAR' },
    { name: 'cluster', type: 'VARCHAR' },
  ])
  if (state.hasMultiCluster) {
    await insertRows(c, 'cell_clusters', [
      { name: 'enodeb_id', type: 'VARCHAR' },
      { name: 'cell_id', type: 'VARCHAR' },
      { name: 'cluster', type: 'VARCHAR' },
    ], cellClusters)
  }

  // Unique cells per cluster (cells that actually appear in the data). With
  // multi-cluster membership a cell counts toward every cluster it belongs to,
  // so use the cell_clusters JOIN; otherwise entity_cluster (first/only cluster).
  const clusterCellCounts: Record<string, number> = {}
  if (state.hasCell) {
    const rows = state.hasMultiCluster
      ? await allP(c, `SELECT cc.cluster AS cl, COUNT(DISTINCT co.entity_cell) AS n
                       FROM cell_counters co JOIN cell_clusters cc
                         ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id
                       GROUP BY cc.cluster`)
      : await allP(c, `SELECT entity_cluster AS cl, COUNT(DISTINCT entity_cell) AS n
                       FROM cell_counters GROUP BY entity_cluster`)
    for (const r of rows) clusterCellCounts[String(r.cl)] = Number(r.n)
  }

  // Entity pickers (Scope lists) — distinct labels straight from the tables.
  if (cellRowCount) {
    for (const r of await allP(c, 'SELECT DISTINCT entity_cell AS ec, entity_enodeb AS ee FROM cell_counters')) {
      cells.add(String(r.ec))
      enodebs.add(String(r.ee))
    }
  }
  if (enbRowCount) {
    for (const r of await allP(c, 'SELECT DISTINCT entity_enodeb AS ee FROM enodeb_counters')) enodebs.add(String(r.ee))
  }

  // entity_cell → every cluster it belongs to (for the cell-scope cluster
  // filter in the sidebar). Uses the full per-cell cluster sets, so a cell in
  // multiple clusters is offered under each of them.
  const entCl = new Map<string, Set<string>>()
  if (cellRowCount) {
    for (const row of await allP(c, 'SELECT DISTINCT entity_cell, enodeb_id, cell_id, cluster FROM cell_counters')) {
      const ent = String(row.entity_cell)
      let set = entCl.get(ent)
      if (!set) entCl.set(ent, (set = new Set()))
      const cls = cellClusterSet.get(`${row.enodeb_id}|${row.cell_id}`)
      if (cls) for (const cl of cls) set.add(cl)
      else if (row.cluster) set.add(String(row.cluster))
    }
  }
  const cellClusterIndex: Record<string, string[]> = {}
  for (const [ent, set] of entCl) cellClusterIndex[ent] = Array.from(set).sort()

  return {
    cellMeta,
    enodebMeta,
    counterColumns,
    clusters: Array.from(clusters).sort(),
    enodebs: Array.from(enodebs).sort(),
    cells: Array.from(cells).sort(),
    clusterCellCounts,
    cellClusterIndex,
    rowCount: cellRowCount + enbRowCount,
    minTs: Number.isFinite(globalMin) ? globalMin : null,
    maxTs: Number.isFinite(globalMax) ? globalMax : null,
    logs,
  }
}

/* ------------------------------------------------------------------ */
/* Query context (mirrors buildCtx in the web worker)                  */
/* ------------------------------------------------------------------ */

interface QueryCtx {
  from: string
  tsCol: string
  clusterCol: string
  entityCol: string // "" for scope=all
  /**
   * The finest entity BELOW a cluster: the population a distribution roll-up
   * (§41) is taken over. `entity_cell` wherever cell data exists, `entity_enodeb`
   * when only an eNodeB file was loaded — in both cases "one member, one vote".
   */
  memberCol: string
}

function buildCtx(scope: ScopeFilter, cluster: string): QueryCtx {
  const clusterActive = !!cluster && cluster !== 'all'

  if (scope === 'enodeb' && state.hasEnodeb) {
    return { from: 'enodeb_counters', tsCol: 'ts', clusterCol: 'cluster', entityCol: 'entity_enodeb', memberCol: 'entity_enodeb' }
  }
  if (!state.hasCell) {
    const entityCol = scope === 'enodeb' ? 'entity_enodeb' : scope === 'cluster' ? 'entity_cluster' : ''
    return { from: 'enodeb_counters', tsCol: 'ts', clusterCol: 'cluster', entityCol, memberCol: 'entity_enodeb' }
  }
  if ((scope === 'cluster' || clusterActive) && state.hasMultiCluster) {
    const entityCol =
      scope === 'cluster' ? 'cc.cluster' : scope === 'cell' ? 'co.entity_cell' : scope === 'enodeb' ? 'co.entity_enodeb' : ''
    return {
      from: 'cell_counters co JOIN cell_clusters cc ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id',
      tsCol: 'co.ts',
      clusterCol: 'cc.cluster',
      entityCol,
      // Grouped alongside `cc.cluster`, so a cell in two clusters votes in both.
      memberCol: 'co.entity_cell',
    }
  }
  const entityCol =
    scope === 'cell' ? 'entity_cell' : scope === 'enodeb' ? 'entity_enodeb' : scope === 'cluster' ? 'entity_cluster' : ''
  return { from: 'cell_counters', tsCol: 'ts', clusterCol: 'cluster', entityCol, memberCol: 'entity_cell' }
}

function whereClause(
  ctx: QueryCtx,
  win: { startTs: number; endTs: number },
  cluster: string,
  scope: ScopeFilter,
  scopeSel: string[],
  tsFilter?: number[] | null
): string {
  const parts = [`${ctx.tsCol} >= ${win.startTs}`, `${ctx.tsCol} < ${win.endTs}`]
  if (cluster && cluster !== 'all') parts.push(`${ctx.clusterCol} = ${sqlStr(cluster)}`)
  if (scope !== 'all' && scopeSel.length && ctx.entityCol) {
    parts.push(`${ctx.entityCol} IN (${scopeSel.map(sqlStr).join(',')})`)
  }
  // Busy-hour restriction: only the chosen peak hours (epoch-ms, per day). An
  // empty list means "no busy hour found" → match nothing (NOT all rows).
  if (tsFilter) {
    parts.push(tsFilter.length ? `${ctx.tsCol} IN (${tsFilter.join(',')})` : '1 = 0')
  }
  return parts.join(' AND ')
}

interface KpiFormula {
  kpi_id: string
  display_name: string
  unit: string
  direction: 'UP' | 'DOWN'
  order: number
  sql_formula: string
  /** Stay on the weighted total even under a distribution roll-up (§41). */
  weighted?: boolean
}
function kpiSelectExprs(kpis: KpiFormula[]): string {
  return kpis
    .map((k, i) => {
      const q = autoQuoteFormula(k.sql_formula, state.counterColumns)
      // A rejected formula becomes NULL (empty KPI) instead of injected SQL. The
      // `k${i}` index is preserved so callers reading row[`k${i}`] stay aligned.
      return isSafeQuotedFormula(q) ? `(${q}) AS k${i}` : `NULL AS k${i}`
    })
    .join(', ')
}

/* ------------------------------------------------------------------ */
/* Cluster roll-up: distribution across members instead of one pooled  */
/* total (§41)                                                          */
/* ------------------------------------------------------------------ */

/**
 * Does this query run the two-level roll-up?
 *
 * Only at `scope='cluster'`: a cluster is the one level with a population of
 * members underneath it worth describing by a distribution. At cell scope the
 * row IS the member, and at `all` there is no grouping to speak of.
 */
function rollupActive(scope: ScopeFilter, rollup: ClusterRollup): boolean {
  return scope === 'cluster' && rollup !== 'weighted'
}

/**
 * Split the KPIs into the ones the distribution applies to and the ones pinned
 * to the weighted total (volume KPIs — see `KpiFormula.weighted`). The two halves
 * run as separate queries and merge on `kpi_id`: once the inner level has
 * collapsed each member to one value, there is no way to recover a correct
 * weighted ratio from it, so they cannot share a pass.
 */
function splitByRollup(kpis: KpiFormula[]): { dist: KpiFormula[]; wtd: KpiFormula[] } {
  const dist: KpiFormula[] = []
  const wtd: KpiFormula[] = []
  for (const k of kpis) (k.weighted ? wtd : dist).push(k)
  return { dist, wtd }
}

/** Outer select list for a roll-up: `median(k0) AS k0, quantile_cont(k1, 0.1) AS k1, …` */
function rollupSelectExprs(kpis: KpiFormula[], rollup: ClusterRollup): string {
  return kpis.map((_k, i) => `${rollupExpr(rollup, `k${i}`)} AS k${i}`).join(', ')
}

/**
 * The inner half of a roll-up: the user's formula evaluated once per member
 * (plus whatever extra grouping key the caller needs, e.g. the entity or the
 * hour). Identical to the flat path except for the added GROUP BY column — the
 * formula still goes through `autoQuoteFormula` + `isSafeQuotedFormula`.
 */
function memberCte(ctx: QueryCtx, where: string, kpis: KpiFormula[], extra: { expr: string; alias: string }[]): string {
  const cols = [...extra.map((e) => `${e.expr} AS ${e.alias}`), `${ctx.memberCol} AS __m`]
  const keys = [...extra.map((e) => e.expr), ctx.memberCol]
  return `SELECT ${cols.join(', ')}, ${kpiSelectExprs(kpis)} FROM ${ctx.from} WHERE ${where} GROUP BY ${keys.join(', ')}`
}

/** Display names of KPIs whose formula was rejected by the allowlist (for logs). */
function blockedKpiNames(kpis: KpiFormula[]): string[] {
  const out: string[] = []
  for (const k of kpis) {
    if (!isSafeQuotedFormula(autoQuoteFormula(k.sql_formula, state.counterColumns))) {
      out.push(k.display_name || k.kpi_id)
    }
  }
  return out
}

/**
 * Aggregate every KPI by scope entity for one window.
 *
 * `values` is Map<kpiId, Map<entity, val>>. `counts` is Map<entity, members> and
 * is only populated under a distribution roll-up, where the reader needs to know
 * how many cells the median/percentile was taken over.
 */
async function aggregateEntity(
  c: any,
  scope: ScopeFilter,
  scopeSel: string[],
  cluster: string,
  kpis: KpiFormula[],
  win: { startTs: number; endTs: number },
  tsFilter?: number[] | null,
  rollup: ClusterRollup = 'weighted'
): Promise<{ values: Map<string, Map<string, number | null>>; counts: Map<string, number> }> {
  const values = new Map<string, Map<string, number | null>>()
  const counts = new Map<string, number>()
  for (const k of kpis) values.set(k.kpi_id, new Map())
  if (!kpis.length) return { values, counts }
  const ctx = buildCtx(scope, cluster)
  const where = whereClause(ctx, win, cluster, scope, scopeSel, tsFilter)

  const dist = rollupActive(scope, rollup) ? splitByRollup(kpis) : { dist: [], wtd: kpis }

  // Flat (weighted) pass — the pre-§41 query, unchanged.
  if (dist.wtd.length) {
    const exprs = kpiSelectExprs(dist.wtd)
    if (scope === 'all' || !ctx.entityCol) {
      const rows = await allP(c, `SELECT ${exprs} FROM ${ctx.from} WHERE ${where}`)
      const row = rows[0] ?? {}
      dist.wtd.forEach((k, i) => values.get(k.kpi_id)!.set('ALL', cleanNumber(row[`k${i}`])))
    } else {
      const rows = await allP(c, `SELECT ${ctx.entityCol} AS entity, ${exprs} FROM ${ctx.from} WHERE ${where} GROUP BY ${ctx.entityCol}`)
      for (const row of rows) {
        const entity = String(row.entity)
        dist.wtd.forEach((k, i) => values.get(k.kpi_id)!.set(entity, cleanNumber(row[`k${i}`])))
      }
    }
  }

  // Distribution pass — KPI per member first, statistic across members second.
  if (dist.dist.length) {
    const cte = memberCte(ctx, where, dist.dist, [{ expr: ctx.entityCol, alias: '__e' }])
    const rows = await allP(
      c,
      `WITH m AS (${cte}) SELECT __e AS entity, count(*) AS __n, ${rollupSelectExprs(dist.dist, rollup)} FROM m GROUP BY __e`
    )
    for (const row of rows) {
      const entity = String(row.entity)
      counts.set(entity, Number(row.__n))
      dist.dist.forEach((k, i) => values.get(k.kpi_id)!.set(entity, cleanNumber(row[`k${i}`])))
    }
  }
  return { values, counts }
}

/**
 * Per-hour aggregate of every KPI across the (filtered) scope → Map<kpiId, Map<ts,val>>.
 *
 * Under a distribution roll-up each point is the statistic across the members
 * that had a row in THAT hour — the hourly analogue of the table's per-window
 * figure, so the line and the row it summarises stay the same kind of number.
 */
async function aggregateHour(c: any, scope: ScopeFilter, scopeSel: string[], cluster: string, kpis: KpiFormula[], win: { startTs: number; endTs: number }, tsFilter?: number[] | null, rollup: ClusterRollup = 'weighted'): Promise<Map<string, Map<number, number | null>>> {
  const result = new Map<string, Map<number, number | null>>()
  for (const k of kpis) result.set(k.kpi_id, new Map())
  if (!kpis.length) return result
  const ctx = buildCtx(scope, cluster)
  const where = whereClause(ctx, win, cluster, scope, scopeSel, tsFilter)
  const split = rollupActive(scope, rollup) ? splitByRollup(kpis) : { dist: [], wtd: kpis }

  if (split.wtd.length) {
    const exprs = kpiSelectExprs(split.wtd)
    const rows = await allP(c, `SELECT ${ctx.tsCol} AS t, ${exprs} FROM ${ctx.from} WHERE ${where} GROUP BY ${ctx.tsCol} ORDER BY ${ctx.tsCol}`)
    for (const row of rows) {
      const t = Number(row.t)
      split.wtd.forEach((k, i) => result.get(k.kpi_id)!.set(t, cleanNumber(row[`k${i}`])))
    }
  }
  if (split.dist.length) {
    const cte = memberCte(ctx, where, split.dist, [{ expr: ctx.tsCol, alias: '__t' }])
    const rows = await allP(c, `WITH m AS (${cte}) SELECT __t AS t, ${rollupSelectExprs(split.dist, rollup)} FROM m GROUP BY __t ORDER BY __t`)
    for (const row of rows) {
      const t = Number(row.t)
      split.dist.forEach((k, i) => result.get(k.kpi_id)!.set(t, cleanNumber(row[`k${i}`])))
    }
  }
  return result
}

/**
 * Busy-hour (network busy hour) resolution: per local day inside `win`, pick the
 * epoch-hour where the reference KPI — aggregated across the whole filtered scope
 * (global, one value per hour) — is at its MAX. Returns the chosen peak `ts` per
 * day (epoch-ms), sorted. Days with no/NULL reference data contribute nothing.
 */
async function busyHoursForWindow(
  c: any,
  scope: ScopeFilter,
  scopeSel: string[],
  cluster: string,
  refKpi: KpiFormula,
  win: { startTs: number; endTs: number }
): Promise<number[]> {
  // Deliberately weighted, whatever the cluster roll-up is (§41): the busy hour
  // is the hour the network as a whole peaks, which is a question about totals.
  // "The hour the median cell peaked" would pick a different, less useful hour.
  const perHour = await aggregateHour(c, scope, scopeSel, cluster, [refKpi], win)
  const tsMap = perHour.get(refKpi.kpi_id) ?? new Map<number, number | null>()
  const bestByDay = new Map<number, { ts: number; val: number }>()
  for (const [ts, v] of tsMap) {
    if (v == null || !Number.isFinite(v)) continue
    const day = localDayStart(ts)
    const cur = bestByDay.get(day)
    if (!cur || v > cur.val) bestByDay.set(day, { ts, val: v })
  }
  return Array.from(bestByDay.values(), (x) => x.ts).sort((a, b) => a - b)
}

/**
 * Single scope-wide (global) value per KPI over `win` — the same aggregation the
 * Timeline line uses, but collapsed to one bucket (GROUP BY nothing). With
 * `tsFilter` it restricts to the busy hours. Returns Map<kpiId, value>.
 */
async function aggregateGlobalWindow(
  c: any,
  scope: ScopeFilter,
  scopeSel: string[],
  cluster: string,
  kpis: KpiFormula[],
  win: { startTs: number; endTs: number },
  tsFilter?: number[] | null,
  rollup: ClusterRollup = 'weighted'
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>()
  for (const k of kpis) out.set(k.kpi_id, null)
  if (!kpis.length) return out
  const ctx = buildCtx(scope, cluster)
  const where = whereClause(ctx, win, cluster, scope, scopeSel, tsFilter)
  const split = rollupActive(scope, rollup) ? splitByRollup(kpis) : { dist: [], wtd: kpis }

  if (split.wtd.length) {
    const rows = await allP(c, `SELECT ${kpiSelectExprs(split.wtd)} FROM ${ctx.from} WHERE ${where}`)
    const row = rows[0] ?? {}
    split.wtd.forEach((k, i) => out.set(k.kpi_id, cleanNumber(row[`k${i}`])))
  }
  if (split.dist.length) {
    // No entity key: the population is every member inside the current filter,
    // which is exactly the cluster's own members once a cluster chip is active.
    const cte = memberCte(ctx, where, split.dist, [])
    const rows = await allP(c, `WITH m AS (${cte}) SELECT ${rollupSelectExprs(split.dist, rollup)} FROM m`)
    const row = rows[0] ?? {}
    split.dist.forEach((k, i) => out.set(k.kpi_id, cleanNumber(row[`k${i}`])))
  }
  return out
}

function trendOf(delta: number, direction: 'UP' | 'DOWN'): 'pos' | 'neg' | 'ntrl' {
  if (Math.abs(delta) < 0.001) return 'ntrl'
  const higherIsBetter = direction === 'UP'
  return higherIsBetter ? (delta > 0 ? 'pos' : 'neg') : delta < 0 ? 'pos' : 'neg'
}

function hourBucketCount(maps: Map<string, Map<number, number | null>>): number {
  const hours = new Set<number>()
  for (const inner of maps.values()) for (const t of inner.keys()) hours.add(Math.floor(t / HOUR))
  return hours.size
}

interface OverlaySeries {
  labels: number[]
  beforeData: (number | null)[]
  afterData: (number | null)[]
  /**
   * The window's single scope-wide value — the SAME aggregation the table runs
   * (`aggregateGlobalWindow`, i.e. one `SUM(a)/SUM(b)` over every row in the
   * window), not the flat mean of `beforeData`/`afterData`.
   *
   * Those two are different numbers for any ratio KPI: averaging the per-hour
   * ratios weights a 10-packet 3 a.m. hour the same as a 9000-packet evening
   * hour, so the header pills used to disagree with the table row beside them.
   * The per-hour arrays stay exactly as they were — they are the chart line,
   * and they are correct; only the summary needed the weighted figure.
   */
  beforeAgg: number | null
  afterAgg: number | null
  unit: string
  name: string
}
async function buildOverlaySeries(c: any, scope: ScopeFilter, scopeSel: string[], cluster: string, kpis: KpiFormula[], before: { startTs: number; endTs: number }, after: { startTs: number; endTs: number }, busyBefore?: number[] | null, busyAfter?: number[] | null, rollup: ClusterRollup = 'weighted') {
  const series: Record<string, OverlaySeries> = {}
  const bAll = await aggregateHour(c, scope, scopeSel, cluster, kpis, before, busyBefore, rollup)
  const aAll = await aggregateHour(c, scope, scopeSel, cluster, kpis, after, busyAfter, rollup)
  // Two extra window-wide queries so the header pills report the same figure as
  // the table instead of a flat mean of the hourly points (see OverlaySeries).
  // The roll-up rides along for the same reason: a median table beside a weighted
  // pill is the §39 mismatch wearing a different hat.
  const bAgg = await aggregateGlobalWindow(c, scope, scopeSel, cluster, kpis, before, busyBefore, rollup)
  const aAgg = await aggregateGlobalWindow(c, scope, scopeSel, cluster, kpis, after, busyAfter, rollup)
  for (const kpi of kpis) {
    const bMap = bAll.get(kpi.kpi_id) ?? new Map<number, number | null>()
    const aMap = aAll.get(kpi.kpi_id) ?? new Map<number, number | null>()
    const labels = Array.from(new Set([...bMap.keys(), ...aMap.keys()])).sort((x, y) => x - y)
    series[kpi.kpi_id] = {
      labels,
      beforeData: labels.map((t) => (bMap.has(t) ? bMap.get(t)! : null)),
      afterData: labels.map((t) => (aMap.has(t) ? aMap.get(t)! : null)),
      beforeAgg: bAgg.get(kpi.kpi_id) ?? null,
      afterAgg: aAgg.get(kpi.kpi_id) ?? null,
      unit: kpi.unit,
      name: kpi.display_name,
    }
  }
  return { overlaySeries: series, beforeHours: hourBucketCount(bAll), afterHours: hourBucketCount(aAll) }
}

/** Entity → cluster mapping (for reactive table filtering), via DISTINCT query. */
async function buildClusterMap(c: any, scope: ScopeFilter): Promise<Record<string, string>> {
  const map: Record<string, string> = {}
  if (scope === 'cluster') {
    const src = state.hasCell ? 'cell_counters' : 'enodeb_counters'
    const rows = await allP(c, `SELECT DISTINCT entity_cluster FROM ${src}`)
    for (const r of rows) map[String(r.entity_cluster)] = String(r.entity_cluster)
  } else if (scope === 'cell' && state.hasCell) {
    const rows = await allP(c, `SELECT DISTINCT entity_cell, cluster FROM cell_counters`)
    for (const r of rows) if (!(String(r.entity_cell) in map)) map[String(r.entity_cell)] = String(r.cluster || '(no cluster)')
  } else if (scope === 'enodeb') {
    const src = state.hasEnodeb ? 'enodeb_counters' : 'cell_counters'
    const rows = await allP(c, `SELECT DISTINCT entity_enodeb, cluster FROM ${src}`)
    for (const r of rows) if (!(String(r.entity_enodeb) in map)) map[String(r.entity_enodeb)] = String(r.cluster || '(no cluster)')
  }
  return map
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:query                                                  */
/* ------------------------------------------------------------------ */

async function handleQuery(event: IpcMainInvokeEvent, req: {
  requestId: string
  scopeFilter: ScopeFilter
  scopeSel: string[]
  kpis: KpiFormula[]
  before: { startTs: number; endTs: number }
  after: { startTs: number; endTs: number }
  // (Daily/Busy-hour) optional; absent ⇒ legacy hourly behaviour.
  granularity?: 'hourly' | 'daily'
  dailyMode?: 'normal' | 'busyHour'
  busyHourKpi?: KpiFormula | null
  // (Cluster roll-up §41) optional; absent ⇒ the weighted total.
  clusterRollup?: ClusterRollup
}) {
  const logs: LogEntry[] = []
  const c = getConn()
  // Validate IPC inputs before any reach SQL string interpolation.
  req.scopeFilter = safeScope(req.scopeFilter)
  req.before = safeWin(req.before, 'before')
  req.after = safeWin(req.after, 'after')
  const rollup = safeRollup(req.clusterRollup)
  const blocked = blockedKpiNames(req.kpis ?? [])
  if (blocked.length) log(logs, 'warning', `Blocked ${blocked.length} KPI formula(s) with disallowed SQL — treated as empty: ${blocked.join(', ')}`)
  const timings: Record<string, number> = {}
  const t0 = performance.now()
  let mark = t0
  const lap = (label: string) => {
    const now = performance.now()
    timings[label] = +(now - mark).toFixed(1)
    mark = now
  }
  const progress = (p: number, stage: string) => event.sender.send('kpi:queryProgress', { progress: p, stage })

  // Busy-hour mode restricts every aggregation to each day's peak hour (network
  // busy hour) of the reference KPI, computed per window. Table filtering uses
  // cluster='all' to match the unfiltered Before/After table below.
  const busy = req.granularity === 'daily' && req.dailyMode === 'busyHour' && !!req.busyHourKpi
  let busyBefore: number[] | null = null
  let busyAfter: number[] | null = null
  if (busy && req.busyHourKpi) {
    busyBefore = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, 'all', req.busyHourKpi, req.before)
    busyAfter = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, 'all', req.busyHourKpi, req.after)
    lap('busyHours')
  }

  const bAgg = await aggregateEntity(c, req.scopeFilter, req.scopeSel, 'all', req.kpis, req.before, busyBefore, rollup)
  lap('aggBefore')
  progress(25, 'Aggregating Before period...')
  const aAgg = await aggregateEntity(c, req.scopeFilter, req.scopeSel, 'all', req.kpis, req.after, busyAfter, rollup)
  lap('aggAfter')
  progress(50, 'Aggregating After period...')
  const bAll = bAgg.values
  const aAll = aAgg.values

  const tableRows: unknown[] = []
  for (const kpi of req.kpis) {
    const bMap = bAll.get(kpi.kpi_id) ?? new Map<string, number | null>()
    const aMap = aAll.get(kpi.kpi_id) ?? new Map<string, number | null>()
    const scopes = new Set<string>([...bMap.keys(), ...aMap.keys()])
    for (const scope of scopes) {
      const before = bMap.get(scope) ?? null
      const after = aMap.get(scope) ?? null
      if (before == null || after == null) continue
      const delta = after - before
      const deltaPct = before !== 0 ? (delta / Math.abs(before)) * 100 : 0
      tableRows.push({
        scope,
        kpiId: kpi.kpi_id,
        kpiName: kpi.display_name,
        kpiOrder: kpi.order,
        unit: kpi.unit,
        before,
        after,
        delta,
        deltaPct,
        trend: trendOf(delta, kpi.direction),
        // Population behind a median/percentile — absent for weighted KPIs and
        // for the weighted roll-up, where there is no population to report.
        nBefore: kpi.weighted ? undefined : bAgg.counts.get(scope),
        nAfter: kpi.weighted ? undefined : aAgg.counts.get(scope),
      })
    }
  }
  lap('buildTable')

  const { overlaySeries, beforeHours, afterHours } = await buildOverlaySeries(
    c, req.scopeFilter, req.scopeSel, 'all', req.kpis, req.before, req.after, busyBefore, busyAfter, rollup
  )
  lap('overlay')
  progress(75, 'Building chart series...')

  const clusterMap = await buildClusterMap(c, req.scopeFilter)
  lap('clusterMap')

  if (!tableRows.length) log(logs, 'warning', 'No data within the selected time range.')
  timings.total = +(performance.now() - t0).toFixed(1)
  event.sender.send('kpi:perfTiming', { timings })
  progress(100, 'Done')

  return { tableRows, overlaySeries, clusterMap, beforeHours, afterHours, logs }
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:chartOverlay                                           */
/* ------------------------------------------------------------------ */

async function handleChartOverlay(_event: IpcMainInvokeEvent, req: {
  kpis: KpiFormula[]
  scopeFilter: ScopeFilter
  scopeSel: string[]
  cluster: string
  before: { startTs: number; endTs: number }
  after: { startTs: number; endTs: number }
  // (Daily/Busy-hour) optional; absent ⇒ every hour in the window.
  granularity?: 'hourly' | 'daily'
  dailyMode?: 'normal' | 'busyHour'
  busyHourKpi?: KpiFormula | null
  // (Cluster roll-up §41) must match the table, exactly as busy-hour must.
  clusterRollup?: ClusterRollup
}) {
  const c = getConn()
  req.scopeFilter = safeScope(req.scopeFilter)
  req.before = safeWin(req.before, 'before')
  req.after = safeWin(req.after, 'after')
  const rollup = safeRollup(req.clusterRollup)
  // Busy-hour mode has to narrow this re-aggregation too. Without it, changing
  // the cluster chip would recompute the summary over all 24 hours while the
  // table still shows peak-hour-only numbers. Busy hours are resolved on the
  // ACTIVE cluster here (§28: "global over each one's own filter context").
  let busyBefore: number[] | null = null
  let busyAfter: number[] | null = null
  if (req.granularity === 'daily' && req.dailyMode === 'busyHour' && req.busyHourKpi) {
    busyBefore = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, req.cluster, req.busyHourKpi, req.before)
    busyAfter = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, req.cluster, req.busyHourKpi, req.after)
  }
  const { overlaySeries } = await buildOverlaySeries(
    c, req.scopeFilter, req.scopeSel, req.cluster, req.kpis, req.before, req.after, busyBefore, busyAfter, rollup
  )
  return { overlaySeries }
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:chartTimeline                                          */
/* ------------------------------------------------------------------ */

interface TimelineData {
  labels: number[]
  datasets: { label: string; data: (number | null)[] }[]
  unit: string
  name: string
}
// Timeline is now a single per-hour *aggregate* line across the (filtered) scope
// — the same aggregation the overlay/Day-Compare use — over the chosen range.
// The renderer recolours its segments by the Before/After windows, so no
// per-entity breakdown is needed here.
async function handleChartTimeline(_event: IpcMainInvokeEvent, req: {
  kpis: KpiFormula[]
  scopeFilter: ScopeFilter
  scopeSel: string[]
  cluster: string
  range: { startTs: number; endTs: number }
  // (Daily/Busy-hour) optional; absent ⇒ legacy per-hour line.
  granularity?: 'hourly' | 'daily'
  dailyMode?: 'normal' | 'busyHour'
  busyHourKpi?: KpiFormula | null
  // (Cluster roll-up §41) optional; absent ⇒ the weighted total.
  clusterRollup?: ClusterRollup
}) {
  const c = getConn()
  req.scopeFilter = safeScope(req.scopeFilter)
  req.range = safeWin(req.range, 'range')
  const rollup = safeRollup(req.clusterRollup)
  const timelineData: Record<string, TimelineData> = {}
  if (!req.kpis.length) return { timelineData }

  // Hourly (legacy): one global-aggregate point per hour across the range.
  if (req.granularity !== 'daily') {
    const perKpi = await aggregateHour(c, req.scopeFilter, req.scopeSel, req.cluster, req.kpis, req.range, null, rollup)
    for (const k of req.kpis) {
      const tsMap = perKpi.get(k.kpi_id) ?? new Map<number, number | null>()
      const labels = Array.from(tsMap.keys()).sort((a, b) => a - b)
      timelineData[k.kpi_id] = {
        labels,
        datasets: [{ label: k.display_name, data: labels.map((t) => tsMap.get(t) ?? null) }],
        unit: k.unit,
        name: k.display_name,
      }
    }
    return { timelineData }
  }

  // Daily: one global-aggregate point per local day. Normal = whole day; Busy
  // hour = only that day's peak hour of the reference KPI. Labels are day-start
  // ts (the renderer formats the x-axis as dates).
  const busy = req.dailyMode === 'busyHour' && !!req.busyHourKpi
  const days = enumLocalDays(req.range.startTs, req.range.endTs)
  const perKpiDay: Record<string, Map<number, number | null>> = {}
  for (const k of req.kpis) perKpiDay[k.kpi_id] = new Map()
  for (const dayTs of days) {
    const win = { startTs: Math.max(dayTs, req.range.startTs), endTs: Math.min(localDayEnd(dayTs), req.range.endTs) }
    let tsFilter: number[] | null = null
    if (busy && req.busyHourKpi) {
      tsFilter = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, req.cluster, req.busyHourKpi, win)
    }
    const vals = await aggregateGlobalWindow(c, req.scopeFilter, req.scopeSel, req.cluster, req.kpis, win, tsFilter, rollup)
    for (const k of req.kpis) perKpiDay[k.kpi_id].set(dayTs, vals.get(k.kpi_id) ?? null)
  }
  for (const k of req.kpis) {
    const labels = days
    timelineData[k.kpi_id] = {
      labels,
      datasets: [{ label: k.display_name, data: labels.map((d) => perKpiDay[k.kpi_id].get(d) ?? null) }],
      unit: k.unit,
      name: k.display_name,
    }
  }
  return { timelineData }
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:chartEntityTrend                                       */
/* ------------------------------------------------------------------ */

interface EntityTrendData {
  labels: number[]
  datasets: { label: string; data: (number | null)[] }[]
  unit: string
  name: string
  /** What ONE line stands for — the renderer says so next to the legend. */
  level: 'cell' | 'enodeb' | 'cluster'
  /** Distinct objects the filter matched, BEFORE the display cap. */
  total: number
}

/**
 * How many lines a panel will draw at most. A cell-scope chart with nothing
 * ticked matches every cell in the file (4600+ on this dataset), and both ends
 * break at that size: the palette repeats long before then so the legend stops
 * identifying anything, and the payload would be series x hours values. The cap
 * is applied in SQL (see `seriesLabels`) so the rows never leave DuckDB, and the
 * renderer says "showing 20 of N" rather than truncating silently.
 */
const TREND_MAX_SERIES = 20

/**
 * Query shape for the per-object trend, which differs from `buildCtx` in one
 * decisive way: the column the scope selection FILTERS on is not the column the
 * chart GROUPS by.
 *
 * Ticking three eNodeBs and asking for their cells means "rows where
 * entity_enodeb is one of these three, one line per cell underneath" — so the
 * filter stays at eNodeB level while the series key drops to the cell. Feeding
 * both jobs to one column (as `whereClause` does) would match cell labels
 * against eNodeB names and return nothing.
 */
interface TrendCtx extends QueryCtx {
  /** Column the sidebar's `scopeSel` is matched against ('' = no filter). */
  filterCol: string
  level: 'cell' | 'enodeb' | 'cluster'
}

/**
 * `enodeb_id || '_' || cell_id` — the compound key that actually identifies a
 * cell (a Local Cell ID is not unique across eNodeBs), and also how the legend
 * labels it. Both halves are coalesced because a row missing one would otherwise
 * collapse the whole label to NULL and pull every such row into a single
 * nameless series; when both are empty the cell's own name is used instead.
 */
function cellSeriesExpr(p: string): string {
  const enb = `coalesce(${p}enodeb_id, '')`
  const ci = `coalesce(${p}cell_id, '')`
  return `CASE WHEN ${enb} = '' AND ${ci} = '' THEN ${p}entity_cell ELSE ${enb} || '_' || ${ci} END`
}

function buildTrendCtx(scope: ScopeFilter, cluster: string): TrendCtx {
  const clusterActive = !!cluster && cluster !== 'all'

  // Cell-level breakdown: one line per cell, for cell scope and eNodeB scope
  // alike. At eNodeB scope this deliberately reads cell_counters even when an
  // eNodeB counter file is loaded (which `buildCtx` would have preferred) —
  // that table has no cells to break down, and eNodeB counters reach the cell
  // rows anyway through the parse-time inheritance.
  if ((scope === 'cell' || scope === 'enodeb') && state.hasCell) {
    const joined = clusterActive && state.hasMultiCluster
    const p = joined ? 'co.' : ''
    return {
      from: joined
        ? 'cell_counters co JOIN cell_clusters cc ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id'
        : 'cell_counters',
      tsCol: `${p}ts`,
      clusterCol: joined ? 'cc.cluster' : 'cluster',
      entityCol: cellSeriesExpr(p),
      memberCol: `${p}entity_cell`,
      filterCol: scope === 'cell' ? `${p}entity_cell` : `${p}entity_enodeb`,
      level: 'cell',
    }
  }
  if (!state.hasCell) {
    // eNodeB file only: the eNodeB is the finest object there is, so it becomes
    // the line (and cluster scope still groups those eNodeBs into clusters).
    const byCluster = scope === 'cluster' || scope === 'all'
    const col = byCluster ? 'entity_cluster' : 'entity_enodeb'
    return {
      from: 'enodeb_counters',
      tsCol: 'ts',
      clusterCol: 'cluster',
      entityCol: col,
      memberCol: 'entity_enodeb',
      filterCol: scope === 'all' ? '' : col,
      level: byCluster ? 'cluster' : 'enodeb',
    }
  }
  // Cluster scope — and `all`, which has no selection of its own and so shows
  // every cluster: one line per cluster. A cell in two clusters is counted in
  // both, through the same JOIN the KPI table uses.
  const joined = state.hasMultiCluster
  const p = joined ? 'co.' : ''
  const col = joined ? 'cc.cluster' : 'entity_cluster'
  return {
    from: joined
      ? 'cell_counters co JOIN cell_clusters cc ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id'
      : 'cell_counters',
    tsCol: `${p}ts`,
    clusterCol: joined ? 'cc.cluster' : 'cluster',
    entityCol: col,
    memberCol: `${p}entity_cell`,
    filterCol: scope === 'all' ? '' : col,
    level: 'cluster',
  }
}

/** WHERE for the trend: window + cluster chip + the scope selection, on `filterCol`. */
function trendWhere(
  ctx: TrendCtx,
  win: { startTs: number; endTs: number },
  cluster: string,
  scopeSel: string[],
  tsFilter?: number[] | null,
  series?: string[] | null
): string {
  const parts = [`${ctx.tsCol} >= ${win.startTs}`, `${ctx.tsCol} < ${win.endTs}`]
  if (cluster && cluster !== 'all') parts.push(`${ctx.clusterCol} = ${sqlStr(cluster)}`)
  if (ctx.filterCol && scopeSel.length) {
    parts.push(`${ctx.filterCol} IN (${scopeSel.map(sqlStr).join(',')})`)
  }
  if (tsFilter) parts.push(tsFilter.length ? `${ctx.tsCol} IN (${tsFilter.join(',')})` : '1 = 0')
  // Narrowing to the capped label set keeps series x hours rows inside DuckDB.
  if (series) parts.push(series.length ? `${ctx.entityCol} IN (${series.map(sqlStr).join(',')})` : '1 = 0')
  return parts.join(' AND ')
}

/**
 * Every distinct object the filter matches, sorted by name. Cheap (one column,
 * no KPI expressions) and it runs first so the cap becomes a WHERE on the real
 * query instead of rows thrown away in JS.
 */
async function seriesLabels(c: any, ctx: TrendCtx, where: string): Promise<string[]> {
  const rows = await allP(c, `SELECT DISTINCT ${ctx.entityCol} AS s FROM ${ctx.from} WHERE ${where} ORDER BY s`)
  return rows.map((r: any) => String(r.s ?? '')).filter((s: string) => s !== '')
}

/**
 * KPI values per object, optionally per hour → Map<kpiId, Map<series, Map<ts,val>>>.
 *
 * With `withTs` false the time key is 0 and the caller stamps the bucket itself
 * (the daily path, which runs one window per day the way the Timeline does).
 * The distribution roll-up (§41) still only applies at cluster scope, where the
 * line IS a cluster and its members are the cells inside it; a cell-level line
 * has no population under it, so it stays weighted.
 */
async function entityAgg(
  c: any,
  ctx: TrendCtx,
  where: string,
  kpis: KpiFormula[],
  scope: ScopeFilter,
  rollup: ClusterRollup,
  withTs: boolean
): Promise<Map<string, Map<string, Map<number, number | null>>>> {
  const out = new Map<string, Map<string, Map<number, number | null>>>()
  for (const k of kpis) out.set(k.kpi_id, new Map())
  if (!kpis.length) return out

  const put = (kpiId: string, s: string, t: number, v: number | null) => {
    const perSeries = out.get(kpiId)!
    let m = perSeries.get(s)
    if (!m) perSeries.set(s, (m = new Map()))
    m.set(t, v)
  }

  const tsSel = withTs ? `, ${ctx.tsCol} AS t` : ''
  const tsKey = withTs ? `, ${ctx.tsCol}` : ''
  const split = rollupActive(scope, rollup) ? splitByRollup(kpis) : { dist: [], wtd: kpis }

  if (split.wtd.length) {
    const rows = await allP(
      c,
      `SELECT ${ctx.entityCol} AS s${tsSel}, ${kpiSelectExprs(split.wtd)} FROM ${ctx.from} WHERE ${where} GROUP BY ${ctx.entityCol}${tsKey}`
    )
    for (const row of rows) {
      const s = String(row.s ?? '')
      const t = withTs ? Number(row.t) : 0
      split.wtd.forEach((k, i) => put(k.kpi_id, s, t, cleanNumber(row[`k${i}`])))
    }
  }
  if (split.dist.length) {
    const extra = [{ expr: ctx.entityCol, alias: '__e' }, ...(withTs ? [{ expr: ctx.tsCol, alias: '__t' }] : [])]
    const cte = memberCte(ctx, where, split.dist, extra)
    const keys = withTs ? '__e, __t' : '__e'
    const sel = withTs ? '__e AS s, __t AS t' : '__e AS s'
    const rows = await allP(c, `WITH m AS (${cte}) SELECT ${sel}, ${rollupSelectExprs(split.dist, rollup)} FROM m GROUP BY ${keys}`)
    for (const row of rows) {
      const s = String(row.s ?? '')
      const t = withTs ? Number(row.t) : 0
      split.dist.forEach((k, i) => put(k.kpi_id, s, t, cleanNumber(row[`k${i}`])))
    }
  }
  return out
}

/**
 * One KPI, one line per object (§44): the cells under the selected eNodeBs, the
 * selected cells, or the selected clusters — whichever the scope names. Unlike
 * `kpi:chartTimeline`, which collapses the whole scope into a single aggregate
 * line, this keeps the objects apart, so one degraded cell stays visible instead
 * of being averaged into its neighbours.
 */
async function handleChartEntityTrend(_event: IpcMainInvokeEvent, req: {
  kpis: KpiFormula[]
  scopeFilter: ScopeFilter
  scopeSel: string[]
  cluster: string
  range: { startTs: number; endTs: number }
  granularity?: 'hourly' | 'daily'
  dailyMode?: 'normal' | 'busyHour'
  busyHourKpi?: KpiFormula | null
  clusterRollup?: ClusterRollup
}) {
  const c = getConn()
  req.scopeFilter = safeScope(req.scopeFilter)
  req.range = safeWin(req.range, 'range')
  const rollup = safeRollup(req.clusterRollup)
  const entityTrendData: Record<string, EntityTrendData> = {}
  if (!req.kpis.length) return { entityTrendData }

  const ctx = buildTrendCtx(req.scopeFilter, req.cluster)
  const scopeSel = Array.isArray(req.scopeSel) ? req.scopeSel.map(String) : []

  // The object list is resolved over the WHOLE range once, not per day: a cell
  // with rows on only some days still deserves one stable line — and one stable
  // colour — across the chart.
  const allLabels = await seriesLabels(c, ctx, trendWhere(ctx, req.range, req.cluster, scopeSel))
  const labelsUsed = allLabels.slice(0, TREND_MAX_SERIES)
  const total = allLabels.length

  const emit = (k: KpiFormula, xs: number[], get: (s: string, x: number) => number | null) => {
    entityTrendData[k.kpi_id] = {
      labels: xs,
      datasets: labelsUsed.map((s) => ({ label: s, data: xs.map((x) => get(s, x)) })),
      unit: k.unit,
      name: k.display_name,
      level: ctx.level,
      total,
    }
  }
  if (!labelsUsed.length) {
    for (const k of req.kpis) emit(k, [], () => null)
    return { entityTrendData }
  }

  // Hourly: one query, bucketed by the row's own timestamp.
  if (req.granularity !== 'daily') {
    const where = trendWhere(ctx, req.range, req.cluster, scopeSel, null, labelsUsed)
    const perKpi = await entityAgg(c, ctx, where, req.kpis, req.scopeFilter, rollup, true)
    for (const k of req.kpis) {
      const bySeries = perKpi.get(k.kpi_id) ?? new Map<string, Map<number, number | null>>()
      const tsSet = new Set<number>()
      for (const m of bySeries.values()) for (const t of m.keys()) tsSet.add(t)
      const xs = Array.from(tsSet).sort((a, b) => a - b)
      emit(k, xs, (s, t) => bySeries.get(s)?.get(t) ?? null)
    }
    return { entityTrendData }
  }

  // Daily: one point per local day per object — the whole day, or that day's
  // network busy hour. Same day loop as the Timeline's daily path (§28), so the
  // two views' x-axes line up.
  const busy = req.dailyMode === 'busyHour' && !!req.busyHourKpi
  const days = enumLocalDays(req.range.startTs, req.range.endTs)
  const perKpiDay = new Map<string, Map<string, Map<number, number | null>>>()
  for (const k of req.kpis) perKpiDay.set(k.kpi_id, new Map())
  for (const dayTs of days) {
    const win = { startTs: Math.max(dayTs, req.range.startTs), endTs: Math.min(localDayEnd(dayTs), req.range.endTs) }
    let tsFilter: number[] | null = null
    if (busy && req.busyHourKpi) {
      // Weighted and scope-wide, as everywhere else: the busy hour is the hour
      // the network peaks, not the hour one line peaks.
      tsFilter = await busyHoursForWindow(c, req.scopeFilter, req.scopeSel, req.cluster, req.busyHourKpi, win)
    }
    const where = trendWhere(ctx, win, req.cluster, scopeSel, tsFilter, labelsUsed)
    const perKpi = await entityAgg(c, ctx, where, req.kpis, req.scopeFilter, rollup, false)
    for (const k of req.kpis) {
      const dst = perKpiDay.get(k.kpi_id)!
      const src = perKpi.get(k.kpi_id) ?? new Map<string, Map<number, number | null>>()
      for (const s of labelsUsed) {
        let m = dst.get(s)
        if (!m) dst.set(s, (m = new Map()))
        m.set(dayTs, src.get(s)?.get(0) ?? null)
      }
    }
  }
  for (const k of req.kpis) {
    const bySeries = perKpiDay.get(k.kpi_id)!
    emit(k, days, (s, d) => bySeries.get(s)?.get(d) ?? null)
  }
  return { entityTrendData }
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:chartDayCompare                                        */
/* ------------------------------------------------------------------ */

interface DayCompareData {
  /** Hour-of-day buckets, always [0..23]. */
  hours: number[]
  /** One series per selected day; `data[h]` is the value at hour-of-day `h`. */
  datasets: { label: string; dayTs: number; data: (number | null)[] }[]
  unit: string
  name: string
}

/**
 * Hour-of-day comparison across selected days for each KPI. Reuses the same
 * per-hour aggregation (and therefore the same cluster/scope filtering) as the
 * overlay chart, then folds each day's hourly buckets onto a shared 0–23 axis so
 * every selected day becomes its own line.
 *
 * Assumes hourly data (one row per hour), matching the rest of the app: each
 * (day, hour-of-day) maps to exactly one aggregated timestamp.
 */
async function handleChartDayCompare(_event: IpcMainInvokeEvent, req: {
  kpis: KpiFormula[]
  scopeFilter: ScopeFilter
  scopeSel: string[]
  cluster: string
  days: { startTs: number; endTs: number; label: string }[]
  // (Cluster roll-up §41) optional; absent ⇒ the weighted total.
  clusterRollup?: ClusterRollup
}) {
  const c = getConn()
  req.scopeFilter = safeScope(req.scopeFilter)
  const rollup = safeRollup(req.clusterRollup)
  const dayCompareData: Record<string, DayCompareData> = {}
  if (!req.kpis.length || !req.days.length) return { dayCompareData }
  req.days = req.days.map((d) => ({ ...d, startTs: finiteNum(d.startTs, 'day.startTs'), endTs: finiteNum(d.endTs, 'day.endTs') }))

  const hours = Array.from({ length: 24 }, (_, i) => i)
  for (const k of req.kpis) {
    dayCompareData[k.kpi_id] = { hours, datasets: [], unit: k.unit, name: k.display_name }
  }

  const days = [...req.days].sort((a, b) => a.startTs - b.startTs)
  for (const day of days) {
    const perKpi = await aggregateHour(c, req.scopeFilter, req.scopeSel, req.cluster, req.kpis, {
      startTs: day.startTs,
      endTs: day.endTs,
    }, null, rollup)
    for (const k of req.kpis) {
      const tsMap = perKpi.get(k.kpi_id) ?? new Map<number, number | null>()
      const data: (number | null)[] = new Array(24).fill(null)
      for (const [ts, v] of tsMap) {
        const h = new Date(ts).getHours()
        if (h >= 0 && h < 24) data[h] = v
      }
      dayCompareData[k.kpi_id].datasets.push({ label: day.label, dayTs: day.startTs, data })
    }
  }
  return { dayCompareData }
}

/* ------------------------------------------------------------------ */
/* Handler: kpi:exportRaw                                              */
/* ------------------------------------------------------------------ */

/** Render an epoch-ms instant as a date-only `M/D/YYYY` in the machine's local
 *  timezone. The time-of-day is carried separately by the export's `Hour`
 *  column, so the export uses date-only here to avoid a redundant timestamp. */
function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`
}

/** Write a chunk, honouring stream backpressure. */
function writeChunk(ws: fs.WriteStream, str: string): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.write(str, (err) => {
      if (err) return reject(err)
      if (ws.writableNeedDrain) ws.once('drain', () => resolve())
      else resolve()
    })
  })
}

/**
 * Dump enriched raw rows (one per cell/eNodeB per hour, with every joined
 * counter column) for a day range straight to a CSV file on disk. Streaming the
 * CSV from the main process avoids marshalling ~hundreds of thousands of rows ×
 * ~200 columns across IPC.
 *
 * Columns: Date (M/D/YYYY), Hour (0–23), CellName, eNodeB_ID, CI, then
 * Cluster_1..Cluster_N — the SAME columns as the Cell List file, position for
 * position: Cluster_3 here is the cell's Cluster_3 there, and a column the Cell
 * List left blank stays blank instead of pulling the next one over — then when a
 * Formula KPI file is loaded — one column per KPI formula (evaluated per row:
 * each row is its own single-row group via GROUP BY ALL, so SUM(x)/SUM(y) etc.
 * degenerate to the row's own values), then every counter column in the table.
 * KPI formulas pass the same autoQuoteFormula + isSafeQuotedFormula allowlist
 * as kpi:query; a rejected formula exports as an empty column.
 *
 * When `busyHour` is set (Daily → Busy Hour mode), only each day's network busy
 * hour is exported (one epoch-hour/day where `busyHourKpi` peaks across the whole
 * source, MAX) — i.e. one row per cell/eNodeB per day, its `Hour` being that
 * day's peak hour. Columns are otherwise identical to the full hourly export.
 */
async function handleExportRaw(event: IpcMainInvokeEvent, req: {
  requestId: string
  startTs: number
  endTs: number
  source: 'cell' | 'enodeb'
  filePath: string
  // (Busy hour) optional; absent ⇒ every hour in the day range is exported.
  busyHour?: boolean
  busyHourKpi?: KpiFormula | null
  // (Formula file) optional; when present, one KPI column per formula is
  // emitted ahead of the counter columns.
  kpis?: KpiFormula[]
  // (§43) 'cluster' rolls the per-entity rows up to one row per cluster per
  // hour; absent/'entity' keeps the historical per-cell / per-eNodeB shape.
  level?: 'entity' | 'cluster'
  // (§43) counter → aggregation operator for the cluster roll-up, mirroring the
  // operator each auto-KPI uses in the sidebar. Values are validated by
  // `safeAgg`; keys are only ever *looked up*, never used to build SQL.
  counterAgg?: Record<string, string>
  // (§45) Only the cells (or eNodeBs) belonging to these clusters. Absent ⇒ no
  // filter; an empty list matches nothing. Validated by `safeNameList`.
  clusters?: string[]
}) {
  const logs: LogEntry[] = []
  const c = getConn()
  // Write target must be a path the user chose in the save dialog — not an
  // arbitrary path from a compromised renderer.
  assertAuthorizedPath(req.filePath)
  // startTs/endTs are interpolated straight into the WHERE clause — coerce them.
  req.startTs = finiteNum(req.startTs, 'startTs')
  req.endTs = finiteNum(req.endTs, 'endTs')
  const useCell = req.source === 'enodeb' ? false : state.hasCell

  const counters = useCell ? state.cellTableCounters : state.enodebTableCounters
  const nCl = state.maxClusterCols || 1
  const clusterMap = useCell ? state.cellClusterMap : state.enodebClusterMap

  // (§43) Cluster level: one row per cluster per hour instead of one per entity.
  const level = safeExportLevel(req.level)
  const byCluster = level === 'cluster'
  // Counter → operator, taken from the operator each auto-KPI already uses in the
  // sidebar (§26) so the exported number matches the KPI the user is looking at.
  // Built through Object.entries + safeAgg: inherited keys never enter the map,
  // and no value reaches SQL unvalidated.
  const aggMap = new Map<string, AggOp>()
  for (const [col, op] of Object.entries(req.counterAgg ?? {})) aggMap.set(col, safeAgg(op))
  const aggOf = (col: string) => aggMap.get(col) ?? 'SUM'

  /**
   * Where a cluster-level row comes from. Mirrors `buildCtx(scope='cluster')`, so
   * the export groups cells exactly the way the KPI table does — including the
   * multi-cluster JOIN, where a cell belonging to two clusters contributes to
   * both rows, and the `outside cluster` bucket (§21), which shows up as its own
   * cluster row. It cannot reuse `buildCtx` directly: that resolves the table
   * from the parsed state, while this must honour the export's Data Source.
   */
  const cctx =
    !useCell
      ? { from: 'enodeb_counters', tsCol: 'ts', clusterCol: 'entity_cluster', memberCol: 'entity_enodeb' }
      : state.hasMultiCluster
        ? {
            from: 'cell_counters co JOIN cell_clusters cc ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id',
            tsCol: 'co.ts',
            clusterCol: 'cc.cluster',
            memberCol: 'co.entity_cell',
          }
        : { from: 'cell_counters', tsCol: 'ts', clusterCol: 'entity_cluster', memberCol: 'entity_cell' }

  // KPI columns (Formula file loaded): validated exactly like kpi:query — a
  // formula that fails the allowlist becomes NULL (empty column), never raw SQL.
  // A formula referencing a counter absent from the *target table* (e.g. a
  // cell-level counter while exporting the eNodeB table) also becomes NULL, so
  // one bad formula cannot fail the whole export with a binder error.
  // CAST to DOUBLE keeps every KPI value plain-numeric AND avoids a duckdb
  // node-binding crash (0xC0000409) on BIGINT aggregates (COUNT) combined with
  // GROUP BY ALL + ORDER BY (verified against this bundled duckdb build).
  const kpis = req.kpis ?? []
  const kpiAlias = (i: number) => `__kpi_${i}`
  const counterSet = new Set(counters)
  const blockedNames: string[] = []
  const missingNames: string[] = []
  const kpiExprs = kpis.map((k, i) => {
    const q = autoQuoteFormula(k.sql_formula, state.counterColumns)
    if (!isSafeQuotedFormula(q)) {
      blockedNames.push(k.display_name || k.kpi_id)
      return `NULL AS "${kpiAlias(i)}"`
    }
    const refs = q.match(/"[^"]*"/g) ?? []
    if (refs.some((r) => !counterSet.has(r.slice(1, -1)))) {
      missingNames.push(k.display_name || k.kpi_id)
      return `NULL AS "${kpiAlias(i)}"`
    }
    return `CAST((${q}) AS DOUBLE) AS "${kpiAlias(i)}"`
  })
  if (blockedNames.length) {
    log(logs, 'warning', `Blocked ${blockedNames.length} KPI formula(s) with disallowed SQL — exported empty: ${blockedNames.join(', ')}`)
  }
  if (missingNames.length) {
    log(logs, 'warning', `${missingNames.length} KPI formula(s) reference counters not in the ${useCell ? 'cell' : 'eNodeB'} table — exported empty: ${missingNames.join(', ')}`)
  }
  const kpiHeaders = kpis.map((k) => k.display_name || k.kpi_id)

  // Cluster level replaces the per-entity identity columns (and the positional
  // Cluster_1..N block, §37) with the cluster itself plus the size of the group
  // behind it — a cluster-hour aggregated over 3 of its 20 cells reads exactly
  // like one aggregated over all 20 without that count (the same argument as the
  // table's `n` badge, §41).
  const countHeader = useCell ? 'Cell_Count' : 'eNodeB_Count'
  const metaHeaders = byCluster
    ? ['Date', 'Hour', 'Cluster', countHeader]
    : useCell
      ? ['Date', 'Hour', 'CellName', 'eNodeB_ID', 'NE_Name', 'CI']
      : ['Date', 'Hour', 'eNodeB_ID', 'NE_Name']
  const clusterHeaders = byCluster ? [] : Array.from({ length: nCl }, (_, i) => `Cluster_${i + 1}`)
  const header = [...metaHeaders, ...clusterHeaders, ...kpiHeaders, ...counters]

  const baseCols = useCell ? ['ts', 'cell_name', 'enodeb_id', 'enodeb_name', 'cell_id'] : ['ts', 'enodeb_id', 'ne_name']
  const table = useCell ? 'cell_counters' : 'enodeb_counters'
  const selectList = [...baseCols, ...counters].map(quoteIdent).join(', ')
  const tsCol = byCluster ? cctx.tsCol : 'ts'

  // Busy-hour export: restrict to each day's network busy hour (global per day,
  // MAX of the reference KPI over the matching table). An empty list means no
  // busy hour found in range → export nothing (NOT every row).
  let tsClause = `${tsCol} >= ${req.startTs} AND ${tsCol} < ${req.endTs}`
  if (req.busyHour && req.busyHourKpi) {
    const busyTs = await busyHoursForWindow(
      c,
      useCell ? 'all' : 'enodeb',
      [],
      'all',
      req.busyHourKpi,
      { startTs: req.startTs, endTs: req.endTs }
    )
    tsClause += busyTs.length ? ` AND ${tsCol} IN (${busyTs.join(',')})` : ' AND 1 = 0'
  }

  // (§45) Cluster filter. The busy hour above is deliberately computed BEFORE it,
  // over the whole source: a filtered file is then exactly the unfiltered file
  // with the other clusters' rows removed — no surviving row changes value or
  // hour just because its neighbours were left out (and it matches the KPI
  // table, whose busy hour is network-wide too, §28).
  //
  // Membership is "any cluster the entity belongs to", the same rule the Scope
  // list's cell-count badge uses, so a cell that is in CL_X and CORE comes out
  // under either. An empty list matches nothing rather than everything.
  const onlyClusters = safeNameList(req.clusters)
  let clusterClause = ''
  if (onlyClusters) {
    const inList = onlyClusters.map(sqlStr).join(',')
    if (!onlyClusters.length) {
      clusterClause = '1 = 0'
    } else if (byCluster) {
      // One row per cluster: keep only the chosen clusters' rows — through the
      // JOIN, so a cell's second cluster is filterable on its own.
      clusterClause = `${cctx.clusterCol} IN (${inList})`
    } else if (!useCell) {
      // enodeb_counters holds only an eNodeB's FIRST cluster; the full membership
      // lives in the export lookup. Keys come from parsed state, never the renderer.
      const ids: string[] = []
      for (const [id, slots] of clusterMap) if (slots.some((cl) => cl && onlyClusters.includes(cl))) ids.push(id)
      clusterClause = ids.length ? `enodeb_id IN (${ids.map(sqlStr).join(',')})` : '1 = 0'
    } else if (state.hasMultiCluster) {
      clusterClause =
        `EXISTS (SELECT 1 FROM cell_clusters cc WHERE cc.enodeb_id = cell_counters.enodeb_id` +
        ` AND cc.cell_id = cell_counters.cell_id AND cc.cluster IN (${inList}))`
    } else {
      clusterClause = `entity_cluster IN (${inList})`
    }
  }
  const whereSql = clusterClause ? `${tsClause} AND ${clusterClause}` : tsClause
  // Cluster level: the SAME KPI expressions, evaluated over a real group this
  // time — `SUM(a)/SUM(b)` over every cell-hour in the cluster-hour, which is
  // the weighted cluster value the table shows. Counters get the operator the
  // user picked for that counter's KPI (SUM otherwise), and the member count is
  // CAST to DOUBLE like every other aggregate here: a BIGINT aggregate combined
  // with ORDER BY crashes this duckdb binding outright.
  //
  // Entity level: rows are already unique per entity+hour (deduped at parse), so
  // GROUP BY ALL yields single-row groups and each KPI aggregate degenerates to
  // that row's own value.
  let sql: string
  if (byCluster) {
    const parts = [
      `${cctx.clusterCol} AS "__cl"`,
      `${cctx.tsCol} AS "__ts"`,
      `CAST(count(DISTINCT ${cctx.memberCol}) AS DOUBLE) AS "__n"`,
      ...kpiExprs,
      ...counters.map((col) => `${aggExpr(aggOf(col), quoteIdent(col))} AS ${quoteIdent(col)}`),
    ]
    sql =
      `SELECT ${parts.join(', ')} FROM ${cctx.from} WHERE ${whereSql}` +
      ` GROUP BY ${cctx.clusterCol}, ${cctx.tsCol} ORDER BY ${cctx.tsCol}, ${cctx.clusterCol}`
  } else {
    sql = kpiExprs.length
      ? `SELECT ${selectList}, ${kpiExprs.join(', ')} FROM ${table} WHERE ${whereSql} GROUP BY ALL ORDER BY ts`
      : `SELECT ${selectList} FROM ${table} WHERE ${whereSql} ORDER BY ts`
  }
  const rows = await allP(c, sql)

  const total = rows.length
  const emit = (progress: number, rowsWritten: number) =>
    event.sender.send('kpi:exportProgress', { progress, rowsWritten })

  const ws = fs.createWriteStream(req.filePath, { encoding: 'utf-8' })
  try {
    let buf = header.map(csvEsc).join(',') + '\n'
    const CHUNK = 2000
    for (let i = 0; i < total; i++) {
      const row = rows[i]
      const ts = Number(byCluster ? row.__ts : row.ts)
      let meta: unknown[]
      let clusterVals: string[]
      if (byCluster) {
        const n = cleanNumber(row.__n)
        meta = [fmtDate(ts), d_hour(ts), row.__cl, n == null ? '' : String(Math.round(n))]
        clusterVals = []
      } else {
        const key = useCell ? `${str(row.enodeb_id)}|${str(row.cell_id)}` : str(row.enodeb_id)
        // Positional: cls[j] is the Cell List's Cluster_{j+1} for this entity.
        const cls = clusterMap.get(key) ?? []
        // A cell/eNodeB outside every defined cluster is flagged in *all* cluster
        // columns as "Outside Cluster 1..N", so it is unmistakable in the export.
        const isOutside = cls.length === 0 || (cls.length === 1 && cls[0] === OUTSIDE_CLUSTER)
        clusterVals = isOutside
          ? Array.from({ length: nCl }, (_, j) => `Outside Cluster ${j + 1}`)
          : Array.from({ length: nCl }, (_, j) => cls[j] ?? '')
        meta = useCell
          ? [fmtDate(ts), d_hour(ts), row.cell_name, row.enodeb_id, row.enodeb_name, row.cell_id]
          : [fmtDate(ts), d_hour(ts), row.enodeb_id, row.ne_name]
      }
      const kpiVals = kpis.map((_, j) => {
        const v = cleanNumber(row[kpiAlias(j)])
        return v == null ? '' : String(v)
      })
      const counterVals = counters.map((col) => {
        const v = row[col]
        return v == null ? '' : String(v)
      })
      buf += [...meta, ...clusterVals, ...kpiVals, ...counterVals].map(csvEsc).join(',') + '\n'
      if ((i + 1) % CHUNK === 0) {
        await writeChunk(ws, buf)
        buf = ''
        emit(Math.round(((i + 1) / total) * 100), i + 1)
      }
    }
    if (buf) await writeChunk(ws, buf)
    await new Promise<void>((resolve, reject) => ws.end((err?: Error | null) => (err ? reject(err) : resolve())))
  } catch (err) {
    ws.destroy()
    throw err
  }

  emit(100, total)
  log(
    logs,
    'info',
    `Raw data export (${byCluster ? 'per cluster' : useCell ? 'per cell' : 'per eNodeB'}` +
      `${onlyClusters ? `, ${onlyClusters.length} cluster(s): ${onlyClusters.join(', ')}` : ''}): ` +
      `${total} rows × ${header.length} columns → ${req.filePath}`
  )
  return { rowCount: total, columns: header.length, filePath: req.filePath, logs }
}

/** Hour-of-day (0–23) of an epoch-ms instant, in local time. */
function d_hour(ts: number): number {
  return new Date(ts).getHours()
}

/* ------------------------------------------------------------------ */
/* Registration                                                        */
/* ------------------------------------------------------------------ */

export function registerDuckDBHandlers() {
  ipcMain.handle('kpi:parse', (event, req) => handleParse(event, req))
  ipcMain.handle('kpi:query', (event, req) => handleQuery(event, req))
  ipcMain.handle('kpi:chartOverlay', (event, req) => handleChartOverlay(event, req))
  ipcMain.handle('kpi:chartTimeline', (event, req) => handleChartTimeline(event, req))
  ipcMain.handle('kpi:chartEntityTrend', (event, req) => handleChartEntityTrend(event, req))
  ipcMain.handle('kpi:chartDayCompare', (event, req) => handleChartDayCompare(event, req))
  ipcMain.handle('kpi:exportRaw', (event, req) => handleExportRaw(event, req))
}
