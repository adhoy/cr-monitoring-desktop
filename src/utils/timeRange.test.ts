import { describe, expect, it } from "vitest";
import { dtWindow, shiftDaysLocal, tsToDtLocal } from "./timeRange";

/**
 * `shiftDaysLocal` is what makes the Before/After "auto" mode work: Before is
 * After shifted back N calendar days, wall-clock time held fixed.
 */
describe("shiftDaysLocal", () => {
  it("shifts a week back, keeping the hour (the reported example)", () => {
    // After starts 30 Aug 2026 13:00 → Before starts 23 Aug 2026 13:00.
    expect(shiftDaysLocal("2026-08-30T13:00", -7)).toBe("2026-08-23T13:00");
  });

  it("applies to the end of the window the same way", () => {
    expect(shiftDaysLocal("2026-08-30T17:00", -7)).toBe("2026-08-23T17:00");
  });

  it("crosses month and year boundaries", () => {
    expect(shiftDaysLocal("2026-03-03T09:00", -7)).toBe("2026-02-24T09:00");
    expect(shiftDaysLocal("2026-01-02T23:00", -7)).toBe("2025-12-26T23:00");
  });

  it("handles a leap day", () => {
    expect(shiftDaysLocal("2028-03-01T06:00", -1)).toBe("2028-02-29T06:00");
  });

  it("shifts forward too, and returns '' for an unparseable value", () => {
    expect(shiftDaysLocal("2026-08-23T13:00", 7)).toBe("2026-08-30T13:00");
    expect(shiftDaysLocal("", -7)).toBe("");
    expect(shiftDaysLocal("not-a-date", -7)).toBe("");
  });

  it("keeps the wall-clock hour rather than a fixed millisecond offset", () => {
    // Whatever the local zone does with DST, the clock time must not drift —
    // that is the difference between calendar arithmetic and ts - n*86400000.
    for (const iso of ["2026-03-29T02:00", "2026-10-25T02:00", "2026-11-01T01:00"]) {
      expect(shiftDaysLocal(iso, -7).slice(11)).toBe(iso.slice(11));
    }
  });

  it("produces a window the engine can consume", () => {
    const before = dtWindow(shiftDaysLocal("2026-08-30T13:00", -7), shiftDaysLocal("2026-08-30T17:00", -7));
    expect(before).not.toBeNull();
    expect(tsToDtLocal(before!.startTs)).toBe("2026-08-23T13:00");
    // End is exclusive: 17:00 inclusive → 18:00 exclusive, i.e. 5 whole hours.
    expect(tsToDtLocal(before!.endTs)).toBe("2026-08-23T18:00");
    expect(before!.hours).toBe(5);
  });
});
