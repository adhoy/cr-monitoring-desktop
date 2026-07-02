import type { KpiFormula } from "@/types";

/**
 * Demo dataset — a deterministic synthetic network, ported from the Claude
 * Design prototype's `generateDemoData`. Produces a clean wide-format CSV that
 * flows through the real Web-Worker / AlaSQL pipeline (cluster is read straight
 * from the row's `Cluster` column, so no Cell List is required).
 */

const CELLS = [
  { Cell_ID: "C001_A", eNodeB_ID: "ENB_001", Cluster: "CLUSTER_A" },
  { Cell_ID: "C002_A", eNodeB_ID: "ENB_001", Cluster: "CLUSTER_A" },
  { Cell_ID: "C003_A", eNodeB_ID: "ENB_001", Cluster: "CLUSTER_A" },
  { Cell_ID: "C004_B", eNodeB_ID: "ENB_002", Cluster: "CLUSTER_A" },
  { Cell_ID: "C005_B", eNodeB_ID: "ENB_002", Cluster: "CLUSTER_A" },
  { Cell_ID: "C006_B", eNodeB_ID: "ENB_002", Cluster: "CLUSTER_A" },
  { Cell_ID: "C007_C", eNodeB_ID: "ENB_003", Cluster: "CLUSTER_B" },
  { Cell_ID: "C008_C", eNodeB_ID: "ENB_003", Cluster: "CLUSTER_B" },
  { Cell_ID: "C009_C", eNodeB_ID: "ENB_003", Cluster: "CLUSTER_B" },
  { Cell_ID: "C010_D", eNodeB_ID: "ENB_004", Cluster: "CLUSTER_B" },
  { Cell_ID: "C011_D", eNodeB_ID: "ENB_004", Cluster: "CLUSTER_B" },
  { Cell_ID: "C012_D", eNodeB_ID: "ENB_004", Cluster: "CLUSTER_B" },
  { Cell_ID: "C013_E", eNodeB_ID: "ENB_005", Cluster: "CLUSTER_C" },
  { Cell_ID: "C014_E", eNodeB_ID: "ENB_005", Cluster: "CLUSTER_C" },
  { Cell_ID: "C015_E", eNodeB_ID: "ENB_005", Cluster: "CLUSTER_C" },
  { Cell_ID: "C016_F", eNodeB_ID: "ENB_006", Cluster: "CLUSTER_C" },
  { Cell_ID: "C017_F", eNodeB_ID: "ENB_006", Cluster: "CLUSTER_C" },
  { Cell_ID: "C018_F", eNodeB_ID: "ENB_006", Cluster: "CLUSTER_C" },
];

const COLUMNS = [
  "Timestamp",
  "Cell_ID",
  "eNodeB_ID",
  "Cluster",
  "RRC_Att",
  "RRC_Suc",
  "ERAB_Att",
  "ERAB_Suc",
  "ERAB_Drop",
  "HO_Att",
  "HO_Suc",
  "DL_PRB_Used",
  "DL_PRB_Avail",
  "UL_PRB_Used",
  "UL_PRB_Avail",
  "DL_Thrput",
  "UL_Thrput",
];

/** Demo KPI formulas, expressed as AlaSQL formulas over the demo columns. */
export const DEMO_FORMULAS: KpiFormula[] = [
  fx("RRC_SR", "RRC Setup SR (%)", "SUM(RRC_Suc)/NULLIF(SUM(RRC_Att),0)*100", "%", "UP"),
  fx("ERAB_SR", "ERAB Setup SR (%)", "SUM(ERAB_Suc)/NULLIF(SUM(ERAB_Att),0)*100", "%", "UP"),
  fx("ERAB_DR", "ERAB Drop Rate (%)", "SUM(ERAB_Drop)/NULLIF(SUM(ERAB_Suc),0)*100", "%", "DOWN"),
  fx("HO_SR", "Intra HO SR (%)", "SUM(HO_Suc)/NULLIF(SUM(HO_Att),0)*100", "%", "UP"),
  fx("DL_PRB", "DL PRB Util (%)", "SUM(DL_PRB_Used)/NULLIF(SUM(DL_PRB_Avail),0)*100", "%", "DOWN"),
  fx("UL_PRB", "UL PRB Util (%)", "SUM(UL_PRB_Used)/NULLIF(SUM(UL_PRB_Avail),0)*100", "%", "DOWN"),
  fx("DL_TP", "DL Throughput (Mbps)", "AVG(DL_Thrput)", "Mbps", "UP"),
  fx("UL_TP", "UL Throughput (Mbps)", "AVG(UL_Thrput)", "Mbps", "UP"),
].map((f, i) => ({ ...f, order: i }));

function fx(
  kpi_id: string,
  name: string,
  sql: string,
  unit: string,
  direction: "UP" | "DOWN"
): KpiFormula {
  return { kpi_id, kpi_name: name, display_name: name, sql_formula: sql, unit, direction, order: 0 };
}

/** Generate the demo Cell-KPI CSV text (864 rows: 18 cells × 2 days × 24h). */
export function generateDemoCsv(): { text: string; rowCount: number } {
  let s = 12345;
  const rng = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };

  const lines = [COLUMNS.join(",")];
  let rowCount = 0;

  for (const cell of CELLS) {
    const cb = rng();
    for (let period = 0; period < 2; period++) {
      const date = period === 0 ? "2025-01-15" : "2025-01-16";
      const imp = period === 1 ? 0.012 : 0;
      for (let h = 0; h < 24; h++) {
        const hr = String(h).padStart(2, "0");
        const traf = 0.6 + 0.8 * Math.sin(Math.max(0, (h - 5) * Math.PI) / 14);
        const nr = () => (rng() - 0.5) * 0.03;
        const rrc_att = Math.round((750 + cb * 200) * traf);
        const rrc_suc = Math.round(rrc_att * Math.min(0.9998, 0.971 + imp + nr()));
        const erab_att = Math.round(rrc_suc * 1.38);
        const erab_suc = Math.round(erab_att * Math.min(0.9998, 0.966 + imp + nr()));
        const erab_drop = Math.round(erab_suc * Math.max(0, 0.003 - imp * 0.4 + Math.abs(nr()) * 0.5));
        const ho_att = Math.round((180 + cb * 60) * traf);
        const ho_suc = Math.round(ho_att * Math.min(0.9998, 0.961 + imp + nr()));
        const row = [
          `${date} ${hr}:00`,
          cell.Cell_ID,
          cell.eNodeB_ID,
          cell.Cluster,
          rrc_att,
          rrc_suc,
          erab_att,
          erab_suc,
          erab_drop,
          ho_att,
          ho_suc,
          Math.round(Math.min(99, (32 + cb * 16) * traf)),
          100,
          Math.round(Math.min(99, (18 + cb * 10) * traf)),
          100,
          ((18 + cb * 14) * traf + imp * 4).toFixed(2),
          ((5 + cb * 5) * traf + imp * 1.2).toFixed(2),
        ];
        lines.push(row.join(","));
        rowCount++;
      }
    }
  }
  return { text: lines.join("\n"), rowCount };
}
