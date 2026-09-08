import { T } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";

const { c, f, sz, sp, r, sh } = T;

export function Header() {
  const s = useAppStore();
  const summary = s.appState === "results" ? { rowCount: s.rowCount, cells: s.availCells.length } : null;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: `0 ${sp.xl}`,
        height: "52px",
        flexShrink: 0,
        borderBottom: `1px solid ${c.border}`,
        background: c.surface,
        gap: sp.lg,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: sp.md }}>
        {s.sidebarCollapsed && (
          <button
            onClick={() => s.setSidebar(false)}
            style={{
              background: "none",
              border: "none",
              cursor: "pointer",
              color: c.textMuted,
              fontSize: "18px",
              padding: "4px",
              borderRadius: r.sm,
            }}
          >
            ›
          </button>
        )}
        <span style={{ fontSize: sz.lg, fontWeight: 600, color: c.text, whiteSpace: "nowrap" }}>
          KPI Hourly Monitoring
        </span>
        {summary && (
          <span
            style={{
              fontSize: sz.xs,
              color: c.textMuted,
              fontFamily: f.mono,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.full,
              padding: "2px 10px",
              whiteSpace: "nowrap",
            }}
          >
            {summary.rowCount.toLocaleString()} rows · {summary.cells} cells
          </span>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: sp.sm }}>
        <div style={{ display: "flex", border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: "hidden", background: c.surface2 }}>
          {(
            [
              ["table", "Table", "KPI comparison table"],
              ["chart", "Chart", "Charts with the Before/After framing"],
              ["trend", "Trend", "The same charts without Before/After bands or summary pills"],
              ["split", "Split", "Table and charts side by side"],
            ] as const
          ).map(([id, lbl, tip]) => (
            <button
              key={id}
              onClick={() => s.setViewMode(id)}
              title={tip}
              style={{
                padding: "5px 14px",
                border: "none",
                background: s.viewMode === id ? c.surface : "transparent",
                color: s.viewMode === id ? c.text : c.textMuted,
                fontFamily: f.sans,
                fontSize: sz.sm,
                fontWeight: s.viewMode === id ? 600 : 400,
                cursor: "pointer",
                transition: "all 0.12s",
                boxShadow: s.viewMode === id ? sh.sm : "none",
              }}
            >
              {lbl}
            </button>
          ))}
        </div>
        {s.parsed && (
          <button
            onClick={() => s.setRawExportOpen(true)}
            title="Export enriched raw data rows to CSV"
            style={{
              padding: "5px 12px",
              background: c.surface,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              fontSize: sz.xs,
              color: c.textSub,
              cursor: "pointer",
              fontFamily: f.sans,
              fontWeight: 500,
              display: "flex",
              alignItems: "center",
              gap: "5px",
            }}
          >
            <span style={{ fontSize: "11px" }}>↓</span> Export Raw Data
          </button>
        )}
        <button
          onClick={() => s.setDsOpen(true)}
          style={{
            padding: "5px 12px",
            background: c.surface,
            border: `1px solid ${c.border}`,
            borderRadius: r.md,
            fontSize: sz.xs,
            color: c.textSub,
            cursor: "pointer",
            fontFamily: f.sans,
            fontWeight: 500,
          }}
        >
          Design System
        </button>
        <button
          onClick={() => s.toggleTheme()}
          title={s.theme === "light" ? "Switch to Dark" : "Switch to Light"}
          style={{
            padding: "5px 10px",
            background: c.surface,
            border: `1px solid ${c.border}`,
            borderRadius: r.md,
            fontSize: sz.sm,
            color: c.textSub,
            cursor: "pointer",
            fontFamily: f.sans,
            fontWeight: 500,
            display: "flex",
            alignItems: "center",
            gap: "5px",
          }}
        >
          {s.theme === "light" ? "◐ Dark" : "◑ Light"}
        </button>
      </div>
    </div>
  );
}
