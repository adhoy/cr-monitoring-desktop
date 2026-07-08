import type { KpiFormula } from "@/types";

/**
 * Pre-flight format validation of KPI formulas, run when Generate is clicked —
 * BEFORE any raw counter CSV is read into DuckDB — so a malformed Formula file
 * fails fast with a pointed message instead of surfacing later as an opaque
 * DuckDB error or a silently-empty KPI.
 *
 * The rules mirror the DuckDB handler's autoQuoteFormula + isSafeQuotedFormula
 * pipeline, with one deliberate difference: counter columns are not known yet
 * at this point (the data has not been parsed), so a bare identifier that is
 * not in call position is presumed to be a counter reference. Whether those
 * counters actually exist in the data is checked after parse (kpiCoverage §18).
 */

/** Functions a formula may call — must stay in sync with the DuckDB handler's
 *  ALLOWED_FUNCS (§29). */
export const ALLOWED_FUNCS = [
  "SUM", "AVG", "MIN", "MAX", "COUNT", "NULLIF", "COALESCE", "ABS", "ROUND", "GREATEST", "LEAST",
] as const;
const ALLOWED_FUNC_SET = new Set<string>(ALLOWED_FUNCS);

/** SQL keywords that signal a statement rather than an arithmetic expression.
 *  The engine would reject these anyway; flagging them here gives the user a
 *  named reason instead of an empty KPI. */
const SQL_KEYWORDS = new Set([
  "select", "from", "where", "union", "join", "on", "insert", "update", "delete",
  "drop", "create", "alter", "attach", "detach", "install", "load", "pragma",
  "set", "copy", "call", "execute", "with", "into", "values", "table",
  "case", "when", "then", "else", "end", "having", "group", "order", "by", "limit",
]);

/**
 * Validate one formula's *format*. Returns a list of human-readable issues;
 * empty means the formula is well-formed (it may still reference counters that
 * turn out to be absent from the data — that is a coverage warning, not a
 * format error).
 */
export function validateFormulaFormat(formula: string): string[] {
  const issues: string[] = [];
  const src = formula.trim();
  if (!src) return ["formula is empty"];
  if (src.includes(";")) issues.push(`contains ";" — multiple statements are not allowed`);

  // AlaSQL [col] → "col", exactly like autoQuoteFormula's first step. Any
  // bracket left over was never closed (or never opened).
  const s = src.replace(/\[([^\]]+)\]/g, '"$1"');
  if (s.includes("[") || s.includes("]")) issues.push("unbalanced square brackets [ ]");
  if (((s.match(/"/g) ?? []).length) % 2 !== 0) issues.push('unbalanced double quotes "');

  // Remove column references — "quoted" names and bare dotted counter names
  // (same tokenizer as the engine) — leaving only the SQL surface to validate.
  const stripped = s
    .replace(/"[^"]*"/g, " ")
    .replace(/[A-Za-z_][\w-]*(?:\.[\w-]+)+(?:\s+\([^)]*\))?/g, " ");

  // Parenthesis balance (parens inside column names are already stripped). A
  // truncated formula — e.g. a multi-line CSV field cut short — shows up here.
  let depth = 0;
  let balanced = true;
  for (const ch of stripped) {
    if (ch === "(") depth++;
    else if (ch === ")" && --depth < 0) { balanced = false; break; }
  }
  if (!balanced || depth !== 0) issues.push("unbalanced parentheses ( )");

  // Identifiers in call position must be allowed functions; bare identifiers
  // are presumed counter names unless they are SQL keywords.
  const idRe = /[A-Za-z_][A-Za-z0-9_]*/g;
  const badFuncs = new Set<string>();
  const badKeywords = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = idRe.exec(stripped))) {
    const tok = m[0];
    if (/^\s*\(/.test(stripped.slice(m.index + tok.length))) {
      if (!ALLOWED_FUNC_SET.has(tok.toUpperCase())) badFuncs.add(tok);
    } else if (SQL_KEYWORDS.has(tok.toLowerCase())) {
      badKeywords.add(tok);
    }
  }
  if (badFuncs.size) {
    issues.push(`function not allowed: ${[...badFuncs].join(", ")} (allowed: ${ALLOWED_FUNCS.join(", ")})`);
  }
  if (badKeywords.size) issues.push(`SQL keyword not allowed: ${[...badKeywords].join(", ")}`);

  // Whatever remains must be numbers / arithmetic / grouping only.
  const leftover = stripped.replace(/[A-Za-z_][A-Za-z0-9_]*/g, " ").replace(/[\s0-9.+\-*/(),;]/g, "");
  if (leftover) issues.push(`invalid character(s): ${[...new Set(leftover)].join(" ")}`);

  return issues;
}

export interface FormulaIssue {
  kpiId: string;
  name: string;
  issues: string[];
}

/** Format-check every formula; returns only the ones with problems. */
export function validateKpiFormulas(formulas: KpiFormula[]): FormulaIssue[] {
  const out: FormulaIssue[] = [];
  for (const f of formulas) {
    const issues = validateFormulaFormat(f.sql_formula);
    if (issues.length) out.push({ kpiId: f.kpi_id, name: f.display_name || f.kpi_id, issues });
  }
  return out;
}
