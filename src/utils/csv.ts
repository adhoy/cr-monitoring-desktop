/**
 * Lightweight CSV utilities for the *config* files (Cell List, Formula KPI) that
 * are still parsed in the renderer. The heavy counter CSVs are parsed by DuckDB
 * in the Electron main process, so this module no longer depends on Papa Parse —
 * a small RFC-4180-ish parser covers the simple config files.
 */

/**
 * Real network exports (e.g. Huawei PPD) prepend several metadata lines before
 * the real header. We locate the header line heuristically and drop everything
 * above it. Matched against each *field* of a candidate line (not a loose
 * substring), so metadata such as "Update Time: …" can never be mistaken for the
 * header.
 */
const HEADER_FIELD_TOKENS = new Set([
  "start time",
  "timestamp",
  "time",
  "date",
  "ne name",
  "cell",
  "enodeb id",
  "enodeb function name",
]);

/** How many leading lines to scan for the real header before giving up. */
const PREAMBLE_SCAN_LIMIT = 30;

/** Split a CSV line into trimmed, unquoted, lower-cased field names. */
function splitHeaderFields(line: string): string[] {
  return line.split(",").map((x) => x.trim().replace(/^"|"$/g, "").trim().toLowerCase());
}

/**
 * Find the real header line (typically after a multi-line export preamble) and
 * drop everything above it. A line qualifies only if it has multiple comma-
 * separated fields and at least one field is a known header column name.
 */
export function stripPreamble(text: string): string {
  const lines = text.split(/\r?\n/);
  const limit = Math.min(lines.length, PREAMBLE_SCAN_LIMIT);
  for (let i = 0; i < limit; i++) {
    const line = lines[i];
    if (!line.includes(",")) continue; // metadata lines rarely have commas
    const fields = splitHeaderFields(line);
    if (fields.some((fld) => HEADER_FIELD_TOKENS.has(fld))) {
      return lines.slice(i).join("\n");
    }
  }
  return text; // No preamble detected — assume first line is the header.
}

export interface ParsedCsv {
  rows: Record<string, unknown>[];
  columns: string[];
  errors: string[];
}

/**
 * Parse a single CSV line into fields, honouring double-quoted values with
 * embedded commas and escaped quotes (`""`).
 */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/** Parse CSV text into objects, stripping export preambles first. */
export function parseCsvText(text: string): ParsedCsv {
  const clean = stripPreamble(text);
  const lines = clean.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) return { rows: [], columns: [], errors: [] };

  const columns = parseCsvLine(lines[0]).map((h) => h.trim()).filter(Boolean);
  const rows: Record<string, unknown>[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const fields = parseCsvLine(lines[i]);
    const row: Record<string, unknown> = {};
    for (let c = 0; c < columns.length; c++) {
      row[columns[c]] = fields[c] ?? "";
    }
    rows.push(row);
  }

  return { rows, columns, errors };
}

/**
 * Literal string representations of "missing" that should be treated as blank
 * (matched case-insensitively, after trimming).
 */
const NULL_TOKENS = new Set([
  "nil",
  "null",
  "(null)",
  "n/a",
  "na",
  "#n/a",
  "none",
  "nan",
  "-",
  "--",
]);

/** True if a trimmed string is a null/empty placeholder (case-insensitive). */
export function isNullLike(s: string): boolean {
  return s === "" || NULL_TOKENS.has(s.toLowerCase());
}

/** Convert a raw cell value to a number when it looks numeric, else keep string. */
export function coerce(v: unknown): number | string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? v : "";
  const s = String(v).trim();
  // Blank or a null placeholder ("nil", "null", "N/A", "-", …) → empty string.
  if (isNullLike(s)) return "";
  // Strip thousands separators only when the value is clearly numeric.
  const cleaned = s.replace(/,/g, "");
  if (/^-?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return s;
}
