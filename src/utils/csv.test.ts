import { describe, expect, it } from "vitest";
import { parseCsvText } from "./csv";

describe("parseCsvText", () => {
  it("parses simple rows", () => {
    const { rows, columns } = parseCsvText("a,b\n1,2\n3,4\n");
    expect(columns).toEqual(["a", "b"]);
    expect(rows).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
  });

  it("honours quoted fields with commas and escaped quotes", () => {
    const { rows } = parseCsvText('name,formula\nx,"SUM(a), ""raw"""\n');
    expect(rows[0]).toEqual({ name: "x", formula: 'SUM(a), "raw"' });
  });

  it("keeps a quoted field that spans multiple lines intact (RFC 4180)", () => {
    // Shape of the real "PDCCH DTX Rate" row in a user Formula CSV: the SQL
    // Formula field contains a newline before the closing ") * 100".
    const text =
      "KPI Name,SQL Formula,Direction\n" +
      'PDCCH DTX Rate,"(SUM([L.ChMeas.PDCCH.DL.DTXNum.AggLvl1 (None)])) / (SUM([L.ChMeas.PDCCH.AggLvl8Num (None)])\n' +
      ') * 100",DOWN\n' +
      "Next KPI,SUM([x]),UP\n";
    const { rows } = parseCsvText(text);
    expect(rows).toHaveLength(2);
    const formula = rows[0]["SQL Formula"] as string;
    expect(formula).toContain(") * 100");
    // Parentheses stay balanced once the field is no longer truncated.
    const opens = (formula.match(/\(/g) ?? []).length;
    const closes = (formula.match(/\)/g) ?? []).length;
    expect(opens).toBe(closes);
    expect(rows[1]["KPI Name"]).toBe("Next KPI");
  });

  it("handles CRLF line endings inside and outside quotes", () => {
    const { rows } = parseCsvText('a,b\r\n1,"x\r\ny"\r\n2,z\r\n');
    expect(rows).toEqual([
      { a: "1", b: "x\r\ny" },
      { a: "2", b: "z" },
    ]);
  });

  it("skips blank lines", () => {
    const { rows } = parseCsvText("a,b\n\n1,2\n\n");
    expect(rows).toEqual([{ a: "1", b: "2" }]);
  });
});
