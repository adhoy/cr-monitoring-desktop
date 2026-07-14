import { useMemo } from "react";
import { T } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { Sidebar } from "@/components/Sidebar";
import { Header } from "@/components/Header";
import { ClusterFilterBar } from "@/components/ClusterFilterBar";
import { DataTable } from "@/components/DataTable";
import { KPIChart } from "@/components/KPIChart";
import { EmptyState, LoadingState, ReadyState, ErrorState, DesignSystemModal } from "@/components/States";
import { RawExportPage } from "@/components/RawExportPage";

const { c } = T;

export default function App() {
  const s = useAppStore();

  // Reactive filtering of the table: only the currently selected KPIs, then
  // (when a cluster chip is active) only that cluster's rows. No re-generate.
  const filteredTableRows = useMemo(() => {
    const selected = new Set(s.selKPIs);
    const byKpi = s.tableRows.filter((row) => selected.has(row.kpiId));
    if (s.activeCluster === "all" || s.scopeFilter === "all") return byKpi;
    return byKpi.filter((row) =>
      s.scopeFilter === "cluster" ? row.scope === s.activeCluster : s.clusterMap[row.scope] === s.activeCluster
    );
  }, [s.tableRows, s.selKPIs, s.activeCluster, s.scopeFilter, s.clusterMap]);

  const handleExport = () => {
    const lines = [["Scope", "KPI", "Unit", "Before", "After", "Delta", "DeltaPct", "Trend"].join(",")];
    const esc = (v: unknown) => {
      let str = v == null ? "" : String(v);
      // Guard against spreadsheet formula injection (leading = + - @ / tab / CR),
      // without corrupting genuine numbers like a negative delta.
      if (/^[=+\-@\t\r]/.test(str) && !Number.isFinite(Number(str))) str = "'" + str;
      return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
    };
    for (const r of filteredTableRows) {
      lines.push(
        [r.scope, r.kpiName, r.unit, r.before.toFixed(4), r.after.toFixed(4), r.delta.toFixed(4), r.deltaPct.toFixed(4), r.trend]
          .map(esc)
          .join(",")
      );
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    a.download = "kpi_comparison_report.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const split = s.viewMode === "split";

  return (
    <div style={{ display: "flex", height: "100vh", background: c.bg, overflow: "hidden", fontFamily: T.f.sans }}>
      <Sidebar />

      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, overflow: "hidden" }}>
        <Header />

        {s.appState === "results" && <ClusterFilterBar />}

        <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column" }}>
          {s.appState === "empty" && <EmptyState />}
          {(s.appState === "parsing" || s.appState === "calculating") && <LoadingState />}
          {s.appState === "ready" && <ReadyState />}
          {s.appState === "error" && <ErrorState />}

          {s.appState === "results" && (
            <div style={{ flex: 1, display: "flex", flexDirection: split ? "column" : "row", overflow: "hidden" }}>
              {(s.viewMode === "table" || split) && (
                <div
                  style={{
                    flex: split ? "0 0 50%" : 1,
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    borderBottom: split ? `1px solid ${c.border}` : "none",
                  }}
                >
                  <DataTable rows={filteredTableRows} onExport={handleExport} />
                </div>
              )}

              {(s.viewMode === "chart" || split) && (
                <div
                  style={{
                    flex: 1,
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    borderLeft: split ? "none" : `1px solid ${c.border}`,
                    minHeight: 0,
                  }}
                >
                  <KPIChart />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {s.dsOpen && <DesignSystemModal />}
      {s.rawExportOpen && <RawExportPage />}
    </div>
  );
}
