# PRD — KPI Monitoring Desktop (Electron + DuckDB)
**Version**: 1.12.0
**Last Updated**: 2026-08-04
**Parent Project**: `cr-monitoring-web` (browser version)

---

## 1. Overview

Versi desktop dari **KPI Monitoring Hourly** — alat komparasi KPI jaringan LTE/eNodeB yang
semula berjalan sepenuhnya di browser (`cr-monitoring-web`). Versi ini memindahkan engine
pemrosesan data dari **AlaSQL + Web Worker** ke **DuckDB berjalan di Electron main process**,
yang menghasilkan agregasi hingga 100× lebih cepat berkat eksekusi kolumnar vektorisasi DuckDB.

UI React/Zustand/Recharts diport hampir verbatim; perubahan hanya pada lapisan komunikasi
(IPC menggantikan Web Worker) dan file picker (Electron native dialog).

---

## 2. Perbedaan Utama dari Versi Web

| Aspek | Versi Web (`cr-monitoring-web`) | Versi Desktop (project ini) |
|-------|--------------------------------|------------------------------|
| Engine SQL | AlaSQL (interpreted JS) | **DuckDB** (vectorized, columnar) |
| Parsing CSV | Papa Parse (streaming, browser) | DuckDB `read_csv_auto()` (Node.js) |
| Thread separation | Web Worker | Electron **main process** |
| Komunikasi | `postMessage` / `WorkerClient` | Electron **IPC** / `IpcClient` |
| File pickup | `<input type="file">` (browser) | **Electron native dialog** |
| File referensi | `File` object (browser blob) | **OS path string** (disk) |
| Fast-path JS engine | `formulaCompiler.ts` | **Tidak ada** — DuckDB sudah cukup cepat |
| Formula quoting | `autoBracketFormula` `[ ]` AlaSQL | `autoQuoteFormula` `" "` DuckDB |
| Persistensi data counter | Tidak ada (in-memory) | **Tidak ada** (in-memory `:memory:`) |
| Persistensi config | `localforage` (IndexedDB) | **Tidak ada** — config CSV dibaca ulang tiap sesi (v1.10.0: `localforage` & `electron-store` ternyata tak pernah di-import, dihapus dari dependency, §33) |
| Alur Generate | Single phase | **Two-phase**: Generate → Calculate |

---

## 3. Arsitektur

```
Renderer Process (React + Vite)         Main Process (Node.js)
───────────────────────────────         ─────────────────────────────────────
Sidebar                                 electron/main.ts
  ↓ native file dialog                    └─ dialog.showOpenDialog (IPC)
  ↓ addCounterFilePath(type, name, path)  └─ kpi:readTextFile  (config CSV)
                                          └─ kpi:writeTempFile (demo CSV)
store.parseFiles()
  ↓ ipc.parse({ cellFilePaths, ... })   electron/duckdb-handler.ts
                                          └─ kpi:parse
  ↑ progress events                          ├─ read_csv_auto(path)
  ↑ ParseResult                              ├─ compound Cell string parse (Node)
                                             ├─ timestamp parse + Cell List join
appState = "ready"                           ├─ eNodeB → cell inheritance
                                             └─ bulk INSERT → DuckDB in-memory
store.calculate()
  ↓ ipc.query({ kpis, before, after })   └─ kpi:query
  ↑ progress events                          ├─ autoQuoteFormula ([ ] → " ")
  ↑ QueryResult                              ├─ batched SELECT k0, k1... GROUP BY
                                             ├─ overlay series (per-hour)
appState = "results"                         └─ PERF_TIMING event
```

### IPC Channel Map

| Channel | Direction | Handler | Keterangan |
|---------|-----------|---------|------------|
| `app:getVersion` | renderer→main | `main.ts` | `app.getVersion()` — versi dari `package.json` (ditampilkan di modal Design System, no hardcode) |
| `kpi:openFileDialog` | renderer→main | `main.ts` | Electron `dialog.showOpenDialog`; payload = **`kind`** (`counter`/`cellList`/`formula`), opsi dialog ditentukan main (§33) |
| `kpi:openSaveDialog` | renderer→main | `main.ts` | Electron `dialog.showSaveDialog`; payload = **`kind`** (`rawExport`/`chartExport`) + `suggestedName` (di-sanitize jadi basename `*.csv`) (§33) |
| `kpi:readTextFile` | renderer→main | `main.ts` | Baca teks dari path (config CSV) |
| `kpi:writeTempFile` | renderer→main | `main.ts` | Tulis string ke file temp (demo) |
| `kpi:writeTextFile` | renderer→main | `main.ts` | Tulis teks ke path pilihan user (export CSV per-chart) |
| `kpi:parse` | renderer→main | `duckdb-handler.ts` | Parse + enrich CSV → DuckDB tables |
| `kpi:query` | renderer→main | `duckdb-handler.ts` | Agregasi Before/After + overlay (+ daily/busy-hour §28) |
| `kpi:chartOverlay` | renderer→main | `duckdb-handler.ts` | Re-agregasi overlay per cluster |
| `kpi:chartTimeline` | renderer→main | `duckdb-handler.ts` | Timeline agregat (hourly / daily 1 titik per hari §28) |
| `kpi:chartDayCompare` | renderer→main | `duckdb-handler.ts` | Komparasi antar-jam: 1 garis per hari terpilih (§20) |
| `kpi:exportRaw` | renderer→main | `duckdb-handler.ts` | Stream baris enriched (per jam) + counter → CSV di disk (§27) |
| `kpi:parseProgress` | main→renderer | (event) | Progress per file (0–100) |
| `kpi:queryProgress` | main→renderer | (event) | Progress agregasi (0–100 + stage) |
| `kpi:exportProgress` | main→renderer | (event) | Progress export raw (0–100 + rowsWritten) |
| `kpi:perfTiming` | main→renderer | (event) | Breakdown waktu per step (ms) |

---

## 4. Struktur File

```
cr-monitoring-desktop/
├── electron/
│   ├── main.ts              ← Electron entry point, window, IPC registration
│   ├── preload.ts           ← contextBridge: eksposes window.electronAPI ke renderer
│   ├── security.ts          ← BARU (v1.10.1/§34): SELURUH batas sanitasi main process
│   ├── security.test.ts     ← BARU: 41 test — threat model terkodifikasi
│   ├── pathGuard.ts         ← Otorisasi path hasil dialog (§31)
│   ├── pathGuard.test.ts    ← BARU: 6 test
│   └── duckdb-handler.ts    ← ENGINE: parse + query DuckDB (pengganti dataWorker.ts)
│
├── src/
│   ├── components/          ← Diport as-is dari web (tidak ada perubahan logika)
│   │   ├── ClusterFilterBar.tsx
│   │   ├── DataTable.tsx
│   │   ├── Header.tsx       ← DIMODIFIKASI (v1.6.0): tombol "Export Raw Data" (buka RawExportPage)
│   │   ├── KPIChart.tsx     ← DIMODIFIKASI (v1.1.0): toggle dynamic Y-axis (Auto-fit/0-based)
│   │   ├── RawExportPage.tsx ← BARU (v1.2.0/§27): overlay export raw rows → CSV (native save dialog)
│   │   ├── Sidebar.tsx      ← DIMODIFIKASI: native file dialog + (v1.1.0) peringatan KPI counter hilang + (v1.6.0) dropdown operator agg per auto-KPI
│   │   └── States.tsx       ← Sama + ReadyState baru (appState="ready")
│   ├── design/
│   │   └── tokens.ts        ← As-is
│   ├── ipc/
│   │   └── ipcClient.ts     ← BARU: pengganti workerClient.ts
│   ├── store/
│   │   └── useAppStore.ts   ← DIMODIFIKASI: IPC, dua-fase Generate/Calculate
│   ├── types/
│   │   └── index.ts         ← Domain types (Worker protocol dihapus)
│   ├── utils/               ← Semua as-is kecuali csv.ts
│   │   ├── cellParser.ts
│   │   ├── configFiles.ts   ← DIMODIFIKASI (v1.6.0): autoKpiFormulas/aggSql/AGG_OPS (mode Raw-only, §26)
│   │   ├── csv.ts           ← Diport tanpa Papa Parse (config CSV parser built-in)
│   │   ├── demoData.ts
│   │   ├── format.ts
│   │   ├── kpiCoverage.ts   ← BARU (v1.1.0): deteksi counter formula KPI yang absen di CSV
│   │   ├── timeRange.ts
│   │   └── timestamp.ts
│   ├── App.tsx
│   ├── index.css
│   └── main.tsx
│
├── index.html
├── package.json
├── vite.config.ts           ← vite-plugin-electron (spawn Electron saat `npm run dev`)
├── tsconfig.json            ← Renderer (src/)
├── tsconfig.electron.json   ← Main process (electron/)
├── electron-builder.yml     ← Build config: NSIS installer Windows
└── README.md
```

**File yang TIDAK ADA di project ini (dihapus dari web):**
- `src/workers/dataWorker.ts` → digantikan `electron/duckdb-handler.ts`
- `src/workers/workerClient.ts` → digantikan `src/ipc/ipcClient.ts`
- `src/utils/formulaCompiler.ts` → tidak diperlukan (DuckDB native SQL)

---

## 5. Prerequisites & Setup

> 📄 Untuk menjalankan/instal di **PC lain**, lihat **`SETUP.md`** (panduan langkah-demi-langkah:
> skenario installer end-user vs. menjalankan dari source, prasyarat, & troubleshooting).

### Prerequisite: C++ Toolchain (untuk build DuckDB native addon)

`duckdb` adalah native Node.js addon yang harus dikompilasi untuk ABI Electron yang sedang dipakai
(v1.10.0: **Electron 43**). Setiap kali versi Electron dinaikkan, `npm run rebuild` **wajib**
dijalankan ulang — ABI berubah dan app gagal start tanpa itu.

**Windows:**
1. Install **Visual Studio Build Tools** dengan workload **"Desktop development with C++"**
   (MSVC + Windows SDK). VS Community 2026 sudah terinstall di mesin ini — tambahkan workload C++ via VS Installer.
2. Install **Python 3** (diperlukan `node-gyp`)

**macOS:** `xcode-select --install`

**Linux:** `sudo apt install build-essential python3`

> **⚠️ Toolchain untuk Visual Studio 2026 (MSVC v18) — wajib (v1.1.0):**
> Build default GAGAL di mesin ber-VS 2026. Tiga akar masalah & solusinya (sudah diterapkan):
> 1. **node-gyp lama (9.4.1)** hanya mengenali VS major 15/16/17 → "Could not find any Visual
>    Studio installation". **Fix:** `node-gyp` di-upgrade ke **^12.3.0** (mengenali major 18 → 2026).
> 2. **`@electron/rebuild` 3.6** membawa node-gyp 9.x sendiri (nested) → tetap gagal walau node-gyp
>    hoisted sudah baru. **Fix:** `@electron/rebuild` di-upgrade ke **^4.0.4** (memakai node-gyp 12.x).
> 3. **`fmt` bundled di `duckdb`** memakai `stdext::checked_array_iterator` yang DIHAPUS di MSVC
>    baru → `error C2039`. **Fix:** patch guard di
>    `node_modules/duckdb/.../third_party/fmt/include/fmt/format.h` (`#ifdef _SECURE_SCL` →
>    `#if defined(_SECURE_SCL) && ... && _MSVC_STL_VERSION < 143`) agar pakai jalur pointer biasa.
>
> Patch fmt dijaga reproducible dengan [`patch-package`](https://www.npmjs.com/package/patch-package):
> file diff ada di `patches/duckdb+1.4.4.patch` dan otomatis ter-apply via script
> `"postinstall": "patch-package"` setiap `npm install` (apply patch TIDAK meng-compile,
> jadi prinsip "`npm install` berhasil tanpa toolchain" tetap terjaga — kompilasi tetap lewat
> `npm run rebuild` terpisah). Jika versi `duckdb` berubah, regen patch:
> `npx patch-package duckdb --include 'format\.h$'`.

### Setup

```bash
npm install
npm run rebuild   # electron-rebuild -f -w duckdb  (wajib setelah npm install)
```

> `npm run rebuild` harus dijalankan setelah setiap `npm install` atau perubahan versi Electron.
> Ini **sengaja bukan** `postinstall` hook — agar `npm install` tetap berhasil di mesin tanpa toolchain.
> Kompilasi DuckDB penuh (~366 source) memakan **5–15 menit**.

### Run & Build

```bash
npm run dev        # Vite dev server + Electron window (hot reload)
npm run build:win  # vite build + electron-builder → NSIS installer di release/
npm test           # Vitest unit tests (utils)
```

---

## 6. Alur Aplikasi (Two-Phase)

```
Phase 1 — PARSE (store.parseFiles())
┌─────────────────────────────────────────────────────┐
│ appState: "empty" → "parsing" → "ready"             │
│ Tombol: "Generate"                                  │
│                                                     │
│ 1. User pilih file CSV via native Electron dialog   │
│ 2. addCounterFilePath() simpan path ke store        │
│ 3. Klik "Generate" → parseFiles() dipanggil         │
│ 4. IPC: kpi:parse (path string, bukan File object)  │
│ 5. DuckDB main process:                             │
│    - read_csv_auto(path, all_varchar=true)           │
│    - Parse compound Cell string di Node.js           │
│    - Join Cell List (enodeb_id + cell_id)           │
│    - eNodeB → cell inheritance (per enodeb + hour)  │
│    - Bulk INSERT ke cell_counters / enodeb_counters  │
│ 6. Progress bar per file (kpi:parseProgress)        │
│ 7. appState = "ready", auto-populate Before/After   │
└─────────────────────────────────────────────────────┘

Phase 2 — CALCULATE (store.calculate())
┌─────────────────────────────────────────────────────┐
│ appState: "ready"/"results" → "calculating" →       │
│           "results"                                  │
│ Tombol: "Calculate" (re-runnable tanpa re-parse)    │
│                                                     │
│ 1. User review/ubah Before/After range, Scope, KPI  │
│ 2. Klik "Calculate" → calculate() dipanggil         │
│ 3. IPC: kpi:query                                   │
│ 4. DuckDB main process:                             │
│    - autoQuoteFormula ([ ] → " ")                   │
│    - SELECT k0,k1... GROUP BY entity (Before)       │
│    - SELECT k0,k1... GROUP BY entity (After)        │
│    - Per-hour series untuk overlay chart            │
│    - buildClusterMap (entity → cluster)             │
│ 5. Progress: 25/50/75/100% + stage label            │
│ 6. PERF_TIMING di-emit (console.table di renderer)  │
│ 7. appState = "results"                             │
└─────────────────────────────────────────────────────┘
```

### State Machine `appState`

```
"empty"
  → [klik Generate] → "parsing"
      → [parse OK] → "ready"
      → [parse error] → "error"

"ready" / "results"
  → [klik Calculate] → "calculating"
      → [query OK] → "results"
      → [query error] → "error"

"empty" / "ready" / "results" / "error"
  → [file counter baru / dihapus] → "empty" (parsed=false)
```

---

## 7. DuckDB Schema (In-Memory)

Tabel dibuat ulang setiap `kpi:parse` dipanggil (`resetDb()` — koneksi lama dibuang).

```sql
-- Dibuat dinamis berdasarkan kolom counter yang ada di CSV
CREATE TABLE cell_counters (
  ts             DOUBLE,   -- epoch ms
  cell_name      VARCHAR,
  cell_id        VARCHAR,
  enodeb_id      VARCHAR,
  enodeb_name    VARCHAR,
  cell_type      VARCHAR,
  cluster        VARCHAR,  -- cluster pertama dari Cell List
  entity_cell    VARCHAR,  -- label untuk scope=cell
  entity_enodeb  VARCHAR,  -- label untuk scope=enodeb
  entity_cluster VARCHAR,  -- label untuk scope=cluster
  -- Counter columns (dinamis, dari CSV header):
  "counter_name_1"  DOUBLE,
  "counter_name_N"  DOUBLE
);

CREATE TABLE enodeb_counters (
  ts             DOUBLE,
  enodeb_id      VARCHAR,
  ne_name        VARCHAR,
  cluster        VARCHAR,
  entity_enodeb  VARCHAR,
  entity_cluster VARCHAR,
  "counter_name_1"  DOUBLE,
  "counter_name_N"  DOUBLE
);

-- Hanya dibuat jika ada cell yang milik lebih dari 1 cluster
CREATE TABLE cell_clusters (
  enodeb_id  VARCHAR,
  cell_id    VARCHAR,
  cluster    VARCHAR
);
```

### Query Pattern (kpi:query)

```sql
-- Contoh query Before/After per cluster (semua KPI dalam satu SELECT):
SELECT
  entity_cluster AS entity,
  (SUM("avail_time") / NULLIF(SUM("total_time"), 0) * 100) AS k0,
  (SUM("dl_prb_used") / NULLIF(SUM("dl_prb_avail"), 0) * 100) AS k1,
  ...
FROM cell_counters
WHERE ts >= 1747440000000 AND ts < 1748476800000
GROUP BY entity_cluster

-- Multi-cluster JOIN (hanya jika HAS_MULTI_CLUSTER = true):
FROM cell_counters co
JOIN cell_clusters cc ON co.enodeb_id = cc.enodeb_id AND co.cell_id = cc.cell_id
WHERE co.ts >= ... GROUP BY cc.cluster
```

---

## 8. `autoQuoteFormula` — Formula Conversion

Fungsi di `duckdb-handler.ts` yang mengkonversi formula dari format AlaSQL ke DuckDB.

```
Input  (AlaSQL style): SUM(avail_time) / SUM(total_time) * 100
Output (DuckDB style): SUM("avail_time") / SUM("total_time") * 100

Input  (AlaSQL bracket): SUM([L.Traffic.DL.PktDelay.Time.QCI.1 (ms)])
Output (DuckDB quote):   SUM("L.Traffic.DL.PktDelay.Time.QCI.1 (ms)")
```

Aturan:
1. `[col]` → `"col"` (AlaSQL square-bracket → DuckDB double-quote)
2. Setiap nama kolom dari `state.counterColumns` yang mengandung spasi/titik/kurung
   di-wrap dengan `"..."` jika belum ter-wrap
3. **(v1.1.0) Fallback tokenizer** — quote setiap identifier ber-**titik** yang tersisa (mis.
   counter yang dirujuk formula tapi TIDAK ada di `counterColumns`), termasuk suffix unit
   ` (ms)`/` (None)` dan tanda hubung (`L.E-RAB...`). Tanpa ini DuckDB melempar
   `Parser Error: syntax error` pada titik. Regex:
   ```js
   /"[^"]*"|[A-Za-z_][\w-]*(?:\.[\w-]+)+(?:\s+\([^)]*\))?/g
   ```
   Cabang `"[^"]*"` menelan span yang sudah ter-quote utuh (tak pernah dimasuki ulang); nama
   fungsi SQL tak mengandung titik sehingga `sum(...)`/`nullif(...)` aman.

> **Catatan:** fallback ini hanya mencegah syntax error. Jika counter benar-benar tak ada di
> data, KPI akan beragregasi kosong → lihat **§18 KPI Coverage** untuk deteksi & peringatan dini.

> **Keamanan (v1.7.3):** hasil `autoQuoteFormula` TIDAK langsung dieksekusi — ia divalidasi dulu
> oleh **`isSafeQuotedFormula`** (allowlist fungsi + aritmetika saja; lihat §29). Formula yang
> tak lolos menjadi `NULL AS kN` (KPI kosong, index terjaga), bukan SQL mentah.

---

## 9. `electron/duckdb-handler.ts` — Fungsi Kunci

| Fungsi | Deskripsi |
|--------|-----------|
| `resetDb()` | Buat ulang koneksi DuckDB in-memory (dipanggil di awal setiap parse); (v1.7.3) `SET autoinstall_known_extensions=false; SET autoload_known_extensions=false` (§29); (v1.9.0) `SET memory_limit` (~½ RAM) + `SET temp_directory` (spill ke disk, §32) |
| `getConn()` | Ambil koneksi aktif (lazy-init jika null) |
| `allP(c, sql, params)` | Promise wrapper untuk `conn.all()` (SELECT) |
| `execP(c, sql)` | Promise wrapper untuk `conn.exec()` (DDL/DML) |
| `importCsv(c, filePath)` | (v1.9.0) Impor CSV ke tabel DuckDB `raw_import` (`CTAS read_csv_auto` + `row_number() AS __rn`) — pengganti `readCsv` yang dulu mematerialisasi SELURUH file sebagai array JS (§32) |
| `stageRows(c, table, cols, rows, seqRef)` | (v1.9.0) Insert baris enriched per-chunk ke staging table via temp-CSV + `read_csv(columns={…}, allow_quoted_nulls=false)` (~8× lebih cepat dari multi-VALUES parameterized); memberi `seq` global monoton untuk dedup last-wins (§32) |
| `parseCompoundCell(value)` | Parse compound string Ericsson Cell → `{cell_name, cell_id, enodeb_id, ...}` |
| `resolveCell(row, lower, neName)` | Resolve Cell dari compound string atau kolom terpisah (fallback) |
| `autoQuoteFormula(formula, cols)` | Convert formula AlaSQL → DuckDB, auto-quote nama kolom spesial |
| `isSafeQuotedFormula(quoted)` | (v1.7.3) Validasi formula ter-quote: hanya `ALLOWED_FUNCS` + aritmetika; gagal → KPI jadi `NULL` (§29) |
| `quoteIdent(name)` | (v1.8.2) Quote identifier SQL (nama kolom/tabel) dengan menggandakan `"` di dalamnya — cegah injeksi via nama kolom header CSV; dipakai di `createTable` + `selectList` export (§31) |
| `finiteNum` / `safeWin` / `safeScope` | (v1.7.3) Validasi input IPC (timestamp/scope) sebelum interpolasi SQL (§29) |
| `buildCellListIndex(cellList)` | Build 4 Map lookup (byCompound, byCellId, byEnodebId, byNeName) |
| `createTable(c, table, columns)` | DDL: DROP IF EXISTS + CREATE TABLE dengan kolom dinamis |
| `insertRows(c, table, columns, rows)` | Bulk INSERT parameterized — (v1.9.0) kini hanya untuk tabel kecil (`cell_clusters`); data besar lewat `stageRows` |
| `buildCtx(scope, cluster)` | Resolusi `FROM`, `tsCol`, `clusterCol`, `entityCol` per scope |
| `whereClause(ctx, win, cluster, scope, scopeSel)` | Build WHERE dengan window + filter |
| `aggregateEntity(c, ..., tsFilter?)` | Agregasi per-entity untuk satu window (Before/After); `tsFilter` membatasi ke jam busy-hour (§28) |
| `aggregateHour(c, ..., tsFilter?)` | Agregasi per-jam (global scope-wide) untuk overlay series; `tsFilter` opsional (§28) |
| `aggregateGlobalWindow(c, ..., tsFilter?)` | (v1.7.0) Satu nilai scope-wide per KPI untuk window (GROUP BY nothing) — dipakai chart Timeline daily (§28) |
| `busyHoursForWindow(c, ..., refKpi, win)` | (v1.7.0) Per hari lokal di `win`, argmax KPI acuan (global, MAX) → daftar `ts` peak/hari (§28) |
| `buildOverlaySeries(c, ...)` | Combine Before + After per-jam → `OverlaySeriesMap` |
| `buildClusterMap(c, scope)` | Entity → cluster mapping via DISTINCT query |
| `enrichCellFile` / `enrichEnodebFile` | (v1.9.0) Read+enrich SATU CSV **per-chunk** dari `raw_import` → langsung di-stage ke tabel `stg_cell_i`/`stg_enb_i`; JS heap hanya memegang 1 chunk (§32). Return `FileParse` (counterCols+clusterContribs+stats; `rows` hanya untuk file kecil yang di-cache) |
| `getFileParse(c, kind, path, …)` | Ambil hasil parse file dari **cache** (path+mtime+size, gate by Cell List sig; v1.9.0: hanya file ≤ `CACHE_MAX_VALUES`) lalu re-stage, atau enrich+stage baru (§24, §32) |
| `buildCellMergeSql` / `buildEnodebMergeSql` | (v1.9.0) Generate SQL merge final: dedup per file (last row wins), merge antar-file per counter (file terakhir yang PUNYA kolom menang, termasuk nilai NULL — `arg_max` struct + `FILTER`), pewarisan eNodeB→cell via LEFT JOIN per jam (§32) |
| `handleParse(event, req)` | IPC handler `kpi:parse` — per-file cache → staging → **merge SQL** (bukan lagi combine di JS); (v1.8.0) return `cellClusterIndex` (`entity_cell → cluster[]`, filter cluster scope cell §30) |
| `handleQuery(event, req)` | IPC handler `kpi:query` — Before/After agg + overlay + PERF_TIMING; (v1.7.0) busy-hour filter via `granularity`/`dailyMode`/`busyHourKpi` (§28) |
| `handleChartOverlay(event, req)` | IPC handler `kpi:chartOverlay` — re-compute overlay per cluster |
| `handleChartTimeline(event, req)` | IPC handler `kpi:chartTimeline` — garis agregat per-jam; (v1.7.0) daily → 1 titik/hari (Normal/Busy Hour) (§28) |
| `handleChartDayCompare(event, req)` | IPC handler `kpi:chartDayCompare` — reuse `aggregateHour` per hari, lipat ke sumbu 0–23 (§20) |
| `handleExportRaw(event, req)` | IPC handler `kpi:exportRaw` — stream baris enriched (per jam) + `Cluster_1..N` + (v1.8.0) kolom KPI per formula (di depan counter, `GROUP BY ALL`, allowlist §29) + counter → CSV via `fs.createWriteStream` (chunk 2000 baris, emit `kpi:exportProgress`) (§27) |
| `registerDuckDBHandlers()` | Register semua `ipcMain.handle` (dipanggil dari `main.ts`) |

### Module State (persisten antar IPC call)

```typescript
const state = {
  hasCell: boolean,                       // ada cell_counters?
  hasEnodeb: boolean,                     // ada enodeb_counters?
  hasMultiCluster: boolean,               // ada cell yang milik >1 cluster?
  counterColumns: string[],               // semua nama kolom counter (untuk autoQuoteFormula)
  // (v1.6.0) Dukungan Export Raw (§27) — cell_counters hanya simpan cluster
  // PERTAMA, jadi export butuh daftar lengkap untuk kolom Cluster_1..N:
  cellTableCounters: string[],            // counter columns tabel cell_counters
  enodebTableCounters: string[],          // counter columns tabel enodeb_counters
  cellClusterMap: Map<string, string[]>,  // `${enodeb_id}|${cell_id}` → semua cluster
  enodebClusterMap: Map<string, string[]>,// `${enodeb_id}` → semua cluster
  maxClusterCols: number,                 // jumlah kolom Cluster_N (clamp 1..5)
}
```

`state` dan `conn` di-reset setiap `kpi:parse` (`resetDb()`). Antara `kpi:parse` dan
`kpi:query` / `kpi:chartOverlay` / `kpi:chartTimeline` / `kpi:chartDayCompare` / `kpi:exportRaw`,
data tetap di DuckDB in-memory.

---

## 10. `src/store/useAppStore.ts` — Perbedaan dari Versi Web

### Tipe yang Berubah

```typescript
// Versi web: File object (browser)
cellFiles: { name: string; file: File }[]

// Versi desktop: path string (OS)
cellFiles: { name: string; filePath: string }[]
```

### Actions yang Berubah / Baru

| Action | Web | Desktop |
|--------|-----|---------|
| `uploadFile(type, file, index?)` | Ada | **Dihapus** |
| `addCounterFilePath(type, name, filePath)` | — | **Baru** (append file path) |
| `removeCounterFile(type, index?)` | — | **Baru** (gantikan uploadFile null) |
| `loadConfigFile(type, name, filePath)` | — | **Baru** (baca teks via IPC) |
| `removeConfigFile(type)` | — | **Baru** — (v1.6.0) drop Formula → fallback ke auto-KPI (§26) |
| `generate()` | Ada (single phase) | **Dihapus** |
| `parseFiles()` | — | **Baru** (Phase 1) — (v1.6.0) tanpa Formula file → `autoKpiFormulas` (§26) |
| `calculate()` | — | **Baru** (Phase 2) |
| `setKpiAgg(kpiId, agg)` | — | **Baru** (v1.6.0) — ganti operator AVG/SUM/MAX/MIN satu auto-KPI (§26) |
| `setRawExportOpen(open)` | — | **Baru** (v1.6.0) — buka/tutup overlay Export Raw (§27) |
| `setGranularity/setDailyMode/setBusyHourKpi` | — | **Baru** (v1.7.0) — toggle Hourly/Daily, Normal/Busy Hour, KPI acuan; auto re-Calculate saat results (§28) |
| `loadDemo()` | Ada | **Diupdate** (tulis temp file, lalu parseFiles+calculate) |

### `AppState` yang Berubah

```typescript
// Versi web:
type AppState = "empty" | "loading" | "error" | "results"

// Versi desktop:
type AppState = "empty" | "parsing" | "ready" | "calculating" | "results" | "error"
```

---

## 11. `src/ipc/ipcClient.ts` — Pengganti `workerClient.ts`

Interface-nya dibuat semirip mungkin dengan `WorkerClient` agar store tidak banyak berubah.

```typescript
// Dulu (workerClient):
const client = getWorkerClient()
await client.parse({ cellFiles: File[], ... }, onProgress)

// Sekarang (ipcClient):
const ipc = getIpcClient()
await ipc.parse({ cellFilePaths: string[], ... }, onProgress)
// Perbedaan: cellFiles (File[]) → cellFilePaths (string[])
```

Methods:
- `ipc.parse(params, onProgress?)` → `ParseResult`
- `ipc.query(params, onProgress?)` → `QueryResult`
- `ipc.chartOverlay(params)` → `{ overlaySeries }`
- `ipc.chartTimeline(params)` → `{ timelineData }`
- `ipc.chartDayCompare(params)` → `{ dayCompareData }`
- `ipc.exportRaw(params, onProgress?)` → `ExportRawResult` *(v1.6.0, §27)*
- `ipc.openFileDialog(kind)` → `{ canceled, filePaths }` — `kind: 'counter' | 'cellList' | 'formula'` *(v1.10.0, §33)*
- `ipc.openSaveDialog(kind, suggestedName?)` → `{ canceled, filePath? }` — `kind: 'rawExport' | 'chartExport'` *(v1.10.0, §33)*
- `ipc.readTextFile(filePath)` → `string`
- `ipc.writeTempFile(name, content)` → `string` (path)
- `ipc.writeTextFile(filePath, content)` → `string` (path) *(v1.6.0, export CSV per-chart)*

---

## 12. Format Data CSV (sama dengan versi web)

### Timestamp
`M/D/YYYY H:MM:SS AM/PM` — contoh: `5/24/2026  12:00:00 AM`

### Kolom `Cell` (Compound String Ericsson)
```
eNodeB Function Name=E_GRT034M41_MEKARMUKTI, Local Cell ID=53, Cell Name=..., eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD
```
Fields yang diekstrak: `cell_name`, `cell_id`, `enodeb_id`, `enodeb_name`, `cell_type`

### File Formula KPI (CSV)
| Kolom | Deskripsi |
|-------|-----------|
| `KPI Name` | Nama KPI di UI |
| `SQL Formula` | Ekspresi SQL (SUM, AVG, dll) menggunakan nama kolom counter |
| `Direction` | `UP` (higher is better) atau `DOWN` (lower is better) |

Formula boleh menggunakan gaya AlaSQL `[nama kolom]` — akan dikonversi otomatis ke `"nama kolom"` oleh `autoQuoteFormula`.

> **⚠️ Batasan keamanan (v1.7.3, §29):** formula hanya boleh memakai fungsi di allowlist
> `ALLOWED_FUNCS` — `SUM, AVG, MIN, MAX, COUNT, NULLIF, COALESCE, ABS, ROUND, GREATEST, LEAST` —
> plus aritmetika/kurung/angka. Subquery, `;`, dan fungsi file/network DuckDB (`read_csv`,
> `read_text`, dll.) ditolak → KPI menjadi kosong + warning di log. Jangan perlebar allowlist.

### Join Keys
- **Cell ↔ Cell List**: `enodeb_id + cell_id` (kunci majemuk — `cell_id` tidak unik secara global)
- **eNodeB → Cell**: `enodeb_id` (atau `ne_name`) + `floorToHour(ts)`

---

## 13. PERF_TIMING — Diagnosa Performa

Setelah setiap `kpi:query`, event `kpi:perfTiming` dikirim ke renderer dan di-log ke DevTools Console.

```
[KPI Generate] PERF_TIMING: { ... }
┌────────────────┬──────────┐
│ aggBefore      │ ?? ms    │  ← Before period aggregation
│ aggAfter       │ ?? ms    │  ← After period aggregation
│ buildTable     │ ?? ms    │  ← Build table rows
│ overlay        │ ?? ms    │  ← Chart overlay series
│ clusterMap     │ ?? ms    │  ← Entity→cluster mapping
│ total          │ ?? ms    │
└────────────────┴──────────┘
```

Untuk melihat timing: buka DevTools (`Ctrl+Shift+I` di Electron window, atau dari menu `View`).

---

## 14. Performa vs Versi Web

Keunggulan DuckDB untuk workload ini:
- **Columnar storage**: `SUM(col_A)` hanya membaca satu kolom, bukan seluruh row
- **Vectorized execution**: batch SIMD processing, bukan per-row JS loop
- **Native binary**: tidak ada interpretasi runtime seperti AlaSQL
- **No WASM overhead**: berjalan sebagai native Node.js addon, bukan WebAssembly

Untuk dataset 437k baris dengan ~200 counter columns dan 15 KPI:
- Agregasi Before + After + Overlay diperkirakan **< 500ms** (vs > 1 detik di versi web)
- Penghematan terbesar di scope `cluster` (JOIN dihindari jika `HAS_MULTI_CLUSTER = false`)

---

## 15. Build Installer Windows

```bash
npm run build:win
# Output: release/KPI Monitor Setup X.X.X.exe (NSIS installer)
```

Sebelum build, siapkan:
- `public/icon.ico` — ikon aplikasi Windows (wajib untuk installer)
- `public/icon.icns` — untuk macOS (opsional)
- `public/icon.png` — untuk Linux (opsional)

---

## 16. Tech Stack

| Layer | Library | Alasan |
|-------|---------|--------|
| Desktop framework | Electron 43 | Wrap React/Vite sebagai desktop app (v1.10.0: naik dari 31 yang sudah EOL, §33) |
| SQL Engine | DuckDB (native Node) | Columnar, vectorized, full SQL |
| Renderer | React 18 + TypeScript | Sama dengan versi web |
| Styling | Tailwind CSS + CSS variables | Port as-is |
| Fonts | @fontsource/ibm-plex-* | **Ter-bundle lokal** (subset latin) — bukan Google Fonts remote (§33) |
| Charts | Recharts | Port as-is |
| State | Zustand 5 | Port as-is |
| Build tool | Vite + vite-plugin-electron | Dev HMR + Electron spawn |
| Packager | electron-builder | NSIS installer |
| Testing | Vitest | Unit test utils |

---

## 17. Changelog

| Versi | Tanggal | Perubahan |
|-------|---------|-----------|
| 1.12.0 | 2026-08-04 | **Dual axis pada Timeline (§36):** panel Timeline bisa memplot **KPI kedua di sumbu Y kanan**, tiap KPI dengan jenis chart sendiri (§35) — mis. CSSR (%) garis di kiri + Payload (GB) bar di kanan. Store: `ChartPanel.kpiId2` + `updatePanelKpi2`; `refreshTimeline` mengambil kedua slot. **Backend/IPC tidak berubah** — `kpi:chartTimeline` memang sudah menerima daftar KPI. **Kanal warna berpindah makna saat dual**: warna jadi identitas KPI (chartA=kiri, chartB=kanan), sehingga pembeda pita Before/After pindah ke **kanal tekstur**: arsir **45° vs cerminnya 135°** + border garis putus + label teks — `--c-chartA/B` identik dengan `CHART_PALETTE[0]/[1]`, jadi pita berwarna akan membuat garis biru salah terbaca sebagai "periode Before". **Mode single tidak berubah sama sekali** (gradient B/A tetap). Tick sumbu diwarnai serinya; swatch di header jadi legend; tooltip menyuffiks unit per-KPI; export CSV jadi dua kolom di-join pada timestamp; bar memaksa 0-based hanya untuk sumbunya sendiri. Batasan yang didokumentasikan: perpotongan dua garis pada dua skala **tidak bermakna** — untuk ko-pergerakan yang sah pakai dua panel terpisah atau indeks ke basis bersama. |
| 1.11.0 | 2026-08-04 | **Jenis chart pada Timeline B/A (§35):** panel Timeline kini bisa digambar sebagai **Line / Bar / Area** lewat dropdown di header panel (default Line, per-panel, session-local — store tak tersentuh). `LineChart` → `ComposedChart` di `TimelineChart` saja; Day Compare tetap line-only karena bar akan memecah band per jam jadi N batang tak terbaca. Pewarnaan periode B/A memakai **dua mekanisme** sesuai geometri mark: line/area tetap gradient stroke (satu path membentang `domMin..domMax`), sedangkan bar memakai `<Cell>` flat per titik (`colorAt`) — gradient yang sama akan dipadatkan ke dalam tiap `<rect>` dan membuat semua bar jadi pelangi mini identik. Mark: bar `maxBarSize 24` + ujung membulat 4px, area fill 10%. **Bar selalu 0-based** meski toggle Auto-fit menyala (§19) karena bar mengkodekan nilai lewat panjang dari baseline; panel memberi penanda `Y: 0-based`. **Dual-axis sengaja tidak ditambahkan** — dua skala Y pada satu chart adalah kesalahan viz yang dikenal; dua ukuran beda skala dipisah ke dua panel. |
| 1.10.0 | 2026-07-27 | **Hardening distribusi (§33)** — audit menyeluruh menjelang publikasi. Dikonfirmasi app tidak punya client jaringan/server/`child_process`/`shell.openExternal`/`autoUpdater`/`eval`, dan allowlist formula (§29) tahan terhadap percobaan bypass (desync batas kutip vs escape `""` DuckDB, komentar `--`/`/* */`, dollar-quoting, escape string `e''`). Sepuluh perbaikan: (1) **Electron 31→43** (31 sudah EOL, Chromium 126 tanpa patch) + rebuild native DuckDB; (2) **signing installer** dikonfigurasi via env `CSC_LINK` + `npm run checksums` → `SHA256SUMS.txt` (`scripts/checksums.cjs`) selama sertifikat belum ada; (3) **`perMachine: true`** — install per-user di `%LOCALAPPDATA%` bisa ditulis malware tanpa elevasi, dan `app.asar`/`duckdb.node` dimuat tiap launch ⇒ slot persistensi; (4) **Google Fonts → `@fontsource` ter-bundle** (subset latin, 7 file/144 KB) — hapus callout per-peluncuran ke Google & ketergantungan internet; (5) **CSP di `<meta>`** selain header (`onHeadersReceived` tak andal untuk `file://` ⇒ produksi berpotensi tanpa CSP), policy jadi `'self'` murni + `object-src`/`base-uri`/`form-action`/`frame-src` `'none'`; (6) **`will-navigate` dikunci ke satu URL** (dulu semua `file://` — bisa memuat HTML lokal attacker *dengan preload bridge*); (7) **opsi dialog pindah ke main process** — renderer kini hanya menyebut `kind`, sebelumnya bisa mengarahkan `defaultPath` ke `~/.ssh` untuk menjebak user mengotorisasi path sensitif; (8) **`writeTempFile` dibatasi `*.csv`**; (9) **toolchain `duckdb` (node-gyp→tar, sumber semua temuan `npm audit`) tak lagi dipaketkan**; (10) **`localforage` + `electron-store` dihapus** — terdaftar tapi tak pernah di-import (§2/§16 dikoreksi). Dokumen baru `SECURITY.md` (threat model + checklist publikasi). Typecheck renderer & electron bersih, 17 unit test lolos. |
| 1.9.0 | 2026-07-14 | **Streaming parse — fix out-of-memory pada raw data besar (§32):** pipeline parse tidak lagi mematerialisasi CSV/baris enriched di JS heap. CSV diimpor jadi tabel DuckDB (`importCsv`), enrichment berjalan **per-chunk** (~2 juta nilai), hasil di-stage via temp-CSV + `read_csv` (`stageRows`, ~8× lebih cepat dari INSERT parameterized), lalu dedup/merge antar-file + pewarisan eNodeB→cell dipindah ke **SQL** (`buildCellMergeSql`/`buildEnodebMergeSql`, `arg_max` struct + `FILTER` — semantik identik dgn combine JS lama, diverifikasi integration test vs engine asli). Cache per-file dibatasi `CACHE_MAX_VALUES` (file besar tak di-cache). `resetDb`: `SET memory_limit` (~½ RAM) + `temp_directory` (spill; DB tetap `:memory:`, non-persisten). `main.ts`: heap V8 main process dinaikkan (`v8.setFlagsFromString --max-old-space-size`, ½ RAM clamp 4–16 GB). Hasil ukur (300k baris × 60 counter, 170 MB): parse 52 dtk, heap JS puncak <600 MB (selesai bahkan dgn heap dibatasi 768 MB) vs pipeline lama yang butuh beberapa GB dan crash OOM. **UI:** dark mode kini default (`data-theme="dark"` di `index.html` + store `theme: "dark"`; toggle Light tetap ada di Header). |
| 1.0.0 | 2026-06-05 | Port awal dari `cr-monitoring-web` v1.3.1. Engine: DuckDB menggantikan AlaSQL + Papa Parse. Komunikasi: Electron IPC menggantikan Web Worker. Alur dua-fase (Generate → Calculate). `autoQuoteFormula` untuk formula compatibility. |
| 1.1.0 | 2026-06-05 | **Build (VS 2026):** upgrade `node-gyp`→^12.3.0 & `@electron/rebuild`→^4.0.4, patch `fmt/format.h` (lihat §5). **Perf parse:** `insertRows` pakai 1 transaksi + chunk `~16000/C` (dari `~900/C`); loop enrichment precompute kolom counter per file (hapus ~87 juta `toLowerCase`). **Fix `autoQuoteFormula`:** fallback tokenizer untuk identifier ber-titik + hyphen + suffix unit (§8). **Chart:** toggle dynamic Y-axis Auto-fit/0-based (§19). **KPI Coverage:** deteksi & peringatan dini KPI yang counter-nya absen di CSV + opsi keluarkan dari agregasi (§18). |
| 1.2.0 | 2026-06-19 | **Chart mode "Day Compare" (§20):** komparasi antar-jam (sumbu 0–23) dengan 1 garis per hari terpilih, multi-pilih hari, untuk satu KPI per panel. Reuse multi-panel Add Chart + filter cluster/scope + toggle Y-axis. Channel/handler baru `kpi:chartDayCompare`. **Outside Cluster (§21):** keanggotaan cluster kini **exact match** (cell: eNodeB ID + Local Cell ID; eNodeB file: eNodeB ID / NE Name). Cell/eNodeB di luar Cell List → bucket agregasi `outside cluster` & kolom Export Raw `Outside Cluster 1..N`. Fallback by-Local-Cell-ID (tak unik global) dihapus. **Chart layout (§22):** toggle **1/2 kolom** + tiap chart jadi **kartu yang bisa di-resize bebas** (tarik sudut kanan-bawah = lebar+tinggi, klik-ganda = reset). **B/A Timeline (§23):** mode "B/A Overlay" diganti **"B/A Timeline"** — satu garis agregat kontinu + pita latar Before (tint A)/After (tint B) + garis batas. |
| 1.3.0 | 2026-06-19 | **Konsolidasi 2 mode chart (§23):** mode "B/A Timeline" terpisah dihapus; framing B/A (pita Before/After + garis batas) dilebur ke dalam **Timeline**. Toggle chart kini hanya **Timeline** & **Day Compare**. Pipeline `overlay` dipertahankan untuk StatPill ringkasan B/A. **Tabel:** sub-baris satuan KPI di `DataTable` dihilangkan. |
| 1.3.1 | 2026-06-19 | **Timeline = garis agregat ber-warna periode (§23):** `handleChartTimeline` kini agregat (reuse `aggregateHour`, satu dataset) bukan per-entity. **Warna garis** berubah mengikuti range **Before/After dari sidebar** — gradient stroke (chartA/chartB/netral) dengan hard-stop di tepi jendela; update live saat range sidebar diubah. |
| 1.3.2 | 2026-06-19 | **Parse inkremental / per-file cache (§24):** `handleParse` tak lagi membaca+enrich SEMUA file tiap re-parse. Hasil enrichment di-cache per-file (key: path + mtime + size, di-gate oleh signature Cell List); file yang tak berubah dipakai dari cache saat file lain di-upload ulang. |
| 1.4.0 | 2026-06-19 | **Rilis distribusi:** kontak support `adhy.permana05@gmail.com` (footer sidebar + section About di modal Design System). **Icon statistik** baru di `public/icon.ico`/`.png` (256×256, dihasilkan `scripts/gen-icon.cjs` tanpa dependency). Versi disinkronkan `1.1.0`→`1.4.0`. Build NSIS: `release/KPI Monitor Setup 1.4.0.exe`. |
| 1.5.0 | 2026-06-20 | **Multi-RAT (4G/5G/2G) (§25):** Cell KPI CSV kini mengenali sistem per-file dari kolom identitas — `Cell` (4G), `NRDUCELL` (5G), `GCELL` (2G) — dan mengekstrak `cell_name`/`enodeb_id`/`cell_id` sesuai format masing-masing. Join ke Cell List tetap `enodeb_id + cell_id` (5G: `gNodeB ID` + `Cell ID`; 2G: kolom `LAC` + `CI`). `resolveCell` jadi system-aware (`detectSystem`, `parseNrCell`, `parse2gCellName`); `NON_COUNTER` menambah `nrducell`/`gcell`/`lac`/`ci`. |
| 1.7.1 | 2026-06-28 | **Jumlah cell unik per cluster (Scope list):** daftar **Clusters** di Scope kini menampilkan badge jumlah **cell unik** tiap cluster (cell yang benar-benar ada di data). `handleParse` mengembalikan `clusterCellCounts` (query `COUNT(DISTINCT entity_cell)` per cluster — via JOIN `cell_clusters` saat multi-cluster, agar cell di >1 cluster dihitung di tiap cluster). Store: state `clusterCellCounts`. `MultiSelect` menerima prop opsional `counts` (badge per opsi). |
| 1.7.0 | 2026-06-28 | **Granularity Hourly/Daily + Busy Hour (§28):** toggle sidebar **Hourly↔Daily**; saat Daily ada sub-mode **Normal**/**Busy Hour** + dropdown **KPI acuan**. Date picker B/A jadi level-hari saat Daily. **Busy hour = network busy hour global per hari** (satu jam/hari memaksimalkan KPI acuan, MAX, agregat scope-wide) → semua agregasi (tabel B/A + chart) dibatasi ke jam itu. Tabel tetap Before/After per entitas; chart Timeline x-axis jadi per-hari (1 titik/hari). Engine: `busyHoursForWindow`, `aggregateGlobalWindow`, `tsFilter` di `aggregateEntity`/`aggregateHour`/`whereClause`, `handleQuery`/`handleChartTimeline` diperluas (payload `granularity`/`dailyMode`/`busyHourKpi`). Store: `granularity`/`dailyMode`/`busyHourKpiId` + `setGranularity`/`setDailyMode`/`setBusyHourKpi` (toggle saat results → auto re-Calculate). |
| 1.6.0 | 2026-06-28 | **Mode Raw-only / Auto-KPI (§26):** Formula file kini **opsional**. Tanpanya, `autoKpiFormulas` mensintesis **satu KPI per kolom counter** (operator default `AVG`, dapat diganti per-KPI ke `SUM`/`MAX`/`MIN` via dropdown sidebar → `setKpiAgg`/`aggSql`); 15 KPI pertama auto-terpilih. Drop Formula file saat data sudah ter-parse → rebuild auto-KPI in-place (operator user dipertahankan via `prevAggOf`). Tipe `AggOp` + field `auto`/`counter`/`agg` di `KpiFormula`. **Dokumentasi Export Raw (§27):** fitur `RawExportPage`/`handleExportRaw` (sudah ada sejak era v1.2.0/§21, lihat kolom `Outside Cluster 1..N`) kini terdokumentasi lengkap — channel `kpi:exportRaw`/`kpi:exportProgress`/`kpi:openSaveDialog`/`kpi:writeTextFile` (§3), `state` fields `cellTableCounters`/`enodebTableCounters`/`cellClusterMap`/`enodebClusterMap`/`maxClusterCols` (§9). **Versi UI dinamis:** `package.json` di-bump `1.5.0`→`1.6.0`; modal Design System tak lagi hardcode `v1.0` — membaca versi via channel baru `app:getVersion` (`app.getVersion()`). |
| 1.8.2 | 2026-07-10 | **Hardening keamanan lanjutan (§31):** tiga celah di luar allowlist formula v1.7.3 (§29). (1) **Injeksi SQL via nama kolom header CSV** — nama counter dari header CSV dulu masuk mentah ke DDL/SELECT DuckDB dibungkus `"…"` **tanpa escape**, sehingga header jahat (mis. `x" DOUBLE); COPY (SELECT …) TO 'file'; --`) bisa keluar dari kutip identifier & mengeksekusi SQL arbitrer di main process (Node). `quoteIdent()` (menggandakan `"` di dalam) dipakai di `createTable` + `selectList` export; diverifikasi terhadap **engine DuckDB asli** (payload jadi satu nama kolom literal, `COPY` tak jalan). Nilai data sudah aman (`insertRows` parameterized). (2) **IPC baca/tulis file tanpa batas** — `kpi:readTextFile`/`kpi:writeTextFile`/`handleExportRaw`/`kpi:parse` dulu menerima path **apa pun** dari renderer; `electron/pathGuard.ts` baru (`authorizePath`/`assertAuthorizedPath`) hanya mengizinkan path yang dipilih user via native dialog (temp demo diotorisasi di `writeTempFile`), sehingga renderer terkompromi tak bisa baca `id_rsa` / taruh `.bat` di Startup. (3) **Formula-injection CSV export** — sel diawali `= + - @`/tab/CR diberi prefiks `'` di ketiga escaper CSV (`csvEsc` di `handleExportRaw` + `KPIChart`, `esc` di `App`), sedangkan angka asli (mis. counter negatif) dibiarkan utuh. Nama counter sah (spasi/titik/unit/hyphen) & alur normal tak terpengaruh; typecheck electron + renderer bersih. |
| 1.8.1 | 2026-07-08 | **Fix parser config CSV — quoted field multi-baris:** `parseCsvText` (`src/utils/csv.ts`) dulu memecah teks per baris SEBELUM parsing, sehingga field ber-quote yang mengandung newline (mis. `SQL Formula` panjang yang ditulis multi-baris di spreadsheet — kasus "PDCCH DTX Rate") terpotong → kurung tak seimbang → `Parser Error: syntax error at or near "AS"` menggagalkan seluruh `kpi:query`. Kini `parseCsvRecords` men-scan seluruh teks (RFC 4180): newline di dalam quote menjadi bagian field. **Defense-in-depth:** `isSafeQuotedFormula` menambah cek keseimbangan kurung — formula malformed terdegradasi ke `NULL AS kN` (KPI kosong) alih-alih memecahkan query. **Verifikasi Formula saat Generate:** `src/utils/formulaValidation.ts` (`validateFormulaFormat`/`validateKpiFormulas`) memvalidasi format tiap formula — mirror aturan engine (`ALLOWED_FUNCS` §29, keseimbangan kurung `()`/`[]`/`"`, tolak `;`/keyword SQL/karakter ilegal; identifier polos dianggap referensi counter karena kolom belum diketahui pra-parse). Dipanggil di `parseFiles()` **sebelum** `ipc.parse` (file raw belum disentuh DuckDB): ada formula invalid → `appState="error"` + daftar KPI & alasannya, Generate dibatalkan. Warning dini juga di-log saat file Formula dimuat (`loadConfigFile`); `parseKpiFormulas` kini melaporkan baris setengah-isi (nama tanpa formula / sebaliknya) via `errors`. Unit test baru `src/utils/csv.test.ts` + `src/utils/formulaValidation.test.ts`. |
| 1.8.0 | 2026-07-06 | **Filter cluster di Scope Cell (§30):** saat scope = `cell`, sidebar menampilkan **"Filter by Cluster"** (multi-select + badge jumlah cell) yang menyaring daftar Cells ke cluster terpilih (kosong = semua). `handleParse` mengembalikan `cellClusterIndex` (`entity_cell → cluster[]`); store: state `cellClusterIndex`. **Kolom KPI di Export Raw (§27):** bila file **Formula KPI** dimuat, export raw (hourly & busy-hour) menambah **satu kolom per KPI formula** — ditempatkan **sebelum** kolom counter. Dihitung per-baris via `GROUP BY ALL` (tiap baris unik per entity+jam ⇒ grup 1 baris), lolos allowlist keamanan yang sama dengan `kpi:query` (formula ditolak / merujuk counter yang absen di tabel sumber → kolom kosong, bukan error), `CAST(... AS DOUBLE)` (hindari crash binding native pada `COUNT` + `GROUP BY ALL` + `ORDER BY`). `ExportRawParams` + `kpi:exportRaw` payload dapat field `kpis?`. |
| 1.7.3 | 2026-07-02 | **Keamanan (§29):** hardening SQL injection via kolom `SQL Formula` di Formula CSV — allowlist `isSafeQuotedFormula` (hanya `ALLOWED_FUNCS` + aritmetika; formula ditolak → `NULL`), `resetDb()` mematikan autoinstall/autoload extension DuckDB (blok vektor jaringan httpfs), validasi input IPC (`finiteNum`/`safeWin`/`safeScope` sebelum interpolasi SQL), hardening Electron (`setWindowOpenHandler` deny + `will-navigate` lock origin, CSP produksi, `path.basename` di `writeTempFile`). |
| 1.7.2 | 2026-06-28 | **Export Raw — versi Busy Hour (§27):** saat app dalam mode **Daily → Busy Hour** (§28), `RawExportPage` menampilkan opsi **"Busy hour only"** → export **1 baris per cell/eNodeB per hari** pada **network busy hour** hari itu (kolom `Hour` = jam peak); kolom lain identik dengan export full-hourly. KPI acuan mirror `busyRefOf` store. `handleExportRaw` menerima `busyHour`/`busyHourKpi` → reuse `busyHoursForWindow` (global/hari, MAX; `scope='all'` cell, `'enodeb'` eNodeB) lalu `AND ts IN (...)` di WHERE (kosong → `1 = 0`). Nama file dapat suffix `_busyhour`. Tipe diperluas: `ExportRawParams`/`ExportRawReq`. |

---

## 18. KPI Coverage Validation — Counter Hilang (v1.1.0)

Memvalidasi bahwa setiap formula KPI punya data counter di CSV yang sudah di-parse.
Terdeteksi **SEBELUM tombol Calculate** karena `state.counterColumns` sudah terisi sejak fase Parse.

**File:** `src/utils/kpiCoverage.ts`

| Fungsi | Deskripsi |
|--------|-----------|
| `extractCounterRefs(sqlFormula)` | Ekstrak semua referensi counter dari formula: `[bracket]`, `"quote"`, nama ber-titik (+ suffix unit, hyphen `L.E-RAB`), dan identifier polos non-fungsi (mis. `avail_time`). Mirror logika `autoQuoteFormula`. |
| `missingCounters(sqlFormula, counterColumns)` | Referensi counter yang **tidak ada** di `counterColumns` (cocok **persis** — case & unit sensitif, sama seperti DuckDB). |
| `kpiMissingMap(formulas, counterColumns)` | Peta `kpi_id → counter hilang[]`, hanya untuk KPI yang punya ≥1 counter hilang. |

**UI (`Sidebar.tsx` → `KPIPanel`):**
- **Banner peringatan** di atas daftar KPI: "_N KPI terpilih tidak punya data counter — hasilnya akan kosong_" + tombol **"Keluarkan N KPI dari agregasi"** (deselect semua sekaligus).
- **Per-baris KPI bermasalah**: ikon ⚠ + tooltip daftar counter hilang, baris ter-tint merah (`negBg`),
  subteks "_N counter hilang: …_", dan tombol **"keluarkan"** untuk men-take-out KPI itu saja.
- Aktif hanya saat `parsed === true` dan `counterColumns.length > 0`.

**Store (`useAppStore.ts` → `calculate()`):** sebagai fallback record-keeping, mem-`log("warning", …)`
tiap KPI terpilih yang counter-nya hilang sebelum mengirim `kpi:query` (tidak memblokir Calculate —
user boleh tetap menjalankannya; KPI kosong otomatis ter-skip di `buildTable`).

---

## 19. Dynamic Y-Axis pada Chart (v1.1.0)

**File:** `src/components/KPIChart.tsx`

Toggle global di toolbar chart: **`Y: Auto-fit`** ↔ **`Y: 0-based`** (default **Auto-fit**), berlaku
untuk semua mode chart (Timeline & Day Compare).

- **Auto-fit**: zoom sumbu Y ke min/max data + padding ~10%, lalu dibulatkan ke step "rapi"
  (1/2/5 × 10ⁿ) via `niceDomain()` agar tick terbaca. Berguna untuk KPI nilai rapat (mis.
  availability 98–99% → domain `[98, 100]`, bukan garis datar di skala 0–100).
- **0-based**: `[0, "auto"]` (perilaku lama).
- **(v1.11.0) Dikecualikan saat mark = Bar** (§35): panel Timeline bertipe Bar selalu 0-based
  walau toggle di Auto-fit, karena bar mengkodekan nilai lewat **panjang dari baseline** —
  baseline terpotong membuat 98% vs 99% terlihat seperti selisih 10×. Panel menampilkan
  penanda `Y: 0-based` agar override ini tidak terbaca sebagai toggle rusak.
- Unit `%` di-clamp agar batas bawah tak < 0; `allowDataOverflow` dipasang agar domain dihormati.
- Helper: `yDomainOf(fit, unit, ...series)` + `niceDomain(min, max)`. State `yFit` lokal di `KPIChart`
  (global antar panel, reset tiap sesi — belum dipersist).

---

## 20. Chart Mode "Day Compare" — Komparasi Antar-Jam per Hari (v1.2.0)

Salah satu dari **2 mode chart** (bersama **Timeline**, lihat §23) via toggle `ChartModeToggle`.
Menampilkan, untuk **satu KPI per panel**, perbandingan **antar-jam** di mana **setiap hari terpilih**
menjadi satu garis pada sumbu-X jam-per-hari (`00:00`–`23:00`, 0–24). Ikut semua infrastruktur chart
yang ada: multi-panel **Add Chart**, **filter cluster** (`ClusterFilterBar` → `activeCluster`),
**scope filter**, dan **toggle Y-axis** (§19).

**Pemilihan hari:** multi-pilih individual (boleh tidak berurutan) via `DaysPicker` (popover checkbox).
Daftar hari tersedia di-enumerasi dari rentang data `[dataMinTs, dataMaxTs]`. Default `selDays` saat
`calculate()`: hari dari `beforeRange.start` & `afterRange.start` (selaras dengan komparasi B/A).

**Alur data:**
```
KPIChart (DaysPicker / cluster chip / Add Chart / ganti KPI panel)
  → store.refreshDayCompare()
      → ipc.chartDayCompare({ kpis, scopeFilter, scopeSel, cluster, days[] })
          → handleChartDayCompare (per hari: aggregateHour → lipat ts ke hour-of-day 0–23)
      ← dayCompareDataMap: Record<kpiId, DayCompareData>
  → DayCompareChart (LineChart, 1 Line per hari, palette CHART_PALETTE)
```

**Catatan implementasi:**
- Backend me-**reuse `aggregateHour`** per window hari (`[dayStart, dayEnd)` lokal, DST-safe via
  `dayEndOf`), lalu memetakan tiap `ts` ke `new Date(ts).getHours()`. Asumsi data **hourly**
  (satu baris/jam) — sama seperti seluruh app; jika ada >1 ts per (hari, jam) maka "last wins".
- Filtering cluster/scope **identik** dengan overlay (lewat `buildCtx`/`whereClause`), jadi hasilnya
  konsisten dengan B/A Overlay untuk window yang sama.
- Helper waktu baru di `src/utils/timeRange.ts`: `dayStartOf`, `dayEndOf`, `dayLabel`, `enumerateDays`.
- State store baru: `selDays: number[]` (day-start epoch-ms) + `dayCompareDataMap` + action `setSelDays`.
- Tipe baru: `DayCompareData` / `DayCompareDataMap` (`src/types/index.ts`).

---

## 21. Cluster Membership Exact-Match & "Outside Cluster" (v1.2.0)

**File:** `electron/duckdb-handler.ts` (`handleParse`, `buildCellListIndex`, `handleExportRaw`).

**Masalah lama:** `lookupClusters` memakai rantai fallback `byCompound → byCellId → byEnodebId →
byNeName → rowCluster`. Karena **Local Cell ID tidak unik secara global**, cell yang **tidak ada
di Cell List** ikut "nyangkut" ke cluster milik cell lain ber-`cell_id` sama (atau diwariskan dari
cell sebelah pada eNodeB yang sama). Akibatnya kolom `Cluster_1..N` di Export Raw & agregasi KPI
salah mengelompokkan cell di luar cluster.

**Perilaku baru — keanggotaan cluster = exact match:**

| Sumber | Kunci match (saat Cell List dimuat) | Tidak cocok → |
|--------|--------------------------------------|----------------|
| File **Cell** | `byCompound` = `eNodeB ID + Local Cell ID` **persis** | `outside cluster` |
| File **eNodeB** | `byEnodebId` (eNodeB ID) / `byNeName` (NE Name) | `outside cluster` |

- Fallback `byCellId` (per Local Cell ID) **dihapus** dari `buildCellListIndex`. `lookupClusters` juga
  dihapus (logika di-inline di `handleParse`).
- Kolom `cluster` CSV counter (`rowCluster`) hanya dipakai bila **tidak ada Cell List** sama sekali.
- Konstanta `OUTSIDE_CLUSTER = 'outside cluster'`.

**Dampak (sesuai pilihan: berlaku di Export Raw + agregasi KPI):**
- **Agregasi/Chart KPI:** cell/eNodeB outside → `entity_cluster = 'outside cluster'` (satu bucket),
  muncul sebagai chip di `ClusterFilterBar` & baris di tabel KPI. Karena diberi cluster `outside
  cluster` via `addCellCluster`, ia juga ikut path JOIN `cell_clusters` saat `hasMultiCluster`.
- **Export Raw Data:** entity outside → **semua** kolom `Cluster_1..N` diisi `Outside Cluster 1`,
  `Outside Cluster 2`, … (`handleExportRaw`, dideteksi via `cls === [OUTSIDE_CLUSTER]`).

> **⚠️ Implikasi:** jika Cell List Anda mendefinisikan cluster **hanya di level eNodeB** (baris tanpa
> Local Cell ID spesifik), cell-cell pada eNodeB itu kini menjadi `outside cluster` karena tak ada
> pasangan `eNodeB ID + Local Cell ID` yang persis. Cell List harus mencantumkan tiap cell secara
> eksplisit agar masuk cluster. (Trade-off yang dipilih demi menghentikan absorpsi keliru.)

---

## 22. Chart Layout — Kolom & Resize Kartu (v1.2.0)

**File:** `src/components/KPIChart.tsx` (semua state lokal di komponen, **session-local** seperti `yFit` — belum dipersist).

**Toolbar:**
- **`ColumnsToggle`** — `1 Kolom` ↔ `2 Kolom` (default `1`). State `cols: 1 | 2`. Mengatur lebar default
  panel yang **belum** di-resize: 1-kolom → `flex: 1 1 100%`; 2-kolom → `flex: 1 1 calc(50% - 6px)`.

**Resize kartu (bebas 2 arah):**
- Tiap panel kini **kartu** (`border` + `borderRadius`) di kontainer `flex-wrap` (`alignItems/alignContent:
  flex-start`, `gap: PANEL_GAP`).
- Handle `◢` di **sudut kanan-bawah**; `onPointerDown` membaca `getBoundingClientRect()` sebagai titik
  awal lalu memasang listener `pointermove`/`pointerup` di `window` (tahan walau pointer keluar handle).
- Hasil disimpan di `sizes: Record<panelId, { w, h }>` (px). Saat di-resize: `flex: 0 0 auto; width: w`.
  Tinggi selalu eksplisit (`h ?? PANEL_DEFAULT_H`) agar handle bisa ubah tinggi bebas.
- **Klik-ganda** handle → `onResetSize` (hapus entri → kembali mengikuti layout kolom + tinggi default).
- Konstanta: `PANEL_DEFAULT_H=320`, `PANEL_MIN_W=280`, `PANEL_MIN_H=180`, `PANEL_GAP=12`.
- Panel yang sudah di-pin lebarnya tetap px saat toggle kolom diubah; reset (klik-ganda) mengembalikannya
  mengikuti layout. Recharts `ResponsiveContainer` mengikuti ukuran kartu otomatis.

---

## 23. Timeline + B/A Bands — Konsolidasi 2 Mode Chart (v1.2.0)

**File:** `src/components/KPIChart.tsx` (`TimelineChart`), `src/store/useAppStore.ts`.

Mode chart kini **hanya 2**: **Timeline** (default) & **Day Compare**. Mode "B/A Overlay"/"B/A Timeline"
yang terpisah **dihapus**; framing B/A-nya **dilebur ke dalam Timeline**:

- `ChartMode = "timeline" | "dayCompare"` (nilai `"overlay"` dibuang). Default `calculate()` →
  `"timeline"` lalu langsung `refreshTimeline()`.
- **Timeline** = **satu garis agregat** seluruh scope (mengikuti filter cluster/scope) sepanjang
  `timelineRange` (awal→akhir data). `handleChartTimeline` kini me-**reuse `aggregateHour`** dan
  mengembalikan **satu dataset** (bukan lagi per-entity).
- **Warna garis ikut periode Before/After** (mengikuti range **sidebar** `beforeRange`/`afterRange`):
  segmen di jendela Before berwarna `rc.chartA`, di After `rc.chartB`, sisanya **netral** (`rc.text`).
  Diterapkan via **gradient stroke horizontal** (`<linearGradient>`) dengan *hard stop* di tepi tiap
  jendela. Karena gradient memakai `objectBoundingBox` dan garis membentang persis `domMin..domMax`,
  offset stop = `frac(x) = (x - domMin)/(domMax - domMin)` selaras dengan sumbu waktu.
- Jendela B/A diambil dari sidebar via `dtWindow(beforeRange/afterRange)` (prop `beforeWin`/`afterWin`),
  **di-clamp** ke domain chart; update **live** saat range sidebar diubah (tanpa re-fetch — hanya
  re-render). Pita latar tipis (`ReferenceArea`, opacity 0.08) + garis batas `BEFORE`/`AFTER` memperkuat.
- **StatPill** `Before`/`After`/`Δ` (ringkasan agregat dari `displayOverlay`) tetap di header panel.
  Pipeline overlay **dipertahankan**: `handleQuery`/`buildOverlaySeries` mengisi `overlaySeries`, dan
  `chartOverlay`/`refreshOverlay` me-refresh `displayOverlay` saat filter cluster diganti (untuk pill).
- `Area`/`AreaChart` Recharts tak dipakai (di-drop); `ReferenceArea` + `<linearGradient>` dipakai.

> Toggle Y-axis (§19), 1/2 kolom & resize kartu (§22), serta filter cluster/scope tetap berlaku.
> Channel `kpi:chartOverlay` masih ada (kini hanya menyuplai angka ringkasan pill). Tiap panel pakai
> id gradient unik via `useId()` agar tak bentrok antar-panel.

---

## 24. Parse Inkremental — Cache Per-File (v1.3.2)

**File:** `electron/duckdb-handler.ts` (`fileParseCache`, `enrichCellFile`, `enrichEnodebFile`, `getFileParse`, `handleParse`).

**Masalah lama:** `handleParse` selalu `resetDb()` lalu **read_csv + enrich semua file** dari awal. Jadi
meng-upload ulang 1 dari 2 file counter memaksa kedua file di-parse ulang.

**Sekarang:** enrichment per-file dipisah & **di-cache** di memori:
- **Key cache:** OS path. **Validasi:** `mtimeMs` + `size` file (deteksi konten berubah) **dan**
  `cellListSig` (hash Cell List — assignment cluster bergantung padanya).
- `getFileParse()` mengembalikan hasil dari cache bila valid (skip `read_csv` + enrich), atau
  meng-enrich baru via `enrichCellFile`/`enrichEnodebFile` lalu menyimpannya (hanya jika `ok`,
  bukan error baca).
- `handleParse` lalu **meng-combine** hasil semua file: merge rows per key (**di-clone** agar objek
  cache tetap immutable terhadap mutasi merge + pewarisan eNodeB), union counter, replay
  `clusterContribs` → `addCellCluster`/`enbClusterSet`, lalu DDL + `insertRows` seperti biasa.
- Entri cache untuk file yang **tak lagi dirujuk** (dihapus/diganti) di-prune tiap parse.

**Catatan & batasan:**
- Yang dihemat = **read CSV + enrichment** (parse timestamp, resolve Cell, `numOrNull` per counter)
  untuk file tak berubah. DuckDB tetap di-`resetDb()` + di-`insertRows` ulang dari gabungan (skema
  union kolom bisa berubah saat file lain berubah) — jadi *insert* tetap jalan, *parsing* tidak.
- Mengubah **Cell List** meng-invalidasi seluruh cache file (sig berubah) → semua di-parse ulang
  (wajar: definisi cluster berubah). Mengubah file **counter** tidak menyentuh file lain.
- Cache menyimpan baris enriched di JS heap (selain salinan DuckDB) → pemakaian memori naik;
  trade-off yang disengaja demi parse inkremental. **(v1.9.0)** Dibatasi: hanya file dengan
  `rows × kolom ≤ CACHE_MAX_VALUES` (2 juta nilai) yang di-cache; file besar selalu di-parse
  ulang (log: "too large for the incremental-parse cache") agar heap tak tersandera (§32).

---

## 25. Multi-RAT — Cell KPI 4G / 5G / 2G (v1.5.0)

**File:** `electron/duckdb-handler.ts` (`detectSystem`, `parseCompoundCell`, `parseNrCell`,
`parse2gCellName`, `resolveCell`, `enrichCellFile`), mirror di `src/utils/cellParser.ts`.

Cell KPI CSV kini mendukung tiga teknologi. **Sistem dideteksi sekali per file** (`detectSystem`)
dari kolom identitas yang ada — bukan per-baris:

| Sistem | Kolom pemicu | `cell_name` | `enodeb_id` (join Cell List) | `cell_id` (join Cell List) |
|--------|--------------|-------------|------------------------------|----------------------------|
| **4G** | `Cell` (compound) | `Cell Name` | `eNodeB ID` | `Local Cell ID` |
| **5G** | `NRDUCELL` (compound) | `NR DU Cell Name` | `gNodeB ID` | `Cell ID` |
| **2G** | `GCELL` (compound) + kolom `LAC`/`CI` | `LABEL` (dari `GCELL`) | kolom `LAC` | kolom `CI` |

- **Prioritas deteksi:** `NRDUCELL` → 5G, `GCELL` → 2G, selain itu 4G (`Cell` compound atau
  fallback kolom terpisah seperti demo). 4G **tidak berubah**.
- **5G** (`NRDUCELL` contoh: `gNodeB Function Name=…, NR DU Cell ID=24, NR DU Cell Name=C_…,
  gNodeB ID=5149797, Cell ID=24`) di-parse mirip 4G; `gNodeB ID` & `Cell ID` jadi kunci join.
  Catatan: `cell_id` diambil dari **`Cell ID`**, bukan `NR DU Cell ID`.
- **2G** (`GCELL` contoh: `LABEL=E_GRT146MD1_CINTANAGARA_MD03, CellIndex=598, CGI=…`): `GCELL` hanya
  memasok **cell name** (`LABEL`); kunci join diambil dari **kolom terpisah** `LAC` (→ `enodeb_id`)
  dan `CI` (→ `cell_id`). `cell_type` di-set `2G`.
- **Invarian:** di semua sistem, kunci join Cell List tetap pasangan logis `enodeb_id + cell_id`,
  jadi seluruh pipeline hilir (cluster lookup `byCompound`, inheritance, agregasi, export) tak
  berubah. `NON_COUNTER` menambah `nrducell`/`gcell`/`lac`/`ci` agar kolom identitas itu tak
  diperlakukan sebagai counter.
- **eNodeB-level counter file** (`enrichEnodebFile`) tetap berbasis `eNodeB ID`/`NE Name` (4G);
  multi-RAT berlaku untuk file **Cell**.

---

## 26. Mode Raw-only — Auto-KPI tanpa Formula File (v1.6.0)

**File:** `src/utils/configFiles.ts` (`autoKpiFormulas`, `aggSql`, `AGG_OPS`, `deriveUnit`),
`src/store/useAppStore.ts` (`parseFiles`, `removeConfigFile`, `setKpiAgg`, `prevAggOf`),
`src/components/Sidebar.tsx` (dropdown operator per-KPI). Tipe baru di `src/types/index.ts`.

Formula KPI file kini **opsional**. Bila tidak diunggah, app mensintesis **satu KPI per kolom
counter** sehingga user bisa langsung Calculate dari data mentah.

- **`autoKpiFormulas(counterColumns, prevAgg?)`** — bikin `KpiFormula` per counter:
  `sql_formula = OP([counter])` (bracket di-quote aman oleh `autoQuoteFormula`), `kpi_id` di-sanitize
  dari nama kolom, `unit` dari suffix `(...)` nama. Jumlah KPI = jumlah counter (= jumlah chart yang
  bisa dibuat).
- **Operator agregasi per-KPI** — `AggOp = "SUM" | "AVG" | "MAX" | "MIN"` (default `AVG`). Field baru
  di `KpiFormula`: `auto?: boolean`, `counter?: string` (kolom sumber), `agg?: AggOp`. Dropdown di
  `Sidebar` (`AGG_OPS`) memanggil `setKpiAgg(kpiId, agg)` → rebuild `sql_formula` via `aggSql`.
- **Pemilihan default:** `parseFiles()` auto-pilih **15 KPI pertama** (`selKPIs`) agar tabel/chart
  ringan; semua tetap muncul di panel KPI sidebar.
- **Operator survive re-parse:** `prevAggOf(formulas)` memanen `counter → agg` yang sudah dipilih user
  sebelum re-parse, lalu diteruskan ke `autoKpiFormulas` agar tidak reset ke `AVG`.
- **Drop Formula file saat data sudah ter-parse** (`removeConfigFile("formula")`): rebuild auto-KPI
  **in-place** tanpa re-parse (grouping cluster independen dari formula); bila belum ter-parse →
  `formulas`/`selKPIs` dikosongkan dan menunggu.
- **Cluster grouping** tetap mengikuti Cell List bila ada; tanpa Cell List → satu cluster `All Cells`.

> Demo & file Formula eksplisit (`parseKpiFormulas`) tetap berfungsi seperti biasa — auto-KPI hanya
> jadi fallback saat `files.formula` kosong.

---

## 27. Export Raw Data — Stream CSV ke Disk (ada sejak v1.2.0; didokumentasikan v1.6.0)

**File:** `src/components/RawExportPage.tsx` (overlay UI), `src/components/Header.tsx` (tombol pembuka),
`electron/duckdb-handler.ts` (`handleExportRaw`), `electron/main.ts` (`kpi:openSaveDialog`).

Halaman overlay untuk meng-export **baris enriched** (satu baris per cell/eNodeB per **jam**, dengan
semua kolom counter yang ter-join) ke CSV, di-scope rentang hari pilihan. Di-buka via tombol
**"Export Raw Data"** di `Header` (`setRawExportOpen(true)`).

**Alur:**
```
RawExportPage (pilih source cell/enodeb + day range)
  → ipc.openSaveDialog(...)  → path target (native save dialog)
  → ipc.exportRaw({ startTs, endTs, source, filePath }, onProgress)
      → handleExportRaw (SELECT … WHERE ts ∈ [start,end) ORDER BY ts;
                         fs.createWriteStream, tulis per chunk 2000 baris,
                         emit kpi:exportProgress { progress, rowsWritten })
  ← ExportRawResult { rowCount, columns, filePath }
```

**Kolom export:**
- **Cell:** `Date`, `Hour` (0–23), `CellName`, `eNodeB_ID`, `CI`, lalu `Cluster_1..Cluster_N`,
  lalu **kolom KPI** (bila file Formula dimuat, v1.8.0 — lihat bawah), lalu semua counter
  (termasuk counter eNodeB yang **diwariskan** bila file eNodeB juga dimuat).
- **eNodeB:** `Date`, `Hour`, `eNodeB_ID`, `NE_Name`, `Cluster_1..N`, lalu kolom KPI, lalu counter.

**Kolom KPI (v1.8.0 — hanya bila file Formula KPI dimuat):**
- `RawExportPage` mengirim `kpis: s.formulas` via `ExportRawParams.kpis` **hanya** saat
  `files.formula` terisi (auto-KPI tidak diekspor — hanya duplikasi counter).
- Satu kolom per formula (header = `display_name`), posisi **sebelum** kolom counter.
  Berlaku untuk export hourly **maupun** busy-hour (filter `ts` orthogonal).
- Evaluasi **per baris**: `SELECT …, CAST((formula) AS DOUBLE) AS "__kpi_i" … GROUP BY ALL` —
  baris unik per entity+jam (dedup saat parse) ⇒ tiap grup tepat 1 baris, sehingga
  `SUM(a)/SUM(b)` dsb. terdegenerasi ke nilai baris itu sendiri.
- **Keamanan** = jalur `kpi:query`: `autoQuoteFormula` + `isSafeQuotedFormula` (§29); formula
  ditolak → kolom kosong. Formula yang merujuk counter **yang tak ada di tabel sumber** (mis.
  counter cell saat export eNodeB) juga → kolom kosong (bukan binder error yang menggagalkan
  seluruh export). `CAST AS DOUBLE` wajib: tanpa itu `COUNT(col)` + `GROUP BY ALL` + `ORDER BY`
  memicu crash native binding duckdb (0xC0000409, diverifikasi pada build ter-bundle).
- `N = state.maxClusterCols` (clamp **1..5**). Entity di luar semua cluster (`outside cluster`, §21)
  → **semua** kolom Cluster diisi `Outside Cluster 1..N` (jelas terlihat di export).

**Export Busy Hour (saat app dalam mode Daily → Busy Hour, §28):**
- `RawExportPage` menampilkan opsi **"Busy hour only"** (checkbox section "Granularity") hanya bila
  `granularity='daily' && dailyMode='busyHour'`. Aktif → export **1 baris per cell/eNodeB per hari**
  pada **network busy hour** hari itu; kolom `Hour` = jam peak. Kolom lain **identik** dengan export
  full-hourly.
- KPI acuan = `busyRef` (mirror `busyRefOf` store: `busyHourKpiId` → else KPI terpilih pertama →
  else formula pertama), diteruskan ke handler via `busyHour`/`busyHourKpi` (`kpi:exportRaw`).
- `handleExportRaw` me-reuse **`busyHoursForWindow`** (global per hari, MAX) atas tabel sumber
  (`scope='all'` untuk cell, `'enodeb'` untuk eNodeB; `cluster='all'`) lalu menambah `AND ts IN (...)`
  ke WHERE export (list kosong → `1 = 0`, cocok-nothing). Nama file dapat suffix `_busyhour`.

**Catatan:**
- Sumber dipilih hanya bila kedua jenis file (cell + eNodeB) dimuat; selain itu otomatis.
- `cell_counters` hanya menyimpan cluster **pertama**, jadi export memakai `state.cellClusterMap` /
  `state.enodebClusterMap` (daftar **lengkap** cluster per entity) untuk mengisi `Cluster_1..N`.
- Streaming langsung ke disk di main process → tak menahan seluruh dataset di memori renderer.
- `kpi:writeTextFile` (main.ts) terpisah dipakai untuk **export CSV per-chart** (dataset chart kecil,
  dibangun di renderer lalu ditulis sekali jalan).

---

## 28. Granularity Hourly/Daily & Busy Hour (v1.7.0)

**File:** `electron/duckdb-handler.ts` (`busyHoursForWindow`, `aggregateGlobalWindow`, `whereClause`
tsFilter, `handleQuery`, `handleChartTimeline`, helper `localDayStart`/`localDayEnd`/`enumLocalDays`),
`src/store/useAppStore.ts`, `src/components/Sidebar.tsx` (`GranularityPanel`, `Segmented`,
`DateHourRange` mode daily), `src/components/KPIChart.tsx` (`TimelineChart` x-axis daily). Tipe
`Granularity`/`DailyMode` di `src/types/index.ts`.

Menggulung data hourly → **daily**, dengan dua mode roll-up.

**Pilihan (sidebar, section "Granularity"):**
- **Hourly** (default) → perilaku lama persis, tak berubah.
- **Daily / Normal** → agregasi seluruh 24 jam tiap hari. Tabel Before/After identik dgn hourly
  (baris sama), date picker B/A jadi **level-hari**, chart Timeline jadi **1 titik/hari**.
- **Daily / Busy Hour** → dropdown **KPI acuan**; per hari dicari **jam peak** KPI acuan, lalu semua
  KPI diambil **hanya di jam itu**.

**Busy hour = network busy hour, global per hari, MAX** (sesuai keputusan desain):
- Untuk tiap hari lokal di window, `busyHoursForWindow` me-reuse `aggregateHour` (KPI acuan, agregat
  **scope-wide global** per jam), lalu argmax per hari → satu `ts` peak/hari. Selalu MAX (apa pun
  arah KPI). Hari tanpa data acuan tidak berkontribusi.
- Filter `tsFilter: number[]` (daftar `ts` peak) diteruskan ke `whereClause` → `WHERE ts IN (...)`
  (list kosong → `1 = 0`, cocok-nothing, bukan semua baris). Dipakai `aggregateEntity` (tabel),
  `aggregateHour`/`buildOverlaySeries` (pill B/A), `aggregateGlobalWindow` (chart per-hari).

**Tabel (tetap Before/After):** `handleQuery` menghitung busy-`ts` untuk window **Before** & **After**
terpisah (`cluster='all'`, menyamai tabel yang tak ter-filter cluster), lalu `aggregateEntity`
difilter ke busy-`ts`. `beforeHours`/`afterHours` jadi **jumlah hari** (= jumlah busy-jam).

**Chart (Timeline daily):** `handleChartTimeline` saat `granularity='daily'` me-loop hari
(`enumLocalDays`) lalu per hari memanggil `aggregateGlobalWindow` (Normal: seluruh hari; Busy Hour:
hanya busy-`ts` hari itu) → **1 titik/hari**, label = day-start `ts`. Renderer `TimelineChart`
memformat x-axis & tooltip sebagai tanggal (`fmtDay`) via prop `daily`. Band & gradient B/A tetap.
Busy hour untuk chart dihitung pada **cluster aktif** (`activeCluster`) — "global atas seleksi saat ini".

**Store:** state `granularity`/`dailyMode`/`busyHourKpiId`; `busyRefOf` me-resolve formula acuan
(id terpilih → else KPI terpilih pertama → else formula pertama; **boleh** KPI yang tak terpilih).
`calculate()` & `refreshTimeline()` mengirim `granularity`/`dailyMode`/`busyHourKpi`. Toggle
`setGranularity`/`setDailyMode`/`setBusyHourKpi` saat `appState='results'` **otomatis re-Calculate**
agar tabel & chart konsisten (efek samping: panel chart di-reset ke satu, `chartMode`→timeline,
`activeCluster`→all — karena `calculate()` mereset ini).

**Catatan & batasan:**
- Asumsi data **hourly** (1 baris/jam) seperti seluruh app; busy hour memilih satu epoch-jam/hari.
- Day Compare (§20) **tidak** terpengaruh granularity (tetap sumbu 0–23 per hari).
- Tabel memakai busy hour `cluster='all'`, chart memakai `activeCluster` → bisa beda jam saat sebuah
  cluster dipilih di chart (disengaja: "global atas konteks filter masing-masing").
- Mode IPC backward-compatible: field baru **opsional**; absen ⇒ jalur hourly lama.

---

## 29. Security Hardening — Formula Allowlist & IPC/Electron (v1.7.3)

**File:** `electron/duckdb-handler.ts` (`ALLOWED_FUNCS`, `isSafeQuotedFormula`, `kpiSelectExprs`,
`blockedKpiNames`, `finiteNum`/`safeWin`/`safeScope`, `resetDb`), `electron/main.ts`
(window-open/navigate lock, CSP, `writeTempFile`). Commit: `65e87b1`.

**Ancaman:** kolom `SQL Formula` pada Formula CSV (input user) dulu mengalir **tanpa modifikasi**
ke SQL DuckDB yang dieksekusi di main process (Node) → SQL arbitrer, termasuk fungsi
file/network DuckDB (`read_text`, `read_csv('https://…')` via httpfs) untuk baca file lokal /
eksfiltrasi data.

**Mitigasi berlapis:**
1. **Formula allowlist (`isSafeQuotedFormula`)** — garis pertahanan utama. Setelah
   `autoQuoteFormula` membungkus semua nama kolom dengan `"…"`, satu-satunya identifier polos
   tersisa haruslah nama fungsi → tiap-tiap harus ada di **`ALLOWED_FUNCS`**
   (`SUM, AVG, MIN, MAX, COUNT, NULLIF, COALESCE, ABS, ROUND, GREATEST, LEAST` —
   case-insensitive). `;` ditolak; sisa karakter non-identifier harus angka/aritmetika/kurung/
   koma/spasi. Formula gagal → `NULL AS kN` (KPI kosong, index `k${i}` terjaga) + warning log
   (`blockedKpiNames` di `handleQuery`). Dipakai `kpiSelectExprs` (semua jalur agregasi) dan
   (v1.8.0) `handleExportRaw`. **Jangan perlebar allowlist** — kebutuhan riil hanya agregasi
   dasar + aritmetika.
2. **`resetDb()`** — `SET autoinstall_known_extensions=false; autoload_known_extensions=false`
   (best-effort): blok vektor network httpfs. `read_csv_auto` core tak butuh extension, parse
   CSV tidak terpengaruh.
3. **Validasi input IPC** — tipe TIDAK dijamin lintas bridge: semua timestamp di-coerce via
   `finiteNum`/`safeWin` (throw bila non-finite) dan `scopeFilter` via `safeScope` (enum)
   **sebelum** interpolasi string SQL, di semua handler (`kpi:query`/`chartOverlay`/
   `chartTimeline`/`chartDayCompare`/`exportRaw`).
4. **Hardening Electron (`main.ts`)** — `setWindowOpenHandler(() => deny)` + `will-navigate`
   dikunci ke origin app (dev: `http://localhost:5173`, prod: `file://`); **CSP produksi** via
   `onHeadersReceived` (`default-src 'self'`; Google Fonts saja yang cross-origin; dev dibiarkan
   demi HMR); `writeTempFile` memakai `path.basename` (tolak traversal `../` keluar dir temp).

---

## 30. Filter Cluster pada Scope Cell (v1.8.0)

**File:** `electron/duckdb-handler.ts` (`handleParse` → `cellClusterIndex`),
`src/ipc/ipcClient.ts` (`ParseResult.cellClusterIndex`), `src/store/useAppStore.ts`
(state `cellClusterIndex`), `src/components/Sidebar.tsx` (filter di section Scope).

Saat scope = **cell**, daftar Cells bisa sangat panjang. Sidebar kini menampilkan
**"Filter by Cluster"** (MultiSelect + badge `clusterCellCounts`, hanya muncul bila >1 cluster)
di atas daftar Cells:

- Pilih ≥1 cluster → daftar **Cells** tersaring ke cell yang tergabung di cluster itu
  (irisan; cell multi-cluster muncul di tiap cluster-nya, termasuk bucket `outside cluster` §21).
  Seleksi **kosong = semua cluster** (tanpa filter).
- Tombol **All** pada daftar Cells bekerja atas opsi yang sedang tampil → alur cepat
  "proses KPI semua cell milik cluster X": pilih cluster di filter → klik All.
- Sumber data: `handleParse` membangun `cellClusterIndex` (`entity_cell → cluster[]`,
  union dari `cellClusterSet` per `enodeb_id|cell_id`) dan mengembalikannya di `ParseResult`;
  store menyimpannya (di-reset oleh `resetInputs`). State filter sendiri **session-local**
  di `Sidebar` (seperti `yFit`/ukuran panel §22), tidak dipersist.
- Filter ini murni **penyaring picker** — payload `kpi:query` tetap `scopeSel` (daftar cell
  terpilih); engine tidak berubah.

---

## 31. Security Hardening Lanjutan — Identifier, IPC File Path, CSV Export (v1.8.2)

**File:** `electron/duckdb-handler.ts` (`quoteIdent`, `csvEsc`, guard `handleParse`/`handleExportRaw`),
`electron/pathGuard.ts` (**baru**), `electron/main.ts` (otorisasi path dialog + guard read/write),
`src/components/KPIChart.tsx` (`csvEsc`), `src/App.tsx` (`esc`).

Melengkapi §29 (allowlist formula v1.7.3). Threat model tetap sama: **isi CSV yang dipilih user
adalah input tak tepercaya** (file bisa diterima dari kolega / diunduh). §29 mengunci kolom
`SQL Formula`; §31 menutup **tiga vektor bersaudara** yang tersisa.

### 1. Injeksi SQL via nama kolom header CSV (utama)

Nama counter diambil dari **header CSV** (`readCsv` → `Object.keys`) dan dulu disisipkan mentah ke
DDL/SELECT DuckDB dibungkus `"…"` **tanpa escape**. Karena `conn.exec` mengeksekusi banyak statement
dipisah `;` (dipakai sendiri di `resetDb`), sebuah header seperti
`x" DOUBLE); COPY (SELECT …) TO 'C:/…/Startup/pwn.bat'; --` bisa keluar dari kutip identifier dan
menjalankan SQL arbitrer di **main process (Node)** — mis. `COPY … TO` menulis file lokal (persistence),
`read_text`/`ATTACH` membaca file lokal. Mematikan httpfs (§29) **tidak** memblok fungsi file lokal inti ini.

- **Fix:** `quoteIdent(name)` menggandakan setiap `"` di dalam nama (`"` → `""`), dipakai di
  `createTable` (DDL) dan `selectList` **Export Raw**. Payload jadi **satu nama kolom literal** —
  tak ada jeda statement.
- **Verifikasi:** integration test terhadap **engine DuckDB asli** membuktikan builder lama menulis
  file `COPY` (kerentanan tereproduksi) sementara builder baru memblokirnya; nama counter sah
  (spasi/titik/unit `(ms)`/hyphen `L.E-RAB`) round-trip **byte-identik** + agregat tetap jalan.
- Nilai **data** tak pernah jadi masalah — `insertRows` memakai parameter `?` (bukan interpolasi).

### 2. IPC baca/tulis file path tanpa batas

`kpi:readTextFile`, `kpi:writeTextFile`, `handleExportRaw`, dan `kpi:parse` dulu menerima **path apa
pun** dari renderer. Sendirian butuh XSS renderer untuk dieksploitasi (tak ada `dangerouslySetInnerHTML`),
tapi menghapus lapisan pertahanan: satu celah renderer → filesystem penuh.

- **Fix:** `electron/pathGuard.ts` — `authorizePath(p)` dipanggil pada **setiap hasil dialog**
  (`kpi:openFileDialog`/`kpi:openSaveDialog`) dan pada temp file demo (`writeTempFile`); path
  di-canonicalize via `path.resolve` (Set). `assertAuthorizedPath(p)` menggerbangi keempat sink di
  atas → renderer terkompromi tak bisa membaca `id_rsa` atau menulis `.bat` ke folder Startup.
- Alur sah tak berubah: config CSV & counter file selalu lewat `openFileDialog`; export lewat
  `openSaveDialog`; demo lewat `writeTempFile` (diotorisasi). Diverifikasi dengan menjalankan modul
  `pathGuard` terkompilasi (path tak-dipilih ditolak; path dipilih diizinkan, termasuk normalisasi
  `..`/backslash).

### 3. Spreadsheet formula-injection pada CSV export

Nama cell/eNodeB/cluster berasal dari isi CSV. Sel export yang diawali `= + - @` (atau tab/CR) bisa
dieksekusi Excel/Sheets saat file dibuka.

- **Fix:** ketiga fungsi escape CSV (`csvEsc` di `handleExportRaw` main + `KPIChart`, `esc` di `App`)
  memberi prefiks `'` untuk sel semacam itu **kecuali** ia angka finite (mis. counter negatif `-5`
  dibiarkan utuh) via `Number.isFinite(Number(s))`.

> **Sisa risiko (belum ditutup):** tak ada lagi yang menonjol dari trio ini. Guard `kpi:parse` (poin 2)
> juga menutup potensi info-disclosure via path CSV sembarang yang sebelumnya ditandai. Jangan
> memperlebar `ALLOWED_FUNCS` (§29) atau melewati `quoteIdent`/`assertAuthorizedPath` di jalur baru.

---

## 33. Hardening Distribusi — Runtime, Installer & Permukaan Renderer (v1.10.0)

**File:** `electron/main.ts`, `electron/preload.ts`, `index.html`, `src/main.tsx`,
`src/ipc/ipcClient.ts`, `src/types/index.ts`, `src/components/{Sidebar,KPIChart,RawExportPage}.tsx`,
`electron-builder.yml`, `scripts/checksums.cjs` (**baru**), `SECURITY.md` (**baru**).

§29 dan §31 mengunci jalur **data** (isi CSV → SQL → file). §33 menutup sisi lain: **runtime dan
cara aplikasi didistribusikan**. Audit mengonfirmasi app tidak punya client jaringan, server,
`child_process`, `shell.openExternal`, `autoUpdater`, maupun `eval` — jadi ia tidak bisa "menelepon
pulang" atau menerima koneksi masuk. Yang tersisa adalah tujuh celah berikut.

### 1. Electron 31 → 43 (EOL runtime)

Electron 31 (Chromium 126) sudah **end-of-life** — ±1 tahun CVE Chromium tanpa patch, di proses
yang sama dengan preload IPC bridge. Dinaikkan ke **Electron 43.2.0** (Chromium 150, Node ABI 148).
**Konsekuensi operasional:** ABI native berubah ⇒ `npm run rebuild` wajib (lihat §5), kalau tidak
app gagal start.

> **⚠️ Blocker C++20 — `/std:c++17` wajib di-patch (v1.10.0).** Upgrade ini **gagal build** pada
> percobaan pertama. Header Node milik Electron menentukan C++ standard lewat `common.gypi`:
>
> | Electron | flag di `common.gypi` |
> |----------|------------------------|
> | 31.7.7 | `-std:c++17` |
> | 43.2.0 | **`-std:c++20`** |
>
> DuckDB 1.4.4 membawa **ICU 66** yang tidak C++20-clean — `icu_66::Measure::operator==` jadi
> ambigu karena aturan *rewritten operator* C++20 (jejaknya di log: `[synthesized expression
> 'y == x']`). DuckDB 1.4.4 sudah rilis terbaru, jadi menaikkan versi bukan jalan keluar.
>
> **Fix:** `"/std:c++17"` ditambahkan ke `msvs_settings.VCCLCompilerTool.AdditionalOptions` di
> `node_modules/duckdb/binding.gyp`. Ini bekerja karena `AdditionalOptions` dari binding.gyp
> ditempel **setelah** flag common.gypi di `.vcxproj` yang dihasilkan
> (`/Zc:__cplusplus -std:c++20 /Zm2000 /bigobj /GR /std:c++17`) dan di MSVC **flag `/std:` terakhir
> yang menang**. Diverifikasi end-to-end: modul benar-benar ter-`require` dan menjalankan
> DDL/INSERT/agregat di dalam main process Electron 43.
>
> Patch ini **ikut di `patches/duckdb+1.4.4.patch`** bersama patch `fmt` lama (§5) — regen dengan:
> `npx patch-package duckdb --include '(format\.h|binding\.gyp)$'`. Tanpa patch ini, build di PC
> lain akan gagal dengan error ICU yang sama.

> **⏱️ Biaya build:** link DuckDB memakai `WholeProgramOptimization` + `/LTCG:INCREMENTAL` (default
> konfigurasi Release node-gyp). LTCG menunda code generation ke tahap link, jadi `link.exe`
> mengoptimasi seluruh program (±366 unit translasi + ICU) dalam **satu** proses — terukur di mesin
> dev: **±9 GB RAM** dan ±50 menit CPU hanya untuk tahap link. Ini murni biaya **build-time**, tidak
> berpengaruh ke RAM aplikasi saat dipakai (app dibatasi `memory_limit` DuckDB, §32). Kalau mesin
> build kekurangan RAM, `WholeProgramOptimization: false` + `/LTCG:OFF` memangkasnya drastis dengan
> tukar-guling sedikit performa runtime.

### 2. Installer tak bertanda tangan (risiko distribusi terbesar)

Installer yang tidak ditandatangani **tidak bisa dibedakan dari salinan yang sudah disisipi
payload**. Ini vektor paling nyata untuk "app saya jadi backdoor di PC orang": bukan lewat bug di
kode, tapi lewat .exe yang diganti di tengah jalan. `electron-builder.yml` kini sudah dikonfigurasi
untuk signing (`signingHashAlgorithms: sha256` + timestamp RFC3161), sertifikat diambil dari env
(`CSC_LINK`/`CSC_KEY_PASSWORD`) sehingga tak pernah masuk git. Selama sertifikat belum ada,
`npm run checksums` menulis `release/SHA256SUMS.txt` — **publikasikan hash lewat kanal berbeda dari
installernya** (wiki/chat/email), karena file hash yang menempel di share yang sama bisa ikut
diganti. Detail: `SECURITY.md`.

### 3. Direktori instalasi bisa ditulis user (`perMachine`)

Default NSIS electron-builder adalah per-user → `%LOCALAPPDATA%\Programs\…`, yang bisa ditulis
**proses apa pun milik user itu, tanpa elevasi**. Karena `app.asar` dan `duckdb.node` (unpacked)
di-load setiap peluncuran, itu memberi malware biasa slot persistensi yang berjalan memakai nama &
ikon aplikasi ini. Kini `perMachine: true` (Program Files, butuh token admin) +
`allowToChangeInstallationDirectory: false` (kalau user boleh mengarahkan balik ke folder
user-writable, masalahnya kembali).

### 4. Google Fonts → font ter-bundle

`index.html` dulu menarik IBM Plex dari `fonts.googleapis.com` **setiap peluncuran**: bocornya
telemetri pemakaian ke pihak ketiga, ketergantungan internet (jaringan telco/OT umumnya tertutup),
dan konten remote di renderer ber-privilege. Diganti `@fontsource/ibm-plex-{sans,mono}`, di-import
di `src/main.tsx`, subset **latin saja** (7 file / 144 KB — versi semua-subset 40 file / 514 KB).
Vite meng-emit `.woff2` ke `dist/` dan menulis ulang URL-nya ⇒ paket sepenuhnya self-contained.

### 5. CSP yang mungkin tak pernah aktif

CSP produksi dulu **hanya** dikirim lewat `onHeadersReceived`, yang bukan pembawa andal untuk
dokumen `file://` (dan app terpaket dimuat via `file://`) — artinya produksi berpotensi berjalan
**tanpa CSP sama sekali**. Kini policy dideklarasikan di **dua** tempat: `<meta http-equiv>` di
`index.html` (yang otoritatif) **dan** header di `main.ts`. Karena semua aset sudah lokal, policy
jadi `'self'` murni tanpa origin remote, ditambah `object-src 'none'`, `base-uri 'none'`,
`form-action 'none'`, `frame-src 'none'`. `connect-src 'self'` = renderer terkompromi tak punya
kanal keluar untuk eksfiltrasi.

### 6. `will-navigate` mengizinkan semua `file://`

Dulu produksi menerima **`file://` apa pun**. Renderer yang bermasalah bisa menavigasi ke file lokal
sembarang; bila file itu HTML (mis. yang sudah didrop attacker), ia dimuat **dengan preload bridge
menempel** — mempromosikan bug renderer jadi akses filesystem. Kini allowlist tepat **satu URL**
(`appIndexUrl()` via `pathToFileURL`).

### 7. Opsi dialog dikirim mentah dari renderer

Hasil dialog **menjadi path terotorisasi** (`pathGuard`, §31), jadi siapa yang mengontrol tampilan
dialog ikut mengontrol apa yang diotorisasi user. Dulu `options` diteruskan apa adanya ke
`dialog.showOpenDialog`, sehingga renderer terkompromi bisa membuka picker berjudul
"Select Cell List" yang `defaultPath`-nya sudah berada di `C:\Users\…\.ssh` — sekali user menekan
OK, private key itu terbaca lewat `kpi:readTextFile`.

Kini renderer hanya menyebut **peran file**, main process yang menentukan judul/filter/direktori:

| Channel | Payload lama | Payload baru |
|---------|--------------|--------------|
| `kpi:openFileDialog` | `Electron.OpenDialogOptions` | `kind: 'counter' \| 'cellList' \| 'formula'` |
| `kpi:openSaveDialog` | `Electron.SaveDialogOptions` | `kind: 'rawExport' \| 'chartExport'`, `suggestedName?` |

`suggestedName` hanya **hint**: `safeCsvName()` mereduksinya ke basename polos berekstensi `.csv`
(karakter ilegal Windows di-strip, direktori dibuang) ⇒ dialog selalu terbuka di lokasi default OS,
bukan yang dipilih renderer. Tipe `FileDialogKind`/`SaveDialogKind` di `src/types/index.ts`.

### 8. `kpi:writeTempFile` tanpa batasan nama

Traversal sudah diblok sejak §29 (`path.basename`), tapi nama file masih bebas — renderer bisa
menaruh byte apa pun di `%TEMP%\kpi-monitor\` dengan nama `.bat`/`.dll` sebagai tempat singgah
payload tahap dua. Kini memakai `safeCsvName()` yang sama ⇒ hanya `*.csv`.

### 9. Toolchain build ikut terpaket

`duckdb` membawa `node-gyp` → `cacache` → `tar` di dalam paketnya (sumber **semua** temuan
`npm audit` di dependency produksi: 6 high + 1 critical). Semuanya build-time; tak satu pun
di-`require` saat runtime, tapi electron-builder tetap memaketkannya. `files` di
`electron-builder.yml` kini mengecualikan `node_modules/duckdb/node_modules/**`, `src/`, `test/`,
dan intermediate `build/` (`*.obj`, `*.lib`, …). `@mapbox/node-pre-gyp` — satu-satunya dependency
duckdb yang **memang** dipakai saat runtime oleh `lib/duckdb-binding.js` — ter-hoist ke
`node_modules/` top-level jadi tidak ikut terkecualikan.

### 10. Dependency tak terpakai dihapus

`localforage` dan `electron-store` terdaftar di `dependencies` tapi **tidak pernah di-import**
(diverifikasi dengan grep atas seluruh `src/` + `electron/`). Keduanya dihapus; `electron-store`
juga dikeluarkan dari `rollupOptions.external` di `vite.config.ts`. §2 dan §16 yang menyebut
localforage sebagai cache config sudah dikoreksi — persistensi config memang tidak pernah ada.

> **Sisa risiko yang tak bisa ditutup dengan allowlist:** CSV tetap diumpankan ke parser CSV
> **native** DuckDB, dan `duckdb.node` berjalan di main process dengan privilege Node penuh. Bug
> memory-safety di sana = RCE tanpa penghalang di level JavaScript. Mitigasi satu-satunya: jaga
> `duckdb` tetap ter-update (`npm outdated duckdb`). Lihat `SECURITY.md` §1.

---

## 34. Uji Regresi Batas Keamanan + CI (v1.10.1)

**File:** `electron/security.ts` (**baru**), `electron/security.test.ts` (**baru**),
`electron/pathGuard.test.ts` (**baru**), `src/utils/csvExport.ts` (**baru**),
`src/utils/csvExport.test.ts` (**baru**), `vitest.config.ts` (**baru**),
`.github/workflows/ci.yml` (**baru**).

**Masalah:** seluruh hardening §29/§31/§33 bertumpu pada segelintir fungsi — dan **tak satu pun
punya test**. 17 test yang ada semuanya di `src/utils/` (parser CSV & validasi format); tidak ada
yang menyentuh `isSafeQuotedFormula`, `quoteIdent`, `autoQuoteFormula`, `assertAuthorizedPath`,
`safeCsvName`, atau `csvEsc`. Lebih buruk, §31 dan §32 **mengklaim** verifikasi terhadap engine
DuckDB asli, tapi integration test itu tak pernah ter-commit — jadi klaimnya tak bisa diulang
siapa pun. Satu refactor di `duckdb-handler.ts` bisa membuka kembali lubang SQL injection tanpa
ada yang berbunyi.

### Konsolidasi jadi satu permukaan teruji

`electron/security.ts` mengumpulkan **semua** primitif sanitasi main process — `sqlStr`,
`quoteIdent`, `autoQuoteFormula`, `isSafeQuotedFormula`/`ALLOWED_FUNCS`, `finiteNum`/`safeWin`/
`safeScope`, `csvEsc`, `safeCsvName`. Modul ini **wajib tetap murni** (tanpa import `electron`,
tanpa I/O) supaya bisa diuji tanpa runtime Electron — dan itu pula yang membuat CI bisa menjaganya
tanpa DuckDB.

`src/utils/csvExport.ts` menyatukan **tiga salinan byte-identik** escaper CSV (dulu di `KPIChart`,
di dalam handler export `App`, dan di main process). Duplikasi logika keamanan adalah cara sebuah
perbaikan diam-diam kembali bocor: satu salinan ditambal, dua lainnya tetap berlubang. Main process
tetap punya salinannya sendiri (tak bisa import dari `src/`), jadi keduanya harus dijaga selaras —
tercatat di komentar kedua file.

### Cakupan test: 17 → **69**

Test ditulis sebagai **rekaman threat model**, bukan sekadar rekaman kode — tiap blok menyebut
serangan yang dicegahnya: payload header CSV `x" DOUBLE); COPY … TO 'pwn.bat'; --`,
`read_text('…/id_rsa')`, subquery, kurung tak seimbang, dollar-quoting `$$`, escape string `e''`,
desync batas kutip, DDE `=cmd|' /c calc'!A0`, traversal `../../Startup/run.csv`, dan otorisasi
path yang **per-file, bukan per-folder**.

Dua perilaku mengejutkan ikut dipatok agar perubahan berikutnya menjadi keputusan sadar:
- `finiteNum(null)` → `0` (bukan throw), karena `Number(null) === 0`. Tak berbahaya — 0 adalah
  batas timestamp yang sah dan tak mengubah bentuk SQL — tapi tak sesuai dugaan.
- `csvEsc('+1')` → `'+1'` **tanpa** prefiks, karena pengecualian angka. Justru aman: nilai yang
  parse sebagai angka finite tak bisa sekaligus membawa payload formula.

### Pengerasan yang ketahuan saat menulis test

`isSafeQuotedFormula` dulu **meloloskan** `1 --`. Tak bisa mengeksekusi apa pun (semua keyword
tetap tertolak), tapi `-`, `/`, `*` semuanya aritmetika yang sah, sehingga `--` atau `/* */`
lolos cek karakter dan mengomentari sisa `SELECT` yang dihasilkan — satu formula buruk
menggagalkan seluruh query. Komentar tak punya kegunaan sah di formula KPI ⇒ ditolak langsung.

### CI (`.github/workflows/ci.yml`)

Berjalan di setiap PR & push ke `main`: `npm ci` → typecheck renderer → typecheck main →
`npm test` → `vite build` → dua asersi bundel.

**`npm run rebuild` sengaja TIDAK ada di CI.** Kompilasi DuckDB butuh ±9 GB RAM untuk tahap link
LTCG dan ±50 menit CPU (§33.1); runner standar GitHub akan timeout atau thrashing. Justru karena
itu logika keamanan dipindah ke fungsi murni — batasnya bisa diverifikasi tiap PR tanpa DuckDB.

Dua asersi bundel menjaga hal yang tak terlihat oleh typecheck maupun unit test:
1. **Tidak ada aset remote** di `dist/` — kalau `<link>` ke Google Fonts kembali, itu callout
   per-peluncuran ke pihak ketiga dari renderer yang memegang preload bridge (§33.4).
2. **Meta tag CSP masih ada** di `dist/index.html` — inilah yang benar-benar memberlakukan policy
   untuk dokumen `file://`; hilangnya berarti produksi diam-diam berjalan tanpa CSP (§33.5).

Keduanya diuji negatif secara lokal (sengaja disuntik regresi → asersi gagal seperti seharusnya).

> `vitest.config.ts` dipisah dari `vite.config.ts` karena `vite-plugin-electron-renderer` menulis
> ulang builtin Node (`path`, `fs`) jadi shim renderer — menyeretnya ke test membuat
> `electron/security.ts` gagal saat import ("require is not defined"). Config test juga yang
> memasukkan `electron/**/*.test.ts`; tanpa itu, separuh kode yang berjalan dengan privilege Node
> penuh tak akan pernah terjaring.

---

## 32. Streaming Parse — Fix Out-of-Memory pada Raw Data Besar (v1.9.0)

**File:** `electron/duckdb-handler.ts` (`importCsv`, `stageRows`, `enrichCellFile`/`enrichEnodebFile`
chunked, `buildCellMergeSql`/`buildEnodebMergeSql`, `getFileParse`, `handleParse`, `resetDb`),
`electron/main.ts` (heap V8).

**Masalah:** upload raw data besar membuat app crash "out of memory". Pipeline lama menahan
3–4 salinan dataset di JS heap sekaligus (heap V8 main process default ~4 GB):
(1) `readCsv` mematerialisasi seluruh CSV sebagai array objek JS (semua string, salinan terbesar);
(2) `rowsMap` enriched penuh per file; (3) `fileParseCache` menahan salinan enriched permanen
tanpa batas; (4) combine di `handleParse` meng-clone semua baris lagi.

**Arsitektur baru (semua salinan besar pindah ke DuckDB native, spillable):**

```
importCsv:   CREATE TEMP TABLE raw_import AS SELECT row_number() AS __rn, *
             FROM read_csv_auto(path, all_varchar=true)      ← CSV tak pernah jadi array JS
loop chunk:  SELECT * FROM raw_import WHERE __rn ∈ (a, b]    ← ~2 juta nilai per chunk
             → enrich per-baris di JS (parseTimestamp/resolveCell/numOrNull — logika lama utuh)
             → stageRows: chunk → temp CSV → INSERT INTO stg_cell_i SELECT read_csv(...)
merge SQL:   CREATE TABLE cell_counters AS WITH g AS (GROUP BY key:
               arg_min({'v':meta}, seq)  = meta baris pertama,
               arg_max({'v':cnt}, seq) FILTER (file punya kolom) = last-wins TERMASUK NULL,
               MAX(CASE …) set-flag      = bedakan "di-set NULL" vs "tak pernah di-set")
             SELECT … CASE flag THEN val ELSE eh.cnt END      ← pewarisan eNodeB per jam
             FROM g LEFT JOIN eh (enodeb_counters per enodeb_id + floor-hour)
```

- **Semantik identik** dengan combine JS lama — dedup dalam file (baris terakhir menang), merge
  antar-file per counter (file terakhir yang PUNYA kolom menang walau nilainya NULL), pewarisan
  hanya untuk counter yang tak pernah di-set file cell. Diverifikasi integration test end-to-end
  terhadap engine DuckDB asli (fixtures multi-file + dup key + null-overwrite + multi-cluster +
  outside cluster + cache round-trip + export raw).
- **`stageRows` via temp-CSV** (`SPILL_DIR`): `read_csv(columns={eksplisit}, allow_quoted_nulls=false)`
  — unquoted kosong = NULL, `""` = string kosong; ~8× lebih cepat dari multi-VALUES parameterized
  (terukur 5,7 dtk vs 43 dtk per 100k×65). `seq` global monoton = urutan upload, kunci last-wins.
- **Cache §24 dibatasi** `CACHE_MAX_VALUES` (2 juta nilai): file besar tidak di-cache (re-parse
  saat re-upload file lain — trade-off sadar; file kecil tetap inkremental).
- **`resetDb`:** `SET memory_limit` ≈ ½ RAM + `SET temp_directory` → agregasi/import besar spill
  ke disk. DB tetap `:memory:` — tidak ada data persisten antar sesi; file spill dibersihkan DuckDB.
- **`main.ts`:** `v8.setFlagsFromString('--max-old-space-size=…')` (½ RAM, clamp 4–16 GB) —
  belt-and-suspenders; `app.commandLine js-flags` TIDAK mempan untuk main process.
- **Hasil ukur** (300k baris × 60 counter, 170 MB): parse 52 dtk; heap JS puncak < 600 MB dan
  selesai bahkan saat heap dibatasi 768 MB. Pipeline lama: ratusan detik + beberapa GB heap → OOM.
- **Keamanan:** nama kolom tetap lewat `quoteIdent` di union/merge/staging DDL; nilai lewat CSV
  escape RFC 4180 (`stageCsvVal`) — tidak ada interpolasi nilai ke SQL. Path CSV tetap digerbangi
  `assertAuthorizedPath` (§31).

---

## 35. Jenis Chart pada Timeline B/A — Line / Bar / Area (v1.11.0)

**File:** `src/components/KPIChart.tsx` (`ChartType`, `ChartTypeSelect`, `TimelineChart`, `KPIChart`).

Chart **Timeline** (§23 — garis agregat dengan framing Before/After) sebelumnya selalu berupa
garis. Kini tiap panel punya dropdown **Line / Bar / Area** di header, di sebelah pemilih KPI.

- **Cakupan:** hanya mode **Timeline**. **Day Compare (§20) tetap line-only** — mode itu
  menggambar satu seri per hari terpilih, dan bar akan memecah band tiap jam menjadi N batang
  tipis yang tak terbaca.
- **Penyimpanan:** state lokal komponen `types: Record<panelId, ChartType>` di `KPIChart`,
  se-lifetime dengan `sizes` (§22) & `yFit` (§19) — **session-local, tidak dipersist**, dan
  **store tidak tersentuh** (`chartPanels` tetap `{ id, kpiId }`).
- Recharts `LineChart` → **`ComposedChart`** hanya di `TimelineChart`; `DayCompareChart` tetap
  `LineChart`. Seluruh anak elemen lama (`CartesianGrid`/`XAxis`/`YAxis`/`Tooltip`/`ReferenceArea`)
  bekerja tanpa perubahan.

### Dua cara pewarnaan B/A — konsekuensi geometri mark

Pewarnaan periode (§23) memakai **gradient stroke horizontal** yang bekerja **hanya karena garis
adalah satu path yang membentang persis `domMin..domMax`**, sehingga offset `objectBoundingBox`
selaras dengan sumbu waktu.

| Mark | Mekanisme warna |
|------|-----------------|
| **Line / Area** | gradient stroke lama (Area + `fill` gradient yang sama, `fillOpacity 0.1`) |
| **Bar** | **`<Cell>` flat per titik** via `colorAt(t)` — chartA/chartB/netral |

`<Bar>` adalah satu `<rect>` per titik: gradient yang sama akan dipadatkan ke dalam **tiap bar
masing-masing** sehingga semua bar keluar sebagai pelangi mini yang identik dan framing B/A hilang.
`colorAt` juga lebih literal — satu bar, satu periode.

### Spesifikasi mark

- Bar: `maxBarSize={24}` + `radius={[4,4,0,0]}` (ujung membulat, alas rata di baseline).
  Lebar bar **tak perlu di-set manual**: walau XAxis `type="number"`, Recharts mengisi
  `categoricalDomain` untuk sumbu kategorikal bertipe number, sehingga band size diambil dari
  jarak antar-titik data yang sebenarnya. Data padat → bar menipis dengan wajar.
- Area: fill ~10% opacity (wash, bukan blok pekat). Line: tetap 2px.

### Batasan yang disengaja

**Bar + Auto-fit dimatikan** (lihat §19). Konsekuensinya: untuk KPI ber-rentang sempit
(availability 98–99%), bar dari nol akan tampak **rata semua** — itu rendering yang jujur, bukan
bug. Bar cocok untuk KPI bervolume (counter mentah mode auto-KPI §26, PRB, jumlah attempt);
untuk KPI rasio pilih Line/Area. Pemilihan per-panel memang disediakan untuk itu.

> Verifikasi: dirender di harness sementara (tiga tipe, data hourly 5 hari) — pewarnaan periode,
> lebar/celah bar, ujung membulat, dan baseline nol terkonfirmasi; console bersih. Typecheck
> renderer + electron bersih, 71 test lolos, `vite build` sukses.

---

## 36. Dual Axis pada Timeline — Dua KPI, Dua Sumbu Y (v1.12.0)

**File:** `src/components/KPIChart.tsx` (`TimelineChart`, `ChartPanel`, `timelineCsv`, `SeriesDot`),
`src/store/useAppStore.ts` (`ChartPanel.kpiId2`, `updatePanelKpi2`, `refreshTimeline`).

Panel Timeline dapat memplot **KPI kedua pada sumbu Y kanan**, tiap KPI dengan jenis chart-nya
sendiri (§35). Kasus pemakaian: KPI rasio + KPI volume yang skalanya tak mungkin disatukan —
mis. **CSSR (%)** di sumbu kiri sebagai garis, **Payload (GB)** di sumbu kanan sebagai bar.

**Hanya mode Timeline.** Day Compare tidak dapat slot kedua — kanal warnanya sudah dipakai
satu seri per hari terpilih (§20).

### Kanal warna berpindah makna

Ini konsekuensi desain terpenting, dan alasan mode single **tidak** berubah sedikit pun:

| | Warna mengkodekan | Pita Before/After |
|---|---|---|
| **Single** (`kpiId2` kosong) | **periode** — gradient chartA/chartB/netral (§23) | tint chartA/chartB, 8% |
| **Dual** (`kpiId2` terisi) | **KPI** — chartA = sumbu kiri, chartB = sumbu kanan | **tekstur arsir** 45° vs 135° + garis putus + label |

Pita tak bisa tetap biru/amber karena `--c-chartA`/`--c-chartB` **identik** dengan
`CHART_PALETTE[0]/[1]`; kalau pita berwarna sama dengan garis, pembaca akan mengira garis biru
berarti "periode Before".

**Pembeda pita pindah ke kanal tekstur, bukan hilang.** Before memakai arsir **45°**, After
cerminnya **135°** (SVG `<pattern>` di `<defs>`, tone-on-tone `NEUTRAL`: rect 3,5% + garis 13%),
ditambah **border garis putus** (`strokeDasharray "4 4"`, opacity 22%) dan label teks
`BEFORE`/`AFTER`. Arah arsir membawa identitas periode **tanpa memakai warna sama sekali** —
kanal aksesibilitas yang memang disediakan untuk kasus seperti ini. Id pattern di-derive dari
`useId()` agar tak bentrok antar-panel.

Tick sumbu kiri/kanan ikut diwarnai seri masing-masing (`stroke` + `tick.fill`) supaya jelas
mark mana diukur terhadap skala mana. Swatch bulat di header panel berfungsi sebagai **legend** —
dua seri tak boleh dibedakan lewat warna saja — dan ditaruh di header agar tak memakan tinggi plot.

### Implementasi

- **Store:** `ChartPanel` dapat `kpiId2?: string | null`; action baru `updatePanelKpi2`.
  `refreshTimeline` mem-`flatMap` kedua slot ke `panelKpiIds` — backend/IPC **tidak berubah**
  (`kpi:chartTimeline` memang sudah menerima daftar KPI dan mengembalikan `Record<kpiId, …>`).
  `refreshDayCompare` sengaja **tidak** ikut mengambil `kpiId2`.
- **Merge per-ts:** kedua seri digabung lewat `Map` berkunci `ts`, bukan diasumsikan sejajar
  indeks — KPI dengan lubang data tak bisa menggeser titik KPI lain.
- **`renderMark()`** menyatukan tiga jenis mark × dua mode warna. Bar memakai `<Cell>` per titik
  **hanya** di mode single (§35); di mode dual satu warna datar per KPI sudah benar.
- **Domain Y per sumbu independen:** bar tetap memaksa 0-based (§19) **hanya untuk sumbunya
  sendiri** — bar di kanan tak menyeret sumbu kiri ke nol. Penanda header menyebut sisi mana
  (`Y: 0-based (left/right/both)`).
- **Tooltip** menyuffiks tiap baris dengan unit KPI-nya sendiri via lookup `unitOf` (nama seri →
  unit), karena panel dual mencampur unit.
- **Export CSV** panel dual menulis dua kolom nilai, di-join pada timestamp — sumbu hanyalah
  urusan tampilan, barisnya instans yang sama.
- Slot 2 **tidak menawarkan KPI yang sudah dipakai slot 1**; memilih `＋ 2nd KPI` kosong
  mengembalikan panel ke single (pewarnaan B/A hidup lagi).
- Default jenis chart slot 2 = **bar** (kombinasi lazim: garis rasio + bar volume); slot 1 = line.

### Batasan yang diketahui

- **Dua skala membuat titik potong dua garis tidak bermakna.** Perpotongan dan "korelasi" yang
  terlihat adalah artefak pilihan domain masing-masing sumbu, bukan temuan. Untuk menyimpulkan
  ko-pergerakan secara sah, pakai dua panel terpisah (Add Chart + 1 Kolom, sudah sejajar di sumbu
  waktu) atau indeks kedua KPI ke basis yang sama.
- `unitSuffix()` hanya mengenal `%` dan `Mbps`; unit lain (mis. `GB`) tampil tanpa suffix di
  tooltip — perilaku lama, bukan regresi dari fitur ini.
- StatPill di mode dual diringkas jadi `Δ₁`/`Δ₂` (satu per KPI); trio Before/After/Δ lengkap
  hanya di mode single, karena enam pill menutupi seluruh header.

> Verifikasi: dirender di harness sementara dengan data CSSR (%) + Payload (GB) — dua sumbu
> berwarna, tooltip dua baris ber-unit benar, bar kanan 0-based sementara kiri auto-fit, dan
> **mode single terbukti tak berubah** (gradient B/A + pita berwarna utuh). Arah arsir pita
> diperiksa dengan zoom berdampingan: Before `/`, After `\` — terbaca jelas berbeda. Console
> bersih; typecheck renderer + electron bersih, 71 test lolos, `vite build` sukses.
