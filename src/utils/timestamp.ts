/**
 * Timestamp parsing. Handles the formats seen in real exports:
 *   - "M/D/YYYY H:MM:SS AM/PM"  (PRD §3.1, Ericsson)
 *   - "MM/DD/YYYY HH:MM:SS"     (24-hour, Huawei PPD exports)
 *   - ISO-8601 fallback
 * Returns epoch milliseconds, or null if unparseable.
 */
export function parseTimestamp(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;

  const s = String(raw).trim();
  if (!s) return null;

  // M/D/YYYY H:MM[:SS] [AM/PM]
  const m = s.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i
  );
  if (m) {
    let hour = parseInt(m[4], 10);
    const ampm = m[7]?.toUpperCase();
    if (ampm === "PM" && hour < 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
    const month = parseInt(m[1], 10) - 1;
    const day = parseInt(m[2], 10);
    const year = parseInt(m[3], 10);
    const min = parseInt(m[5], 10);
    const sec = m[6] ? parseInt(m[6], 10) : 0;
    const d = new Date(year, month, day, hour, min, sec);
    return Number.isNaN(d.getTime()) ? null : d.getTime();
  }

  // ISO / native fallback.
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/** Truncate an epoch ms value down to the start of its hour. */
export function floorToHour(ts: number): number {
  return ts - (ts % 3_600_000);
}
