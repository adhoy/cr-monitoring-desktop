/**
 * CSV field escaping for renderer-side exports (chart CSV, KPI table CSV).
 *
 * This existed as three byte-identical copies — `csvEsc` in KPIChart, `esc`
 * inside App's export handler, and `csvEsc` in the main process. Duplicated
 * security logic is how a hardening fix silently regresses: someone patches one
 * copy and the other two keep the hole. The main process keeps its own copy in
 * `electron/security.ts` (it cannot import from `src/`), but the two renderer
 * copies now share this one — and both are covered by `csvExport.test.ts`.
 */

/**
 * Escape one CSV field, and neutralise spreadsheet formula injection.
 *
 * A cell beginning `=`, `+`, `-`, `@`, tab or CR is executed by Excel/Sheets when
 * the file is opened, and cell/eNodeB/cluster names originate in an untrusted
 * CSV. Such values get a leading `'` so they render as text. Genuine numbers are
 * exempt — a negative counter like `-5` must survive as a number, not `'-5`.
 */
export function csvEsc(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !Number.isFinite(Number(s))) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
