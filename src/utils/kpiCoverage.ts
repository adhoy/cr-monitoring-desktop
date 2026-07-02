import type { KpiFormula } from "@/types";

/**
 * KPI-formula counter coverage: which counter columns a formula references, and
 * which of those are absent from the parsed CSV data. Used to warn (before
 * Calculate) that a KPI has no underlying counter data and let the user take it
 * out of the aggregation.
 *
 * Reference extraction mirrors `autoQuoteFormula` in the DuckDB handler: AlaSQL
 * `[col]`, double-quoted `"col"`, bare dotted names (with optional " (unit)"
 * suffix, hyphens allowed as in `L.E-RAB...`), and plain identifiers that are
 * not SQL function calls.
 */

// SQL functions / keywords that may appear bare in a formula but are not counters.
const SQL_TOKENS = new Set([
  "sum", "avg", "min", "max", "count", "median", "mode", "stddev", "variance",
  "nullif", "coalesce", "ifnull", "nvl", "if", "abs", "round", "floor", "ceil",
  "ceiling", "sqrt", "pow", "power", "exp", "ln", "log", "log10", "greatest",
  "least", "cast", "try_cast", "case", "when", "then", "else", "end",
  "and", "or", "not", "as", "distinct", "null", "true", "false",
]);

/** Every counter-column reference in a KPI SQL formula. */
export function extractCounterRefs(sqlFormula: string): string[] {
  const refs = new Set<string>();
  let s = sqlFormula;
  // [bracketed] and "quoted" names are unambiguous column references.
  s = s.replace(/\[([^\]]+)\]/g, (_, n) => (refs.add(String(n).trim()), " "));
  s = s.replace(/"([^"]+)"/g, (_, n) => (refs.add(String(n).trim()), " "));
  // Bare dotted names (+ optional " (unit)" suffix), e.g. L.E-RAB.AbnormRel.TNL (None).
  s = s.replace(/[A-Za-z_][\w-]*(?:\.[\w-]+)+(?:\s+\([^)]*\))?/g, (m) => (refs.add(m.trim()), " "));
  // Remaining plain identifiers that are not function calls (e.g. avail_time).
  s = s.replace(/[A-Za-z_]\w*\s*\(?/g, (m) => {
    if (m.trimEnd().endsWith("(")) return m; // identifier( … → a function call
    const tok = m.trim();
    if (tok && !SQL_TOKENS.has(tok.toLowerCase())) refs.add(tok);
    return " ";
  });
  return [...refs];
}

/** Counter references in `sqlFormula` that are absent from the parsed data. */
export function missingCounters(sqlFormula: string, counterColumns: string[]): string[] {
  if (!counterColumns.length) return [];
  const have = new Set(counterColumns);
  return extractCounterRefs(sqlFormula).filter((ref) => !have.has(ref));
}

/** kpi_id → missing counter columns, only for KPIs that reference at least one. */
export function kpiMissingMap(formulas: KpiFormula[], counterColumns: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!counterColumns.length) return out;
  for (const k of formulas) {
    const miss = missingCounters(k.sql_formula, counterColumns);
    if (miss.length) out[k.kpi_id] = miss;
  }
  return out;
}
