/**
 * Parsing of the Ericsson-style compound `Cell` column described in CLAUDE.md §3.2,
 * with a fallback for files that already carry the fields as separate columns.
 */

export interface ParsedCell {
  cell_name: string;
  cell_id: string;
  enodeb_id: string;
  enodeb_name: string;
  cell_type: string;
}

const EMPTY: ParsedCell = {
  cell_name: "",
  cell_id: "",
  enodeb_id: "",
  enodeb_name: "",
  cell_type: "",
};

/**
 * Radio access technology of a Cell counter file, detected from which compound
 * identity column the row carries:
 *   - `4g` → `Cell` column     (Ericsson eNodeB compound, the original format)
 *   - `5g` → `NRDUCELL` column (gNodeB NR DU Cell compound)
 *   - `2g` → `GCELL` column    (GSM cell label; LAC/CI live in separate columns)
 * The Cell List join key stays `enodeb_id` + `cell_id` in every case; only the
 * source of those values changes per technology.
 */
export type System = "4g" | "5g" | "2g";
export function detectSystem(lower: Record<string, string>): System {
  if (lower["nrducell"]) return "5g";
  if (lower["gcell"]) return "2g";
  return "4g";
}

/** Split an Ericsson/Huawei-style "Key=Value, Key=Value" compound into a map. */
function parseKvPairs(value: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const part of value.split(", ")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    map[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return map;
}

/**
 * Parse a 4G compound string such as:
 *   "eNodeB Function Name=E_GRT034M41_X, Local Cell ID=53, Cell Name=..., eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD"
 *
 * Logic (per PRD): split on ", ", take the value after the FIRST "=".
 * Returns null if the string does not look like a compound Cell value.
 */
export function parseCompoundCell(value: string): ParsedCell | null {
  if (!value || value.indexOf("=") === -1) return null;
  const map = parseKvPairs(value);
  const result: ParsedCell = {
    cell_name: map["Cell Name"] ?? "",
    cell_id: map["Local Cell ID"] ?? "",
    enodeb_id: map["eNodeB ID"] ?? "",
    enodeb_name: map["eNodeB Function Name"] ?? "",
    cell_type: map["Cell FDD TDD indication"] ?? "",
  };

  // Consider it a successful parse only if we extracted at least an id/name.
  if (!result.cell_id && !result.cell_name && !result.enodeb_id) return null;
  return result;
}

/**
 * Parse a 5G `NRDUCELL` compound, e.g.:
 *   "gNodeB Function Name=…, NR DU Cell ID=24, NR DU Cell Name=C_…, gNodeB ID=5149797, Cell ID=24"
 * Maps gNodeB ID → enodeb_id and Cell ID → cell_id (same join key as 4G).
 */
export function parseNrCell(value: string): ParsedCell | null {
  if (!value || value.indexOf("=") === -1) return null;
  const map = parseKvPairs(value);
  const result: ParsedCell = {
    cell_name: map["NR DU Cell Name"] ?? "",
    cell_id: map["Cell ID"] ?? "",
    enodeb_id: map["gNodeB ID"] ?? "",
    enodeb_name: map["gNodeB Function Name"] ?? "",
    cell_type: "",
  };
  if (!result.cell_id && !result.cell_name && !result.enodeb_id) return null;
  return result;
}

/** Extract the GSM cell name from a 2G `GCELL` compound (LABEL=…, CellIndex=…, CGI=…). */
export function parse2gCellName(value: string): string {
  if (!value || value.indexOf("=") === -1) return "";
  return parseKvPairs(value)["LABEL"] ?? "";
}

/**
 * Resolve cell identity from a raw CSV row according to its radio technology.
 * `neName` is the row's NE Name column (Huawei files expose eNodeB name there).
 * `system` is detected once per file via {@link detectSystem}; when omitted it
 * is inferred from `lower` for convenience.
 */
export function resolveCell(
  row: Record<string, unknown>,
  lower: Record<string, string>,
  neName: string,
  system: System = detectSystem(lower)
): ParsedCell | null {
  if (system === "5g") {
    const raw = pick(row, lower, ["nrducell"]);
    if (typeof raw === "string") {
      const parsed = parseNrCell(raw);
      if (parsed) {
        if (!parsed.enodeb_name && neName) parsed.enodeb_name = neName;
        return parsed;
      }
    }
    return null;
  }

  if (system === "2g") {
    // Cell name comes from GCELL's LABEL; join keys come from the separate
    // LAC (→ enodeb_id) and CI (→ cell_id) columns.
    const raw = pick(row, lower, ["gcell"]);
    const cellName = typeof raw === "string" ? parse2gCellName(raw) : "";
    const enodeb_id = str(pick(row, lower, ["lac"]));
    const cell_id = str(pick(row, lower, ["ci"]));
    if (!cellName && !enodeb_id && !cell_id) return null;
    return { cell_name: cellName, cell_id, enodeb_id, enodeb_name: neName, cell_type: "2G" };
  }

  // 4G: compound `Cell` column, then fall back to already-separated columns.
  const cellRaw = pick(row, lower, ["cell"]);
  if (typeof cellRaw === "string") {
    const parsed = parseCompoundCell(cellRaw);
    if (parsed) {
      if (!parsed.enodeb_name && neName) parsed.enodeb_name = neName;
      return parsed;
    }
  }

  const fallback: ParsedCell = {
    cell_name: str(pick(row, lower, ["cell_name", "cell name"])),
    cell_id: str(pick(row, lower, ["cell_id", "local cell id", "cellid"])),
    enodeb_id: str(pick(row, lower, ["enodeb_id", "enodeb id", "enodebid"])),
    enodeb_name:
      str(pick(row, lower, ["enodeb_name", "enodeb function name", "ne name"])) ||
      neName,
    cell_type: str(pick(row, lower, ["cell_type", "cell fdd tdd indication"])),
  };

  if (!fallback.cell_id && !fallback.cell_name && !fallback.enodeb_id) {
    return EMPTY === fallback ? null : null;
  }
  return fallback;
}

/** Build a lowercase-key → original-key index for case-insensitive lookups. */
export function lowerKeyIndex(row: Record<string, unknown>): Record<string, string> {
  const idx: Record<string, string> = {};
  for (const key of Object.keys(row)) idx[key.toLowerCase().trim()] = key;
  return idx;
}

function pick(
  row: Record<string, unknown>,
  lower: Record<string, string>,
  candidates: string[]
): unknown {
  for (const c of candidates) {
    const key = lower[c];
    if (key !== undefined) return row[key];
  }
  return undefined;
}

function str(v: unknown): string {
  return v == null ? "" : String(v).trim();
}
