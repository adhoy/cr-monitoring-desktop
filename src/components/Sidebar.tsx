import { useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { T } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";
import { getIpcClient } from "@/ipc/ipcClient";
import { kpiMissingMap } from "@/utils/kpiCoverage";
import { AGG_OPS, percentileTail } from "@/utils/configFiles";
import { dtLocalToTs } from "@/utils/timeRange";
import type { AggOp, ClusterRollup, DailyMode, FileDialogKind, Granularity, KpiFormula, RangeMode, ScopeFilter } from "@/types";

/** Open the native CSV file dialog for one file role and return chosen paths (or []). */
async function pickCsvPaths(kind: FileDialogKind): Promise<string[]> {
  const res = await getIpcClient().openFileDialog(kind);
  return res.canceled ? [] : res.filePaths;
}

/** Derive a display name from an OS path. */
function baseName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

const { c, f, sz, sp, r } = T;

/* ── SectionHead ─────────────────────────────────────────── */
function SectionHead({
  title,
  open,
  onToggle,
  count,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  count?: number;
}) {
  return (
    <button
      onClick={onToggle}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        width: "100%",
        padding: `10px ${sp.lg}`,
        background: "none",
        border: "none",
        cursor: "pointer",
        color: c.textMuted,
        fontFamily: f.sans,
        fontSize: sz.xs,
        fontWeight: 600,
        letterSpacing: "0.08em",
        textTransform: "uppercase",
      }}
    >
      <span style={{ display: "flex", alignItems: "center", gap: sp.xs }}>
        {title}
        {count != null && (
          <span
            style={{
              background: count > 0 ? c.accentLt : c.surface2,
              color: count > 0 ? c.accent : c.textMuted,
              borderRadius: r.full,
              fontSize: sz.xs,
              padding: "1px 6px",
              fontWeight: 600,
            }}
          >
            {count}
          </span>
        )}
      </span>
      <span
        style={{
          display: "inline-block",
          transition: "transform 0.18s ease",
          transform: open ? "rotate(0deg)" : "rotate(-90deg)",
          color: c.textMuted,
          fontSize: "10px",
        }}
      >
        ▾
      </span>
    </button>
  );
}

/* ── PickButton (native dialog trigger) ──────────────────── */
function PickButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div
      onClick={onClick}
      style={{
        display: "flex",
        alignItems: "center",
        gap: sp.sm,
        padding: `7px ${sp.md}`,
        background: c.surface2,
        border: `1.5px dashed ${c.border}`,
        borderRadius: r.md,
        cursor: "pointer",
        transition: "all 0.15s",
      }}
    >
      <span style={{ color: c.textMuted, fontSize: "14px" }}>↑</span>
      <span style={{ fontSize: sz.sm, color: c.textSub }}>{label}</span>
    </div>
  );
}

/* ── FileChip ────────────────────────────────────────────── */
function FileChip({ name, rowCount, onRemove }: { name: string; rowCount: number; onRemove: () => void }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: sp.sm,
        padding: `7px ${sp.md}`,
        background: c.posBg,
        border: `1px solid ${c.posBdr}`,
        borderRadius: r.md,
      }}
    >
      <span style={{ color: c.pos, fontSize: "15px", lineHeight: 1, flexShrink: 0 }}>✓</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: sz.sm,
            color: c.text,
            fontWeight: 500,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {name}
        </div>
        <div style={{ fontSize: sz.xs, color: c.textMuted }}>{rowCount.toLocaleString()} rows</div>
      </div>
      <button
        onClick={onRemove}
        title="Remove file"
        style={{
          background: "none",
          border: "none",
          cursor: "pointer",
          color: c.textMuted,
          fontSize: "16px",
          lineHeight: 1,
          padding: "2px",
          flexShrink: 0,
        }}
      >
        ×
      </button>
    </div>
  );
}

/* ── FileZone (single config file — native dialog) ───────── */
function FileZone({
  label,
  fileInfo,
  onPick,
  onRemove,
}: {
  label: string;
  fileInfo: { name: string; rowCount: number } | null;
  onPick: () => void;
  onRemove: () => void;
}) {
  if (fileInfo) return <FileChip name={fileInfo.name} rowCount={fileInfo.rowCount} onRemove={onRemove} />;
  return <PickButton label={label} onClick={onPick} />;
}

/* ── MultiFileZone (Cell / eNodeB — multiple files) ──────── */
function MultiFileZone({
  label,
  files,
  onAdd,
  onRemove,
}: {
  label: string;
  files: { name: string; rowCount: number }[] | null;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const list = files ?? [];
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: sp.xs }}>
      {list.map((fi, i) => (
        <FileChip key={`${fi.name}-${i}`} name={fi.name} rowCount={fi.rowCount} onRemove={() => onRemove(i)} />
      ))}
      <PickButton label={list.length ? `Add more — ${label}` : label} onClick={onAdd} />
    </div>
  );
}

/* ── DateHourRange ───────────────────────────────────────── */
/**
 * The store holds "YYYY-MM-DDTHH:MM"; these helpers split it into the two
 * controls the panel actually shows.
 */
const dayOf = (v: string) => (v ? v.slice(0, 10) : "");
const hourOf = (v: string) => (v && v.length >= 13 ? v.slice(11, 13) : "00");
const joinDayHour = (day: string, hour: string) => (day ? `${day}T${hour}:00` : "");

/** 00:00 … 23:00 — a plain select, so the hour reads the same in every locale. */
const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));

function DateHourRange({
  label,
  color,
  start,
  end,
  onStartChange,
  onEndChange,
  maxEnd,
  daily,
  disabled,
  badge,
}: {
  label: string;
  color: string;
  start: string;
  end: string;
  onStartChange: (v: string) => void;
  onEndChange: (v: string) => void;
  maxEnd?: string;
  /** Day-level mode: show date-only inputs; start snaps to 00:00, end to 23:00. */
  daily?: boolean;
  /** Read-only (the Before window while `rangeMode === "auto"`). */
  disabled?: boolean;
  /** Small tag next to the label, e.g. the auto-mode offset. */
  badge?: string;
}) {
  // Hour granularity is what the engine works in (dtWindow floors to the hour),
  // so the picker is a date + an hour — never a datetime-local. That also pins
  // the display to 24-hour: `datetime-local` renders AM/PM under an en-US
  // locale, which is not how anyone reads a network KPI window.
  const dtStyle: CSSProperties = {
    fontFamily: f.mono,
    fontSize: sz.xs,
    color: disabled ? c.textMuted : c.text,
    background: disabled ? c.surface : c.surface2,
    border: `1px solid ${c.border}`,
    borderRadius: r.md,
    padding: "4px 5px",
    outline: "none",
    width: "100%",
    cursor: disabled ? "not-allowed" : "pointer",
  };
  const hourStyle: CSSProperties = { ...dtStyle, width: "72px", flexShrink: 0 };
  const rowSt: CSSProperties = { display: "flex", alignItems: "center", gap: sp.xs };
  const lblSt: CSSProperties = { fontSize: sz.xs, color: c.textMuted, width: "28px", flexShrink: 0, fontFamily: f.mono };

  /** One "From"/"To" line: date + hour (or date alone in daily mode). */
  const line = (
    caption: string,
    value: string,
    onChange: (v: string) => void,
    dailyHour: string,
    bounds: { min?: string; max?: string }
  ) => (
    <div style={rowSt}>
      <span style={lblSt}>{caption}</span>
      <input
        type="date"
        value={dayOf(value)}
        min={bounds.min || undefined}
        max={bounds.max || undefined}
        disabled={disabled}
        onChange={(e) =>
          onChange(joinDayHour(e.target.value, daily ? dailyHour : hourOf(value)))
        }
        style={dtStyle}
      />
      {!daily && (
        <select
          value={hourOf(value)}
          disabled={disabled}
          onChange={(e) => onChange(joinDayHour(dayOf(value), e.target.value))}
          style={hourStyle}
          aria-label={`${label} ${caption} hour`}
        >
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {h}:00
            </option>
          ))}
        </select>
      )}
    </div>
  );

  return (
    <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: sp.xs, marginBottom: sp.sm }}>
        <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: color, flexShrink: 0 }} />
        <span style={{ fontSize: sz.xs, color: c.textSub, fontWeight: 600 }}>{label}</span>
        {badge && (
          <span
            style={{
              fontSize: "10px",
              fontFamily: f.mono,
              color: c.textMuted,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.sm,
              padding: "1px 5px",
            }}
          >
            {badge}
          </span>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: sp.xs }}>
        {line("From", start, onStartChange, "00", { max: dayOf(end) || dayOf(maxEnd ?? "") })}
        {line("To", end, onEndChange, "23", { min: dayOf(start), max: dayOf(maxEnd ?? "") })}
      </div>
    </div>
  );
}

/* ── RangeModePanel ──────────────────────────────────────── */
/**
 * Manual vs. auto Before window. In auto mode Before is not typed at all — it
 * is After shifted back N calendar days, which is how a week-on-week (or
 * day-on-day) KPI comparison is actually specified: "same hours, N days ago".
 */
function RangeModePanel({
  mode,
  offsetDays,
  onMode,
  onOffsetDays,
}: {
  mode: RangeMode;
  offsetDays: number;
  onMode: (v: RangeMode) => void;
  onOffsetDays: (v: number) => void;
}) {
  // The field commits on every keystroke that parses, so the derived Before
  // updates live and can never be left behind by a value the user typed but
  // never blurred. The raw text is kept in a draft meanwhile: a half-typed
  // "1" on the way to "14" must not be clamped, and an empty field has to stay
  // empty long enough to retype. Blur drops the draft, snapping the display
  // back to the committed (clamped) number.
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(offsetDays);

  return (
    <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
      <Segmented<RangeMode>
        options={[
          { id: "manual", label: "Manual" },
          { id: "auto", label: "Auto" },
        ]}
        value={mode}
        onChange={onMode}
      />
      {mode === "auto" && (
        <div style={{ display: "flex", alignItems: "center", gap: sp.xs, marginTop: sp.sm }}>
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>Before = After −</span>
          <input
            type="number"
            min={1}
            max={365}
            value={shown}
            onChange={(e) => {
              setDraft(e.target.value);
              const n = parseInt(e.target.value, 10);
              if (Number.isFinite(n) && n >= 1) onOffsetDays(n);
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            }}
            style={{
              width: "52px",
              fontFamily: f.mono,
              fontSize: sz.xs,
              color: c.text,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              padding: "4px 5px",
              outline: "none",
            }}
          />
          <span style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>days</span>
        </div>
      )}
    </div>
  );
}

/* ── GranularityPanel ────────────────────────────────────── */
/** Two-button segmented control (generic small toggle). */
function Segmented<V extends string>({
  options,
  value,
  onChange,
}: {
  options: { id: V; label: string }[];
  value: V;
  onChange: (v: V) => void;
}) {
  return (
    <div style={{ display: "flex", gap: "4px" }}>
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            onClick={() => onChange(o.id)}
            style={{
              flex: 1,
              padding: "5px 4px",
              background: active ? c.accentLt : c.surface2,
              color: active ? c.accent : c.textSub,
              border: `1px solid ${active ? c.accent : c.border}`,
              borderRadius: r.md,
              fontFamily: f.sans,
              fontSize: sz.xs,
              fontWeight: active ? 600 : 500,
              cursor: "pointer",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function GranularityPanel({
  granularity,
  dailyMode,
  busyHourKpiId,
  formulas,
  onGranularity,
  onDailyMode,
  onBusyHourKpi,
}: {
  granularity: Granularity;
  dailyMode: DailyMode;
  busyHourKpiId: string;
  formulas: KpiFormula[];
  onGranularity: (v: Granularity) => void;
  onDailyMode: (v: DailyMode) => void;
  onBusyHourKpi: (kpiId: string) => void;
}) {
  const sub: CSSProperties = { fontSize: sz.xs, color: c.textMuted, marginBottom: sp.xs, fontWeight: 600 };
  // The dropdown reflects the resolved reference even before Calculate pins it.
  const refId = formulas.some((f) => f.kpi_id === busyHourKpiId) ? busyHourKpiId : formulas[0]?.kpi_id ?? "";
  return (
    <div style={{ padding: `0 ${sp.lg} ${sp.md}`, display: "flex", flexDirection: "column", gap: sp.md }}>
      <div>
        <div style={sub}>Level</div>
        <Segmented
          options={[
            { id: "hourly", label: "Hourly" },
            { id: "daily", label: "Daily" },
          ]}
          value={granularity}
          onChange={onGranularity}
        />
      </div>

      {granularity === "daily" && (
        <div>
          <div style={sub}>Daily mode</div>
          <Segmented
            options={[
              { id: "normal", label: "Normal" },
              { id: "busyHour", label: "Busy Hour" },
            ]}
            value={dailyMode}
            onChange={onDailyMode}
          />
        </div>
      )}

      {granularity === "daily" && dailyMode === "busyHour" && (
        <div>
          <div style={sub}>Busy-hour reference KPI</div>
          <select
            value={refId}
            onChange={(e) => onBusyHourKpi(e.target.value)}
            style={{
              width: "100%",
              fontFamily: f.sans,
              fontSize: sz.xs,
              color: c.text,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              padding: "5px 6px",
              outline: "none",
              cursor: "pointer",
            }}
          >
            {formulas.length === 0 && <option value="">(parse data first)</option>}
            {formulas.map((f0) => (
              <option key={f0.kpi_id} value={f0.kpi_id}>
                {f0.display_name}
              </option>
            ))}
          </select>
          <div style={{ fontSize: sz.xs, color: c.textMuted, marginTop: sp.xs, lineHeight: 1.5 }}>
            Per day, the hour where this KPI peaks (max, network-wide) is used for every KPI.
          </div>
        </div>
      )}
    </div>
  );
}

/* ── ScopeRadio ──────────────────────────────────────────── */
function ScopeRadio({
  value,
  current,
  onChange,
}: {
  value: ScopeFilter;
  current: ScopeFilter;
  onChange: (v: ScopeFilter) => void;
}) {
  const active = value === current;
  return (
    <button
      onClick={() => onChange(value)}
      style={{
        flex: 1,
        padding: "5px 4px",
        border: `1px solid ${active ? c.accent : c.border}`,
        borderRadius: r.sm,
        background: active ? c.accentLt : c.surface,
        color: active ? c.accent : c.textSub,
        fontWeight: active ? 600 : 400,
        fontSize: sz.xs,
        fontFamily: f.sans,
        cursor: "pointer",
        transition: "all 0.12s",
      }}
    >
      {value}
    </button>
  );
}

/* ── MultiSelect ─────────────────────────────────────────── */
function MultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyMsg,
  counts,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (v: string[]) => void;
  emptyMsg?: string;
  /** Optional per-option count badge (e.g. unique cells per cluster). */
  counts?: Record<string, number>;
}) {
  // Search filter — keeps long eNodeB / Cell lists usable without scrolling.
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((o) => o.toLowerCase().includes(needle)) : options;
  }, [query, options]);

  if (options.length === 0) {
    return (
      <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
        <div style={{ fontSize: sz.xs, color: c.textSub, fontWeight: 600, marginBottom: sp.xs }}>{label}</div>
        <div style={{ fontSize: sz.sm, color: c.textMuted, fontStyle: "italic" }}>
          {emptyMsg || "No options available"}
        </div>
      </div>
    );
  }
  const toggle = (v: string) =>
    onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  // All / None acts on the currently visible (filtered) options, so e.g. searching
  // "ENB_01" then clicking All selects just the matches.
  const allOn = filtered.length > 0 && filtered.every((o) => selected.includes(o));
  const toggleAll = () => {
    if (allOn) {
      const drop = new Set(filtered);
      onChange(selected.filter((x) => !drop.has(x)));
    } else {
      onChange([...new Set([...selected, ...filtered])]);
    }
  };

  return (
    <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: sp.xs }}>
        <span style={{ fontSize: sz.xs, color: c.textSub, fontWeight: 600 }}>{label}</span>
        <button
          onClick={toggleAll}
          style={{ fontSize: sz.xs, color: c.accent, background: "none", border: "none", cursor: "pointer", padding: 0 }}
        >
          {allOn ? "None" : "All"}
        </button>
      </div>

      <div style={{ position: "relative", marginBottom: sp.xs }}>
          <span
            style={{ position: "absolute", left: "7px", top: "50%", transform: "translateY(-50%)", fontSize: "11px", color: c.textMuted, pointerEvents: "none" }}
          >
            ⌕
          </span>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${label.toLowerCase()}…`}
            style={{
              width: "100%",
              fontFamily: f.mono,
              fontSize: sz.xs,
              color: c.text,
              background: c.surface2,
              border: `1px solid ${c.border}`,
              borderRadius: r.md,
              padding: "4px 22px 4px 20px",
              outline: "none",
            }}
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              title="Clear search"
              style={{ position: "absolute", right: "4px", top: "50%", transform: "translateY(-50%)", background: "none", border: "none", cursor: "pointer", color: c.textMuted, fontSize: "14px", lineHeight: 1, padding: "0 4px" }}
            >
              ×
            </button>
          )}
      </div>

      <div style={{ maxHeight: "130px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "1px" }}>
        {filtered.length === 0 ? (
          <div style={{ fontSize: sz.xs, color: c.textMuted, fontStyle: "italic", padding: `4px ${sp.xs}` }}>
            No results for “{query}”
          </div>
        ) : (
          filtered.map((opt) => (
            <label
              key={opt}
              style={{
                display: "flex",
                alignItems: "center",
                gap: sp.sm,
                cursor: "pointer",
                padding: `3px ${sp.xs}`,
                borderRadius: r.sm,
                background: selected.includes(opt) ? c.accentLt : "transparent",
              }}
            >
              <input
                type="checkbox"
                checked={selected.includes(opt)}
                onChange={() => toggle(opt)}
                style={{ accentColor: c.accent, width: 12, height: 12, flexShrink: 0 }}
              />
              <span style={{ fontSize: sz.xs, color: c.text, fontFamily: f.mono, flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{opt}</span>
              {counts?.[opt] != null && (
                <span
                  title={`${counts[opt]} unique cell(s)`}
                  style={{
                    flexShrink: 0,
                    fontSize: sz.xs,
                    fontFamily: f.mono,
                    color: c.textMuted,
                    background: c.surface2,
                    border: `1px solid ${c.border}`,
                    borderRadius: r.full,
                    padding: "0 6px",
                  }}
                >
                  {counts[opt]}
                </span>
              )}
            </label>
          ))
        )}
      </div>

      <div style={{ fontSize: sz.xs, color: c.textMuted, marginTop: sp.xs, fontFamily: f.mono }}>
        {selected.length} selected · {filtered.length}/{options.length} shown
      </div>
    </div>
  );
}

/* ── ClusterRollupPanel ──────────────────────────────────── */

/** Short label for a roll-up, used on the per-KPI chips too. */
export const ROLLUP_LABEL: Record<ClusterRollup, string> = {
  weighted: "Weighted",
  median: "Median",
  p10: "P10",
  p90: "P90",
};


/**
 * How a cluster row summarises its cells (§41). Cluster scope only — that is the
 * one level with a population of members underneath it.
 */
function ClusterRollupPanel({
  value,
  onChange,
}: {
  value: ClusterRollup;
  onChange: (v: ClusterRollup) => void;
}) {
  return (
    <div style={{ marginBottom: sp.md }}>
      <div style={{ fontSize: sz.xs, color: c.textMuted, marginBottom: sp.xs, fontWeight: 600 }}>
        Cluster value
      </div>
      <Segmented<ClusterRollup>
        options={(["weighted", "median", "p10", "p90"] as ClusterRollup[]).map((id) => ({
          id,
          label: ROLLUP_LABEL[id],
        }))}
        value={value}
        onChange={onChange}
      />
      <div style={{ fontSize: sz.xs, color: c.textMuted, marginTop: sp.xs, lineHeight: 1.45 }}>
        {value === "weighted"
          ? "One pooled total across every cell-hour — a high-volume cell dominates the cluster figure."
          : `KPI computed per cell first, then the ${ROLLUP_LABEL[value].toLowerCase()} across cells. Volume KPIs stay weighted (marked Σ in the KPI list).${
              value === "p10" || value === "p90"
                ? " Which tail is the bad one flips with each KPI's direction — the chips say which."
                : ""
            }`}
      </div>
    </div>
  );
}

/* ── KPIPanel ────────────────────────────────────────────── */
function KPIPanel({
  formulas,
  selected,
  onChange,
  onAggChange,
  onWeightedChange,
  rollup,
  counterColumns,
  parsed,
}: {
  formulas: KpiFormula[];
  selected: string[];
  onChange: (v: string[]) => void;
  onAggChange: (kpiId: string, agg: AggOp) => void;
  onWeightedChange: (kpiId: string, weighted: boolean) => void;
  /** Active cluster roll-up, or "weighted" when it does not apply to this scope. */
  rollup: ClusterRollup;
  counterColumns: string[];
  parsed: boolean;
}) {
  const allIds = formulas.map((f2) => f2.kpi_id);
  const allOn = allIds.length > 0 && allIds.every((id) => selected.includes(id));
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id]);

  // KPIs whose formula references counters absent from the parsed CSV. Only
  // meaningful once data is parsed (counterColumns populated).
  const missingMap = useMemo(
    () => (parsed ? kpiMissingMap(formulas, counterColumns) : {}),
    [parsed, formulas, counterColumns]
  );
  const selectedMissing = selected.filter((id) => missingMap[id]?.length);
  const excludeMissing = () => onChange(selected.filter((id) => !missingMap[id]?.length));

  return (
    <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: sp.xs }}>
        <span style={{ fontSize: sz.xs, color: c.textSub, fontWeight: 600 }}>
          {selected.length} / {allIds.length} selected
        </span>
        <button
          onClick={() => onChange(allOn ? [] : allIds)}
          style={{ fontSize: sz.xs, color: c.accent, background: "none", border: "none", cursor: "pointer", padding: 0 }}
        >
          {allOn ? "None" : "All"}
        </button>
      </div>

      {/* Missing-counter warning banner (pre-Calculate) */}
      {selectedMissing.length > 0 && (
        <div
          style={{
            marginBottom: sp.sm,
            padding: `${sp.sm} ${sp.sm}`,
            background: c.negBg,
            border: `1px solid ${c.negBdr}`,
            borderRadius: r.md,
            display: "flex",
            flexDirection: "column",
            gap: sp.xs,
          }}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: sp.xs, color: c.neg, fontSize: sz.xs, lineHeight: 1.4 }}>
            <span style={{ flexShrink: 0 }}>⚠</span>
            <span>
              {selectedMissing.length} selected KPI(s) have no counter data in the CSV — their results will be empty.
            </span>
          </div>
          <button
            onClick={excludeMissing}
            style={{
              alignSelf: "flex-start",
              fontSize: sz.xs,
              fontWeight: 600,
              color: "white",
              background: c.neg,
              border: "none",
              borderRadius: r.sm,
              padding: "3px 8px",
              cursor: "pointer",
            }}
          >
            Exclude {selectedMissing.length} KPI(s) from aggregation
          </button>
        </div>
      )}

      <div style={{ maxHeight: "180px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "2px" }}>
        {formulas.map((kpi) => {
          const miss = missingMap[kpi.kpi_id];
          const isSel = selected.includes(kpi.kpi_id);
          const flagged = !!miss?.length;
          // Which decile P10/P90 lands on for THIS KPI — see `tailOf`.
          const tail = percentileTail(rollup, kpi);
          return (
            <label
              key={kpi.kpi_id}
              style={{
                display: "flex",
                alignItems: "center",
                gap: sp.sm,
                cursor: "pointer",
                padding: `5px ${sp.xs}`,
                borderRadius: r.sm,
                background: flagged && isSel ? c.negBg : isSel ? c.accentLt : "transparent",
              }}
            >
              <input
                type="checkbox"
                checked={isSel}
                onChange={() => toggle(kpi.kpi_id)}
                style={{ accentColor: flagged ? c.neg : c.accent, width: 12, height: 12, flexShrink: 0 }}
              />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: sz.sm, color: c.text, fontWeight: 500, lineHeight: 1.2, display: "flex", alignItems: "center", gap: "4px" }}>
                  {flagged && (
                    <span
                      title={`Counters not found in the CSV:\n• ${miss!.join("\n• ")}`}
                      style={{ color: c.neg, flexShrink: 0 }}
                    >
                      ⚠
                    </span>
                  )}
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{kpi.display_name}</span>
                </div>
                {flagged ? (
                  <div style={{ fontSize: sz.xs, color: c.neg, fontFamily: f.mono, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {miss!.length} missing counter(s): {miss!.join(", ")}
                  </div>
                ) : (
                  <div style={{ fontSize: sz.xs, color: c.textMuted, fontFamily: f.mono }}>{kpi.unit || "—"}</div>
                )}
              </div>
              {/* Roll-up per KPI. Only meaningful when a distribution is active:
                  under "Weighted" every KPI is weighted anyway, so a chip on each
                  row would be four dozen controls that all say the same thing. */}
              {rollup !== "weighted" && (
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onWeightedChange(kpi.kpi_id, !kpi.weighted);
                  }}
                  title={
                    kpi.weighted
                      ? "Pinned to the weighted cluster total (volume KPI) — click to use the distribution instead"
                      : `Cluster value = ${ROLLUP_LABEL[rollup]} across cells${
                          tail
                            ? ` — the ${tail} decile for this KPI (${
                                kpi.direction === "UP" ? "higher" : "lower"
                              } is better)`
                            : rollup === "p10" || rollup === "p90"
                              ? " — no direction is defined for auto-generated KPIs, so which tail is the bad one is unknown"
                              : ""
                        } — click to pin it to the weighted total`
                  }
                  style={{
                    flexShrink: 0,
                    fontFamily: f.mono,
                    fontSize: sz.xs,
                    color: kpi.weighted ? c.text : c.accent,
                    background: kpi.weighted ? c.surface2 : c.accentLt,
                    border: `1px solid ${kpi.weighted ? c.border : c.accent}`,
                    borderRadius: r.sm,
                    padding: "1px 5px",
                    cursor: "pointer",
                  }}
                >
                  {kpi.weighted ? (
                    "Σ"
                  ) : (
                    <>
                      {ROLLUP_LABEL[rollup]}
                      {/* Muted so the percentile stays the dominant token and the
                          reading rides along, rather than competing with it. */}
                      {tail && <span style={{ opacity: 0.7 }}>{` · ${tail}`}</span>}
                    </>
                  )}
                </button>
              )}
              {kpi.auto && (
                <select
                  value={kpi.agg ?? "AVG"}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    e.stopPropagation();
                    onAggChange(kpi.kpi_id, e.target.value as AggOp);
                  }}
                  title="Aggregation operator (re-Calculate to apply)"
                  style={{
                    flexShrink: 0,
                    fontFamily: f.mono,
                    fontSize: sz.xs,
                    color: c.text,
                    background: c.surface2,
                    border: `1px solid ${c.border}`,
                    borderRadius: r.sm,
                    padding: "2px 4px",
                    cursor: "pointer",
                  }}
                >
                  {AGG_OPS.map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
              )}
              {flagged && isSel && (
                <button
                  onClick={(e) => {
                    e.preventDefault();
                    toggle(kpi.kpi_id);
                  }}
                  title="Exclude this KPI from aggregation"
                  style={{
                    flexShrink: 0,
                    fontSize: sz.xs,
                    color: c.neg,
                    background: "none",
                    border: `1px solid ${c.negBdr}`,
                    borderRadius: r.sm,
                    padding: "1px 6px",
                    cursor: "pointer",
                  }}
                >
                  exclude
                </button>
              )}
            </label>
          );
        })}
      </div>
    </div>
  );
}

/* ── Sidebar ─────────────────────────────────────────────── */
export function Sidebar() {
  const s = useAppStore();
  const [openSections, setOpenSections] = useState({ files: true, granularity: true, ranges: true, scope: true, kpis: true });
  const toggleSection = (key: keyof typeof openSections) =>
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));

  // Drag-to-resize width (session-local). The sidebar sits at the viewport's
  // left edge, so the pointer's clientX is the width. Wider helps long KPI names.
  const SIDEBAR_MIN = 240;
  const SIDEBAR_MAX = 600;
  const [width, setWidth] = useState(288);
  const [dragging, setDragging] = useState(false);
  const startResize = (e: ReactPointerEvent) => {
    e.preventDefault();
    setDragging(true);
    const onMove = (ev: PointerEvent) =>
      setWidth(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, ev.clientX)));
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // Cell-scope cluster filter (session-local): narrows the Cells picker to the
  // cells belonging to the chosen clusters. Empty selection = every cluster.
  const [cellClusterFilter, setCellClusterFilter] = useState<string[]>([]);
  const cellOptions = useMemo(() => {
    if (!cellClusterFilter.length) return s.availCells;
    const want = new Set(cellClusterFilter);
    return s.availCells.filter((cell) => (s.cellClusterIndex[cell] ?? []).some((cl) => want.has(cl)));
  }, [cellClusterFilter, s.availCells, s.cellClusterIndex]);

  const filesLoaded =
    (s.files.cell?.length ?? 0) +
    (s.files.enodeb?.length ?? 0) +
    (s.files.cellList ? 1 : 0) +
    (s.files.formula ? 1 : 0);
  const hasOverlap = !!s.beforeRange.end && !!s.afterRange.start && s.beforeRange.end >= s.afterRange.start;
  const autoRange = s.rangeMode === "auto";
  // A long offset on a short dataset derives a Before window with no rows in it.
  // Say so rather than silently returning an empty comparison.
  const beforeStartTs = dtLocalToTs(s.beforeRange.start);
  const beforeOutsideData =
    autoRange && s.dataMinTs != null && beforeStartTs != null && beforeStartTs < s.dataMinTs;

  // Two-phase button: Generate (parse) until data is in the worker, then
  // Calculate (aggregate) which can be re-run without re-parsing. In-progress
  // states render a disabled spinner label.
  const isParsing = s.appState === "parsing";
  const isCalculating = s.appState === "calculating";
  const inCalcMode = s.parsed && (s.appState === "ready" || s.appState === "results");

  const canParse = s.cellFiles.length > 0 || s.enodebFiles.length > 0;
  const canCalculate =
    s.parsed &&
    s.selKPIs.length > 0 &&
    !!s.beforeRange.start &&
    !!s.beforeRange.end &&
    !!s.afterRange.start &&
    !!s.afterRange.end &&
    !hasOverlap;

  let btnLabel: string;
  let btnAction: () => void;
  let btnDisabled: boolean;
  if (isParsing) {
    btnLabel = "Parsing…";
    btnAction = () => {};
    btnDisabled = true;
  } else if (isCalculating) {
    btnLabel = "Computing…";
    btnAction = () => {};
    btnDisabled = true;
  } else if (inCalcMode) {
    btnLabel = "↻ Calculate";
    btnAction = () => void s.calculate();
    btnDisabled = !canCalculate;
  } else {
    btnLabel = "⟶ Generate";
    btnAction = () => void s.parseFiles();
    btnDisabled = !canParse;
  }
  const btnActive = !btnDisabled;

  const divider = <div style={{ height: "1px", background: c.border }} />;
  const collapsed = s.sidebarCollapsed;

  return (
    <div
      style={{
        width: collapsed ? "0" : `${width}px`,
        minWidth: collapsed ? "0" : `${width}px`,
        height: "100vh",
        overflow: "hidden",
        background: c.sidebar,
        borderRight: `1px solid ${c.border}`,
        display: "flex",
        flexDirection: "column",
        transition: dragging ? "none" : "width 0.22s ease, min-width 0.22s ease",
        position: "relative",
        flexShrink: 0,
      }}
    >
      {/* Drag handle — resize the sidebar to read long KPI names. */}
      {!collapsed && (
        <div
          onPointerDown={startResize}
          title="Drag to resize sidebar"
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            width: "6px",
            height: "100%",
            cursor: "col-resize",
            zIndex: 20,
            background: dragging ? c.accent : "transparent",
          }}
        />
      )}
      {/* Brand */}
      <div
        style={{
          padding: `14px ${sp.lg}`,
          borderBottom: `1px solid ${c.border}`,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexShrink: 0,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: sp.sm }}>
          <div
            style={{
              width: "28px",
              height: "28px",
              background: c.accent,
              borderRadius: r.md,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <span style={{ color: "white", fontSize: "13px", fontWeight: 700, fontFamily: f.mono }}>K</span>
          </div>
          <div>
            <div style={{ fontSize: sz.sm, fontWeight: 600, color: c.text, lineHeight: 1.2, whiteSpace: "nowrap" }}>
              KPI Monitor
            </div>
            <div style={{ fontSize: sz.xs, color: c.textMuted, lineHeight: 1.2, whiteSpace: "nowrap" }}>
              Hourly Analysis
            </div>
          </div>
        </div>
        <button
          onClick={() => s.setSidebar(true)}
          title="Collapse sidebar"
          style={{
            background: "none",
            border: "none",
            cursor: "pointer",
            color: c.textMuted,
            fontSize: "16px",
            padding: "4px",
            borderRadius: r.sm,
            flexShrink: 0,
          }}
        >
          ‹
        </button>
      </div>

      {/* Scrollable content */}
      <div style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
        {divider}
        <SectionHead title="Data Files" open={openSections.files} onToggle={() => toggleSection("files")} count={filesLoaded} />
        {openSections.files && (
          <div style={{ padding: `0 ${sp.lg}`, display: "flex", flexDirection: "column", gap: sp.sm, paddingBottom: sp.md }}>
            <MultiFileZone
              label="Cell KPI CSV"
              files={s.files.cell}
              onAdd={async () => {
                for (const fp of await pickCsvPaths("counter")) s.addCounterFilePath("cell", baseName(fp), fp);
              }}
              onRemove={(i) => s.removeCounterFile("cell", i)}
            />
            <MultiFileZone
              label="eNodeB KPI CSV"
              files={s.files.enodeb}
              onAdd={async () => {
                for (const fp of await pickCsvPaths("counter")) s.addCounterFilePath("enodeb", baseName(fp), fp);
              }}
              onRemove={(i) => s.removeCounterFile("enodeb", i)}
            />
            <FileZone
              label="Cell List CSV (optional)"
              fileInfo={s.files.cellList}
              onPick={async () => {
                const [fp] = await pickCsvPaths("cellList");
                if (fp) await s.loadConfigFile("cellList", baseName(fp), fp);
              }}
              onRemove={() => s.removeConfigFile("cellList")}
            />
            <FileZone
              label="Formula KPI CSV (optional)"
              fileInfo={s.files.formula}
              onPick={async () => {
                const [fp] = await pickCsvPaths("formula");
                if (fp) await s.loadConfigFile("formula", baseName(fp), fp);
              }}
              onRemove={() => s.removeConfigFile("formula")}
            />

            {/* Optional-file behaviour hint */}
            <div style={{ fontSize: sz.xs, color: c.textMuted, lineHeight: 1.45, padding: `0 ${sp.xs}` }}>
              No Cell List → all cells form one <b>All Cells</b> cluster. No Formula → each counter
              becomes an <b>AVG</b> KPI.
            </div>

            {filesLoaded > 0 && (
              <button
                onClick={() => s.resetInputs()}
                title="Clear all file inputs and results"
                style={{
                  marginTop: sp.xs,
                  padding: `6px ${sp.md}`,
                  background: "none",
                  border: `1px solid ${c.border}`,
                  borderRadius: r.md,
                  color: c.textSub,
                  fontFamily: f.sans,
                  fontSize: sz.xs,
                  fontWeight: 500,
                  cursor: "pointer",
                }}
              >
                ↺ Reset files
              </button>
            )}
          </div>
        )}

        {divider}
        <SectionHead title="Granularity" open={openSections.granularity} onToggle={() => toggleSection("granularity")} />
        {openSections.granularity && (
          <GranularityPanel
            granularity={s.granularity}
            dailyMode={s.dailyMode}
            busyHourKpiId={s.busyHourKpiId}
            formulas={s.formulas}
            onGranularity={s.setGranularity}
            onDailyMode={s.setDailyMode}
            onBusyHourKpi={s.setBusyHourKpi}
          />
        )}

        {divider}
        <SectionHead title="Time Ranges" open={openSections.ranges} onToggle={() => toggleSection("ranges")} />
        {openSections.ranges && (
          <>
            <RangeModePanel
              mode={s.rangeMode}
              offsetDays={s.autoOffsetDays}
              onMode={s.setRangeMode}
              onOffsetDays={s.setAutoOffsetDays}
            />
            <DateHourRange
              label="Before"
              color={c.chartA}
              start={s.beforeRange.start}
              end={s.beforeRange.end}
              maxEnd={s.afterRange.start || undefined}
              onStartChange={(v) => s.setBeforeRange("start", v)}
              onEndChange={(v) => s.setBeforeRange("end", v)}
              daily={s.granularity === "daily"}
              disabled={autoRange}
              badge={autoRange ? `auto −${s.autoOffsetDays}d` : undefined}
            />
            {beforeOutsideData && (
              <div
                style={{
                  margin: `0 ${sp.lg}`,
                  marginBottom: sp.sm,
                  padding: `${sp.xs} ${sp.sm}`,
                  background: c.negBg,
                  border: `1px solid ${c.negBdr}`,
                  borderRadius: r.md,
                  color: c.neg,
                  fontSize: sz.xs,
                  display: "flex",
                  alignItems: "center",
                  gap: sp.xs,
                }}
              >
                <span>⚠</span>
                <span>Derived Before starts before the parsed data — shorten the offset or switch to Manual</span>
              </div>
            )}
            {hasOverlap && (
              <div
                style={{
                  margin: `0 ${sp.lg}`,
                  marginBottom: sp.sm,
                  padding: `${sp.xs} ${sp.sm}`,
                  background: c.negBg,
                  border: `1px solid ${c.negBdr}`,
                  borderRadius: r.md,
                  color: c.neg,
                  fontSize: sz.xs,
                  display: "flex",
                  alignItems: "center",
                  gap: sp.xs,
                }}
              >
                <span>⚠</span>
                <span>Before end overlaps After start — fix ranges</span>
              </div>
            )}
            <DateHourRange
              label="After"
              color={c.chartB}
              start={s.afterRange.start}
              end={s.afterRange.end}
              onStartChange={(v) => s.setAfterRange("start", v)}
              onEndChange={(v) => s.setAfterRange("end", v)}
              daily={s.granularity === "daily"}
            />
          </>
        )}

        {divider}
        <SectionHead title="Scope" open={openSections.scope} onToggle={() => toggleSection("scope")} />
        {openSections.scope && (
          <div style={{ padding: `0 ${sp.lg} ${sp.md}` }}>
            <div style={{ display: "flex", gap: "4px", marginBottom: sp.md }}>
              {(["all", "cluster", "enodeb", "cell"] as ScopeFilter[]).map((v) => (
                <ScopeRadio key={v} value={v} current={s.scopeFilter} onChange={s.setScopeFilter} />
              ))}
            </div>
            {s.scopeFilter === "cluster" && (
              <>
                <ClusterRollupPanel value={s.clusterRollup} onChange={s.setClusterRollup} />
                <MultiSelect label="Clusters" options={s.availClusters} selected={s.selClusters} onChange={s.setSelClusters} counts={s.clusterCellCounts} emptyMsg="Generate or upload data first" />
              </>
            )}
            {s.scopeFilter === "enodeb" && (
              <MultiSelect label="eNodeB" options={s.availENBs} selected={s.selENBs} onChange={s.setSelENBs} emptyMsg="Generate or upload data first" />
            )}
            {s.scopeFilter === "cell" && (
              <>
                {s.availClusters.length > 1 && (
                  <MultiSelect
                    label="Filter by Cluster"
                    options={s.availClusters}
                    selected={cellClusterFilter}
                    onChange={setCellClusterFilter}
                    counts={s.clusterCellCounts}
                  />
                )}
                <MultiSelect label="Cells" options={cellOptions} selected={s.selCells} onChange={s.setSelCells} emptyMsg="Generate or upload data first" />
              </>
            )}
          </div>
        )}

        {divider}
        <SectionHead title="KPIs" open={openSections.kpis} onToggle={() => toggleSection("kpis")} count={s.selKPIs.length} />
        {openSections.kpis && (
          <KPIPanel
            formulas={s.formulas}
            selected={s.selKPIs}
            onChange={s.setSelKPIs}
            onAggChange={s.setKpiAgg}
            onWeightedChange={s.setKpiWeighted}
            rollup={s.scopeFilter === "cluster" ? s.clusterRollup : "weighted"}
            counterColumns={s.counterColumns}
            parsed={s.parsed}
          />
        )}
      </div>

      {/* Generate / Calculate */}
      <div style={{ padding: sp.lg, borderTop: `1px solid ${c.border}`, flexShrink: 0 }}>
        <button
          onClick={btnAction}
          disabled={btnDisabled}
          style={{
            width: "100%",
            padding: `10px ${sp.lg}`,
            background: btnActive ? c.accent : c.border2,
            color: btnActive ? "white" : c.textMuted,
            border: "none",
            borderRadius: r.lg,
            fontFamily: f.sans,
            fontSize: sz.md,
            fontWeight: 600,
            cursor: btnActive ? "pointer" : "not-allowed",
            transition: "all 0.15s",
            letterSpacing: "0.01em",
          }}
        >
          {btnLabel}
        </button>
        {inCalcMode && (
          <div style={{ marginTop: sp.sm, fontSize: sz.xs, color: c.textMuted, textAlign: "center", lineHeight: 1.4 }}>
            Data loaded — adjust ranges &amp; KPIs, then Calculate.
          </div>
        )}
        <div style={{ marginTop: sp.md, fontSize: sz.xs, color: c.textMuted, textAlign: "center", lineHeight: 1.5 }}>
          Need help?{" "}
          <a
            href="mailto:adhy.permana05@gmail.com?subject=KPI%20Monitor%20Support"
            style={{ color: c.accent, textDecoration: "none", fontWeight: 500 }}
          >
            adhy.permana05@gmail.com
          </a>
        </div>
      </div>
    </div>
  );
}
