import { useMemo, useState } from "react";
import { T } from "@/design/tokens";

const { c, f, sz, sp, r } = T;

/**
 * Searchable checklist with All/None and an optional count badge per option.
 * Shared by the sidebar's Scope pickers and the Export Raw cluster filter (§45).
 */
export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyMsg,
  counts,
  padded = true,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (v: string[]) => void;
  emptyMsg?: string;
  /** Optional per-option count badge (e.g. unique cells per cluster). */
  counts?: Record<string, number>;
  /** Sidebar gutter around the block; off where the host already pads (a modal section). */
  padded?: boolean;
}) {
  const pad = padded ? `0 ${sp.lg} ${sp.md}` : "0";
  // Search filter — keeps long eNodeB / Cell lists usable without scrolling.
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter((o) => o.toLowerCase().includes(needle)) : options;
  }, [query, options]);

  if (options.length === 0) {
    return (
      <div style={{ padding: pad }}>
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
    <div style={{ padding: pad }}>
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
