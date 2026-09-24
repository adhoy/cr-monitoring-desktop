import path from 'path'

/**
 * The main process's sanitising boundary — every function that stands between
 * untrusted input and something dangerous (SQL executed by DuckDB with full Node
 * privileges, or a filesystem path).
 *
 * These lived inline in `duckdb-handler.ts` and `main.ts`, which meant the entire
 * security boundary had no test coverage: the hardening documented in CLAUDE.md
 * §29/§31/§33 rested on functions nothing verified. Gathering them here makes
 * that boundary a single, named, testable surface — see `security.test.ts`.
 *
 * Everything in this module must stay **pure** (no `electron` import, no I/O) so
 * it can be exercised without an Electron runtime.
 *
 * Rules for anyone extending this file:
 *   - Do NOT widen `ALLOWED_FUNCS`. The genuine need is basic aggregation plus
 *     arithmetic; every addition is a new way to reach DuckDB's file/network
 *     table functions.
 *   - Any new SQL that interpolates a column or table name goes through
 *     `quoteIdent`; any that interpolates a string literal goes through
 *     `sqlStr`; any that interpolates a number goes through `finiteNum`.
 */

/* ------------------------------------------------------------------ */
/* SQL literal / identifier escaping                                   */
/* ------------------------------------------------------------------ */

/** Escape a SQL string literal by doubling embedded single quotes. */
export function sqlStr(v: string): string {
  return `'${v.replace(/'/g, "''")}'`
}

/**
 * Quote a SQL identifier (column / table name), doubling any embedded `"` so a
 * crafted CSV header can never break out of the quotes and inject SQL. Column
 * names flow here straight from an untrusted counter CSV header, so this is the
 * identifier-side counterpart to the `isSafeQuotedFormula` allowlist that guards
 * the `SQL Formula` column (§29). Without the doubling, a header such as
 * `x" DOUBLE); COPY (SELECT …) TO 'file'; --` would escape `CREATE TABLE (… )`.
 */
export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`
}

/* ------------------------------------------------------------------ */
/* KPI formula conversion + allowlist                                  */
/* ------------------------------------------------------------------ */

/**
 * Convert a user formula to DuckDB-safe SQL: AlaSQL `[col]` → `"col"`, then quote
 * every recognised counter column (longest first) so exact case and special
 * characters (spaces, dots, parens) survive. Columns already double-quoted are
 * left alone.
 *
 * A final fallback quotes any remaining bare *dotted* identifier (plus an
 * optional trailing " (unit)" suffix) that the known-column pass missed — e.g.
 * a counter the formula references by a name not in `counterColumns` (a file
 * that wasn't loaded, or a slight naming mismatch). Without this DuckDB throws
 * `Parser Error: syntax error` on the dots. It tokenises so already-quoted
 * "..." spans are left whole (never re-entered — names may contain `-`, as in
 * `L.E-RAB...`), and SQL function names have no dot so calls like `sum(...)` /
 * `nullif(...)` are untouched.
 */
export function autoQuoteFormula(formula: string, counterColumns: string[]): string {
  let out = formula.replace(/\[([^\]]+)\]/g, '"$1"')
  const sorted = [...counterColumns].sort((a, b) => b.length - a.length)
  for (const col of sorted) {
    if (!out.includes(col)) continue
    const escaped = col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(?<!")${escaped}(?!")`, 'g')
    out = out.replace(re, `"${col}"`)
  }
  out = out.replace(
    /"[^"]*"|[A-Za-z_][\w-]*(?:\.[\w-]+)+(?:\s+\([^)]*\))?/g,
    (m) => (m.startsWith('"') ? m : `"${m}"`),
  )
  return out
}

/**
 * Functions a KPI formula may call. Only basic aggregation + a few pure scalar
 * helpers are allowed — deliberately NOT DuckDB's file/network table functions
 * (read_csv, read_text, read_blob, …) which a malicious Formula CSV could use to
 * read local files or reach the network. Names are matched case-insensitively.
 */
export const ALLOWED_FUNCS = new Set([
  'SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'NULLIF', 'COALESCE', 'ABS', 'ROUND', 'GREATEST', 'LEAST',
])

/**
 * Validate an ALREADY auto-quoted formula. `autoQuoteFormula` wraps every column
 * name in "…", so after stripping quoted spans the only bare identifiers that can
 * remain are function names — each must be in `ALLOWED_FUNCS`. Everything else
 * (subqueries, statement separators `;`, file/network table functions, unknown
 * identifiers referencing missing counters) is rejected. The leftover punctuation
 * must be arithmetic/grouping only. This is what stops SQL injection through the
 * `SQL Formula` column of a user-supplied Formula CSV.
 */
export function isSafeQuotedFormula(quoted: string): boolean {
  if (quoted.includes(';')) return false
  const stripped = quoted.replace(/"[^"]*"/g, ' ')
  // SQL comments have no legitimate use in a KPI formula, and `-`/`/`/`*` are all
  // permitted arithmetic, so a trailing `--` or a `/* … */` would slip through the
  // character check below and comment out the rest of the generated statement —
  // turning one bad formula into a failure of the whole query. Reject outright.
  if (/--|\/\*|\*\//.test(stripped)) return false
  const idents = stripped.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []
  for (const id of idents) if (!ALLOWED_FUNCS.has(id.toUpperCase())) return false
  // Remaining characters (after removing identifiers) must be numbers, decimal
  // points, arithmetic operators, grouping parens/commas or whitespace only.
  const rest = stripped.replace(/[A-Za-z_][A-Za-z0-9_]*/g, ' ')
  if (!/^[\s0-9.+\-*/(),]*$/.test(rest)) return false
  // Parentheses must balance — a malformed formula (e.g. one truncated by a CSV
  // editor) would otherwise inject a Parser Error that fails the whole query
  // instead of degrading to a NULL column.
  let depth = 0
  for (const ch of stripped) {
    if (ch === '(') depth++
    else if (ch === ')' && --depth < 0) return false
  }
  return depth === 0
}

/* ------------------------------------------------------------------ */
/* IPC input validation (types are not enforced across the IPC bridge) */
/* ------------------------------------------------------------------ */

export type ScopeFilter = 'all' | 'cluster' | 'enodeb' | 'cell'

/** Coerce an IPC value to a finite number, or throw — never let it reach raw SQL. */
export function finiteNum(v: unknown, label: string): number {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) throw new Error(`Invalid numeric value for ${label}`)
  return n
}

/** Validate a {startTs,endTs} window from IPC (both interpolated into SQL). */
export function safeWin(
  win: { startTs: number; endTs: number } | undefined,
  label: string,
): { startTs: number; endTs: number } {
  return { startTs: finiteNum(win?.startTs, `${label}.startTs`), endTs: finiteNum(win?.endTs, `${label}.endTs`) }
}

const SCOPE_VALUES = new Set<ScopeFilter>(['all', 'cluster', 'enodeb', 'cell'])

/** Constrain an IPC-supplied scope to the known enum (interpolated into SQL). */
export function safeScope(s: unknown): ScopeFilter {
  return SCOPE_VALUES.has(s as ScopeFilter) ? (s as ScopeFilter) : 'all'
}

/**
 * How a cluster row summarises the cells beneath it (CLAUDE.md §41).
 * `weighted` is the historical behaviour — one `SUM(a)/SUM(b)` pooled over every
 * cell-hour in the cluster. The other three compute the KPI per cell first and
 * then take a distribution statistic across those cells.
 */
export type ClusterRollup = 'weighted' | 'median' | 'p10' | 'p90'

/**
 * SQL for the OUTER half of a distribution roll-up, keyed by the validated enum.
 *
 * This is a fixed table on purpose: `median`/`quantile_cont` must never be
 * reachable from a user-supplied string. The KPI formula from the CSV stays in
 * the INNER half, where it still passes `autoQuoteFormula` + `isSafeQuotedFormula`
 * exactly as before — so this feature does NOT widen `ALLOWED_FUNCS`.
 */
const ROLLUP_SQL: Record<Exclude<ClusterRollup, 'weighted'>, (col: string) => string> = {
  median: (col) => `median(${col})`,
  p10: (col) => `quantile_cont(${col}, 0.1)`,
  p90: (col) => `quantile_cont(${col}, 0.9)`,
}

/** Constrain an IPC-supplied roll-up to the known enum (selects SQL below). */
export function safeRollup(v: unknown): ClusterRollup {
  return v === 'median' || v === 'p10' || v === 'p90' ? v : 'weighted'
}

/**
 * Wrap an already-computed per-cell column in the roll-up's statistic.
 * `col` is always an internal alias (`k0`, `k1`, …), never user input.
 */
export function rollupExpr(rollup: ClusterRollup, col: string): string {
  if (rollup === 'weighted') throw new Error('rollupExpr: "weighted" has no outer aggregate')
  return ROLLUP_SQL[rollup](col)
}

/**
 * How raw rows are rolled up on export (CLAUDE.md §43). `entity` is the historical
 * behaviour — one row per cell (or eNodeB) per hour; `cluster` groups those rows
 * into one row per cluster per hour.
 */
export type ExportLevel = 'entity' | 'cluster'

/** Constrain an IPC-supplied export level to the known enum (picks the SQL shape). */
export function safeExportLevel(v: unknown): ExportLevel {
  return v === 'cluster' ? 'cluster' : 'entity'
}

/** Aggregation operator for one counter column — mirrors `AggOp` in the renderer. */
export type AggOp = 'SUM' | 'AVG' | 'MAX' | 'MIN'

const AGG_VALUES = new Set<AggOp>(['SUM', 'AVG', 'MAX', 'MIN'])

/**
 * Constrain an IPC-supplied aggregation operator to the known enum.
 *
 * Same rule as `safeRollup`: the operator names an SQL function, so it is chosen
 * from a fixed set here and never interpolated from renderer input — widening
 * this set is widening what the export can execute.
 *
 * SUM is the fallback because a raw counter is an amount, and totals are the only
 * roll-up that stays arithmetically recomposable downstream: a ratio rebuilt from
 * summed numerator and denominator is the real ratio, one rebuilt from averaged
 * ones is not.
 */
export function safeAgg(v: unknown): AggOp {
  return AGG_VALUES.has(v as AggOp) ? (v as AggOp) : 'SUM'
}

/**
 * Aggregate one column with a validated operator. `col` must already be a quoted
 * identifier (`quoteIdent`) or an internal alias — never a raw name from a CSV.
 */
export function aggExpr(op: AggOp, col: string): string {
  return `${safeAgg(op)}(${col})`
}

/**
 * Constrain an IPC-supplied list of names — the clusters a raw export is limited
 * to (CLAUDE.md §45). `null`/`undefined` means "no filter". Anything else that is
 * not an array fails **closed** to an empty list, which the export turns into
 * "match nothing": a malformed filter must never widen into exporting every row.
 * Non-string entries are dropped and duplicates collapsed; the survivors are still
 * only ever interpolated through `sqlStr`.
 */
export function safeNameList(v: unknown): string[] | null {
  if (v == null) return null
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((x): x is string => typeof x === 'string'))]
}

/* ------------------------------------------------------------------ */
/* Output escaping / file naming                                       */
/* ------------------------------------------------------------------ */

/**
 * Escape one CSV field, and neutralise spreadsheet formula injection: a leading
 * `= + - @` (or tab/CR) makes Excel/Sheets evaluate the cell, and cell/eNodeB/
 * cluster names come straight from an untrusted CSV. Prefix a `'` so such a value
 * renders as text — but leave genuine numbers (e.g. a negative counter) untouched.
 */
export function csvEsc(v: unknown): string {
  let s = v == null ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * Reduce a renderer-suggested file name to a bare, safe `*.csv` basename. Only
 * the name is honoured — never a directory — so a save dialog always opens in the
 * OS default location rather than one the renderer chose, and `writeTempFile`
 * cannot be used to drop arbitrary bytes under an arbitrary extension.
 */
export function safeCsvName(suggested: unknown, fallback: string): string {
  const base = path.basename(String(suggested ?? '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
  const trimmed = base.replace(/^[.\s]+/, '').trim()
  if (!trimmed) return fallback
  return trimmed.toLowerCase().endsWith('.csv') ? trimmed : `${trimmed}.csv`
}
