import { useEffect, useState } from "react";
import { T, resolveVar } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { getIpcClient } from "@/ipc/ipcClient";
import { TrendBadge } from "./DataTable";

const { c, f, sz, sp, r, sh } = T;

/* ── EmptyState ──────────────────────────────────────────── */
export function EmptyState() {
  const loadDemo = useAppStore((s) => s.loadDemo);
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: sp.xxl, gap: sp.xl }}>
      <div style={{ textAlign: "center", maxWidth: "420px" }}>
        <div
          style={{
            width: "56px",
            height: "56px",
            margin: "0 auto 20px",
            background: c.accentLt,
            borderRadius: r.xl,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
            <rect x="2" y="2" width="10" height="10" rx="2" fill={c.accent} opacity="0.8" />
            <rect x="16" y="2" width="10" height="10" rx="2" fill={c.accent} opacity="0.4" />
            <rect x="2" y="16" width="10" height="10" rx="2" fill={c.accent} opacity="0.4" />
            <rect x="16" y="16" width="10" height="10" rx="2" fill={c.accent} opacity="0.2" />
          </svg>
        </div>
        <div style={{ fontSize: sz.xl, fontWeight: 600, color: c.text, marginBottom: sp.sm }}>KPI Hourly Monitoring</div>
        <div style={{ fontSize: sz.md, color: c.textSub, lineHeight: 1.6, marginBottom: sp.xl }}>
          Upload your Cell KPI CSV and configure time ranges to compare network performance before and after an optimization action.
        </div>

        <div style={{ display: "flex", gap: sp.md, justifyContent: "center", marginBottom: sp.xl }}>
          {[
            { n: "1", label: "Upload CSV files" },
            { n: "2", label: "Set time ranges" },
            { n: "3", label: "Select KPIs" },
            { n: "4", label: "Generate report" },
          ].map((step) => (
            <div key={step.n} style={{ textAlign: "center", flex: 1 }}>
              <div
                style={{
                  width: "28px",
                  height: "28px",
                  borderRadius: "50%",
                  background: c.accentLt,
                  border: `1.5px solid ${c.accentRing}`,
                  color: c.accent,
                  fontWeight: 700,
                  fontSize: sz.sm,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  margin: "0 auto 6px",
                  fontFamily: f.mono,
                }}
              >
                {step.n}
              </div>
              <div style={{ fontSize: sz.xs, color: c.textMuted, lineHeight: 1.3 }}>{step.label}</div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: sp.md, justifyContent: "center" }}>
          <span style={{ fontSize: sz.sm, color: c.textMuted }}>or try it instantly —</span>
          <button
            onClick={() => loadDemo()}
            style={{
              padding: `8px 18px`,
              background: c.accent,
              color: "white",
              border: "none",
              borderRadius: r.lg,
              fontFamily: f.sans,
              fontSize: sz.md,
              fontWeight: 600,
              cursor: "pointer",
              boxShadow: `0 2px 8px ${resolveVar("--c-accent")}40`,
            }}
          >
            Load Demo Data
          </button>
        </div>
      </div>

      <div style={{ background: c.surface, border: `1px solid ${c.border}`, borderRadius: r.lg, padding: sp.lg, maxWidth: "560px", width: "100%" }}>
        <div style={{ fontSize: sz.xs, color: c.textMuted, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", marginBottom: sp.sm }}>
          Expected Cell CSV Format
        </div>
        <code style={{ display: "block", fontSize: sz.xs, fontFamily: f.mono, color: c.textSub, lineHeight: 1.7, whiteSpace: "pre", overflowX: "auto" }}>
          {"Timestamp,Cell_ID,eNodeB_ID,Cluster,RRC_Att,RRC_Suc,\nERAB_Att,ERAB_Suc,ERAB_Drop,HO_Att,HO_Suc,\nDL_PRB_Used,DL_PRB_Avail,UL_PRB_Used,UL_PRB_Avail,\nDL_Thrput,UL_Thrput\n2025-01-15 00:00,C001_A,ENB_001,CLUSTER_A,850,832,…"}
        </code>
      </div>
    </div>
  );
}

/* ── LoadingState ────────────────────────────────────────── */
export function LoadingState() {
  const appState = useAppStore((s) => s.appState);
  const parseProgress = useAppStore((s) => s.parseProgress);
  const cellFiles = useAppStore((s) => s.cellFiles);
  const enodebFiles = useAppStore((s) => s.enodebFiles);
  const queryProgress = useAppStore((s) => s.queryProgress);
  const queryStage = useAppStore((s) => s.queryStage);
  const files = [...cellFiles, ...enodebFiles];

  const overall = files.length
    ? Math.round(files.reduce((sum, fl) => sum + (parseProgress[fl.name] ?? 0), 0) / files.length)
    : 0;
  // Phase is driven by appState: "parsing" streams files; "calculating" aggregates.
  const calculating = appState === "calculating";
  const queryPct = Math.max(0, Math.min(100, queryProgress));

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: sp.xxl, gap: sp.xl }}>
      <div style={{ textAlign: "center", width: "100%", maxWidth: "440px" }}>
        <div style={{ marginBottom: sp.xl }}>
          <svg width="40" height="40" viewBox="0 0 40 40">
            <circle cx="20" cy="20" r="16" fill="none" stroke={c.border} strokeWidth="3" />
            <circle cx="20" cy="20" r="16" fill="none" stroke={c.accent} strokeWidth="3" strokeDasharray="40 60" strokeLinecap="round">
              <animateTransform attributeName="transform" type="rotate" from="0 20 20" to="360 20 20" dur="0.9s" repeatCount="indefinite" />
            </circle>
          </svg>
        </div>
        <div style={{ fontSize: sz.lg, fontWeight: 600, color: c.text, marginBottom: sp.sm }}>
          {calculating ? "Computing KPIs…" : "Parsing CSV files…"}
        </div>
        <div style={{ fontSize: sz.sm, color: c.textMuted, marginBottom: sp.xl }}>
          {calculating
            ? "Aggregating counters and building chart series…"
            : "Streaming and merging your data, please wait…"}
        </div>

        {/* Parsing phase: per-file streaming progress bars. */}
        {!calculating && (
        <div style={{ display: "flex", flexDirection: "column", gap: sp.md, textAlign: "left" }}>
          {files.length === 0 && (
            <div style={{ fontSize: sz.sm, color: c.textMuted, fontStyle: "italic", textAlign: "center" }}>
              Preparing…
            </div>
          )}
          {files.map((fl) => {
            const pct = Math.max(0, Math.min(100, parseProgress[fl.name] ?? 0));
            const done = pct >= 100;
            return (
              <div key={fl.name} style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: sp.sm }}>
                  <span
                    style={{
                      fontSize: sz.xs,
                      fontFamily: f.mono,
                      color: c.textSub,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {done ? "✓ " : ""}
                    {fl.name}
                  </span>
                  <span style={{ fontSize: sz.xs, fontFamily: f.mono, color: done ? c.pos : c.accent, fontWeight: 600, flexShrink: 0 }}>
                    {pct}%
                  </span>
                </div>
                <div style={{ height: "6px", background: c.surface2, borderRadius: r.full, overflow: "hidden" }}>
                  <div
                    style={{
                      height: "100%",
                      width: `${pct}%`,
                      background: done ? c.pos : c.accent,
                      borderRadius: r.full,
                      transition: "width 0.2s ease",
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
        )}

        {!calculating && files.length > 1 && (
          <div style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono, marginTop: sp.lg }}>
            Overall: {overall}%
          </div>
        )}

        {/* Calculate phase: KPI aggregation progress (worker QUERY stage) */}
        {calculating && (
          <div style={{ marginTop: sp.xl, textAlign: "left" }}>
            <div style={{ height: "8px", background: c.surface2, borderRadius: r.full, overflow: "hidden" }}>
              <div
                style={{
                  height: "100%",
                  width: `${queryPct}%`,
                  background: c.accent,
                  borderRadius: r.full,
                  transition: "width 0.2s ease",
                }}
              />
            </div>
            <div style={{ fontSize: sz.sm, fontFamily: f.mono, color: c.textSub, marginTop: sp.sm, textAlign: "center" }}>
              {queryPct}% — {queryStage || "Aggregating…"}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ── ReadyState ──────────────────────────────────────────── */
/** Format a `datetime-local` value ("2026-05-17T12:00") into a readable label. */
function fmtDtLocal(v: string): string {
  if (!v) return "—";
  const [date, time] = v.split("T");
  return time ? `${date} ${time}` : date;
}

export function ReadyState() {
  const rowCount = useAppStore((s) => s.rowCount);
  const cellFiles = useAppStore((s) => s.cellFiles);
  const enodebFiles = useAppStore((s) => s.enodebFiles);
  const availClusters = useAppStore((s) => s.availClusters);
  const availENBs = useAppStore((s) => s.availENBs);
  const availCells = useAppStore((s) => s.availCells);
  const timelineRange = useAppStore((s) => s.timelineRange);
  const calculate = useAppStore((s) => s.calculate);
  const selKPIs = useAppStore((s) => s.selKPIs);

  const fileCount = cellFiles.length + enodebFiles.length;
  const stat = (label: string, value: number) => (
    <div style={{ textAlign: "center" }}>
      <div style={{ fontSize: sz.xl, fontWeight: 700, color: c.text, fontFamily: f.mono }}>
        {value.toLocaleString()}
      </div>
      <div style={{ fontSize: sz.xs, color: c.textMuted, letterSpacing: "0.04em" }}>{label}</div>
    </div>
  );

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: sp.xxl, gap: sp.xl }}>
      <div
        style={{
          background: c.surface,
          border: `1px solid ${c.border}`,
          borderRadius: r.xl,
          boxShadow: sh.sm,
          padding: sp.xxl,
          maxWidth: "540px",
          width: "100%",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: "52px",
            height: "52px",
            margin: "0 auto 16px",
            background: c.posBg,
            border: `1.5px solid ${c.posBdr}`,
            borderRadius: r.xl,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: "24px",
            color: c.pos,
          }}
        >
          ✓
        </div>

        <div style={{ fontSize: sz.xl, fontWeight: 600, color: c.text, marginBottom: sp.sm }}>
          Data Ready for Analysis
        </div>
        <div style={{ fontSize: sz.md, color: c.textSub, lineHeight: 1.6, marginBottom: sp.xl }}>
          <strong style={{ color: c.text }}>{rowCount.toLocaleString()}</strong> rows loaded from{" "}
          <strong style={{ color: c.text }}>{fileCount}</strong> file(s)
          <br />
          <span style={{ fontSize: sz.sm, color: c.textMuted, fontFamily: f.mono }}>
            {fmtDtLocal(timelineRange.start)} — {fmtDtLocal(timelineRange.end)}
          </span>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "center",
            gap: sp.xxl,
            padding: `${sp.lg} 0`,
            borderTop: `1px solid ${c.border}`,
            borderBottom: `1px solid ${c.border}`,
            marginBottom: sp.xl,
          }}
        >
          {stat("clusters", availClusters.length)}
          {stat("eNodeB", availENBs.length)}
          {stat("cells", availCells.length)}
        </div>

        <div style={{ fontSize: sz.sm, color: c.textSub, lineHeight: 1.6, marginBottom: sp.xl }}>
          Set the <strong style={{ color: c.chartA }}>Before</strong> /{" "}
          <strong style={{ color: c.chartB }}>After</strong> ranges, scope, and KPIs in the left sidebar,
          <br />
          then click <strong style={{ color: c.text }}>Calculate</strong> to start the KPI comparison.
        </div>

        <button
          onClick={() => void calculate()}
          disabled={selKPIs.length === 0}
          style={{
            padding: `9px 22px`,
            background: selKPIs.length ? c.accent : c.border2,
            color: selKPIs.length ? "white" : c.textMuted,
            border: "none",
            borderRadius: r.lg,
            fontFamily: f.sans,
            fontSize: sz.md,
            fontWeight: 600,
            cursor: selKPIs.length ? "pointer" : "not-allowed",
          }}
        >
          ↻ Calculate KPIs
        </button>
      </div>
    </div>
  );
}

/* ── ErrorState ──────────────────────────────────────────── */
export function ErrorState() {
  const error = useAppStore((s) => s.error);
  const retry = () => useAppStore.setState({ appState: "empty", error: null });
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: sp.xxl, gap: sp.lg }}>
      <div
        style={{
          width: "48px",
          height: "48px",
          borderRadius: "50%",
          background: c.negBg,
          border: `1.5px solid ${c.negBdr}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontSize: "22px",
        }}
      >
        ⚠
      </div>
      <div style={{ textAlign: "center", maxWidth: "400px" }}>
        <div style={{ fontSize: sz.lg, fontWeight: 600, color: c.text, marginBottom: sp.sm }}>Processing Error</div>
        <div style={{ fontSize: sz.sm, color: c.textSub, marginBottom: sp.lg, lineHeight: 1.6 }}>
          {error?.message || "An unexpected error occurred while processing your data."}
        </div>
        {error?.detail && (
          <code
            style={{
              display: "block",
              fontSize: sz.xs,
              fontFamily: f.mono,
              color: c.neg,
              background: c.negBg,
              border: `1px solid ${c.negBdr}`,
              borderRadius: r.md,
              padding: sp.md,
              textAlign: "left",
              marginBottom: sp.lg,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {error.detail}
          </code>
        )}
        <button
          onClick={retry}
          style={{ padding: `8px 20px`, background: c.surface, border: `1px solid ${c.border}`, borderRadius: r.lg, fontFamily: f.sans, fontSize: sz.sm, color: c.textSub, cursor: "pointer" }}
        >
          Try Again
        </button>
      </div>
    </div>
  );
}

/* ── DesignSystemModal ───────────────────────────────────── */
export function DesignSystemModal() {
  const close = () => useAppStore.setState({ dsOpen: false });
  // App version from package.json (via main process) — no hardcoded string.
  const [version, setVersion] = useState("");
  useEffect(() => {
    getIpcClient().appVersion().then(setVersion).catch(() => {});
  }, []);
  const swatches: { name: string; varName: string }[] = [
    { name: "Accent", varName: "--c-accent" },
    { name: "Accent Lt", varName: "--c-accentLt" },
    { name: "Text", varName: "--c-text" },
    { name: "Text Sub", varName: "--c-textSub" },
    { name: "Text Muted", varName: "--c-textMuted" },
    { name: "Surface", varName: "--c-surface" },
    { name: "Surface 2", varName: "--c-surface2" },
    { name: "Border", varName: "--c-border" },
    { name: "Positive", varName: "--c-pos" },
    { name: "Negative", varName: "--c-neg" },
    { name: "Neutral", varName: "--c-ntrl" },
    { name: "Chart A (Before)", varName: "--c-chartA" },
    { name: "Chart B (After)", varName: "--c-chartB" },
  ];

  const section = (title: string) => (
    <div style={{ fontSize: sz.xs, color: c.textMuted, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: sp.md, marginTop: sp.xl }}>
      {title}
    </div>
  );

  return (
    <div
      style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.45)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", backdropFilter: "blur(2px)" }}
      onClick={close}
    >
      <div
        style={{
          background: c.surface,
          borderRadius: r.xl,
          border: `1px solid ${c.border}`,
          boxShadow: sh.lg,
          width: "760px",
          maxWidth: "92vw",
          maxHeight: "88vh",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: `${sp.lg} ${sp.xl}`, borderBottom: `1px solid ${c.border}` }}>
          <div>
            <div style={{ fontSize: sz.lg, fontWeight: 600, color: c.text }}>Design System Reference</div>
            <div style={{ fontSize: sz.sm, color: c.textMuted }}>KPI Hourly Monitoring{version ? ` — v${version}` : ""}</div>
          </div>
          <button onClick={close} style={{ background: "none", border: "none", cursor: "pointer", color: c.textMuted, fontSize: "20px", padding: "4px 8px" }}>
            ×
          </button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: sp.xl }}>
          {section("Color Palette")}
          <div style={{ display: "flex", flexWrap: "wrap", gap: sp.sm }}>
            {swatches.map((s) => (
              <div key={s.name} style={{ textAlign: "center", width: "80px" }}>
                <div style={{ height: "40px", borderRadius: r.md, background: `var(${s.varName})`, border: `1px solid ${c.border}`, marginBottom: "4px" }} />
                <div style={{ fontSize: sz.xs, color: c.textSub, lineHeight: 1.3 }}>{s.name}</div>
                <div style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>{resolveVar(s.varName)}</div>
              </div>
            ))}
          </div>

          {section("Typography")}
          <div style={{ display: "flex", flexDirection: "column", gap: sp.md }}>
            {[
              { label: "Heading", size: sz.xxl, weight: 600, family: f.sans, sample: "KPI Hourly Monitoring" },
              { label: "Subhead", size: sz.lg, weight: 500, family: f.sans, sample: "RRC Connection Success Rate" },
              { label: "Body", size: sz.md, weight: 400, family: f.sans, sample: "Analyzing 864 rows across 18 cells" },
              { label: "Label", size: sz.sm, weight: 400, family: f.sans, sample: "Before / After Range" },
              { label: "Mono Data", size: sz.sm, weight: 400, family: f.mono, sample: "98.52% → 99.14% (+0.62pp)" },
              { label: "Mono XS", size: sz.xs, weight: 400, family: f.mono, sample: "CLUSTER_A · ENB_001 · CELL_003" },
            ].map((t) => (
              <div key={t.label} style={{ display: "flex", alignItems: "baseline", gap: sp.lg }}>
                <span style={{ fontSize: sz.xs, color: c.textMuted, width: "80px", flexShrink: 0 }}>{t.label}</span>
                <span style={{ fontSize: t.size, fontWeight: t.weight, fontFamily: t.family, color: c.text }}>{t.sample}</span>
              </div>
            ))}
          </div>

          {section("Spacing Scale")}
          <div style={{ display: "flex", gap: sp.md, alignItems: "flex-end" }}>
            {([["xs", "4px"], ["sm", "8px"], ["md", "12px"], ["lg", "16px"], ["xl", "24px"], ["xxl", "32px"]] as const).map(([n, v]) => (
              <div key={n} style={{ textAlign: "center" }}>
                <div style={{ width: v, height: v, background: c.accentLt, border: `1px solid ${c.accentRing}`, borderRadius: "2px", margin: "0 auto 4px" }} />
                <div style={{ fontSize: sz.xs, color: c.textSub, fontFamily: f.mono }}>{n}</div>
                <div style={{ fontSize: sz.xs, color: c.textMuted }}>{v}</div>
              </div>
            ))}
          </div>

          {section("Button Styles")}
          <div style={{ display: "flex", gap: sp.md, flexWrap: "wrap", alignItems: "center" }}>
            {[
              { label: "Primary", bg: c.accent, color: "white", border: c.accent },
              { label: "Secondary", bg: c.surface, color: c.textSub, border: c.border },
              { label: "Ghost", bg: "transparent", color: c.accent, border: c.accentRing },
              { label: "Danger", bg: c.negBg, color: c.neg, border: c.negBdr },
              { label: "Disabled", bg: c.border, color: c.textMuted, border: c.border },
            ].map((b) => (
              <button
                key={b.label}
                style={{ padding: "8px 16px", background: b.bg, color: b.color, border: `1px solid ${b.border}`, borderRadius: r.lg, fontFamily: f.sans, fontSize: sz.sm, fontWeight: 500, cursor: "pointer" }}
              >
                {b.label}
              </button>
            ))}
          </div>

          {section("KPI Trend Indicators")}
          <div style={{ display: "flex", gap: sp.md, alignItems: "center" }}>
            <TrendBadge trend="pos" />
            <TrendBadge trend="neg" />
            <TrendBadge trend="ntrl" />
            <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>↑ Improved · ↓ Degraded · → Stable</span>
          </div>

          {section("Border Radii")}
          <div style={{ display: "flex", gap: sp.lg, alignItems: "center" }}>
            {([["sm", "3px"], ["md", "5px"], ["lg", "8px"], ["xl", "12px"], ["full", "9999px"]] as const).map(([n, v]) => (
              <div key={n} style={{ textAlign: "center" }}>
                <div style={{ width: "48px", height: "32px", background: c.accentLt, border: `1.5px solid ${c.accentRing}`, borderRadius: v, marginBottom: "4px" }} />
                <div style={{ fontSize: sz.xs, color: c.textSub, fontFamily: f.mono }}>{n}</div>
              </div>
            ))}
          </div>

          {section("About")}
          <div style={{ fontSize: sz.sm, color: c.textSub, lineHeight: 1.7 }}>
            <div style={{ color: c.text, fontWeight: 600 }}>KPI Hourly Monitoring (Desktop)</div>
            <div style={{ color: c.textMuted, fontFamily: f.mono, fontSize: sz.xs, marginBottom: sp.sm }}>
              Electron + DuckDB
            </div>
            <div>
              Need help or found an issue? Contact{" "}
              <a
                href="mailto:adhy.permana05@gmail.com?subject=KPI%20Monitor%20Support"
                style={{ color: c.accent, textDecoration: "none", fontWeight: 500 }}
              >
                adhy.permana05@gmail.com
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
