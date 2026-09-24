import { useMemo, useState } from "react";
import { T } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { getIpcClient } from "@/ipc/ipcClient";
import { MultiSelect } from "./MultiSelect";
import type { AggOp, ExportLevel } from "@/types";

const { c, f, sz, sp, r, sh } = T;

/** epoch-ms → "YYYY-MM-DD" (local), for the date inputs. */
function tsToDay(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** "YYYY-MM-DD" → local midnight epoch ms. */
function dayStartTs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
}
/** "YYYY-MM-DD" → local midnight of the *next* day (exclusive window end). */
function dayEndTs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + 1, 0, 0, 0, 0).getTime();
}

interface ExportDone {
  rowCount: number;
  columns: number;
  filePath: string;
}

/** Segmented button row — shared by the Data Source and Level selectors. */
function Segmented<V extends string>({
  value,
  options,
  onChange,
}: {
  value: V;
  options: readonly (readonly [V, string, string?])[];
  onChange: (v: V) => void;
}) {
  return (
    <div style={{ display: "flex", border: `1px solid ${c.border}`, borderRadius: r.lg, overflow: "hidden", background: c.surface2, width: "fit-content" }}>
      {options.map(([id, lbl, tip]) => (
        <button
          key={id}
          onClick={() => onChange(id)}
          title={tip}
          style={{
            padding: "6px 18px",
            border: "none",
            background: value === id ? c.surface : "transparent",
            color: value === id ? c.text : c.textMuted,
            fontFamily: f.sans,
            fontSize: sz.sm,
            fontWeight: value === id ? 600 : 400,
            cursor: "pointer",
            boxShadow: value === id ? sh.sm : "none",
          }}
        >
          {lbl}
        </button>
      ))}
    </div>
  );
}

/**
 * Full-screen overlay page to export enriched raw counter rows (one row per
 * cell/eNodeB per hour, with every joined counter column) to CSV, scoped to a
 * chosen day range. Streams straight to disk in the main process.
 */
export function RawExportPage() {
  const s = useAppStore();
  const close = () => s.setRawExportOpen(false);

  const hasCell = s.cellFiles.length > 0;
  const hasEnodeb = s.enodebFiles.length > 0;
  const bothSources = hasCell && hasEnodeb;

  const [source, setSource] = useState<"cell" | "enodeb">(hasCell ? "cell" : "enodeb");

  // Roll-up level (§43). `entity` = the historical one-row-per-cell/eNodeB export;
  // `cluster` groups those into one row per cluster per hour.
  const [level, setLevel] = useState<ExportLevel>("entity");
  const byCluster = level === "cluster";

  // Counter → operator, harvested from the auto-KPIs (§26) so a cluster row
  // carries the same number the KPI panel is set to show. A Formula file leaves
  // this empty (its KPIs are expressions, not per-counter operators), and every
  // counter then totals — see `safeAgg` for why SUM is the right fallback.
  const counterAgg = useMemo(() => {
    const m: Record<string, AggOp> = {};
    for (const f of s.formulas) if (f.auto && f.counter && f.agg) m[f.counter] = f.agg;
    return m;
  }, [s.formulas]);

  /** Operator → how many counters use it, for the "Exported columns" summary. */
  const aggBreakdown = useMemo(() => {
    const tally = new Map<AggOp, number>();
    for (const col of s.counterColumns) {
      const op = counterAgg[col] ?? "SUM";
      tally.set(op, (tally.get(op) ?? 0) + 1);
    }
    return [...tally.entries()].sort((a, b) => b[1] - a[1]);
  }, [s.counterColumns, counterAgg]);

  // Busy-hour export is offered only while the app is in Daily → Busy Hour mode.
  // The reference KPI mirrors the sidebar selection (busyRefOf in the store).
  const busyMode = s.granularity === "daily" && s.dailyMode === "busyHour";
  const busyRef = useMemo(() => {
    const byId = s.formulas.find((f) => f.kpi_id === s.busyHourKpiId);
    if (byId) return byId;
    const sel = s.formulas.filter((f) => s.selKPIs.includes(f.kpi_id));
    return sel[0] ?? s.formulas[0] ?? null;
  }, [s.formulas, s.busyHourKpiId, s.selKPIs]);
  const [busyHourOnly, setBusyHourOnly] = useState(busyMode);
  const useBusy = busyMode && busyHourOnly && !!busyRef;

  // KPI columns are exported only when a Formula KPI file is loaded (auto-KPIs
  // are just per-counter aggregates, so they would duplicate the counters).
  const formulaKpis = s.files.formula ? s.formulas : [];

  // Default the day range to the parsed data extent.
  const defStart = s.dataMinTs != null ? tsToDay(s.dataMinTs) : "";
  const defEnd = s.dataMaxTs != null ? tsToDay(s.dataMaxTs) : "";
  const [startDay, setStartDay] = useState(defStart);
  const [endDay, setEndDay] = useState(defEnd);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [rowsWritten, setRowsWritten] = useState(0);
  const [done, setDone] = useState<ExportDone | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const dayCount = useMemo(() => {
    if (!startDay || !endDay) return 0;
    const ms = dayEndTs(endDay) - dayStartTs(startDay);
    return ms > 0 ? Math.round(ms / 86_400_000) : 0;
  }, [startDay, endDay]);

  const counterCount = s.counterColumns.length;

  // Cluster filter (§45). Offered only when there is more than one cluster to
  // choose between. The checklist starts from the clusters picked in the sidebar
  // (cluster scope), but the export stays "All clusters" until switched: opening
  // this page must not quietly change what an existing workflow exports.
  const canFilterClusters = s.availClusters.length > 1;
  const [clusterMode, setClusterMode] = useState<"all" | "selected">("all");
  const [pickedClusters, setPickedClusters] = useState<string[]>(() =>
    s.scopeFilter === "cluster" ? s.selClusters.filter((cl) => s.availClusters.includes(cl)) : []
  );
  const filterClusters = canFilterClusters && clusterMode === "selected";

  /** Distinct cells in the picked clusters — a cell in two of them counts once. */
  const pickedCellCount = useMemo(() => {
    if (!filterClusters || source !== "cell") return null;
    const want = new Set(pickedClusters);
    let n = 0;
    for (const cls of Object.values(s.cellClusterIndex)) if (cls.some((cl) => want.has(cl))) n++;
    return n;
  }, [filterClusters, source, pickedClusters, s.cellClusterIndex]);

  const handleExport = async () => {
    setErr(null);
    setDone(null);
    if (!s.parsed) {
      setErr("No data parsed yet. Click Generate first.");
      return;
    }
    if (!startDay || !endDay) {
      setErr("Specify a day range (start & end).");
      return;
    }
    const startTs = dayStartTs(startDay);
    const endTs = dayEndTs(endDay);
    if (endTs <= startTs) {
      setErr("End day must be the same as or after the start day.");
      return;
    }
    if (filterClusters && pickedClusters.length === 0) {
      setErr("Pick at least one cluster, or switch back to All clusters.");
      return;
    }

    const ipc = getIpcClient();
    const suffix = byCluster ? "cluster" : source === "cell" ? "cell" : "enodeb";
    const busySuffix = useBusy ? "_busyhour" : "";
    const clusterSuffix = !filterClusters
      ? ""
      : pickedClusters.length === 1
        ? `_${pickedClusters[0].replace(/\s+/g, "-")}`
        : `_${pickedClusters.length}clusters`;
    const save = await ipc.openSaveDialog(
      "rawExport",
      `raw_data_${suffix}${clusterSuffix}${busySuffix}_${startDay}_${endDay}.csv`,
    );
    if (save.canceled || !save.filePath) return;

    setBusy(true);
    setProgress(0);
    setRowsWritten(0);
    try {
      const res = await ipc.exportRaw(
        {
          startTs,
          endTs,
          source,
          filePath: save.filePath,
          busyHour: useBusy,
          busyHourKpi: useBusy ? busyRef : null,
          kpis: formulaKpis.length ? formulaKpis : undefined,
          level,
          counterAgg: byCluster ? counterAgg : undefined,
          clusters: filterClusters ? pickedClusters : undefined,
        },
        (p, written) => {
          setProgress(p);
          setRowsWritten(written);
        }
      );
      setDone({ rowCount: res.rowCount, columns: res.columns, filePath: res.filePath });
      s.log("info", `Raw data exported: ${res.rowCount.toLocaleString()} rows → ${res.filePath}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const label: React.CSSProperties = {
    fontSize: sz.xs,
    color: c.textMuted,
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    marginBottom: sp.sm,
    display: "block",
  };
  const input: React.CSSProperties = {
    fontFamily: f.sans,
    fontSize: sz.sm,
    color: c.text,
    background: c.surface2,
    border: `1px solid ${c.border}`,
    borderRadius: r.md,
    padding: "7px 10px",
    outline: "none",
  };

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(2px)" }}
      onClick={busy ? undefined : close}
    >
      <div
        style={{
          background: c.surface,
          borderRadius: r.xl,
          border: `1px solid ${c.border}`,
          boxShadow: sh.lg,
          width: "640px",
          maxWidth: "94vw",
          maxHeight: "90vh",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: `${sp.lg} ${sp.xl}`, borderBottom: `1px solid ${c.border}` }}>
          <div>
            <div style={{ fontSize: sz.lg, fontWeight: 600, color: c.text }}>Export Raw Data</div>
            <div style={{ fontSize: sz.sm, color: c.textMuted }}>
              {byCluster ? "Per-cluster rows" : "Raw rows"} {useBusy ? "(busy hour/day)" : "(hourly)"} + all
              joined counter/KPI columns → CSV
            </div>
          </div>
          <button
            onClick={close}
            disabled={busy}
            style={{ background: "none", border: "none", cursor: busy ? "not-allowed" : "pointer", color: c.textMuted, fontSize: "20px", padding: "4px 8px" }}
          >
            ×
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: sp.xl, display: "flex", flexDirection: "column", gap: sp.xl }}>
          {!s.parsed ? (
            <div style={{ fontSize: sz.sm, color: c.textSub, lineHeight: 1.6 }}>
              No data yet. Upload counter files then click <strong style={{ color: c.text }}>Generate</strong> to
              parse the data before exporting raw data.
            </div>
          ) : (
            <>
              {/* Source selector (only when both kinds of files are loaded) */}
              {bothSources && (
                <div>
                  <label style={label}>Data Source</label>
                  <Segmented
                    value={source}
                    onChange={setSource}
                    options={[
                      ["cell", "Cell", "Rows from the cell counter files"],
                      ["enodeb", "eNodeB", "Rows from the eNodeB counter files"],
                    ] as const}
                  />
                </div>
              )}

              {/* Roll-up level (§43) */}
              <div>
                <label style={label}>Level</label>
                <Segmented
                  value={level}
                  onChange={setLevel}
                  options={[
                    [
                      "entity",
                      source === "cell" ? "Per Cell" : "Per eNodeB",
                      `One row per ${source === "cell" ? "cell" : "eNodeB"} per hour`,
                    ],
                    ["cluster", "Per Cluster", "One row per cluster per hour, counters aggregated"],
                  ] as const}
                />
                {byCluster && (
                  <div style={{ fontSize: sz.xs, color: c.textMuted, lineHeight: 1.6, marginTop: sp.sm }}>
                    Each counter is aggregated with the operator its KPI uses in the sidebar
                    {aggBreakdown.length > 0 && (
                      <>
                        {" — "}
                        <span style={{ fontFamily: f.mono, color: c.textSub }}>
                          {aggBreakdown.map(([op, n]) => `${op} ×${n}`).join(" · ")}
                        </span>
                      </>
                    )}
                    . Counters without a KPI operator are summed.
                  </div>
                )}
              </div>

              {/* Cluster filter (§45) */}
              {canFilterClusters && (
                <div>
                  <label style={label}>Clusters</label>
                  <Segmented
                    value={clusterMode}
                    onChange={setClusterMode}
                    options={[
                      ["all", "All clusters", "Export every row in the day range"],
                      [
                        "selected",
                        "Selected clusters",
                        `Export only the ${source === "cell" ? "cells" : "eNodeBs"} that belong to the clusters picked below`,
                      ],
                    ] as const}
                  />
                  {filterClusters && (
                    <div style={{ marginTop: sp.md }}>
                      <MultiSelect
                        label="Clusters"
                        options={s.availClusters}
                        selected={pickedClusters}
                        onChange={setPickedClusters}
                        counts={source === "cell" ? s.clusterCellCounts : undefined}
                        padded={false}
                      />
                      <div style={{ fontSize: sz.xs, color: c.textMuted, lineHeight: 1.6, marginTop: sp.sm }}>
                        {byCluster
                          ? "Only the picked clusters' rows are written."
                          : `A ${source === "cell" ? "cell" : "eNodeB"} is exported if it belongs to any picked cluster — once, with all of its Cluster_1…N columns.`}
                        {pickedCellCount != null && pickedClusters.length > 0 && (
                          <>
                            {" "}
                            <strong style={{ color: c.text }}>{pickedCellCount.toLocaleString()}</strong> cells in{" "}
                            {pickedClusters.length} cluster{pickedClusters.length === 1 ? "" : "s"}.
                          </>
                        )}
                        {useBusy && " Busy hour stays network-wide, so each row is identical to the unfiltered export."}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Day range */}
              <div>
                <label style={label}>Day Range</label>
                <div style={{ display: "flex", alignItems: "center", gap: sp.md }}>
                  <input type="date" value={startDay} max={endDay || undefined} onChange={(e) => setStartDay(e.target.value)} style={input} />
                  <span style={{ color: c.textMuted, fontSize: sz.sm }}>—</span>
                  <input type="date" value={endDay} min={startDay || undefined} onChange={(e) => setEndDay(e.target.value)} style={input} />
                  {dayCount > 0 && (
                    <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>
                      {dayCount} days
                    </span>
                  )}
                </div>
                {s.dataMinTs != null && s.dataMaxTs != null && (
                  <div style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono, marginTop: sp.sm }}>
                    Data available: {tsToDay(s.dataMinTs)} — {tsToDay(s.dataMaxTs)}
                  </div>
                )}
              </div>

              {/* Busy-hour option (only in Daily → Busy Hour mode) */}
              {busyMode && (
                <div>
                  <label style={label}>Granularity</label>
                  <label style={{ display: "flex", alignItems: "flex-start", gap: sp.md, cursor: busyRef ? "pointer" : "not-allowed", opacity: busyRef ? 1 : 0.6 }}>
                    <input
                      type="checkbox"
                      checked={useBusy}
                      disabled={!busyRef}
                      onChange={(e) => setBusyHourOnly(e.target.checked)}
                      style={{ marginTop: "3px", cursor: "inherit" }}
                    />
                    <span style={{ fontSize: sz.sm, color: c.textSub, lineHeight: 1.5 }}>
                      <strong style={{ color: c.text }}>Busy hour only</strong> — one row per{" "}
                      {byCluster ? "cluster" : source === "cell" ? "cell" : "eNodeB"} per day, at the day's peak hour
                      {busyRef ? (
                        <>
                          {" "}of{" "}
                          <span style={{ fontFamily: f.mono, color: c.text }}>{busyRef.display_name}</span>
                        </>
                      ) : (
                        " (no reference KPI available)"
                      )}
                      .
                    </span>
                  </label>
                </div>
              )}

              {/* Column summary */}
              <div style={{ background: c.surface2, border: `1px solid ${c.border}`, borderRadius: r.lg, padding: sp.lg }}>
                <div style={{ fontSize: sz.xs, color: c.textMuted, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: sp.sm }}>
                  Exported columns
                </div>
                <div style={{ fontSize: sz.sm, color: c.textSub, lineHeight: 1.7 }}>
                  <span style={{ fontFamily: f.mono, color: c.text }}>
                    {byCluster
                      ? `Date · Hour · Cluster · ${source === "cell" ? "Cell_Count" : "eNodeB_Count"}`
                      : `Date · Hour · ${source === "cell" ? "CellName · eNodeB_ID · NE_Name · CI" : "eNodeB_ID · NE_Name"} · Cluster_1…5`}
                  </span>
                  {formulaKpis.length > 0 && (
                    <>
                      <br />+ <strong style={{ color: c.text }}>{formulaKpis.length}</strong> KPI columns (from
                      the Formula file, ahead of the counters)
                      {byCluster && " — each formula evaluated over the cluster's cells for that hour"}
                    </>
                  )}
                  <br />+ <strong style={{ color: c.text }}>{counterCount}</strong> counter columns
                  {source === "cell" && s.enodebFiles.length > 0 && " (including inherited eNodeB counters)"}
                  {byCluster && (
                    <>
                      <br />
                      <span style={{ color: c.textMuted }}>
                        One row per cluster per hour.{" "}
                        {filterClusters ? (
                          <>
                            <strong style={{ color: c.text }}>{pickedClusters.length}</strong> of{" "}
                            {s.availClusters.length} clusters selected.
                          </>
                        ) : (
                          <>
                            <strong style={{ color: c.text }}>{s.availClusters.length || "—"}</strong> clusters in the
                            parsed data; a cell outside every cluster lands in{" "}
                            <span style={{ fontFamily: f.mono }}>outside cluster</span>.
                          </>
                        )}
                      </span>
                    </>
                  )}
                  {useBusy && (
                    <>
                      <br />
                      <span style={{ color: c.textMuted }}>
                        <strong style={{ color: c.text }}>Hour</strong> = the day's busy hour (peak of{" "}
                        {busyRef?.display_name}).
                      </span>
                    </>
                  )}
                </div>
              </div>

              {err && (
                <div style={{ fontSize: sz.sm, color: c.neg, background: c.negBg, border: `1px solid ${c.negBdr}`, borderRadius: r.md, padding: sp.md }}>
                  {err}
                </div>
              )}

              {/* Progress */}
              {busy && (
                <div>
                  <div style={{ height: "8px", background: c.surface2, borderRadius: r.full, overflow: "hidden" }}>
                    <div style={{ height: "100%", width: `${progress}%`, background: c.accent, borderRadius: r.full, transition: "width 0.2s ease" }} />
                  </div>
                  <div style={{ fontSize: sz.xs, fontFamily: f.mono, color: c.textSub, marginTop: sp.sm }}>
                    {progress}% — {rowsWritten.toLocaleString()} rows written…
                  </div>
                </div>
              )}

              {/* Result */}
              {done && !busy && (
                <div style={{ fontSize: sz.sm, color: c.pos, background: c.posBg, border: `1px solid ${c.posBdr}`, borderRadius: r.md, padding: sp.md, lineHeight: 1.6 }}>
                  ✓ Successfully exported <strong>{done.rowCount.toLocaleString()}</strong> rows ×{" "}
                  <strong>{done.columns}</strong> columns.
                  <div style={{ fontSize: sz.xs, color: c.textSub, fontFamily: f.mono, marginTop: sp.xs, wordBreak: "break-all" }}>
                    {done.filePath}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: sp.md, padding: `${sp.lg} ${sp.xl}`, borderTop: `1px solid ${c.border}` }}>
          <button
            onClick={close}
            disabled={busy}
            style={{ padding: "8px 18px", background: c.surface, border: `1px solid ${c.border}`, borderRadius: r.lg, fontFamily: f.sans, fontSize: sz.sm, color: c.textSub, cursor: busy ? "not-allowed" : "pointer" }}
          >
            Close
          </button>
          <button
            onClick={() => void handleExport()}
            disabled={busy || !s.parsed}
            style={{
              padding: "8px 20px",
              background: busy || !s.parsed ? c.border2 : c.accent,
              color: busy || !s.parsed ? c.textMuted : "white",
              border: "none",
              borderRadius: r.lg,
              fontFamily: f.sans,
              fontSize: sz.sm,
              fontWeight: 600,
              cursor: busy || !s.parsed ? "not-allowed" : "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
            }}
          >
            <span style={{ fontSize: "12px" }}>↓</span> {busy ? "Exporting…" : "Export CSV"}
          </button>
        </div>
      </div>
    </div>
  );
}
