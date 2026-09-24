import type { AggOp, CellListRow, ClusterRollup, KpiFormula } from "@/types";
import { isNullLike, parseCsvText } from "./csv";
import { lowerKeyIndex } from "./cellParser";

function get(row: Record<string, unknown>, lower: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const orig = lower[k];
    if (orig !== undefined && row[orig] != null) return String(row[orig]).trim();
  }
  return "";
}

/**
 * Cluster columns in the Cell List are POSITIONAL: `Cluster_2` is a different
 * column from `Cluster_3`, and the raw export emits one `Cluster_N` column per
 * position. So a header has to map to a fixed *slot*, never to "the next free
 * place in a list" — compacting the values is what made an extra un-numbered
 * `Cluster` column (or a blank `Cluster_2`) shift every later cluster into the
 * neighbouring export column.
 */
const CLUSTER_NUMBERED = /^cluster[\s_-]*(\d{1,2})$/;

/** Cluster headers without a number — they take the first free slot. */
const CLUSTER_UNNUMBERED = new Set(["cluster", "cluster_name", "cluster name", "area"]);

/**
 * Map each cluster column of a Cell List header to its 0-based slot.
 * Numbered columns own the slot their number names (`Cluster_3` → slot 2), so
 * they keep their position no matter what else the file contains; un-numbered
 * ones (`Cluster`, `Cluster Name`, `Area`) fill the slots left over. A file with
 * both `Cluster` and `Cluster_1..5` therefore keeps `Cluster_2` in slot 1
 * instead of pushing it one column to the right.
 */
export function clusterSlotMap(columns: string[]): Map<string, number> {
  const numbered: { col: string; slot: number }[] = [];
  const plain: string[] = [];
  for (const col of columns) {
    const lc = col.toLowerCase().trim();
    const m = CLUSTER_NUMBERED.exec(lc);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1) numbered.push({ col, slot: n - 1 });
      continue;
    }
    if (CLUSTER_UNNUMBERED.has(lc)) plain.push(col);
  }
  const out = new Map<string, number>();
  const used = new Set<number>();
  const claim = (col: string, from: number) => {
    let slot = from;
    while (used.has(slot)) slot++; // duplicate headers → next free slot
    used.add(slot);
    out.set(col, slot);
  };
  numbered.sort((a, b) => a.slot - b.slot);
  for (const { col, slot } of numbered) claim(col, slot);
  for (const col of plain) claim(col, 0);
  return out;
}

/**
 * Parse a Cell List file → CELL_LIST rows.
 * Accepts flexible header names (cell_id / Local Cell ID, enodeb_id / eNodeB ID,
 * ne_name / NE Name). A cell may belong to multiple clusters via `cluster` and
 * `cluster_1`..`cluster_5`; every value is collected twice — into `clusterSlots`
 * at its own column position (blank columns stay blank) and, de-duplicated and
 * compacted, into `clusters` for membership lookups.
 */
export function parseCellList(text: string): { rows: CellListRow[]; errors: string[] } {
  const { rows, columns, errors } = parseCsvText(text);
  // Header → slot is a property of the file, so resolve it once.
  const slotOf = clusterSlotMap(columns);
  const out: CellListRow[] = [];
  for (const raw of rows) {
    const lower = lowerKeyIndex(raw);

    // Positional first: slot i holds the value of the Cell List's Cluster_{i+1}.
    const clusterSlots: string[] = [];
    for (const [col, slot] of slotOf) {
      const val = raw[col] == null ? "" : String(raw[col]).trim();
      // "NIL"/"N/A"/"-" is how an export spells an empty cell — an empty slot,
      // not a cluster literally named "NIL".
      if (isNullLike(val)) continue;
      while (clusterSlots.length <= slot) clusterSlots.push("");
      if (!clusterSlots[slot]) clusterSlots[slot] = val;
    }
    // Compact, de-duplicated membership list (cluster grouping, chips, filters).
    const clusters: string[] = [];
    for (const val of clusterSlots) if (val && !clusters.includes(val)) clusters.push(val);

    const row: CellListRow = {
      cell_id: get(raw, lower, ["cell_id", "local cell id", "cellid", "cell id"]),
      enodeb_id: get(raw, lower, ["enodeb_id", "enodeb id", "enodebid"]),
      ne_name: get(raw, lower, ["ne_name", "ne name", "enodeb_name", "enodeb function name"]),
      clusters,
      clusterSlots,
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

/**
 * Volume-shaped KPI names: the ones a cluster wants TOTALLED, never described by
 * a median (§41). "The median cell carried 1.2 GB" answers nothing anyone asks
 * about a cluster's payload; "the cluster carried 480 GB" does.
 *
 * Deliberately narrow. Rate-shaped measures are NOT here even when they sound
 * volumetric — throughput (Mbps) and utilisation are per-cell rates whose
 * distribution across cells is exactly the interesting part. A term that catches
 * a rate by accident is worse than one that misses a volume, because the user
 * sees the miss in the sidebar and can flip it; a silent wrong default they
 * cannot see is what makes a number quietly untrustworthy.
 */
const VOLUME_TERMS = ["traffic", "payload", "volume", "erlang", "erl", "byte", "bytes", "octet", "tonnage"];

/** Units that only ever measure an amount, so summing is the only sane roll-up. */
const VOLUME_UNITS = ["kb", "mb", "gb", "tb", "pb", "byte", "bytes", "erl", "erlang"];

/**
 * Seed for `KpiFormula.weighted`: does this KPI look like a volume?
 * A default, not a verdict — the sidebar lets the user flip any KPI.
 */
export function isVolumeKpi(name: string, unit = "", counter = ""): boolean {
  const hay = `${name} ${counter}`.toLowerCase();
  // Word-ish boundaries so "erl" does not fire inside "overload".
  if (VOLUME_TERMS.some((t) => new RegExp(`(^|[^a-z])${t}([^a-z]|$)`).test(hay))) return true;
  return VOLUME_UNITS.includes(unit.trim().toLowerCase());
}

/**
 * Which end of the distribution a percentile roll-up lands on for THIS KPI.
 *
 * P10 is always the low tail and P90 the high one, but which of those carries
 * the bad news flips with the KPI's direction: for CSSR (higher is better) the
 * painful decile is P10, while for Drop Rate (lower is better) it is P90. The
 * roll-up buttons stay literally named — "worst" on a global control would be
 * wrong for half the KPIs at once — so the reading is spelled out per KPI.
 *
 * `null` when there is nothing honest to say:
 *  - `weighted`/`median` — a median is the typical cell whichever way it points;
 *  - an auto-generated KPI (§26), which carries a placeholder `UP` nobody chose.
 *    Calling a raw counter's P90 "best" would be inventing a claim from a default.
 */
export function percentileTail(rollup: ClusterRollup, kpi: KpiFormula): "best" | "worst" | null {
  if (rollup !== "p10" && rollup !== "p90") return null;
  if (kpi.auto) return null;
  const lowEndIsWorst = kpi.direction === "UP";
  const isLowEnd = rollup === "p10";
  return isLowEnd === lowEndIsWorst ? "worst" : "best";
}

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
      weighted: isVolumeKpi(col, deriveUnit("", col), col),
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
    out.push({
      kpi_id, kpi_name: name, display_name: name, sql_formula: formula, unit, direction,
      order: out.length,
      weighted: isVolumeKpi(name, unit),
    });
  }
  return { rows: out, errors };
}
