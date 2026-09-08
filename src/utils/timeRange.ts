/**
 * Parse the `YYYY-MM-DD:HH` time-range tokens used by the Before/After config.
 * A range is inclusive of both endpoints at hour granularity (multi-day supported).
 */

export interface HourBound {
  /** Epoch ms at the start of the given hour. */
  ts: number;
  label: string;
}

const RE = /^(\d{4})-(\d{2})-(\d{2}):(\d{1,2})$/;

/** Parse a single `YYYY-MM-DD:HH` token into epoch ms (start of that hour). */
export function parseHourToken(token: string): number | null {
  const t = token.trim();
  const m = t.match(RE);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10) - 1;
  const day = parseInt(m[3], 10);
  const hour = parseInt(m[4], 10);
  if (hour > 23 || month > 11 || day > 31) return null;
  const d = new Date(year, month, day, hour, 0, 0, 0);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

export interface RangeResult {
  startTs: number;
  /** Exclusive end (start of the hour AFTER the chosen end hour). */
  endTs: number;
  /** Number of whole hours covered. */
  hours: number;
  error?: string;
}

/**
 * Build an inclusive [start, end] hour range. `endTs` in the result is the
 * exclusive upper bound (end hour + 1h) so the worker can filter with `< endTs`.
 */
export function buildRange(startToken: string, endToken: string): RangeResult | null {
  const start = parseHourToken(startToken);
  const end = parseHourToken(endToken);
  if (start == null || end == null) return null;
  if (end < start) {
    return { startTs: start, endTs: start, hours: 0, error: "End is before start." };
  }
  const endExclusive = end + 3_600_000;
  const hours = Math.round((endExclusive - start) / 3_600_000);
  return { startTs: start, endTs: endExclusive, hours };
}

/** Format an epoch ms value back into a `YYYY-MM-DD:HH` token (local time). */
export function formatHourToken(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}:${p(d.getHours())}`;
}

/* ------------------------------------------------------------------ */
/* datetime-local (the dashboard's native pickers)                     */
/* ------------------------------------------------------------------ */

/** Parse a `datetime-local` value ("YYYY-MM-DDTHH:MM") → epoch ms, or null. */
export function dtLocalToTs(value: string): number | null {
  if (!value) return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{1,2}):(\d{2})/);
  if (!m) {
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  const d = new Date(
    +m[1],
    +m[2] - 1,
    +m[3],
    +m[4],
    +m[5],
    0,
    0
  );
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** Format epoch ms → `datetime-local` value ("YYYY-MM-DDTHH:MM"), local time. */
export function tsToDtLocal(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Shift a `datetime-local` value by whole CALENDAR days, keeping the wall-clock
 * time. Used by the Before/After auto mode: "After starts 30 Aug 13:00" ⇒
 * "Before starts 23 Aug 13:00".
 *
 * Calendar arithmetic, not `ts ± n × 86_400_000`: across a DST boundary the
 * fixed-millisecond version lands an hour off, and the whole point here is that
 * the clock time the user picked is the thing that stays put.
 */
export function shiftDaysLocal(value: string, days: number): string {
  const ts = dtLocalToTs(value);
  if (ts == null) return "";
  const d = new Date(ts);
  const shifted = new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + days,
    d.getHours(),
    d.getMinutes(),
    0,
    0
  );
  return Number.isNaN(shifted.getTime()) ? "" : tsToDtLocal(shifted.getTime());
}

/* ------------------------------------------------------------------ */
/* Day helpers (Day-Compare chart mode)                                */
/* ------------------------------------------------------------------ */

/** Local midnight (start of day) for the day containing `ts`. */
export function dayStartOf(ts: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}

/** Local midnight of the day AFTER `dayStart` (exclusive window end; DST-safe). */
export function dayEndOf(dayStart: number): number {
  const d = new Date(dayStart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0).getTime();
}

/** Short "DD/MM" label for a day-start ts (local time). */
export function dayLabel(dayStart: number): string {
  const d = new Date(dayStart);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}`;
}

/** Every local day-start ts from the day of `minTs` through the day of `maxTs`. */
export function enumerateDays(minTs: number, maxTs: number): number[] {
  const out: number[] = [];
  const end = dayStartOf(maxTs);
  let d = new Date(dayStartOf(minTs));
  while (d.getTime() <= end) {
    out.push(d.getTime());
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, 0);
  }
  return out;
}

/**
 * Build an hour-granular window from two datetime-local strings.
 * `endTs` is exclusive (the end hour + 1h) so the worker filters with `< endTs`.
 */
export function dtWindow(start: string, end: string): { startTs: number; endTs: number; hours: number } | null {
  const s = dtLocalToTs(start);
  const e = dtLocalToTs(end);
  if (s == null || e == null) return null;
  const startTs = s - (s % 3_600_000);
  const endHour = e - (e % 3_600_000);
  if (endHour < startTs) return null;
  const endTs = endHour + 3_600_000;
  return { startTs, endTs, hours: Math.round((endTs - startTs) / 3_600_000) };
}
