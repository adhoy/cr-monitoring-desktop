import { T } from "@/design/tokens";
import { useAppStore } from "@/store/useAppStore";

const { c, f, sz, sp, r } = T;

export function ClusterFilterBar() {
  const { availClusters, activeCluster, setActiveCluster } = useAppStore();

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: sp.sm,
        padding: `6px ${sp.xl}`,
        borderBottom: `1px solid ${c.border}`,
        background: c.surface,
        flexShrink: 0,
      }}
    >
      <span
        style={{
          fontSize: sz.xs,
          color: c.textMuted,
          fontWeight: 600,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          flexShrink: 0,
        }}
      >
        Cluster
      </span>
      <div style={{ display: "flex", gap: sp.xs, flexWrap: "nowrap", overflowX: "auto" }}>
        {["all", ...availClusters].map((cl) => {
          const on = activeCluster === cl;
          return (
            <button
              key={cl}
              onClick={() => setActiveCluster(cl)}
              style={{
                padding: "3px 12px",
                borderRadius: r.full,
                flexShrink: 0,
                background: on ? c.accent : c.surface2,
                color: on ? "white" : c.textSub,
                border: `1px solid ${on ? c.accent : c.border}`,
                fontSize: sz.xs,
                fontFamily: f.sans,
                fontWeight: on ? 600 : 400,
                cursor: "pointer",
                transition: "all 0.12s",
                whiteSpace: "nowrap",
              }}
            >
              {cl === "all" ? "All Clusters" : cl}
            </button>
          );
        })}
      </div>
    </div>
  );
}
