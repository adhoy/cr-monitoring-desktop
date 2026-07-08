import { describe, expect, it } from "vitest";
import { validateFormulaFormat, validateKpiFormulas } from "./formulaValidation";
import type { KpiFormula } from "@/types";

const fx = (kpi_id: string, sql_formula: string): KpiFormula => ({
  kpi_id,
  kpi_name: kpi_id,
  display_name: kpi_id,
  sql_formula,
  unit: "",
  direction: "UP",
  order: 0,
});

describe("validateFormulaFormat", () => {
  it("accepts bracketed counter names with units", () => {
    expect(validateFormulaFormat("AVG([L.UL.Interference.Avg (dBm)])")).toEqual([]);
    expect(
      validateFormulaFormat(
        "sum([L.Traffic.DL.PktDelay.Time.QCI.1 (ms)])/sum([L.Traffic.DL.PktDelay.Num.QCI.1 (packet)])"
      )
    ).toEqual([]);
  });

  it("accepts plain-identifier (demo-style) formulas — counters unknown pre-parse", () => {
    expect(validateFormulaFormat("SUM(RRC_Suc)/NULLIF(SUM(RRC_Att),0)*100")).toEqual([]);
  });

  it("accepts bare dotted counter names with hyphens and unit suffix", () => {
    expect(validateFormulaFormat("SUM(L.E-RAB.AbnormRel.TNL (None)) * 100")).toEqual([]);
  });

  it("accepts a formula containing newlines (multi-line CSV field)", () => {
    expect(
      validateFormulaFormat(
        "(SUM([L.ChMeas.PDCCH.DL.DTXNum.AggLvl1 (None)])) / (SUM([L.ChMeas.PDCCH.AggLvl8Num (None)])\n) * 100"
      )
    ).toEqual([]);
  });

  it("flags an empty formula", () => {
    expect(validateFormulaFormat("   ")).toEqual(["formula is empty"]);
  });

  it("flags unbalanced parentheses (e.g. a truncated CSV field)", () => {
    const issues = validateFormulaFormat("(SUM([a]) + SUM([b])) / (SUM([c]) + SUM([d])");
    expect(issues.join(" ")).toContain("unbalanced parentheses");
  });

  it("flags unbalanced square brackets", () => {
    const issues = validateFormulaFormat("SUM([L.ChMeas.CCE.DL.AllocFail (None))");
    expect(issues.join(" ")).toContain("square brackets");
  });

  it("flags semicolons", () => {
    const issues = validateFormulaFormat("SUM([a]); DROP TABLE cell_counters");
    expect(issues.join(" ")).toContain('";"');
  });

  it("flags functions outside the allowlist", () => {
    const issues = validateFormulaFormat("read_text('C:/secrets.txt')");
    expect(issues.join(" ")).toContain("read_text");
  });

  it("flags SQL keywords", () => {
    const issues = validateFormulaFormat("SELECT 1 FROM cell_counters");
    expect(issues.join(" ")).toMatch(/SQL keyword/);
  });

  it("flags invalid characters", () => {
    const issues = validateFormulaFormat("SUM([a]) % 5 = 0");
    expect(issues.join(" ")).toContain("invalid character");
  });
});

describe("validateKpiFormulas", () => {
  it("returns only the formulas that have problems", () => {
    const out = validateKpiFormulas([
      fx("ok", "AVG([L_CSSR_NEW (%)])"),
      fx("broken", "SUM([a]) / (SUM([b])"),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].kpiId).toBe("broken");
    expect(out[0].issues.join(" ")).toContain("unbalanced parentheses");
  });
});
