# cr-monitoring-desktop

KPI Monitoring desktop app — **Electron + DuckDB** port of `cr-monitoring-web`.
The browser version's AlaSQL + Papa Parse Web-Worker pipeline is replaced by a
**DuckDB** engine running in the Electron main process, reached over IPC. The
React/Zustand/Recharts UI is reused almost verbatim; only the Sidebar (native
file dialogs) and the store (worker → IPC) changed.

> **This README is the high-level technical spec.** For the exhaustive
> per-feature design (schema, handlers, formulas, edge cases), see **`CLAUDE.md`**
> — each feature has a numbered section (referenced below as §N). For end-user
> guides see `QUICK-START.md` / `PANDUAN-PENGGUNAAN.md`; to install on another PC
> see `SETUP.md`.

**Version:** 1.18.0

## Architecture

```
Renderer (React)                 Main process (Node)
─────────────────                ───────────────────
Sidebar  ──openFileDialog──▶     dialog.showOpen/showSave
store    ──ipc.parse────────▶    duckdb-handler: read_csv_auto → parse Cell
         ◀─progress/result──     compound string (4G/5G/2G, §25) → enrich
                                 (Cell List join, exact-match cluster §21) →
                                 inherit eNodeB counters → bulk-insert DuckDB
store    ──ipc.query────────▶    batched k0..kn aggregation SQL (Before/After);
         ◀─progress/perf────     optional daily / busy-hour roll-up (§28);
                                 optional cluster distribution roll-up (§41)
KPIChart ──ipc.chartTimeline─▶   per-hour or per-day aggregate line
KPIChart ──ipc.chartDayCompare▶  hour-of-day profile, one line per day (§20)
KPIChart ──ipc.chartEntityTrend▶ one line per cell/eNodeB/cluster (§44)
Header   ──ipc.exportRaw─────▶   stream enriched rows → CSV on disk (§27),
                                 per entity or rolled up per cluster (§43)
```

- `electron/main.ts` — window + IPC: `app:getVersion`, `openFileDialog`,
  `openSaveDialog`, `readTextFile`, `writeTempFile`, `writeTextFile`.
- `electron/preload.ts` — `contextBridge` exposing `window.electronAPI`.
- `electron/duckdb-handler.ts` — the engine (replaces `dataWorker.ts`): parse,
  query, chartOverlay, chartTimeline, chartDayCompare, chartEntityTrend,
  exportRaw, `autoQuoteFormula`, busy-hour resolution, cluster roll-up,
  progress + PERF timing.
- `electron/security.ts` — every main-process sanitisation primitive in one pure,
  Electron-free module so it can be unit-tested without a runtime (§34):
  `quoteIdent`, `sqlStr`, `autoQuoteFormula`, `isSafeQuotedFormula`/`ALLOWED_FUNCS`,
  `safeWin`/`safeScope`/`safeRollup`/`safeAgg`/`safeExportLevel`, `csvEsc`, `safeCsvName`.
- `electron/pathGuard.ts` — only paths the user picked in a native dialog may be
  read or written (§31).
- `src/ipc/ipcClient.ts` — promise wrapper mirroring the old `workerClient`.
- Counter CSVs are passed **by path** (never as buffers) and read by DuckDB.

### IPC channels

| Channel | Purpose |
|---------|---------|
| `app:getVersion` | App version from `package.json` (shown in the UI; no hardcode) |
| `kpi:openFileDialog` / `kpi:openSaveDialog` | Native open / save-as dialogs |
| `kpi:readTextFile` / `kpi:writeTempFile` / `kpi:writeTextFile` | Config read, demo temp file, chart-CSV write |
| `kpi:parse` | Read + enrich CSVs → in-memory DuckDB tables (incremental per-file cache, §24) |
| `kpi:query` | Before/After aggregation (+ optional daily / busy-hour, §28) |
| `kpi:chartTimeline` | Aggregate line: per-hour, or 1 point/day when daily (§28) |
| `kpi:chartDayCompare` | Hour-of-day comparison, one line per selected day (§20) |
| `kpi:chartEntityTrend` | One line per object — cells under the selected eNodeBs, selected cells, or clusters; capped at 20 series in SQL (§44) |
| `kpi:chartOverlay` | Re-aggregate Before/After summary per cluster (StatPill; window aggregate, not a flat mean — §39) |
| `kpi:exportRaw` | Stream enriched hourly rows + cluster + KPI + counters → CSV; per entity or rolled up per cluster (§27, §43) |
| `kpi:parseProgress` / `kpi:queryProgress` / `kpi:exportProgress` / `kpi:perfTiming` | Progress + timing events |

## Features

- **Two-phase flow** — **Generate** (parse + enrich) → **Calculate** (aggregate
  Before vs After). Calculate is re-runnable without re-parsing.
- **KPI formulas** — upload a Formula CSV, or run **raw-only / auto-KPI mode**
  (Formula optional): one KPI per counter column with a per-KPI `AVG/SUM/MAX/MIN`
  operator (§26).
- **Scope** — All / Cluster / eNodeB / Cell, with multi-select. The **Clusters**
  list shows a **unique-cell count badge** per cluster; scope `cell` gets a
  **Filter by Cluster** picker so a cluster's cells can be selected in two clicks
  (§30).
- **Cluster value** — a cluster row is either the **weighted** total
  (`SUM(a)/SUM(b)` over every cell-hour, the default) or the **median / P10 / P90
  across cells**, computed per cell first. Volume KPIs stay weighted, guessed by
  name and overridable per KPI (`Σ` chip); the table shows the population size
  `n`. Cluster scope only (§41).
- **Time ranges** — **Manual**, or **Auto** where Before is After shifted back N
  **calendar** days (default 7, DST-safe). Date + 24-hour `select`, since the
  engine is hour-granular anyway (§38).
- **Granularity** — **Hourly** (default) or **Daily**; daily has **Normal**
  (whole-day) or **Busy Hour** (each day's network peak hour of a reference KPI,
  global MAX) sub-modes (§28).
- **Charts** — three modes: **Timeline** (one aggregate line, Before/After-tinted;
  daily ⇒ 1 point/day), **Day Compare** (hour-of-day profile per day, §20), and
  **Per Object** (one line per cell/eNodeB/cluster, capped at 20 series in SQL,
  §44). Timeline panels additionally pick a mark — **Line / Bar / Area** (§35) —
  and can plot a **second KPI on a right-hand axis** (§36). Multi-panel, resizable
  cards, 1/2-column layout, auto-fit/0-based Y-axis (§19, §22).
- **Views** — `Table · Chart · Trend · Split`. **Trend** is the same chart surface
  with the Before/After bands, period colouring and summary pills removed, for
  charts read as a plain time series (§42).
- **Cluster membership** — exact match on `eNodeB ID + Local Cell ID`; cells not
  in the Cell List fall into an **"outside cluster"** bucket (§21). Cell List
  cluster columns are **positional** — `Cluster_3` in, `Cluster_3` out (§37).
- **Multi-RAT** — Cell KPI CSVs auto-detect 4G (`Cell`), 5G (`NRDUCELL`), 2G
  (`GCELL`) per file (§25).
- **KPI coverage** — pre-Calculate warning for KPIs whose counters are absent
  from the CSV (§18); formula format is validated before `kpi:parse` runs.
- **Export Raw Data** — enriched hourly rows (+ cluster, KPI and counter columns)
  streamed to CSV from the main process, **per entity** or **rolled up per
  cluster** with counters aggregated by the operator chosen in the KPI panel,
  optionally limited to the cells of **selected clusters** (§27, §43, §45).

## Prerequisites

`duckdb` is a **native addon**. It must be compiled for Electron's ABI (currently
**Electron 43**, Node ABI 148), which requires a C++ toolchain. Bumping Electron
means re-running `npm run rebuild` — the app will not start otherwise.

- **Windows:** Visual Studio Build Tools with the *Desktop development with C++*
  workload (MSVC + Windows SDK), plus Python 3.
- **macOS:** Xcode Command Line Tools. **Linux:** build-essential + python3.

> **Visual Studio 2026 (MSVC v18):** the default build needs `node-gyp ^12` and
> `@electron/rebuild ^4`, plus two patches in `patches/duckdb+1.4.4.patch`
> (auto-applied by `patch-package` on `npm install`): an `fmt/format.h` guard, and
> `/std:c++17` in duckdb's `binding.gyp` — Electron 43's headers ask for C++20,
> under which the bundled ICU 66 stops compiling. See **CLAUDE.md §5 / §33.1**.

## Setup

```bash
npm install       # runs patch-package (applies the duckdb fmt patch; no compile)
npm run rebuild   # electron-rebuild -f -w duckdb  (compiles duckdb for Electron)
```

> `npm run rebuild` is required after every `npm install` (or when the Electron
> version changes). It is intentionally **not** a `postinstall` hook so that
> `npm install` still succeeds on machines without the C++ toolchain — but the
> app will not launch until the rebuild completes successfully.

## Run / Build

```bash
npm run dev              # Vite dev server + Electron window (hot reload)
npm run build:win        # vite build + electron-builder (NSIS installer in release/)
npm test                 # Vitest unit tests (111) — no DuckDB needed, runs in CI
npm run test:integration # *.itest.ts against the REAL DuckDB engine (42)
npm run checksums        # release/SHA256SUMS.txt for an unsigned installer
```

`npm run build:win` needs `public/icon.ico` (and `icon.icns`/`icon.png` for
mac/linux targets) referenced by `electron-builder.yml`.

> The integration suite is deliberately **outside** `npm test` and CI: it needs a
> compiled duckdb binding, and that compile costs ~9 GB of RAM at the LTCG link
> step (§33.1). That is exactly why the security boundary lives in the pure
> `electron/security.ts` — CI can verify it on every PR without DuckDB (§34).
>
> Signing: set `CSC_LINK` / `CSC_KEY_PASSWORD` before `build:win`. Without them
> the installer builds **unsigned** — publish the checksum out-of-band instead
> (`SECURITY.md`).

## Notes / differences from the web version

- **In-memory DuckDB** (`:memory:`) — counter data is never persisted to disk.
  Nothing else is persisted either: Cell List and Formula KPI are re-read from
  their CSVs each session. (Earlier docs claimed a localforage/IndexedDB cache;
  that was never actually wired up, and the dependency was removed in v1.10.0.)
- **`autoQuoteFormula`** converts AlaSQL `[col]` → DuckDB `"col"` and quotes every
  recognised counter column (exact case + special chars survive).
- The pure-JS fast-path aggregation engine (`formulaCompiler.ts`) is dropped —
  DuckDB executes the SQL natively.
- **Incremental parse** — unchanged counter files are reused from a per-file
  cache (keyed by path + mtime + size, gated by the Cell List signature, §24).
  Large files are excluded from that cache on purpose so the JS heap is not held
  hostage (§32).
- **Streaming parse** — the CSV is never materialised as a JS array: it is
  imported into a DuckDB table, enriched **per chunk**, staged via temp-CSV, and
  deduped/merged/inherited in **SQL**. Peak JS heap stayed under 600 MB on a
  300k × 60-counter file that used to OOM (§32).
- **Dialog directories** are the one thing persisted across sessions — the last
  folder per file role, in `userData`. Path strings only; resolved in the main
  process from paths the user already picked, never supplied by the renderer (§40).
- **UI defaults to dark**; the Light toggle is in the header.
