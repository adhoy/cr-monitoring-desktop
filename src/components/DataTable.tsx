import { useState } from "react";
import { T } from "@/design/tokens";
import type { TableRow, Trend } from "@/types";

const { c, f, sz, sp, r } = T;

/* ── TrendBadge ──────────────────────────────────────────── */
export function TrendBadge({ trend }: { trend: Trend }) {
  const map: Record<Trend, { bg: string; border: string; color: string; icon: string }> = {
    pos: { bg: c.posBg, border: c.posBdr, color: c.pos, icon: "↑" },
    neg: { bg: c.negBg, border: c.negBdr, color: c.neg, icon: "↓" },
    ntrl: { bg: c.ntrlBg, border: c.ntrlBdr, color: c.ntrl, icon: "→" },
  };
  const st = map[trend] || map.ntrl;
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "3px",
        padding: "2px 7px",
        borderRadius: r.full,
        background: st.bg,
        border: `1px solid ${st.border}`,
        color: st.color,
        fontSize: sz.xs,
        fontWeight: 600,
        fontFamily: f.mono,
        whiteSpace: "nowrap",
      }}
    >
      {st.icon}
    </span>
  );
}

type SortField = "scope" | "kpiName" | "before" | "after" | "delta" | "deltaPct" | "kpiOrder";

function SortHeader({
  label,
  field,
  sortField,
  sortDir,
  onSort,
  align = "left",
  width,
}: {
  label: string;
  field: SortField;
  sortField: SortField;
  sortDir: "asc" | "desc";
  onSort: (f: SortField) => void;
  align?: "left" | "right";
  width?: string;
}) {
  const active = sortField === field;
  return (
    <th
      onClick={() => onSort(field)}
      style={{
        padding: `9px ${sp.md}`,
        textAlign: align,
        fontFamily: f.sans,
        fontSize: sz.xs,
        fontWeight: 600,
        color: active ? c.accent : c.textMuted,
        letterSpacing: "0.06em",
        textTransform: "uppercase",
        cursor: "pointer",
        userSelect: "none",
        whiteSpace: "nowrap",
        borderBottom: `2px solid ${active ? c.accent : c.border}`,
        background: c.surface,
        width: width || "auto",
        transition: "color 0.12s",
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
        {label}
        {active ? (
          <span style={{ fontSize: "10px" }}>{sortDir === "asc" ? "↑" : "↓"}</span>
        ) : (
          <span style={{ fontSize: "10px", opacity: 0.3 }}>↕</span>
        )}
      </span>
    </th>
  );
}

/* ── DataTable ───────────────────────────────────────────── */
export function DataTable({ rows, onExport }: { rows: TableRow[]; onExport: () => void }) {
  // Default: preserve the KPI order from the uploaded formula CSV (kpiOrder),
  // grouped by KPI then scope. Clicking a header switches to that column's sort.
  const [sortField, setSortField] = useState<SortField>("kpiOrder");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [search, setSearch] = useState("");

  const handleSort = (field: SortField) => {
    if (sortField === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortField(field);
      setSortDir("asc");
    }
  };

  const fmt = (val: number | null, unit: string) => {
    if (val == null || isNaN(val)) return "—";
    if (unit === "%") return val.toFixed(2) + "%";
    if (unit === "Mbps") return val.toFixed(2);
    return val.toFixed(3);
  };
  const fmtDelta = (delta: number | null, unit: string) => {
    if (delta == null || isNaN(delta)) return "—";
    const sign = delta > 0 ? "+" : "";
    if (unit === "%") return `${sign}${delta.toFixed(3)}pp`;
    if (unit === "Mbps") return `${sign}${delta.toFixed(2)}`;
    return `${sign}${delta.toFixed(3)}`;
  };
  const fmtDeltaP = (dp: number | null) => {
    if (dp == null || isNaN(dp)) return "—";
    const sign = dp > 0 ? "+" : "";
    return `${sign}${dp.toFixed(2)}%`;
  };
  const deltaColor = (trend: Trend) => (trend === "pos" ? c.pos : trend === "neg" ? c.neg : c.ntrl);

  const filtered = rows.filter((row) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return row.scope.toLowerCase().includes(q) || row.kpiName.toLowerCase().includes(q);
  });

  const sorted = [...filtered].sort((a, b) => {
    // Default ordering: by the formula-file sequence, then scope, then KPI name.
    if (sortField === "kpiOrder") {
      if (a.kpiOrder !== b.kpiOrder) return a.kpiOrder - b.kpiOrder;
      return a.scope.localeCompare(b.scope) || a.kpiName.localeCompare(b.kpiName);
    }
    let av: string | number = a[sortField];
    let bv: string | number = b[sortField];
    if (typeof av === "string") av = av.toLowerCase();
    if (typeof bv === "string") bv = bv.toLowerCase();
    if (av < bv) return sortDir === "asc" ? -1 : 1;
    if (av > bv) return sortDir === "asc" ? 1 : -1;
    return 0;
  });

  const cell: React.CSSProperties = { padding: `9px ${sp.md}` };

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      {/* Toolbar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: `${sp.md} ${sp.xl}`,
          borderBottom: `1px solid ${c.border}`,
          gap: sp.md,
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: sp.sm }}>
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>{sorted.length} rows</span>
          {search && <span style={{ fontSize: sz.xs, color: c.accent }}>(filtered from {rows.length})</span>}
        </div>
        <div style={{ display: "flex", gap: sp.sm, alignItems: "center" }}>
          <input
            type="text"
            placeholder="Search scope or KPI…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              fontFamily: f.sans,
              fontSize: sz.sm,
              color: c.text,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              padding: `5px 10px`,
              outline: "none",
              width: "180px",
            }}
          />
          <button
            onClick={onExport}
            style={{
              padding: `5px 12px`,
              background: c.surface,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              fontSize: sz.sm,
              color: c.textSub,
              cursor: "pointer",
              fontFamily: f.sans,
              display: "flex",
              alignItems: "center",
              gap: "5px",
            }}
          >
            <span style={{ fontSize: "11px" }}>↓</span> Export CSV
          </button>
        </div>
      </div>

      {/* Table */}
      <div style={{ flex: 1, overflowY: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontFamily: f.sans }}>
          <thead style={{ position: "sticky", top: 0, zIndex: 1 }}>
            <tr>
              <SortHeader label="Scope" field="scope" sortField={sortField} sortDir={sortDir} onSort={handleSort} width="140px" />
              <SortHeader label="KPI" field="kpiName" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
              <SortHeader label="Before" field="before" sortField={sortField} sortDir={sortDir} onSort={handleSort} align="right" width="110px" />
              <SortHeader label="After" field="after" sortField={sortField} sortDir={sortDir} onSort={handleSort} align="right" width="110px" />
              <SortHeader label="Delta" field="delta" sortField={sortField} sortDir={sortDir} onSort={handleSort} align="right" width="100px" />
              <SortHeader label="Δ%" field="deltaPct" sortField={sortField} sortDir={sortDir} onSort={handleSort} align="right" width="90px" />
              <th
                style={{
                  padding: `9px ${sp.md}`,
                  textAlign: "center",
                  fontSize: sz.xs,
                  fontWeight: 600,
                  color: c.textMuted,
                  letterSpacing: "0.06em",
                  textTransform: "uppercase",
                  borderBottom: `2px solid ${c.border}`,
                  background: c.surface,
                  width: "70px",
                }}
              >
                Trend
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr
                key={`${row.scope}-${row.kpiId}-${i}`}
                style={{
                  background: i % 2 === 0 ? c.surface : c.surfHov,
                  borderBottom: `1px solid ${c.border}`,
                  transition: "background 0.1s",
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = c.accentLt)}
                onMouseLeave={(e) => (e.currentTarget.style.background = i % 2 === 0 ? c.surface : c.surfHov)}
              >
                <td style={{ ...cell, fontSize: sz.sm, color: c.textSub, fontFamily: f.mono, whiteSpace: "nowrap" }}>
                  {row.scope}
                  {/* Population behind a median/percentile (§41). A median over 4
                      cells and one over 400 look identical in the value column
                      but are not the same claim, and the two windows can differ
                      because a cell with no rows is not in that window's set. */}
                  {row.nBefore != null && (
                    <div
                      title={`Distribution taken over ${row.nBefore} cell(s) in Before and ${row.nAfter ?? 0} in After`}
                      style={{ fontSize: sz.xs, color: c.textMuted }}
                    >
                      n {row.nBefore}
                      {row.nAfter != null && row.nAfter !== row.nBefore ? ` → ${row.nAfter}` : ""}
                    </div>
                  )}
                </td>
                <td style={cell}>
                  <div style={{ fontSize: sz.sm, color: c.text, fontWeight: 500 }}>{row.kpiName}</div>
                </td>
                <td style={{ ...cell, textAlign: "right", fontSize: sz.sm, fontFamily: f.mono, color: c.textSub }}>
                  {fmt(row.before, row.unit)}
                </td>
                <td style={{ ...cell, textAlign: "right", fontSize: sz.sm, fontFamily: f.mono, fontWeight: 500, color: c.text }}>
                  {fmt(row.after, row.unit)}
                </td>
                <td style={{ ...cell, textAlign: "right", fontSize: sz.sm, fontFamily: f.mono, color: deltaColor(row.trend), fontWeight: 600 }}>
                  {fmtDelta(row.delta, row.unit)}
                </td>
                <td style={{ ...cell, textAlign: "right", fontSize: sz.sm, fontFamily: f.mono, color: deltaColor(row.trend), fontWeight: 600 }}>
                  {fmtDeltaP(row.deltaPct)}
                </td>
                <td style={{ ...cell, textAlign: "center" }}>
                  <TrendBadge trend={row.trend} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {sorted.length === 0 && (
          <div style={{ padding: sp.xxl, textAlign: "center", color: c.textMuted, fontSize: sz.sm }}>
            No results match your filter.
          </div>
        )}
      </div>
    </div>
  );
}
