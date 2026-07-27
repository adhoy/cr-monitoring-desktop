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

**Version:** 1.7.1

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
         ◀─progress/perf────     optional daily / busy-hour roll-up (§28)
KPIChart ──ipc.chartTimeline─▶   per-hour or per-day aggregate line
KPIChart ──ipc.chartDayCompare▶  hour-of-day profile, one line per day (§20)
Header   ──ipc.exportRaw─────▶   stream enriched rows → CSV on disk (§27)
```

- `electron/main.ts` — window + IPC: `app:getVersion`, `openFileDialog`,
  `openSaveDialog`, `readTextFile`, `writeTempFile`, `writeTextFile`.
- `electron/preload.ts` — `contextBridge` exposing `window.electronAPI`.
- `electron/duckdb-handler.ts` — the engine (replaces `dataWorker.ts`): parse,
  query, chartOverlay, chartTimeline, chartDayCompare, exportRaw,
  `autoQuoteFormula`, busy-hour resolution, progress + PERF timing.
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
| `kpi:chartOverlay` | Re-aggregate Before/After summary per cluster (StatPill) |
| `kpi:exportRaw` | Stream enriched hourly rows + cluster + counters → CSV (§27) |
| `kpi:parseProgress` / `kpi:queryProgress` / `kpi:exportProgress` / `kpi:perfTiming` | Progress + timing events |

## Features

- **Two-phase flow** — **Generate** (parse + enrich) → **Calculate** (aggregate
  Before vs After). Calculate is re-runnable without re-parsing.
- **KPI formulas** — upload a Formula CSV, or run **raw-only / auto-KPI mode**
  (Formula optional): one KPI per counter column with a per-KPI `AVG/SUM/MAX/MIN`
  operator (§26).
- **Scope** — All / Cluster / eNodeB / Cell, with multi-select. The **Clusters**
  list shows a **unique-cell count badge** per cluster.
- **Granularity** — **Hourly** (default) or **Daily**; daily has **Normal**
  (whole-day) or **Busy Hour** (each day's network peak hour of a reference KPI,
  global MAX) sub-modes (§28).
- **Charts** — **Timeline** (aggregate line, Before/After-tinted; daily ⇒ 1
  point/day) and **Day Compare** (hour-of-day profile per day, §20). Multi-panel,
  resizable cards, 1/2-column layout, auto-fit/0-based Y-axis (§19, §22).
- **Cluster membership** — exact match on `eNodeB ID + Local Cell ID`; cells not
  in the Cell List fall into an **"outside cluster"** bucket (§21).
- **Multi-RAT** — Cell KPI CSVs auto-detect 4G (`Cell`), 5G (`NRDUCELL`), 2G
  (`GCELL`) per file (§25).
- **KPI coverage** — pre-Calculate warning for KPIs whose counters are absent
  from the CSV (§18).
- **Export Raw Data** — enriched hourly rows (+ all cluster/counter columns)
  streamed to CSV from the main process (§27).

## Prerequisites

`duckdb` is a **native addon**. It must be compiled for Electron's ABI (Electron
31 = Node 20 ABI), which requires a C++ toolchain:

- **Windows:** Visual Studio Build Tools with the *Desktop development with C++*
  workload (MSVC + Windows SDK), plus Python 3.
- **macOS:** Xcode Command Line Tools. **Linux:** build-essential + python3.

> **Visual Studio 2026 (MSVC v18):** the default build needs `node-gyp ^12`,
> `@electron/rebuild ^4`, and an `fmt/format.h` patch (auto-applied via
> `patch-package` on `npm install`). See **CLAUDE.md §5** for the full toolchain
> notes.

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
npm run dev        # Vite dev server + Electron window (hot reload)
npm run build:win  # vite build + electron-builder (NSIS installer in release/)
npm test           # Vitest unit tests
```

`npm run build:win` needs `public/icon.ico` (and `icon.icns`/`icon.png` for
mac/linux targets) referenced by `electron-builder.yml`.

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
