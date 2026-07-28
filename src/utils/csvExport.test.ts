import { describe, it, expect } from "vitest";
import { csvEsc } from "./csvExport";

/**
 * Renderer-side CSV escaping (chart export, KPI table export).
 *
 * This mirrors `csvEsc` in `electron/security.ts` — the main process cannot
 * import from `src/`, so the two must stay in step. If you change one, change
 * both, and keep both test files aligned.
 */

describe("csvEsc", () => {
  it("leaves ordinary values untouched", () => {
    expect(csvEsc("Cluster A")).toBe("Cluster A");
    expect(csvEsc(42)).toBe("42");
  });

  it("quotes fields containing a delimiter, quote or newline", () => {
    expect(csvEsc("a,b")).toBe('"a,b"');
    expect(csvEsc('say "hi"')).toBe('"say ""hi"""');
    expect(csvEsc("line1\nline2")).toBe('"line1\nline2"');
    expect(csvEsc("line1\r\nline2")).toBe('"line1\r\nline2"');
  });

  it("defuses cells a spreadsheet would execute", () => {
    // KPI and cell names flow into these exports straight from an untrusted CSV.
    expect(csvEsc("=1+1")).toBe("'=1+1");
    expect(csvEsc("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvEsc("+cmd|calc")).toBe("'+cmd|calc");
    expect(csvEsc(`=cmd|' /c calc'!A0`)).toBe(`'=cmd|' /c calc'!A0`);
  });

  it("leaves genuine numbers intact", () => {
    // A negative delta must stay numeric — the exemption keys on parsing as a
    // finite number, which a formula payload never does.
    expect(csvEsc(-5)).toBe("-5");
    expect(csvEsc("-0.25")).toBe("-0.25");
    expect(csvEsc("+1")).toBe("+1");
  });

  it("renders null and undefined as empty", () => {
    expect(csvEsc(null)).toBe("");
    expect(csvEsc(undefined)).toBe("");
  });
});
