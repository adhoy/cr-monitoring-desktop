import { describe, expect, it } from "vitest";
import { autoKpiFormulas, clusterSlotMap, isVolumeKpi, parseCellList, parseKpiFormulas, percentileTail } from "./configFiles";

/**
 * The Cell List's cluster columns are POSITIONAL — the raw export emits one
 * `Cluster_N` column per column of that file, so `Cluster_3` in the export has
 * to be `Cluster_3` from the Cell List.
 *
 * The bug these tests pin down: cluster values used to be compacted into a
 * dense list (blank columns skipped, duplicates dropped, an un-numbered
 * `Cluster` column always taken first), so any gap or extra column slid every
 * later cluster into a neighbouring export column.
 */

const csv = (lines: string[]) => lines.join("\n");

describe("clusterSlotMap", () => {
  it("gives a numbered column the slot its number names", () => {
    const m = clusterSlotMap(["Cell ID", "Cluster_1", "Cluster_2", "Cluster_5"]);
    expect(m.get("Cluster_1")).toBe(0);
    expect(m.get("Cluster_2")).toBe(1);
    expect(m.get("Cluster_5")).toBe(4);
  });

  it("accepts the spaced spelling and ignores non-cluster columns", () => {
    const m = clusterSlotMap(["eNodeB ID", "Cluster 3", "Site Name"]);
    expect(m.get("Cluster 3")).toBe(2);
    expect(m.has("Site Name")).toBe(false);
  });

  it("keeps numbered columns put when an un-numbered `Cluster` is also present", () => {
    // The reported failure: `Cluster` grabbed slot 0 and pushed Cluster_1..5
    // one column right, so Cluster_2's value surfaced under Cluster_3.
    const m = clusterSlotMap(["Cluster", "Cluster 1", "Cluster 2", "Cluster 3"]);
    expect(m.get("Cluster 1")).toBe(0);
    expect(m.get("Cluster 2")).toBe(1);
    expect(m.get("Cluster 3")).toBe(2);
    expect(m.get("Cluster")).toBe(3); // first free slot, after the numbered ones
  });

  it("puts a lone un-numbered cluster column in slot 0", () => {
    expect(clusterSlotMap(["Cluster"]).get("Cluster")).toBe(0);
    expect(clusterSlotMap(["Cluster Name"]).get("Cluster Name")).toBe(0);
    expect(clusterSlotMap(["Area"]).get("Area")).toBe(0);
  });
});

describe("parseCellList — cluster column positions", () => {
  it("does not shift numbered clusters when a plain `Cluster` column exists", () => {
    const { rows } = parseCellList(
      csv([
        "eNodeB ID,Local Cell ID,Cluster,Cluster 1,Cluster 2,Cluster 3",
        "155034,53,CORE,C1,C2,C3",
      ])
    );
    // Slot i is exported as Cluster_{i+1}: C2 must land in Cluster_2, not _3.
    expect(rows[0].clusterSlots).toEqual(["C1", "C2", "C3", "CORE"]);
  });

  it("leaves a blank cluster column blank instead of pulling the next one left", () => {
    const { rows } = parseCellList(
      csv(["eNodeB ID,Local Cell ID,Cluster_1,Cluster_2,Cluster_3", "155034,53,A1,,A3"])
    );
    expect(rows[0].clusterSlots).toEqual(["A1", "", "A3"]);
    // Membership is still the compacted, gap-free list.
    expect(rows[0].clusters).toEqual(["A1", "A3"]);
  });

  it("treats NIL / N/A / - placeholders as empty slots, not cluster names", () => {
    const { rows } = parseCellList(
      csv([
        "eNodeB ID,Local Cell ID,Cluster_1,Cluster_2,Cluster_3,Cluster_4",
        "155034,53,A1,NIL,-,A4",
      ])
    );
    expect(rows[0].clusterSlots).toEqual(["A1", "", "", "A4"]);
    expect(rows[0].clusters).toEqual(["A1", "A4"]);
  });

  it("keeps a repeated value in both of its columns but once in membership", () => {
    const { rows } = parseCellList(
      csv(["eNodeB ID,Local Cell ID,Cluster_1,Cluster_2", "155034,53,DUP,DUP"])
    );
    expect(rows[0].clusterSlots).toEqual(["DUP", "DUP"]);
    expect(rows[0].clusters).toEqual(["DUP"]);
  });

  it("still parses the identity columns and skips fully empty rows", () => {
    const { rows } = parseCellList(
      csv([
        "eNodeB ID,Local Cell ID,NE Name,Cluster_1",
        "155034,53,E_GRT034M41,JKT-1",
        ",,,ORPHAN",
      ])
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      enodeb_id: "155034",
      cell_id: "53",
      ne_name: "E_GRT034M41",
      clusters: ["JKT-1"],
    });
  });
});


/**
 * `isVolumeKpi` seeds which KPIs stay on the weighted cluster total when the
 * roll-up is median/P10/P90 (§41). It is a DEFAULT, correctable per KPI in the
 * sidebar — so these tests pin the shape of the guess, not an infallible oracle.
 */
describe("isVolumeKpi", () => {
  it("flags the volume measures a cluster wants totalled", () => {
    expect(isVolumeKpi("Total Traffic")).toBe(true);
    expect(isVolumeKpi("DL Payload")).toBe(true);
    expect(isVolumeKpi("Data Volume (GB)")).toBe(true);
    expect(isVolumeKpi("Voice Erlang")).toBe(true);
  });

  it("leaves rate-shaped KPIs to the distribution", () => {
    // The whole point of a median at cluster level: these are per-cell rates
    // whose spread across cells is the thing being asked about.
    expect(isVolumeKpi("CSSR")).toBe(false);
    expect(isVolumeKpi("DL User Throughput", "Mbps")).toBe(false);
    expect(isVolumeKpi("PRB Utilization", "%")).toBe(false);
    expect(isVolumeKpi("E-RAB Drop Rate", "%")).toBe(false);
  });

  it("does not fire on a term buried inside another word", () => {
    // "erl" inside "overload" / "interleaving" would silently pin a rate KPI to
    // the weighted total, and the user would never see why the number moved.
    expect(isVolumeKpi("Overload Indications")).toBe(false);
    expect(isVolumeKpi("Interleaving Depth")).toBe(false);
  });

  it("uses the unit when the name gives nothing away", () => {
    expect(isVolumeKpi("Total DL", "GB")).toBe(true);
    expect(isVolumeKpi("Total DL", "%")).toBe(false);
  });
});

describe("weighted seeding on parsed formulas", () => {
  it("marks volume KPIs from a formula file", () => {
    const { rows } = parseKpiFormulas(
      csv([
        "KPI Name,SQL Formula,Direction",
        "CSSR,SUM([ok]) / SUM([att]) * 100,UP",
        "DL Payload (GB),SUM([bytes]) / 1000000000,UP",
      ])
    );
    expect(rows.find((r) => r.kpi_id.startsWith("CSSR"))?.weighted).toBe(false);
    expect(rows.find((r) => r.display_name.startsWith("DL Payload"))?.weighted).toBe(true);
  });

  it("marks volume counters in auto-KPI (raw-only) mode", () => {
    const auto = autoKpiFormulas(["L.Traffic.DL.Payload", "L.ChMeas.PRB.DL.Used.Avg"]);
    expect(auto[0].weighted).toBe(true);
    expect(auto[1].weighted).toBe(false);
  });
});


/**
 * `percentileTail` is the chip that tells the user whether the P10/P90 they are
 * looking at is the good end or the bad end (§41). Getting it backwards would be
 * worse than saying nothing: the number is still exact, so nothing else in the
 * app would contradict a label pointing the wrong way.
 */
describe("percentileTail", () => {
  const kpi = (direction: "UP" | "DOWN", auto = false) =>
    ({ kpi_id: "k", kpi_name: "K", display_name: "K", sql_formula: "SUM([a])", unit: "%", direction, order: 0, auto }) as const;

  it("puts the bad decile at P10 when higher is better", () => {
    // CSSR, availability, throughput: the low tail is the suffering cells.
    expect(percentileTail("p10", kpi("UP"))).toBe("worst");
    expect(percentileTail("p90", kpi("UP"))).toBe("best");
  });

  it("flips for a KPI where lower is better", () => {
    // Drop rate, latency: the high tail is the suffering cells.
    expect(percentileTail("p10", kpi("DOWN"))).toBe("best");
    expect(percentileTail("p90", kpi("DOWN"))).toBe("worst");
  });

  it("says nothing for weighted and median", () => {
    // A median is the typical cell whichever way the KPI points, and a weighted
    // total has no distribution to have ends at all.
    expect(percentileTail("median", kpi("UP"))).toBeNull();
    expect(percentileTail("median", kpi("DOWN"))).toBeNull();
    expect(percentileTail("weighted", kpi("UP"))).toBeNull();
  });

  it("stays silent for auto KPIs, whose direction nobody chose", () => {
    // Auto KPIs (§26) are stamped `UP` by default because a raw counter carries
    // no direction. Reading "best" off that default would be a fabricated claim
    // — higher PRB utilisation is not better.
    expect(percentileTail("p90", kpi("UP", true))).toBeNull();
    expect(percentileTail("p10", kpi("UP", true))).toBeNull();
  });
});
