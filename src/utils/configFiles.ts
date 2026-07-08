import type { AggOp, CellListRow, KpiFormula } from "@/types";
import { parseCsvText } from "./csv";
import { lowerKeyIndex } from "./cellParser";

function get(row: Record<string, unknown>, lower: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const orig = lower[k];
    if (orig !== undefined && row[orig] != null) return String(row[orig]).trim();
  }
  return "";
}

/** Column headers (lower-cased) that may hold a cluster name. */
const CLUSTER_KEYS = [
  "cluster",
  "cluster_1",
  "cluster_2",
  "cluster_3",
  "cluster_4",
  "cluster_5",
  "cluster 1",
  "cluster 2",
  "cluster 3",
  "cluster 4",
  "cluster 5",
  "cluster_name",
  "cluster name",
  "area",
];

/**
 * Parse a Cell List file → CELL_LIST rows.
 * Accepts flexible header names (cell_id / Local Cell ID, enodeb_id / eNodeB ID,
 * ne_name / NE Name). A cell may belong to multiple clusters via `cluster` and
 * `cluster_1`..`cluster_5`; every non-blank value is collected into `clusters`.
 */
export function parseCellList(text: string): { rows: CellListRow[]; errors: string[] } {
  const { rows, errors } = parseCsvText(text);
  const out: CellListRow[] = [];
  for (const raw of rows) {
    const lower = lowerKeyIndex(raw);

    // Collect every non-blank cluster column, de-duplicated, order preserved.
    const clusters: string[] = [];
    for (const key of CLUSTER_KEYS) {
      const orig = lower[key];
      if (orig === undefined) continue;
      const val = raw[orig] == null ? "" : String(raw[orig]).trim();
      if (val && !clusters.includes(val)) clusters.push(val);
    }

    const row: CellListRow = {
      cell_id: get(raw, lower, ["cell_id", "local cell id", "cellid", "cell id"]),
      enodeb_id: get(raw, lower, ["enodeb_id", "enodeb id", "enodebid"]),
      ne_name: get(raw, lower, ["ne_name", "ne name", "enodeb_name", "enodeb function name"]),
      clusters,
    };
    if (row.cell_id || row.enodeb_id || row.ne_name) out.push(row);
  }
  return { rows: out, errors };
}

/**
 * Derive a display unit: an explicit Unit column wins; otherwise fall back to a
 * trailing "(...)" in the KPI name; otherwise an empty string.
 */
export function deriveUnit(explicit: string, name: string): string {
  if (explicit) return explicit.replace(/^\(|\)$/g, "").trim();
  const m = name.match(/\(([^)]+)\)\s*$/);
  return m ? m[1].trim() : "";
}

/** Aggregation operators offered for auto-generated KPIs (default = first). */
export const AGG_OPS: AggOp[] = ["AVG", "SUM", "MAX", "MIN"];

/** SQL for an auto KPI: `OP([counter])`. Bracket form is quoted safely by the
 *  DuckDB handler's autoQuoteFormula, so special characters in the name survive. */
export function aggSql(counter: string, agg: AggOp): string {
  return `${agg}([${counter}])`;
}

/**
 * "Raw data only" mode: synthesize one KPI per counter column, with no formula
 * file required. Each KPI aggregates its counter with a per-KPI operator
 * (`AVG` by default; the user can switch to SUM / MAX / MIN). At cluster scope
 * the operator runs across every cell in the raw data. The number of KPIs (and
 * therefore the number of generatable charts) equals the number of counters.
 *
 * `prevAgg` (counter → operator) lets a re-parse keep operators the user already
 * picked, instead of resetting everything back to AVG.
 */
export function autoKpiFormulas(counterColumns: string[], prevAgg?: Record<string, AggOp>): KpiFormula[] {
  const out: KpiFormula[] = [];
  const seen = new Set<string>();
  counterColumns.forEach((col, i) => {
    let kpi_id = col.replace(/\s+/g, "_").replace(/[^\w]/g, "").slice(0, 40) || `counter_${i}`;
    while (seen.has(kpi_id)) kpi_id += "_";
    seen.add(kpi_id);
    const agg: AggOp = prevAgg?.[col] ?? "AVG";
    out.push({
      kpi_id,
      kpi_name: col,
      display_name: col,
      sql_formula: aggSql(col, agg),
      unit: deriveUnit("", col),
      direction: "UP",
      order: i,
      auto: true,
      counter: col,
      agg,
    });
  });
  return out;
}

/**
 * Parse a KPI formula file → KPI_FORMULAS rows.
 * Accepts `KPI Name`, `SQL Formula`, `Direction` (UP default), optional `Unit`.
 */
export function parseKpiFormulas(text: string): { rows: KpiFormula[]; errors: string[] } {
  const { rows, errors } = parseCsvText(text);
  const out: KpiFormula[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    const lower = lowerKeyIndex(raw);
    const name = get(raw, lower, ["kpi name", "kpi_name", "kpi", "name", "display_name"]);
    const formula = get(raw, lower, ["sql formula", "sql_formula", "formula", "sql"]);
    if (!name || !formula) {
      // A half-filled row is a format problem worth surfacing, not silence.
      if (name) errors.push(`KPI "${name}" has an empty SQL Formula — row skipped.`);
      else if (formula) errors.push(`A row has an SQL Formula but no KPI Name — row skipped.`);
      continue;
    }
    const dirRaw = get(raw, lower, ["direction", "dir", "higher_is_better"]).toUpperCase();
    const direction: KpiFormula["direction"] =
      dirRaw === "DOWN" || dirRaw === "FALSE" ? "DOWN" : "UP";
    // Unit: explicit column (incl. Indonesian headers) → fallback to name's "(...)".
    const unit = deriveUnit(get(raw, lower, ["unit", "satuan", "jenis satuan", "units"]), name);

    // Stable, unique id from the name.
    let kpi_id = name.replace(/\s+/g, "_").replace(/[^\w]/g, "").slice(0, 40) || `kpi_${out.length}`;
    while (seen.has(kpi_id)) kpi_id += "_";
    seen.add(kpi_id);

    // `order` preserves the row sequence from the formula CSV.
    out.push({ kpi_id, kpi_name: name, display_name: name, sql_formula: formula, unit, direction, order: out.length });
  }
  return { rows: out, errors };
}
