/** Coerce AlaSQL output to a finite number or null (handles NaN / Infinity). */
export function cleanNumber(v: unknown): number | null {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
