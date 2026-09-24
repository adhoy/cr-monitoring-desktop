# PRD — KPI Monitoring Desktop (Electron + DuckDB)
**Version**: 1.18.1
**Last Updated**: 2026-09-17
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
| `kpi:openFileDialog` | renderer→main | `main.ts` | Electron `dialog.showOpenDialog`; payload = **`kind`** (`counter`/`cellList`/`formula`), opsi dialog ditentukan main (§33); dibuka di folder pilihan terakhir (§40) |
| `kpi:openSaveDialog` | renderer→main | `main.ts` | Electron `dialog.showSaveDialog`; payload = **`kind`** (`rawExport`/`chartExport`) + `suggestedName` (di-sanitize jadi basename `*.csv`) (§33) |
| `kpi:readTextFile` | renderer→main | `main.ts` | Baca teks dari path (config CSV) |
| `kpi:writeTempFile` | renderer→main | `main.ts` | Tulis string ke file temp (demo) |
| `kpi:writeTextFile` | renderer→main | `main.ts` | Tulis teks ke path pilihan user (export CSV per-chart) |
| `kpi:parse` | renderer→main | `duckdb-handler.ts` | Parse + enrich CSV → DuckDB tables |
| `kpi:query` | renderer→main | `duckdb-handler.ts` | Agregasi Before/After + overlay (+ daily/busy-hour §28) |
| `kpi:chartOverlay` | renderer→main | `duckdb-handler.ts` | Re-agregasi overlay per cluster |
| `kpi:chartTimeline` | renderer→main | `duckdb-handler.ts` | Timeline agregat (hourly / daily 1 titik per hari §28) |
| `kpi:chartEntityTrend` | renderer→main | `duckdb-handler.ts` | Trend per-objek: 1 KPI, 1 garis per cell/eNodeB/cluster (§44) |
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
│   │   ├── MultiSelect.tsx  ← BARU (v1.18.0/§45): checklist ber-search + badge, dipakai Sidebar & filter cluster Export Raw
│   │   ├── RawExportPage.tsx ← BARU (v1.2.0/§27): overlay export raw rows → CSV (native save dialog); (v1.18.0) filter cluster (§45)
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
| `safeExportLevel(v)` / `safeAgg(v)` / `aggExpr(op, col)` | (v1.16.0) Enum level export + operator agregasi counter → SQL; fallback `entity`/`SUM`. Seperti `safeRollup`, **bukan** perluasan `ALLOWED_FUNCS` (§43) |
| `safeNameList(v)` | (v1.18.0) Daftar nama cluster dari IPC: `null`/`undefined` → tanpa filter, non-array → `[]` (**fail closed** = cocok-nothing), entri non-string dibuang; nilai tetap lewat `sqlStr` (§45) |
| `safeRollup(v)` / `rollupExpr(r, col)` | (v1.14.0) Enum roll-up cluster → `median`/`quantile_cont` atas alias internal `kN`; **bukan** perluasan `ALLOWED_FUNCS` (§41) |
| `splitByRollup` / `memberCte` / `rollupSelectExprs` | (v1.14.0) Pisahkan KPI volume (tetap weighted) dari KPI distribusi; bangun CTE per-cell + select list lapis luar (§41) |
| `quoteIdent(name)` | (v1.8.2) Quote identifier SQL (nama kolom/tabel) dengan menggandakan `"` di dalamnya — cegah injeksi via nama kolom header CSV; dipakai di `createTable` + `selectList` export (§31) |
| `finiteNum` / `safeWin` / `safeScope` | (v1.7.3) Validasi input IPC (timestamp/scope) sebelum interpolasi SQL (§29) |
| `buildCellListIndex(cellList)` | Build 4 Map lookup (byCompound, byCellId, byEnodebId, byNeName) |
| `createTable(c, table, columns)` | DDL: DROP IF EXISTS + CREATE TABLE dengan kolom dinamis |
| `insertRows(c, table, columns, rows)` | Bulk INSERT parameterized — (v1.9.0) kini hanya untuk tabel kecil (`cell_clusters`); data besar lewat `stageRows` |
| `buildCtx(scope, cluster)` | Resolusi `FROM`, `tsCol`, `clusterCol`, `entityCol` per scope |
| `whereClause(ctx, win, cluster, scope, scopeSel)` | Build WHERE dengan window + filter |
| `aggregateEntity(c, ..., tsFilter?, rollup?)` | Agregasi per-entity untuk satu window (Before/After); `tsFilter` membatasi ke jam busy-hour (§28); (v1.14.0) `rollup` → dua level (per cell dulu) + `counts` populasi (§41) |
| `aggregateHour(c, ..., tsFilter?, rollup?)` | Agregasi per-jam (global scope-wide) untuk overlay series; `tsFilter` opsional (§28); `rollup` = statistik antar-cell per jam (§41) |
| `aggregateGlobalWindow(c, ..., tsFilter?, rollup?)` | (v1.7.0) Satu nilai scope-wide per KPI untuk window (GROUP BY nothing) — dipakai chart Timeline daily (§28) & StatPill (§39); `rollup` (§41) |
| `busyHoursForWindow(c, ..., refKpi, win)` | (v1.7.0) Per hari lokal di `win`, argmax KPI acuan (global, MAX) → daftar `ts` peak/hari (§28) |
| `buildOverlaySeries(c, ...)` | Combine Before + After per-jam → `OverlaySeriesMap` |
| `buildClusterMap(c, scope)` | Entity → cluster mapping via DISTINCT query |
| `enrichCellFile` / `enrichEnodebFile` | (v1.9.0) Read+enrich SATU CSV **per-chunk** dari `raw_import` → langsung di-stage ke tabel `stg_cell_i`/`stg_enb_i`; JS heap hanya memegang 1 chunk (§32). Return `FileParse` (counterCols+clusterContribs+stats; `rows` hanya untuk file kecil yang di-cache) |
| `getFileParse(c, kind, path, …)` | Ambil hasil parse file dari **cache** (path+mtime+size, gate by Cell List sig; v1.9.0: hanya file ≤ `CACHE_MAX_VALUES`) lalu re-stage, atau enrich+stage baru (§24, §32) |
| `buildCellMergeSql` / `buildEnodebMergeSql` | (v1.9.0) Generate SQL merge final: dedup per file (last row wins), merge antar-file per counter (file terakhir yang PUNYA kolom menang, termasuk nilai NULL — `arg_max` struct + `FILTER`), pewarisan eNodeB→cell via LEFT JOIN per jam (§32) |
| `handleParse(event, req)` | IPC handler `kpi:parse` — per-file cache → staging → **merge SQL** (bukan lagi combine di JS); (v1.8.0) return `cellClusterIndex` (`entity_cell → cluster[]`, filter cluster scope cell §30) |
| `handleQuery(event, req)` | IPC handler `kpi:query` — Before/After agg + overlay + PERF_TIMING; (v1.7.0) busy-hour filter via `granularity`/`dailyMode`/`busyHourKpi` (§28) |
| `handleChartOverlay(event, req)` | IPC handler `kpi:chartOverlay` — re-compute overlay per cluster |
| `buildTrendCtx(scope, cluster)` | (v1.17.0) Konteks query trend per-objek: kolom **filter** (`scopeSel`) dipisah dari kolom **series** (grouping) — scope eNodeB memfilter di `entity_enodeb` tapi menggarisi per cell (§44) |
| `cellSeriesExpr(prefix)` | (v1.17.0) Label satu cell = `enodeb_id \|\| '_' \|\| cell_id` (kunci majemuk; Local Cell ID tak unik global), fallback ke `entity_cell` bila keduanya kosong (§44) |
| `seriesLabels(c, ctx, where)` / `entityAgg(...)` | (v1.17.0) Daftar objek (sorted, untuk cap 20 **di SQL**) lalu nilai per objek (+ per jam) — roll-up §41 tetap berlaku di scope cluster (§44) |
| `handleChartEntityTrend(event, req)` | (v1.17.0) IPC handler `kpi:chartEntityTrend` — hourly & daily/busy-hour, cap `TREND_MAX_SERIES` + `total` (§44) |
| `handleChartTimeline(event, req)` | IPC handler `kpi:chartTimeline` — garis agregat per-jam; (v1.7.0) daily → 1 titik/hari (Normal/Busy Hour) (§28) |
| `handleChartDayCompare(event, req)` | IPC handler `kpi:chartDayCompare` — reuse `aggregateHour` per hari, lipat ke sumbu 0–23 (§20) |
| `handleExportRaw(event, req)` | IPC handler `kpi:exportRaw` — (v1.18.0) `clusters` membatasi ke cell/eNodeB anggota cluster terpilih (keanggotaan = cluster **mana pun**; busy hour tetap network-wide, §45); (v1.16.0) `level='cluster'` menggulung ke satu baris per cluster per jam, counter memakai operator KPI (`safeAgg`/`aggExpr`, §43); default: stream baris enriched (per jam) + `Cluster_1..N` + (v1.8.0) kolom KPI per formula (di depan counter, `GROUP BY ALL`, allowlist §29) + counter → CSV via `fs.createWriteStream` (chunk 2000 baris, emit `kpi:exportProgress`) (§27) |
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
  // (v1.12.1/§37) POSISIONAL: index i = kolom Cluster_{i+1} milik Cell List
  // ('' bila kolom itu kosong), bukan daftar rapat.
  cellClusterMap: Map<string, string[]>,  // `${enodeb_id}|${cell_id}` → slot cluster
  enodebClusterMap: Map<string, string[]>,// `${enodeb_id}` → slot cluster
  maxClusterCols: number,                 // jumlah kolom Cluster_N di Cell List (clamp 1..5)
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
| `setClusterRollup(v)` | — | **Baru** (v1.14.0) — Weighted/Median/P10/P90 untuk baris cluster; auto re-Calculate saat results (§41) |
| `setKpiWeighted(kpiId, w)` | — | **Baru** (v1.14.0) — pin satu KPI ke total weighted (KPI volume) di bawah roll-up distribusi (§41) |
| `setChartMode("entity")` | — | **Baru** (v1.17.0) — mode chart ketiga: 1 KPI, 1 garis per objek; refetch lewat `refreshChart` (§44) |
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
- `ipc.query(params, onProgress?)` → `QueryResult` — (v1.14.0) payload dapat `clusterRollup` (§41); juga di `chartOverlay`/`chartTimeline`/`chartDayCompare`
- `ipc.chartOverlay(params)` → `{ overlaySeries }`
- `ipc.chartTimeline(params)` → `{ timelineData }`
- `ipc.chartEntityTrend(params)` → `{ entityTrendData }` *(v1.17.0, §44)*
- `ipc.chartDayCompare(params)` → `{ dayCompareData }`
- `ipc.exportRaw(params, onProgress?)` → `ExportRawResult` *(v1.6.0, §27)* — (v1.18.0) payload dapat `clusters?` (§45)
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
| 1.18.1 | 2026-09-17 | **Fix kolom identitas ikut terbaca sebagai counter (§46):** `NON_COUNTER` hanya memuat sebagian ejaan header yang dibaca deteksi kunci, sehingga sebuah kolom bisa **dibaca sebagai identitas sekaligus disimpan sebagai counter**. Kasus yang tertangkap: file eNodeB ber-header `eNodeB ID` — dicari via `lower['enodeb id'] ?? lower['enodeb_id']`, tapi hanya `enodeb_id` yang dikecualikan — sehingga ID eNodeB **diwariskan** ke `cell_counters`, **dijumlahkan** di export level cluster (§43), muncul sebagai **auto-KPI** (§26), dan menambah kolom sampah di setiap export raw. Kelas bug yang sama ada di fallback 4G `resolveCell` (file cell tanpa kolom compound `Cell`: `Cell Name`, `Local Cell ID`, `eNodeB ID`, `eNodeB Function Name`, `Cell FDD TDD indication`, `cellid`, `enodebid`) dan pada **`Period (min)`** — ejaan ber-spasi di export PRS Huawei asli, sementara set hanya punya `period(min)`. Kini `NON_COUNTER` memuat **setiap** ejaan yang dibaca `findTimeKey`/`resolveCell`/`enrichEnodebFile`. Pencocokan tetap **nama persis**: counter yang sekadar memuat kata identitas tetap counter. Staging DDL, merge SQL, `counterColumns` dan `cell/enodebTableCounters` semuanya turunan `counterCols` hasil filter ini, jadi satu set ini cukup; kolom tetap menjadi kunci pewarisan. Dicek terhadap 180 header pada 3 export PRS asli: selain `Period (min)`, tak satu pun ikut terkecualikan. 9 integration test baru (`electron/identityColumns.itest.ts`; 68 lolos), 116 unit test lolos, typecheck renderer + electron bersih. |
| 1.18.0 | 2026-09-17 | **Export Raw — filter cluster (§45):** halaman Export Raw dapat section **Clusters** — `All clusters` (perilaku lama) atau **`Selected clusters`** + checklist cluster (search, badge jumlah cell) yang membatasi export ke **cell/eNodeB anggota cluster terpilih saja**. Berlaku di ketiga level (Per Cell / Per eNodeB / Per Cluster) dan di mode busy hour. Keanggotaan = **cluster mana pun** yang dimiliki entitas, aturan yang sama dengan badge jumlah cell di Scope: cell `CL_X` + `CORE` ikut keluar saat `CORE` dipilih walau `CORE` hanya ada di kolom `Cluster 2` — filter di `entity_cluster` (cluster **pertama**) akan mengekspor nol baris untuknya. Cell multi-cluster memakai `EXISTS` atas `cell_clusters`, bukan JOIN, sehingga cell di dua cluster terpilih ditulis **sekali**; `enodeb_counters` hanya menyimpan cluster pertama, jadi eNodeB disaring lewat lookup keanggotaan penuh (`state.enodebClusterMap`) — baris eNodeB keluar tepat bila salah satu kolom `Cluster_N`-nya menampilkan cluster terpilih. **Busy hour sengaja tetap network-wide** (dihitung **sebelum** filter): file yang difilter = file tanpa filter dikurangi baris cluster lain, tak ada baris tersisa yang berubah jam atau nilai. Checklist diisi awal dari cluster yang dicentang di sidebar (scope cluster), tapi mode tetap `All clusters` sampai diganti — membuka halaman export tak boleh diam-diam mengubah isi export alur kerja yang sudah ada; section disembunyikan bila hanya ada 1 cluster. Pilih `Selected` tanpa satu cluster pun → error di UI, IPC tak dipanggil; nama file mendapat nama cluster (1 cluster) atau `_Nclusters`. `MultiSelect` dipindah dari `Sidebar.tsx` ke `src/components/MultiSelect.tsx` (+ prop `padded`) agar bisa dipakai ulang. **Keamanan:** daftar nama lewat `safeNameList` — absen ⇒ tanpa filter, non-array ⇒ `[]` ⇒ `1 = 0` (**fail closed**: filter yang rusak tak boleh melebar jadi export semua baris), entri non-string dibuang (bukan di-`String()`); setiap nama & id eNodeB lewat `sqlStr`; `ALLOWED_FUNCS` **tidak** ditambah. 17 integration test baru (`electron/clusterFilterExport.itest.ts`) + 5 unit test; dua mutation test (filter di cluster pertama saja → 5 test gagal; busy hour per-cluster → 1 test gagal). 116 unit test & 59 integration test lolos. |
| 1.17.0 | 2026-09-10 | **Chart mode “Per Object” — 1 KPI, banyak objek (§44):** toggle chart mendapat mode ketiga di samping `Timeline` & `Day Compare`. Timeline meruntuhkan seluruh scope jadi **satu garis agregat**, yang menjawab “bagaimana jaringan” dan justru menyembunyikan “yang mana yang jelek” — satu cell yang anjlok hilang ke dalam rata-rata tetangganya. Mode baru menggambar **satu garis per objek**, dan objeknya ditentukan **scope**: `enodeb` → satu garis per **cell** di bawah eNodeB terpilih dengan legend `eNodeBID_CI` (`155034_53`); `cluster` → satu garis per cluster terpilih; `cell` → cell yang dicentang. Kunci majemuk dipakai karena **Local Cell ID tidak unik antar-site** — cell 1 di dua eNodeB harus jadi dua garis, bukan satu rata-rata. Query-nya **memisahkan kolom filter dari kolom grouping** (`buildTrendCtx`): scope eNodeB menyaring `entity_enodeb` tetapi mengelompokkan per cell — memakai satu kolom untuk kedua tugas (seperti `whereClause`) akan mencocokkan label cell dengan nama eNodeB dan mengembalikan kosong. Di scope eNodeB, sumbernya sengaja `cell_counters` walau file eNodeB dimuat: tabel eNodeB tak punya cell untuk dipecah, dan counter eNodeB tetap sampai lewat pewarisan saat parse. **Cap 20 garis** (`TREND_MAX_SERIES`), diterapkan **di SQL** lewat `IN (...)` hasil query label — tanpa itu scope cell tanpa seleksi mengirim 4626 × 662 nilai ke renderer; panel menulis “20 cells of 4626”, bukan memotong diam-diam. **`SERIES_PALETTE` 20 warna** (bukan `CHART_PALETTE` yang 10) karena di sini warna adalah **satu-satunya** pembeda garis; jumlahnya sama dengan cap sehingga tak mungkin ada dua garis sewarna, dan warna itu muncul di chip legend bersama namanya. **Tanpa framing Before/After di kedua tab** — pita periode butuh kanal warna yang sudah dipakai objek (alasan yang sama dengan §36 mode dual). Roll-up cluster (§41), busy hour & granularity daily (§28), chip cluster, Y-axis, kolom/resize, dan export CSV semuanya ikut. Tooltip diurutkan menurun + dibatasi 12 baris (“+N more”): 20 baris angka pada satu instan tak terbaca, dan yang dicari pembaca ada di ujung daftar. **Keamanan:** `scopeSel` tetap lewat `sqlStr`, label objek hasil query di-`sqlStr` juga saat dipakai membatasi query kedua, `scopeFilter` lewat `safeScope`; `ALLOWED_FUNCS` **tidak** ditambah. 14 integration test baru (`electron/entityTrend.itest.ts`) — termasuk negative control yang menuntut agregat site (40%) **tidak** muncul sebagai garis mana pun; 111 unit test & 42 integration test lolos. |
| 1.16.0 | 2026-09-08 | **Export Raw level cluster (§43):** halaman Export Raw dapat pilihan **Level** — `Per Cell`/`Per eNodeB` (perilaku lama) atau **`Per Cluster`**, yang menggulung baris entity jadi **satu baris per cluster per jam**. Counter di-agregasi memakai **operator yang dipilih user di panel KPI** (§26: AVG/SUM/MAX/MIN per counter), jadi angka yang keluar sama dengan KPI yang sedang dilihat; counter tanpa operator KPI (mode Formula file) di-**SUM**, karena total adalah satu-satunya roll-up yang tetap bisa dihitung ulang di hilir — rasio dari SUM pembilang ÷ SUM penyebut masih rasio yang benar, dari rata-rata bukan. Kolom KPI (bila Formula file dimuat) memakai **ekspresi yang sama** seperti sebelumnya, hanya kini di atas grup sungguhan ⇒ nilai cluster ter-bobot (`SUM(a)/SUM(b)`), bukan rata-rata rasio per-cell (kekeliruan §39 satu tingkat di bawah). Kolom identitas per-entity dan blok posisional `Cluster_1..N` (§37) diganti `Date · Hour · Cluster · Cell_Count` — **`Cell_Count` wajib ada**: cluster-jam yang teragregasi dari 3 cell terbaca identik dengan yang dari 20 tanpa itu (argumen yang sama dengan badge `n` §41). Pengelompokan mengikuti jalur agregasi KPI, termasuk **JOIN multi-cluster** (cell milik 2 cluster ikut di keduanya) dan bucket **`outside cluster`** (§21) yang muncul sebagai barisnya sendiri. Busy hour (§27/§28) tetap orthogonal. **Keamanan:** operator datang per-counter dari renderer ⇒ divalidasi enum `safeAgg` (fallback SUM) dan hanya dipakai lewat `aggExpr`; kunci map hanya **dicari**, tak pernah membentuk SQL; `level` lewat `safeExportLevel`. `ALLOWED_FUNCS` **tidak** ditambah. 7 integration test baru (`electron/clusterLevelExport.itest.ts`) + 8 unit test; 111 unit test & 28 integration test lolos. |
| 1.15.0 | 2026-09-08 | **Tab Trend — chart tanpa framing Before/After (§42):** header mendapat tab keempat **Trend** di antara `Chart` dan `Split`. Isinya permukaan chart yang **sama persis** — Timeline/Day Compare, Line/Bar/Area (§35), dual axis (§36), toggle Y-axis (§19), 1/2 kolom + resize kartu (§22), filter cluster, export CSV — hanya tanpa **anotasi Before/After**: pita periode + label `BEFORE`/`AFTER` hilang, pewarnaan gradient per-periode diganti satu warna datar (`chartA`), dan pill **Before/After/Δ** (juga `Δ₁`/`Δ₂` mode dual) tidak dirender. Untuk dipakai saat chart-nya dibaca sebagai deret waktu apa adanya — screenshot ke laporan, atau KPI yang tak sedang dikomparasi — di mana framing B/A justru mengklaim sesuatu yang tidak dimaksud. **Berbagi `chartPanels`/`chartMode`/`timelineRange` dengan tab Chart secara sengaja**: keduanya beda hanya pada apa yang dianotasi, jadi susunan panel yang dibangun di satu tab adalah yang diinginkan saat pindah ke satu lagi — dan tak ada query IPC tambahan (`timelineDataMap` yang sama dipakai ulang). Implementasi = satu prop `plain` yang mengalir `KPIChart → ChartPanel → TimelineChart`; **tab Chart tidak berubah sama sekali**. Day Compare identik di kedua tab (mode itu memang tak pernah punya pita maupun pill). Backend/IPC/store data tak tersentuh — hanya `ViewMode` yang bertambah satu nilai. |
| 1.14.0 | 2026-09-01 | **Nilai cluster: Median / P10 / P90 antar-cell (§41):** section Scope dapat toggle **Cluster value** — `Weighted` (perilaku lama, satu `SUM(a)/SUM(b)` dikumpulkan atas seluruh cell-jam) atau **Median / P10 / P90**, yang menghitung KPI **per cell dulu** lalu mengambil statistik distribusinya antar-cell. Alasannya terukur pada engine asli: pada cluster berisi satu cell bervolume besar, angka weighted adalah nilai cell itu memakai nama cluster (`2.70`) sementara median menggambarkan cell tipikal (`50.0`). Populasi = **antar-cell per window** (satu nilai per cell untuk seluruh window), bukan antar cell-jam. **KPI volume tetap weighted** — "payload cell median" tak menjawab apa pun; `isVolumeKpi` menebaknya dari nama/unit (traffic, payload, volume, erlang, byte, GB…) dan tiap KPI punya chip di sidebar untuk mengoreksi tebakan itu (Σ = weighted). Berlaku **hanya di scope cluster** — di scope cell barisnya memang sudah anggota itu sendiri. **StatPill dan garis Timeline ikut** roll-up yang sama, kalau tidak §39 lahir kembali dalam bentuk baru; **busy hour tetap weighted** karena "jam puncak jaringan" adalah pertanyaan tentang total. Tabel menampilkan `n` (jumlah cell di populasi, Before → After bila beda) — median atas 4 cell dan atas 400 terbaca identik tanpa itu. **Keamanan tidak melar:** `median`/`quantile_cont` dibangkitkan dari enum tervalidasi (`safeRollup`) atas alias internal `kN`, sementara formula user tetap lewat `autoQuoteFormula` + `isSafeQuotedFormula` — `ALLOWED_FUNCS` **tidak** ditambah. 10 integration test baru (`electron/clusterRollup.itest.ts`) + 19 unit test; 103 unit test & 21 integration test lolos. Chip P10/P90 **sadar-arah** — P10 selalu ekor bawah, tapi sisi yang buruk berbalik mengikuti `direction`, jadi bacaannya dieja per KPI (`P10 · worst` untuk CSSR, `P90 · worst` untuk Drop Rate); diam untuk median dan untuk auto-KPI yang arahnya cuma default. |
| 1.13.2 | 2026-08-31 | **Picker file ingat folder terakhir (§40):** dialog Windows kini terbuka di folder tempat file terakhir dipilih, bukan selalu di default OS. Memori disimpan **per peran** (`counter`/`cellList`/`formula`) dengan fallback ke folder terakhir mana pun, jadi Cell List yang baru pertama kali dipilih tetap mendarat di sebelah counter CSV. Dipersist ke JSON kecil di `app.getPath('userData')` sehingga bertahan lintas restart — pengecualian "default OS" hanya berlaku di **launch pertama**, bukan tiap launch. Folder yang sudah tak ada (share ter-unmount) diabaikan. State-nya **wajib** di main process: §33.7 memindahkan opsi dialog ke main justru karena renderer yang bisa mengarahkan `defaultPath` dapat memarkir picker di folder `.ssh`; semua direktori di sini diturunkan dari path yang **sudah** dipilih user lewat dialog native. Hanya path direktori yang ditulis — tak ada data counter/config, jadi §2 tetap berlaku. 7 integration test baru (`electron/dialogDir.itest.ts`), termasuk simulasi restart sungguhan via `vi.resetModules()`. |
| 1.13.1 | 2026-08-31 | **Fix StatPill chart tak cocok dengan tabel (§39):** pill **Before/After/Δ** di header panel Timeline dulu adalah **rata-rata datar** titik per-jam (`avg(beforeData)` di `KPIChart`), sedangkan baris tabel memakai **agregat window** (`aggregateEntity`, satu `SUM(a)/SUM(b)` atas seluruh baris). Untuk KPI rasio kedua angka itu memang beda: rata-rata rasio per jam memberi bobot sama pada jam 10 paket dan jam 9000 paket. Terukur pada engine asli — data identik, window identik: tabel `91.0` vs pill `55.0`. Kini `buildOverlaySeries` ikut memanggil **`aggregateGlobalWindow`** (fungsi yang sudah ada sejak §28) dan mengembalikan `beforeAgg`/`afterAgg` di `OverlaySeries`; pill membacanya langsung, jadi **identik dengan baris tabel** — termasuk setelah ganti chip cluster (`kpi:chartOverlay`). **Garis chart tidak disentuh** — deret per-jam memang benar dan tetap apa adanya; hanya ringkasannya yang salah. Ikut diperbaiki: `kpi:chartOverlay` kini menerima `granularity`/`dailyMode`/`busyHourKpi`, karena tanpa itu ganti chip cluster di mode **Daily → Busy Hour** meringkas 24 jam sementara tabel menampilkan jam peak saja (negative control: `86.59` vs `130.77`). Helper `avg` di `KPIChart` dihapus (tak terpakai lagi). 3 integration test baru (`electron/pillAlignment.itest.ts`). |
| 1.13.0 | 2026-08-31 | **Mode Auto untuk range Before + jam 24-jam (§38):** section Time Ranges dapat toggle **Manual / Auto**. Di Auto, window **Before diturunkan** dari After dengan menggeser mundur **N hari kalender** (default **7**, dapat diubah 1–365) — pilih After `30 Agu 2026 13:00 → 17:00`, Before otomatis jadi `23 Agu 2026 13:00 → 17:00`. Input Before jadi read-only + badge `auto −Nd`: satu sumber kebenaran, tak ada state yang saling bertentangan. Pergeseran memakai **aritmetika kalender** (`shiftDaysLocal`), bukan `ts − N×86.400.000`, supaya jam dinding yang dipilih user tidak melenceng saat melewati batas DST. **Picker waktu jadi `date` + `select` jam 00:00–23:00** menggantikan `datetime-local` — engine memang bekerja per-jam (`dtWindow` membulatkan ke bawah ke jam), dan `datetime-local` merender **AM/PM** di locale en-US. Peringatan baru saat window Before hasil turunan jatuh **sebelum** data ter-parse (offset panjang + dataset pendek); peringatan overlap B/A yang lama tetap berlaku. Store: `rangeMode`/`autoOffsetDays` + `setRangeMode`/`setAutoOffsetDays`; auto-populate pasca-parse menghormati mode. **Backend/IPC tidak berubah** — `calculate()` tetap mengirim dua window yang sama. |
| 1.12.1 | 2026-08-31 | **Fix kolom `Cluster_2..5` Export Raw tergeser (§37):** kolom cluster Cell List diperlakukan **posisional**, bukan lagi dipadatkan jadi daftar rapat. Dulu `parseCellList` memindai `CLUSTER_KEYS` dan mem-`push` tiap nilai non-kosong, sehingga posisi kolom hilang: file ber-kolom `Cluster` + `Cluster 1..5` membuat `Cluster` merebut slot 0 dan **menggeser semua kolom bernomor satu ke kanan** (nilai `Cluster 2` keluar di `Cluster_3`, `3`→`4`, `4`→`5`, `Cluster 5` terpotong oleh clamp 5); `Cluster_2` yang kosong menggeser sisanya ke **kiri**; dan placeholder `NIL`/`-` terbaca sebagai nama cluster. Kini `clusterSlotMap` memetakan header → slot tetap (`Cluster_3` → slot 2; kolom tanpa nomor mengisi slot sisa) dan `CellListRow` membawa `clusterSlots` (`""` = kolom kosong) berdampingan dengan `clusters` (daftar rapat untuk **keanggotaan** — grouping/chip/filter **tidak berubah**). Slot mengalir ke main process via `buildCellListIndex` (`slotsBy*` + `slotCount`) → `ClusterContrib.slots` → `state.cellClusterMap`/`enodebClusterMap`, dan `maxClusterCols` kini = **jumlah kolom Cluster_N di Cell List** (clamp 1..5), bukan ukuran set terbesar. Verifikasi: integration test baru terhadap **engine DuckDB asli** lewat handler IPC sungguhan (`electron/clusterExport.itest.ts`, `npm run test:integration` — di luar `npm test`/CI karena butuh binding duckdb ter-compile, §34); negative control mereproduksi persis geseran lama. 9 unit test baru `configFiles.test.ts` (80 test lolos), typecheck renderer + electron bersih. |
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
  diperlakukan sebagai counter (aturan umumnya — setiap ejaan yang dibaca harus terdaftar — di §46).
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

> **(v1.18.0)** Section **Clusters** membatasi export ke cell/eNodeB anggota cluster terpilih —
> berlaku di semua level di bawah. Lihat **§45**.
>
> **(v1.16.0)** Section **Level** menambah opsi **Per Cluster** — satu baris per cluster per jam,
> counter di-agregasi memakai operator yang dipilih di panel KPI. Lihat **§43**; kolom di bawah
> ini adalah bentuk **Per Cell / Per eNodeB** (default, tak berubah).

**Kolom export:**
- **Cell:** `Date`, `Hour` (0–23), `CellName`, `eNodeB_ID`, `NE_Name`, `CI`, lalu `Cluster_1..Cluster_N`,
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
- `N = state.maxClusterCols` (clamp **1..5**) = **jumlah kolom `Cluster_N` di Cell List** (v1.12.1).
  Kolom bersifat **posisional**: `Cluster_3` di export = `Cluster_3` di Cell List, dan kolom yang
  dikosongkan Cell List tetap kosong (§37). Entity di luar semua cluster (`outside cluster`, §21)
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
  `state.enodebClusterMap` (daftar **lengkap & posisional** cluster per entity, §37) untuk mengisi
  `Cluster_1..N`.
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

> **(v1.13.2)** `kpi:openFileDialog` kini memakai `defaultPath` — folder tempat user terakhir
> memilih file (§40). Itu **tidak** melonggarkan batas ini: direktorinya diingat di main process dan
> diturunkan dari path yang sudah dipilih user, bukan dikirim renderer. Save dialog tetap tanpa
> `defaultPath` direktori.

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
`safeScope`, `csvEsc`, `safeCsvName`, `safeExportLevel`/`safeAgg`/`aggExpr`, `safeNameList`. Modul ini **wajib tetap murni** (tanpa import `electron`,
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

## 37. Kolom Cluster Export Raw = Kolom Cell List (Posisional) (v1.12.1)

**File:** `src/utils/configFiles.ts` (`clusterSlotMap`, `parseCellList`), `src/types/index.ts`
(`CellListRow.clusterSlots`), `electron/duckdb-handler.ts` (`mergeSlots`, `buildCellListIndex`,
`ClusterContrib.slots`, `handleParse`, `handleExportRaw`), test:
`src/utils/configFiles.test.ts` + `electron/clusterExport.itest.ts`.

**Gejala:** pada Export Raw, isi kolom `Cluster_2..Cluster_5` tidak cocok dengan Cell List —
nilai `Cluster 2` muncul di `Cluster_3`, `Cluster 3` di `Cluster_4`, `Cluster 4` di `Cluster_5`.

**Akar masalah — posisi kolom hilang saat parse.** `parseCellList` memindai daftar
`CLUSTER_KEYS` lalu **mem-`push`** setiap nilai non-kosong ke satu array rapat. Array itu yang
dipakai export sebagai `Cluster_{j+1} = cls[j]`, jadi setiap "lubang" atau kolom ekstra
menggeser semua nilai sesudahnya:

| Bentuk Cell List | Hasil lama | Efek |
|------------------|------------|------|
| `Cluster` + `Cluster 1..5` | `[CORE, C1, C2, C3, C4]` | `Cluster` merebut slot 0 ⇒ semua kolom bernomor **geser kanan**, `C5` hilang kena clamp 5 |
| `Cluster_2` kosong | `[A1, A3, A4]` | sisanya **geser kiri** |
| `Cluster_3 = NIL` | `[A1, A2, NIL, A4]` | placeholder jadi nama cluster |

**Perbaikan — slot, bukan daftar.** `clusterSlotMap(columns)` memetakan tiap header cluster ke
**slot tetap**: kolom bernomor memiliki slot yang disebut namanya (`Cluster_3` → slot 2), kolom
tanpa nomor (`Cluster`, `Cluster Name`, `Area`) mengisi slot **sisa** — jadi `Cluster` tidak lagi
bisa mendorong kolom bernomor. `CellListRow` membawa dua bentuk:

- **`clusterSlots`** — posisional, `""` untuk kolom yang memang kosong. Hanya ini yang dipakai
  Export Raw. Nilai `NIL`/`N/A`/`-` (`isNullLike`) dihitung kosong.
- **`clusters`** — daftar rapat & unik, tetap dipakai untuk **keanggotaan** (grouping cluster,
  chip `ClusterFilterBar`, filter §30, `entity_cluster`). **Tidak ada perubahan perilaku** di
  jalur agregasi.

Slot mengalir tanpa mengubah jalur membership: `buildCellListIndex` menambah `slotsByCompound`/
`slotsByEnodebId`/`slotsByNeName` + `slotCount` (kembar posisional dari tiga map lama, isi map
lama **tak disentuh**) → `ClusterContrib.slots` → `handleParse` menggabungkannya di `cellSlotMap`/
`enbSlotMap` via **`mergeSlots`** (slot i tetap slot i; baris Cell List kedua untuk cell yang sama
hanya mengisi slot yang masih kosong, nilai berbeda pada slot terisi **di-append** di belakang agar
tak ada yang hilang) → `state.cellClusterMap`/`enodebClusterMap`.

`state.maxClusterCols` kini = **`idx.slotCount`** (jumlah kolom `Cluster_N` yang didefinisikan Cell
List, clamp 1..5), bukan lagi ukuran set terbesar — kolom tetap muncul walau tak ada satu pun cell
yang mengisi slot terakhir, sehingga layout export mencerminkan file sumbernya.

**Kompatibilitas:** `clusterSlots` opsional di sisi main process — bila absen, `buildCellListIndex`
jatuh ke daftar rapat, yaitu persis perilaku lama. Bucket `outside cluster` (§21) tak berubah:
entity tanpa entri Cell List tetap mengisi **semua** kolom dengan `Outside Cluster 1..N`.

> **Verifikasi:** `electron/clusterExport.itest.ts` menjalankan **engine DuckDB asli** lewat handler
> IPC sungguhan (`kpi:parse` → `kpi:exportRaw`, `ipcMain` di-mock) dan membaca CSV hasilnya:
> `Cluster_1..5` = `C1,C2,C3,C4,CORE` untuk cell penuh, `D1,,D3,,CORE` untuk cell dengan
> `Cluster 2`/`Cluster 4` kosong, dan `Outside Cluster 1..5` untuk cell di luar Cell List.
> Negative control (kode lama, `git stash`) gagal persis dengan geseran yang dilaporkan
> (`CORE,C1,C2,C3,C4`). Test ini **di luar `npm test`/CI** karena butuh binding duckdb
> ter-compile (§34) — jalankan `npm run test:integration` (config `vitest.integration.config.ts`,
> pola `electron/**/*.itest.ts`). Unit test parser: `src/utils/configFiles.test.ts` (9 test).

---

## 38. Range Before Otomatis + Jam 24-Jam (v1.13.0)

**File:** `src/utils/timeRange.ts` (`shiftDaysLocal`), `src/types/index.ts` (`RangeMode`),
`src/store/useAppStore.ts` (`rangeMode`/`autoOffsetDays`, `derivedBefore`, `setRangeMode`/
`setAutoOffsetDays`/`setAfterRange`), `src/components/Sidebar.tsx` (`RangeModePanel`,
`DateHourRange`), test: `src/utils/timeRange.test.ts`.

### Manual ↔ Auto

Section **Time Ranges** kini diawali toggle **Manual / Auto** (`Segmented`, default **Manual** —
perilaku lama persis).

| Mode | Before | After |
|------|--------|-------|
| **Manual** | diisi tangan | diisi tangan |
| **Auto** | **diturunkan** = After − `autoOffsetDays` hari kalender (read-only, badge `auto −Nd`) | diisi tangan |

Contoh: After `30 Agu 2026 13:00 → 17:00`, offset 7 ⇒ Before `23 Agu 2026 13:00 → 17:00`.

- **Offset dapat diatur** (1–365, default **7**). Tujuh hari = hari yang sama minggu sebelumnya,
  baseline lazim untuk KPI jaringan karena menahan bentuk trafik hari-kerja tetap; `1` memberi
  komparasi H-1. Field meng-commit **tiap ketikan yang valid** (Before ikut hidup) sambil menahan
  teks mentah di draft, jadi "1" dalam perjalanan menuju "14" tak ter-clamp dan field yang
  dikosongkan tetap bisa diketik ulang.
- Input Before **di-disable** di mode Auto. Sengaja: kalau keduanya bisa diedit, ada dua sumber
  kebenaran dan satu pasti basi.
- Berpindah ke Auto **langsung menurunkan** Before dari After yang sedang aktif — panel tak pernah
  menampilkan nilai ketikan lama di bawah label "Auto".
- Auto-populate pasca-parse ikut mode: After tetap paruh-kedua data, tapi Before memakai aturan
  Auto (bukan paruh-pertama) supaya angka yang tampil selalu cocok dengan toggle yang dipilih.

**Pergeseran memakai aritmetika kalender** (`shiftDaysLocal` → `new Date(y, m, d − N, h, min)`),
bukan `ts − N × 86.400.000`. Melewati batas DST, versi milidetik-tetap mendarat beda satu jam —
padahal justru **jam dinding** yang dipilih user itulah yang harus tetap.

### Picker jam 24-jam

`DateHourRange` tak lagi memakai `<input type="datetime-local">`, melainkan
**`<input type="date">` + `<select>` jam `00:00`–`23:00`**. Dua alasan:

1. `datetime-local` dirender oleh Chromium mengikuti locale — di `en-US` ia keluar sebagai
   **AM/PM**, yang bukan cara orang membaca window KPI jaringan. Select eksplisit membuatnya
   24-jam di locale mana pun.
2. Engine memang **granular per jam** (`dtWindow` membulatkan ke bawah ke jam), jadi menit pada
   `datetime-local` selalu dibuang. Date + jam adalah representasi yang jujur.

Mode **Daily** (§28) tak berubah: tetap date-only, start dipatok `00:00`, end `23:00` — pematokan
itu kini lewat parameter `dailyHour` pada helper baris yang sama.

### Peringatan

- **Baru:** window Before hasil turunan yang mulai **sebelum** `dataMinTs` (offset panjang di atas
  dataset pendek) memunculkan banner merah "Derived Before starts before the parsed data". Alternatif
  yang ditolak: diam-diam mengecilkan offset atau kembali ke pembagian paruh — keduanya membuat
  angka yang tampil tak lagi mencerminkan toggle yang dipilih user.
- **Tetap:** peringatan overlap `Before end ≥ After start` masih berlaku, dan memang bisa terpicu di
  mode Auto ketika window After lebih panjang dari offset-nya.

> **Backend/IPC tidak berubah.** `calculate()` tetap mengirim `beforeRange`/`afterRange` sebagai dua
> window biasa; Auto hanyalah cara mengisi salah satunya.
>
> Verifikasi: dijalankan di Vite dev server dan dikemudikan lewat DOM — contoh yang dilaporkan
> (`30 Agu 13:00–17:00` → `23 Agu 13:00–17:00`), offset 1/7/14/30, kosongkan-lalu-ketik-ulang, Auto→
> Manual (input hidup lagi, nilai terakhir dipertahankan), mode Daily (jam hilang, patokan 00/23
> bertahan saat balik ke Hourly), dan kedua banner peringatan muncul/hilang tepat. Console bersih.
> Unit test `shiftDaysLocal`: 7 test (batas bulan/tahun, hari kabisat, jam dinding tetap).

---

## 39. StatPill = Agregat Tabel, Bukan Rata-rata Datar (v1.13.1)

**File:** `electron/duckdb-handler.ts` (`OverlaySeries.beforeAgg/afterAgg`, `buildOverlaySeries`,
`handleChartOverlay`), `src/types/index.ts`, `src/ipc/ipcClient.ts`, `src/store/useAppStore.ts`
(`refreshOverlay`), `src/components/KPIChart.tsx`, test: `electron/pillAlignment.itest.ts`.

**Gejala:** untuk KPI yang sama dan window yang sama, pill `Before`/`After` di header panel chart
tak pernah cocok dengan baris tabel di atasnya — mis. tabel `55.647 / 89.778`, pill `52.35 / 82.36`.

**Akar masalah — dua cara agregasi atas baris yang sama:**

| | Sumber | Cara hitung |
|---|---|---|
| **Tabel** | `aggregateEntity` | **satu** query atas seluruh window → `SUM(a)/SUM(b)`, **ter-bobot volume** |
| **Pill (lama)** | `aggregateHour` → `avg()` di renderer | agregat per jam lalu **dirata-rata datar**, **tanpa bobot** |

Untuk KPI rasio keduanya beda secara matematis kecuali tiap jam kebetulan bervolume sama. Diukur
pada engine asli dengan data & window identik:

```
jam 1: delay_time=100,  packets=10   → 10.0
jam 2: delay_time=9000, packets=90   → 100.0

tabel (rasio total)     = (100+9000)/(10+90) = 91.0
pill  (rata-rata datar) = (10+100)/2         = 55.0
```

Rata-rata datar juga **melewati jam kosong** (`null` di-filter), menambah selisih.

**Perbaikan.** `buildOverlaySeries` kini juga memanggil **`aggregateGlobalWindow`** — fungsi yang
sudah ada sejak §28, agregat scope-wide satu nilai per KPI per window, yaitu SQL yang sama dengan
tabel — dan menaruh hasilnya di `OverlaySeries.beforeAgg`/`afterAgg`. `KPIChart` membaca field itu
(`bAgg`/`aAgg`) menggantikan `avg(beforeData)`; helper `avg` dihapus. Biayanya 2 query window per
refresh overlay, kecil dibanding query per-jam yang memang sudah jalan.

Karena field-nya menempel pada `OverlaySeries`, **kedua** produsen ikut terisi tanpa plumbing baru:
`kpi:query` (saat Calculate) dan `kpi:chartOverlay` (saat chip cluster diganti). Efeknya pill sama
persis dengan baris tabel cluster yang sedang dipilih.

**Garis chart sengaja tidak disentuh.** Deret per-jam (`beforeData`/`afterData`, dan garis Timeline
lewat `handleChartTimeline`) sudah benar — satu nilai jujur per jam. Yang keliru hanya cara
meringkasnya jadi satu angka.

**Ikutan yang ditutup sekalian:** `kpi:chartOverlay` kini menerima `granularity`/`dailyMode`/
`busyHourKpi` (opsional, absen ⇒ semua jam). Tanpa itu, mengganti chip cluster di mode **Daily →
Busy Hour** (§28) membuat pill meringkas 24 jam sementara tabel menampilkan jam peak saja. Busy
hour di sini diresolusi atas **cluster aktif**, konsisten dengan §28 ("global atas konteks filter
masing-masing").

> **Verifikasi:** `electron/pillAlignment.itest.ts` (3 test, engine DuckDB asli lewat handler IPC):
> (1) pill `beforeAgg`/`afterAgg` **sama persis** dengan `tableRows[0]`, garis tetap `[10, 100]`,
> dan rata-rata datar lama (`55`) terbukti beda; (2) setelah `kpi:chartOverlay` per cluster, pill
> cocok dengan baris cluster itu untuk dua cluster yang nilainya berbeda; (3) mode Busy Hour
> menyempit ke jam peak — negative control (filter busy-hour dimatikan) gagal persis dengan
> `86.59` vs `130.77`. Jalankan `npm run test:integration` (§34).

---

## 40. Picker File Ingat Folder Terakhir (v1.13.2)

**File:** `electron/main.ts` (`DirMemory`, `loadDirMemory`, `usableDir`, `rememberDir`,
`kpi:openFileDialog`), test: `electron/dialogDir.itest.ts`.

Counter CSV biasanya tersimpan beberapa folder dalam di share; menavigasi ke sana tiap kali
meng-upload adalah friksi yang dihapus di sini. Dialog kini terbuka di folder pilihan terakhir.

### Urutan resolusi `defaultPath`

1. Folder terakhir untuk **peran itu sendiri** (`counter` / `cellList` / `formula`).
2. Kalau peran itu belum pernah dipakai → folder terakhir untuk **peran mana pun** (`last`).
   Jadi Cell List yang baru pertama kali dipilih mendarat di sebelah counter CSV, bukan di Documents.
3. Kalau keduanya kosong atau foldernya sudah tak ada → **tak ada `defaultPath`**, Electron memakai
   default OS. Ini yang terjadi di **launch pertama**.

`usableDir` mem-`stat` folder sebelum menawarkannya — share yang ter-unmount atau folder yang
dihapus diabaikan, bukan diteruskan sebagai path basi.

### Persistensi

Disimpan ke `dialog-dirs.json` di `app.getPath('userData')`, dibaca **lazy** sekali per run
(`userData` butuh app yang sudah ready). Konsekuensinya pengecualian "default OS" hanya berlaku di
launch **pertama kali**, bukan tiap kali app dibuka.

Ini **tidak** menabrak §2 ("tidak ada persistensi"): yang ditulis hanya **path direktori** sebagai
preferensi UI — tak ada data counter maupun isi config. DuckDB tetap `:memory:`, config CSV tetap
dibaca ulang tiap sesi, dan tak ada dependency baru (cukup `fs` + `app.getPath`). Tulis gagal
(profil read-only) di-swallow: memilih file tak boleh ikut rusak karena preferensi gagal disimpan.

### Kenapa state-nya di main process

Ini bukan detail implementasi yang bebas dipindah. **§33.7** memindahkan opsi dialog ke main
tepatnya karena renderer yang bisa mengarahkan `defaultPath` dapat membuka picker berjudul
"Select Cell List" yang sudah berada di folder `.ssh` user — sekali user menekan OK, private key itu
jadi terotorisasi (`pathGuard`, §31) dan terbaca lewat `kpi:readTextFile`.

Karena itu: setiap direktori di sini **diturunkan dari path yang sudah dipilih user** di dialog
native, renderer tak pernah memasoknya dan tak pernah melihatnya. `kind` yang datang lintas bridge
juga divalidasi lewat `OPEN_DIALOGS.get()` (Map, bukan object literal — §33.7) **sebelum** dipakai
meng-index memori folder, jadi key warisan seperti `constructor`/`__proto__` tak pernah sampai ke
objeknya; pembacaan file pun hanya menyalin key di allowlist `DIR_KEYS`.

> **Verifikasi:** `electron/dialogDir.itest.ts` (7 test) menjalankan handler `kpi:openFileDialog`
> yang **sungguhan** dari `main.ts` dengan `app`/`dialog` Electron di-mock: launch pertama tanpa
> `defaultPath`; klik kedua di folder yang sama; fallback global untuk peran baru; slot per-peran
> menang atas fallback; folder terhapus diabaikan (dan kalau semuanya hilang → default OS); cancel
> tak mengubah apa pun; `kind` tak dikenal ditolak. Persistensi diuji dengan **restart sungguhan**
> (`vi.resetModules()` + re-import `main.ts`, jadi cache in-memory benar-benar kosong) — negative
> control yang mematikan pembacaan file gagal persis di test itu. `npm run test:integration` (§34).

---

## 41. Nilai Cluster: Median / P10 / P90 antar-Cell (v1.14.0)

**File:** `electron/security.ts` (`ClusterRollup`, `safeRollup`, `rollupExpr`),
`electron/duckdb-handler.ts` (`QueryCtx.memberCol`, `rollupActive`, `splitByRollup`,
`rollupSelectExprs`, `memberCte`, `aggregateEntity`/`aggregateHour`/`aggregateGlobalWindow`),
`src/utils/configFiles.ts` (`isVolumeKpi`, `percentileTail`), `src/store/useAppStore.ts`
(`clusterRollup`, `setClusterRollup`, `setKpiWeighted`, `keepWeightedOverrides`),
`src/components/Sidebar.tsx` (`ClusterRollupPanel`, chip per-KPI), `src/components/DataTable.tsx`
(badge `n`), test: `electron/clusterRollup.itest.ts` + `src/utils/configFiles.test.ts`
+ `electron/security.test.ts`.

### Masalah

Baris cluster selalu satu `SUM(a)/SUM(b)` yang **dikumpulkan atas seluruh cell-jam** di
cluster itu. Untuk KPI rasio, itu berarti cell bervolume besar **mendominasi** angka cluster.
Terukur pada engine asli (5 cell, satu di antaranya membawa 9000 attempt):

```
per-cell CSSR:  A 10%   B 90%   C 50%   D 99%   E 0,056%   (E = 5/9000)

weighted = (10+90+50+99+5) / (100+100+100+100+9000) x 100 = 2,70 %   <- nilai cell E
median   =                                                  50,0 %   <- cell tipikal
```

Keduanya benar; yang pertama menjawab "berapa rasio total cluster", yang kedua "seperti apa
cell pada umumnya di cluster ini". Sebelumnya hanya yang pertama tersedia.

### Toggle

Section **Scope** (hanya saat scope = `cluster`) mendapat **Cluster value**:

| Pilihan | Nilai cluster |
|---------|----------------|
| **Weighted** (default) | perilaku lama persis — satu total dikumpulkan atas semua cell-jam |
| **Median** | KPI dihitung per cell atas seluruh window, lalu `median()` antar-cell |
| **P10** / **P90** | idem, `quantile_cont(k, 0.1)` / `(k, 0.9)` |

Tombol roll-up sengaja bernama **literal** ("P10"/"P90"), bukan "worst": P10 selalu ekor
bawah dan P90 ekor atas, tapi **sisi mana yang buruk berbalik mengikuti arah KPI** — untuk
CSSR (`direction: UP`) decile yang menyakitkan ada di **P10**, sedangkan untuk Drop Rate
(`DOWN`) ada di **P90**. Satu label global akan salah untuk separuh KPI sekaligus, jadi
bacaannya dieja **per KPI** di chip sidebar: `P10 · worst`, `P90 · best`, dan sebaliknya
(`percentileTail` di `src/utils/configFiles.ts`).

Chip **diam** (tanpa sufiks) di dua keadaan, karena tak ada yang jujur untuk dikatakan:
`median` adalah cell tipikal ke arah mana pun KPI menunjuk, dan **auto-KPI (§26)** membawa
`direction: "UP"` yang tak pernah dipilih siapa pun — menyebut P90 sebuah counter mentah
sebagai "best" berarti mengarang klaim dari sebuah default (utilisasi PRB yang lebih tinggi
bukan hal yang lebih baik). Tooltip-nya menyebutkan alasan itu.

**Hanya di scope cluster.** Cluster adalah satu-satunya level yang punya populasi anggota di
bawahnya untuk dideskripsikan; di scope cell barisnya **adalah** anggota itu, dan di `all`
tak ada pengelompokan sama sekali.

### Populasi: antar-cell, per window

Grain lapis dalam = **cell** (`QueryCtx.memberCol`; `entity_enodeb` bila hanya file eNodeB
yang dimuat). Satu nilai per cell untuk **seluruh** window, lalu statistik antar-cell:

```sql
WITH m AS (                                   -- lapis dalam: formula user, per cell
  SELECT entity_cluster AS __e, entity_cell AS __m, (SUM(a)/NULLIF(SUM(b),0)*100) AS k0
  FROM cell_counters WHERE ... GROUP BY entity_cluster, entity_cell
)
SELECT __e AS entity, count(*) AS __n, median(k0) AS k0   -- lapis luar: distribusi
FROM m GROUP BY __e
```

Alternatif yang ditolak: populasi antar **cell-jam**. Itu mencampur ragam spasial dan temporal,
sehingga P10 ikut menangkap jam sepi, bukan hanya cell buruk.

Pada jalur JOIN multi-cluster (§21), lapis dalam di-`GROUP BY cc.cluster, co.entity_cell` —
cell yang milik dua cluster ikut memberi suara di **keduanya**.

### KPI volume tetap weighted

"Payload cell median" tak menjawab pertanyaan apa pun tentang cluster; yang ditanya adalah
totalnya. `KpiFormula.weighted` menandai KPI semacam itu, di-seed oleh **`isVolumeKpi`**
(nama/counter mengandung traffic, payload, volume, erlang, byte, octet, tonnage — atau unit
KB/MB/GB/TB/Erl) dan **dapat dikoreksi per KPI** lewat chip di daftar KPI sidebar
(Σ = weighted, sebaliknya = nama roll-up aktif). Chip hanya muncul saat roll-up bukan
`weighted`, karena di sana semua KPI memang weighted.

Heuristiknya **sengaja sempit**: throughput (Mbps) dan utilisasi **tidak** masuk — keduanya
laju per-cell yang justru sebaran antar-cell-nya menarik. Term yang salah menangkap laju lebih
buruk daripada yang melewatkan volume: yang terlewat terlihat di sidebar dan bisa dibalik user,
sedangkan default keliru yang tak terlihat itulah yang diam-diam membuat angka tak bisa
dipercaya. Batas kata dipakai agar `erl` tak menyala di dalam `overload`.

Override user **bertahan melewati re-parse** (`keepWeightedOverrides`, kembar `prevAggOf` §26) —
kalau tidak, heuristik akan diam-diam memasang kembali jawabannya sendiri dan angka bergerak
tanpa sebab yang terlihat.

**Dua query, bukan satu.** KPI distribusi dan KPI weighted dijalankan terpisah lalu di-merge
pada `kpi_id` (`splitByRollup`): begitu lapis dalam meringkas tiap cell jadi satu nilai, rasio
berbobot yang benar **tak bisa** dipulihkan dari sana — `SUM(nilai per-cell)` bukan
`SUM(a)/SUM(b)`.

### Konsistensi ke chart, dan apa yang sengaja TIDAK ikut

| Ikut roll-up | Alasan |
|--------------|--------|
| **StatPill** Before/After/Δ (`aggregateGlobalWindow`) | tabel median di sebelah pill weighted persis kekeliruan §39 memakai baju baru |
| **Garis Timeline** (`aggregateHour`, hourly & daily) | tiap titik = statistik antar-cell yang punya baris di jam/hari itu |
| **Day Compare** (§20) | sumbernya `aggregateHour` yang sama |

| **Tidak** ikut | Alasan |
|----------------|--------|
| **Busy hour** (`busyHoursForWindow`) | "jam puncak jaringan" adalah pertanyaan tentang **total**; "jam saat cell median memuncak" akan memilih jam lain yang kurang berguna |
| **Export Raw** (§27) | barisnya sudah per cell per jam — tak ada level untuk di-roll-up |

Pill dihitung atas **cluster aktif** (`req.cluster`), jadi setelah ganti chip cluster ia cocok
dengan baris tabel cluster itu — sama seperti §39.

### Badge `n`

Tabel menampilkan jumlah cell di populasi (`nBefore`, plus `→ nAfter` bila berbeda). Median
atas 4 cell dan atas 400 tampil identik di kolom nilai padahal bukan klaim yang sama, dan kedua
window bisa berbeda populasinya karena cell tanpa baris di suatu window tidak masuk hitungan.
`count(*)` dihitung atas anggota yang punya baris di window itu — bukan per-KPI, jadi KPI
dengan pola NULL berbeda memakai angka yang sama.

### Keamanan — `ALLOWED_FUNCS` tidak ditambah

`median`/`quantile_cont` **tidak pernah** boleh dijangkau dari string user. Keduanya
dibangkitkan `rollupExpr` dari tabel tetap yang di-key oleh enum tervalidasi (`safeRollup`;
nilai tak dikenal → `weighted`), dan hanya diterapkan pada alias internal `k0`, `k1`, …
Formula CSV tetap ada di lapis **dalam**, melewati `autoQuoteFormula` + `isSafeQuotedFormula`
persis seperti sebelumnya — formula yang menyebut `median(...)` **tetap ditolak** (§29), dan
`security.test.ts` mengunci hal itu supaya roll-up ini tak diam-diam membuka pintu yang
allowlist ada untuk menutupnya.

### Batasan yang diketahui

- **Δ pada median bukan median dari Δ per cell.** Baris tabel membandingkan median Before
  dengan median After — dua ringkasan populasi. Itu bukan "perbaikan cell tipikal", karena
  cell yang membentuk kedua median tak harus sama.
- **Populasi bisa berbeda antar-window** (lihat badge `n`). Disengaja: memaksa irisan cell yang
  sama akan diam-diam membuang cell yang baru on-air di periode After.
- **P10/P90 dengan sedikit cell** adalah interpolasi antar dua cell (`quantile_cont`), bukan
  nilai cell sungguhan. Untuk cluster berisi 3–4 cell, angkanya lebih baik dibaca sebagai
  batas kasar daripada sebagai "cell ke-10 persentil".

> **Verifikasi:** `electron/clusterRollup.itest.ts` (10 test, engine DuckDB asli lewat handler
> IPC): weighted `2,7021` vs median `50` vs P10 `4,0333` vs P90 `95,4` pada fixture di atas;
> **negative control** menuntut kedua angka itu benar-benar berjauhan (>40) agar test tak lolos
> karena roll-up diabaikan diam-diam; payload tetap `35` (SUM 5 cell) di dalam query yang sama
> dengan CSSR median; scope cell tak tersentuh (5 baris, tanpa `n`); roll-up tak dikenal
> mendarat di weighted; pill = baris tabel, dan negative control yang **menghapus**
> `clusterRollup` dari payload `kpi:chartOverlay` gagal persis seperti seharusnya. Sidebar
> dikemudikan lewat DOM di Vite dev server: chip menandai CSSR/Drop Rate/Throughput sebagai
> `Median` dan Payload/Traffic sebagai `Σ`, klik chip membalik override tanpa ikut mengubah
> seleksi KPI, dan chip hilang saat kembali ke `Weighted`. Label ekor diverifikasi dengan empat
> KPI dua arah berdampingan: pada **P10** → CSSR/Availability `worst`, Drop Rate/Latency `best`;
> pada **P90** keempatnya **berbalik** persis. `percentileTail` punya 4 unit test sendiri
> (termasuk auto-KPI yang harus diam). Jalankan `npm run test:integration` (§34).

---

## 42. Tab Trend — Chart tanpa Framing Before/After (v1.15.0)

**File:** `src/store/useAppStore.ts` (`ViewMode`), `src/components/Header.tsx` (tab keempat),
`src/App.tsx` (routing view), `src/components/KPIChart.tsx` (prop `plain` →
`ChartPanel` → `TimelineChart`).

Chart Timeline selalu membingkai dirinya sebagai komparasi: pita periode, label
`BEFORE`/`AFTER`, garis yang berganti warna di tepi jendela (§23), dan pill
`Before`/`After`/`Δ` di header panel (§39). Itu benar untuk pertanyaan B/A — tapi
tidak semua pembacaan chart adalah pertanyaan B/A. Untuk screenshot ke laporan,
atau untuk KPI yang kebetulan sedang tidak dikomparasi, framing itu **mengklaim
sesuatu yang tidak dimaksud**: pembaca melihat dua periode yang seolah sedang
dipertentangkan.

Tab **Trend** (header: `Table` · `Chart` · **`Trend`** · `Split`) menampilkan
permukaan chart yang sama tanpa anotasi itu.

| | Chart | Trend |
|---|-------|-------|
| Pita periode + label `BEFORE`/`AFTER` | ada | **tidak** |
| Warna garis/bar | gradient per periode (chartA/chartB/netral) | **satu warna datar** (`chartA`) |
| Pill `Before`/`After`/`Δ` (dan `Δ₁`/`Δ₂` dual) | ada | **tidak** |
| Timeline / Day Compare, Line/Bar/Area, dual axis, Y-axis, kolom, resize, filter cluster, export CSV | ada | **sama persis** |

**State-nya sengaja dibagi.** Kedua tab memakai `chartPanels`, `chartMode`,
`timelineRange`, `selDays` dan `timelineDataMap` yang sama: keduanya berbeda
**hanya pada apa yang dianotasi**, jadi susunan panel yang dibangun di satu tab
adalah persis susunan yang diinginkan saat pindah ke tab lain — dan tak ada
query IPC tambahan sama sekali. Yang tetap lokal per-instance adalah state
sesi milik komponen (`yFit`, `cols`, `sizes`, `types`, §19/§22/§35), sama seperti
yang sudah hilang saat berpindah Table↔Chart.

**Implementasi = satu prop, bukan komponen kedua.** `plain` mengalir
`KPIChart → ChartPanel → TimelineChart`; di dalamnya `bBand`/`aBand` menjadi
`null` (ReferenceArea, pattern arsir §36, dan stop gradient ikut gugur bersama
mereka) dan slot 1 dilukis `flat = chartA` — jalur `flat` yang memang sudah ada
untuk mode dual, sehingga bar pun otomatis memakai satu warna tanpa `<Cell>`
per-titik. Menyalin `TimelineChart` akan membuat dua salinan aturan geometri
mark §35 yang harus dijaga selaras; satu prop tidak.

**Yang tidak berubah:** tab Chart (diverifikasi berdampingan — pita arsir dual
dan pill `Δ₁`/`Δ₂` utuh), Day Compare (mode itu memang tak pernah punya pita
maupun pill, jadi kedua tab identik di sana), dan seluruh backend/IPC/store data
— `ViewMode` hanya bertambah satu nilai.

> **Verifikasi:** dirender di harness sementara (App penuh dengan store di-seed ke
> `results`, tanpa DuckDB) dan dikemudikan lewat DOM: Trend single-line = satu
> garis biru datar tanpa pita/pill; Trend dual (CSSR garis kiri + Payload bar
> kanan) = tanpa pita arsir dan tanpa `Δ₁`/`Δ₂`, penanda `Y: 0-based (right)`
> tetap; Trend + Bar single = bar seragam `chartA`; dan tab Chart yang sama
> **terbukti tak berubah**. Console bersih; typecheck renderer + electron bersih,
> 103 unit test lolos.

---

## 43. Export Raw Level Cluster — Agregasi Mengikuti Operator KPI (v1.16.0)

**File:** `electron/security.ts` (`ExportLevel`/`safeExportLevel`, `AggOp`/`safeAgg`/`aggExpr`),
`electron/duckdb-handler.ts` (`handleExportRaw`), `src/types/index.ts` (`ExportLevel`),
`src/ipc/ipcClient.ts` (`ExportRawParams.level`/`counterAgg`),
`src/components/RawExportPage.tsx` (`Segmented`, section **Level**), test:
`electron/clusterLevelExport.itest.ts` + `electron/security.test.ts`.

Export Raw (§27) selalu menulis **satu baris per cell (atau eNodeB) per jam**. Untuk analisis
di level cluster, user harus mem-pivot sendiri di Excel — dan pivot itu tak tahu operator mana
yang benar untuk tiap counter. Section **Level** menambah pilihan kedua:

| Level | Baris |
|-------|-------|
| **Per Cell / Per eNodeB** (default) | perilaku lama persis |
| **Per Cluster** | **satu baris per cluster per jam** |

### Agregasi counter = operator di panel KPI

Ini inti fiturnya. Di mode Raw-only (§26) tiap counter sudah punya operator yang dipilih user
(`AVG`/`SUM`/`MAX`/`MIN`) lewat dropdown di daftar KPI sidebar. Operator **itu** yang dipakai
menggulung counter ke level cluster, sehingga angka di CSV sama dengan KPI yang sedang
ditampilkan aplikasi — bukan tafsiran lain.

Counter yang **tidak** punya operator KPI (mis. saat Formula file dimuat, yang KPI-nya berupa
ekspresi, bukan operator per-counter) di-**SUM**. Bukan pilihan sembarang: total adalah
satu-satunya roll-up yang tetap **bisa dihitung ulang di hilir** — rasio yang dibangun dari
SUM pembilang dibagi SUM penyebut masih rasio yang benar, sedangkan dari nilai yang sudah
dirata-rata tidak bisa dipulihkan. Panel menampilkan rekap operator yang akan dipakai
(`AVG ×4 · SUM ×2`) supaya keputusan itu terlihat sebelum export, bukan ditemukan sesudahnya.

### Kolom

```
Date · Hour · Cluster · Cell_Count · [kolom KPI] · [counter…]
```

- Kolom identitas per-entity dan blok posisional `Cluster_1..N` (§37) **hilang** — barisnya
  sendiri sudah cluster; tak ada yang tersisa untuk ditempatkan di kolom-kolom itu.
- **`Cell_Count` wajib ada** (`eNodeB_Count` bila sumbernya file eNodeB). Cluster-jam yang
  teragregasi dari 3 cell terbaca **identik** dengan yang dari 20 tanpa angka itu — argumen
  yang sama persis dengan badge `n` pada tabel roll-up (§41).
- **Kolom KPI** (bila Formula file dimuat) memakai **ekspresi yang sama** seperti sebelumnya;
  yang berubah hanya grupnya. Di level entity `GROUP BY ALL` menghasilkan grup satu-baris
  sehingga `SUM(a)/SUM(b)` terdegenerasi ke nilai baris itu; di level cluster grup itu berisi
  seluruh cell-jam, jadi hasilnya **nilai cluster ter-bobot** — bukan rata-rata rasio per-cell,
  yaitu kekeliruan §39 satu tingkat di bawah.

### Pengelompokan mengikuti jalur agregasi KPI

Cluster-nya ditentukan seperti `buildCtx(scope='cluster')`, termasuk **JOIN multi-cluster**
(§21) sehingga cell milik dua cluster ikut menyumbang di **keduanya**, dan bucket
`outside cluster` yang muncul sebagai barisnya sendiri. Ia **tidak** bisa memanggil `buildCtx`
langsung: fungsi itu memilih tabel dari state hasil parse, sementara export harus menghormati
**Data Source** yang dipilih user di halaman ini.

Busy hour (§27/§28) tetap **orthogonal** — filternya menyentuh `ts`, jadi "Busy hour only"
di level cluster berarti satu baris per cluster per hari pada jam puncak jaringan.

### Keamanan

Operator datang **per counter dari renderer**, jadi ia adalah sink SQL satu tingkat di bawah
kolom formula (§29) dan diperlakukan sama dengan enum roll-up §41:

- `safeAgg` membatasinya ke empat nilai (fallback **SUM**), `aggExpr` memvalidasi ulang saat
  membangun ekspresi, dan `safeExportLevel` menggerbangi `level`.
- **Kunci** map counter hanya **dicari** (`aggMap.get(col)` atas daftar counter tepercaya dari
  `state`), tak pernah dipakai membentuk identifier — nama kolom tetap lewat `quoteIdent` (§31).
- Map dibangun lewat `Object.entries` sehingga key warisan (`__proto__`) tak pernah masuk.
- `ALLOWED_FUNCS` **tidak** ditambah: `AVG`/`SUM`/`MAX`/`MIN` memang sudah ada di sana, dan
  jalur ini tak memberi formula user kemampuan baru apa pun.

> **Verifikasi:** `electron/clusterLevelExport.itest.ts` (7 test, engine DuckDB asli lewat
> handler IPC sungguhan, CSV hasilnya dibaca balik). Fixture-nya sengaja timpang (att 100 vs
> 900 di satu cluster) supaya dua kegagalan diam tak bisa lolos: **negative control** pertama
> menuntut `att` terbaca `500` dengan `AVG` dan `1000` tanpa `counterAgg` — mematikan `aggOf`
> membuatnya gagal persis begitu; kedua menuntut CSSR ter-bobot `54` dan **bukan** rata-rata
> rasio per-cell `70` — menambahkan `memberCol` ke `GROUP BY` menggagalkan 6 dari 7 test.
> Ikut dipatok: operator tak dikenal (`"MEDIAN(x); COPY … --"`, `'avg'` huruf kecil) mendarat
> di SUM tanpa file `pwn.csv` tercipta; `level` tak dikenal mendarat di export per-entity yang
> tak berubah; dan cell multi-cluster terhitung di kedua barisnya. UI dikemudikan lewat DOM di
> harness sementara: rekap operator `AVG ×4 · SUM ×2` cocok dengan panel KPI, dan mengganti
> Data Source ke eNodeB mengubah label jadi `Per eNodeB` + `eNodeB_Count`. Jalankan
> `npm run test:integration` (§34).

---

## 44. Chart Mode “Per Object” — 1 KPI, Banyak Objek (v1.17.0)

**File:** `electron/duckdb-handler.ts` (`buildTrendCtx`, `cellSeriesExpr`, `trendWhere`,
`seriesLabels`, `entityAgg`, `handleChartEntityTrend`, `TREND_MAX_SERIES`),
`electron/preload.ts`, `src/ipc/ipcClient.ts` (`chartEntityTrend`), `src/types/index.ts`
(`EntityTrendData`), `src/store/useAppStore.ts` (`chartMode "entity"`, `entityTrendMap`,
`refreshEntityTrend`, `refreshChart`), `src/design/tokens.ts` (`SERIES_PALETTE`),
`src/components/KPIChart.tsx` (`EntityTrendChart`, `EntityTooltip`), test:
`electron/entityTrend.itest.ts`.

### Masalah

`Timeline` (§23) menggambar **satu garis agregat** untuk seluruh scope. Itu jawaban yang
benar untuk “bagaimana kondisi jaringan” dan jawaban yang salah untuk “yang mana yang
menarik turun”: satu cell yang anjlok separuh **hilang ke dalam rata-rata** tetangganya.
Pada fixture integration test, tiga cell 10% / 90% / 20% di satu site meringkas jadi
**40%** — angka yang tidak dimiliki satu cell pun.

### Toggle

`ChartModeToggle` kini tiga: **Timeline** · **Day Compare** · **Per Object**. Objek yang
digambar ditentukan **scope di sidebar**:

| Scope | Satu garis = | Legend |
|-------|--------------|--------|
| **enodeb** | tiap **cell** di bawah eNodeB yang dicentang | `eNodeBID_CI` (mis. `155034_53`) |
| **cluster** | tiap cluster yang dicentang | nama cluster |
| **cell** | tiap cell yang dicentang | `eNodeBID_CI` |
| **all** (tak punya seleksi) | tiap cluster | nama cluster |

Label cell memakai **kunci majemuk** `enodeb_id || '_' || cell_id`, bukan Local Cell ID
saja: `cell_id` **tidak unik antar-site**, jadi cell 1 milik dua eNodeB harus menjadi dua
garis — bukan satu rata-rata yang tak dimiliki keduanya. Bila kedua bagian kosong, label
jatuh ke `entity_cell`; tanpa `coalesce` satu kolom NULL akan meruntuhkan seluruh label
jadi NULL dan menyeret semua baris semacam itu ke satu seri tanpa nama.

### Kolom filter ≠ kolom grouping

Ini perbedaan tunggal yang membuatnya tak bisa memakai `buildCtx`/`whereClause`. Mencentang
tiga eNodeB lalu meminta cell-nya berarti “baris yang `entity_enodeb`-nya salah satu dari
tiga ini, satu garis per cell di bawahnya” — **filter tetap di level eNodeB sementara kunci
seri turun ke cell**. `whereClause` memakai satu kolom untuk kedua tugas, yang di sini akan
mencocokkan label cell dengan nama eNodeB dan mengembalikan kosong. `TrendCtx` karena itu
membawa `filterCol` terpisah dari `entityCol`.

Di scope eNodeB sumbernya **sengaja `cell_counters`** walau file counter eNodeB dimuat
(yang akan dipilih `buildCtx`): tabel eNodeB tak punya cell untuk dipecah, dan counter
eNodeB toh sampai ke baris cell lewat **pewarisan saat parse**. Konsekuensinya angka di
mode ini bisa berbeda dari tabel KPI scope eNodeB — memang beda pertanyaan.

### Cap 20 garis, diterapkan di SQL

Scope cell tanpa seleksi cocok dengan **seluruh** cell di file (4626 pada dataset ini), dan
kedua ujung patah pada ukuran itu: palet berulang jauh sebelum sana sehingga legend berhenti
mengidentifikasi apa pun, dan payload-nya `series × jam` nilai. Karena itu daftar objek
di-query lebih dulu (`seriesLabels` — satu kolom, tanpa ekspresi KPI, `ORDER BY` nama), lalu
20 pertama dijadikan `IN (...)` pada query sebenarnya — **baris-baris itu tak pernah keluar
dari DuckDB**. Panel menulis `20 cells of 4626`; memotong diam-diam akan membuat chart
mengklaim sesuatu yang tidak benar.

`SERIES_PALETTE` (20 warna) dipakai menggantikan `CHART_PALETTE` (10) justru karena di mode
ini **warna adalah satu-satunya pembeda garis**. Panjangnya sama dengan cap ⇒ tak mungkin ada
dua garis sewarna dalam satu panel. Urutannya berselang-seling keluarga warna, sebab objek
yang berurutan biasanya cell bersaudara di satu site. Warna itu muncul di **chip legend**
bersama namanya (di luar area plot: legend bawaan Recharts akan memakan sebagian besar tinggi
panel dan tak bisa di-scroll).

### Tanpa framing Before/After — di kedua tab

Mode ini tak pernah menggambar pita periode, gradient B/A, maupun pill Before/After/Δ,
termasuk di tab **Chart**. Alasannya sama dengan mode dual §36: pita periode menuntut kanal
warna yang sudah dipakai objek, dan pill yang meringkas seluruh scope di atas chart berisi
20 objek adalah kekeliruan §39 dalam bentuk baru. Pemilih **2nd KPI** (§36) dan pemilih
**jenis chart** (§35) juga tak ditampilkan — satu KPI, garis saja, sesuai definisi mode.

### Yang ikut, dan yang tidak

| Ikut | Catatan |
|------|---------|
| **Roll-up cluster** (§41) | di scope cluster tiap garis dihitung dengan roll-up yang sama seperti tabel (median 20% vs weighted 40% pada fixture) |
| **Granularity daily + busy hour** (§28) | satu titik per hari per objek; busy hour tetap **weighted & scope-wide** — jam puncak jaringan, bukan jam puncak satu garis |
| **Chip cluster, Y-axis (§19), 1/2 kolom + resize (§22), export CSV** | tak ada perubahan perilaku |

| **Tidak** ikut | Alasan |
|----------------|--------|
| Slot KPI kedua / dual axis (§36) | mode ini **adalah** satu KPI banyak seri; sumbu kedua akan menumpuk dua kanal identitas |
| Jenis chart Line/Bar/Area (§35) | 20 seri bar akan saling menutup; line adalah satu-satunya mark yang terbaca di sini |
| Day Compare | mode itu sudah memakai kanal warnanya untuk satu seri per hari (§20) |

`refreshChart` di store adalah **satu titik dispatch** untuk ketiga mode, menggantikan
rantai `if (chartMode === "timeline") ... else if ("dayCompare")` yang tersebar di lima
tempat — sebuah mode baru tak bisa lagi terlupakan di salah satunya.

### Keamanan

Tak ada permukaan baru: `scopeSel` tetap melewati `sqlStr`, `scopeFilter` lewat `safeScope`,
roll-up lewat `safeRollup`, dan label objek — walau berasal dari query sendiri — di-`sqlStr`
juga saat dipakai membatasi query kedua. Ekspresi label dibangun dari **nama kolom tetap**
milik skema, bukan dari input. `ALLOWED_FUNCS` **tidak** ditambah.

> **Verifikasi:** `electron/entityTrend.itest.ts` (14 test, engine DuckDB asli lewat handler
> IPC sungguhan). Fixture: dua site, lima cell, tiga jam di dua hari, dengan Local Cell ID 1
> ada di **kedua** site. Yang dipatok: eNodeB terpilih pecah jadi `155034_1/2/3` dengan nilai
> per-cell `[10,12] [90,92] [20,22]`; **negative control** menuntut agregat site (`40`, yang
> diverifikasi lewat `kpi:chartTimeline` di window yang sama) **tidak** muncul sebagai garis
> mana pun — kalau grouping runtuh ke eNodeB, test ini gagal; cell bernomor sama di dua site
> tetap dua garis; scope cluster memberi `C1 [40,42]` / `C2 [50,52]`, dan `median` memberi
> `[20,22]`; chip cluster + JOIN multi-cluster (cell milik dua cluster ikut menghitung di
> keduanya); daily memberi satu titik per hari; seleksi tak cocok → nol seri, bukan error;
> `scopeSel` berisi `'; DROP TABLE cell_counters; --` tetap jadi string biasa dan tabel masih
> ada sesudahnya; scope tak dikenal mendarat di cluster; cap memberi 20 dari 25 dengan label
> unik dan terurut. UI dikemudikan lewat DOM di harness sementara: 20 garis dengan **20 warna
> unik** yang cocok dengan chip legend, header `20 cells of 25 · 48 points`, tooltip terurut
> menurun + “+8 more”, dan tab Chart mode Timeline **terbukti tak berubah** (pita B/A +
> gradient utuh). Jalankan `npm run test:integration` (§34).

---

## 45. Export Raw — Filter Cluster (v1.18.0)

**File:** `electron/security.ts` (`safeNameList`), `electron/duckdb-handler.ts` (`handleExportRaw`),
`src/ipc/ipcClient.ts` (`ExportRawParams.clusters`), `electron/preload.ts`,
`src/components/RawExportPage.tsx` (section **Clusters**), `src/components/MultiSelect.tsx`
(**baru** — dipindah dari `Sidebar.tsx`), test: `electron/clusterFilterExport.itest.ts` +
`electron/security.test.ts`.

Export Raw (§27, §43) selalu menulis **seluruh** cell di rentang hari. Untuk analisis satu area,
user harus membuang baris cluster lain sendiri di Excel — dan kolom `Cluster_1..N` yang posisional
(§37) membuat filter spreadsheet itu mudah salah: cluster yang dicari bisa ada di kolom mana saja.

### UI

Section **Clusters** (hanya muncul bila ada > 1 cluster):

| Mode | Isi export |
|------|------------|
| **All clusters** (default) | perilaku lama persis |
| **Selected clusters** | hanya cell/eNodeB anggota cluster yang dicentang |

- Checklist memakai `MultiSelect` yang sama dengan sidebar (search, All/None, badge jumlah cell),
  **diisi awal** dari cluster yang dicentang di sidebar saat scope = cluster.
- Mode tetap **All clusters** sampai user menggantinya. Membuka halaman export tak boleh diam-diam
  mengubah isi file dari alur kerja yang sudah ada hanya karena sidebar kebetulan punya seleksi.
- Ringkasan menampilkan jumlah **cell unik** di cluster terpilih (dari `cellClusterIndex`; cell di
  dua cluster terpilih dihitung sekali — **bukan** jumlah badge).
- `Selected clusters` tanpa satu cluster pun → error di UI dan IPC **tidak** dipanggil.
- Nama file: `raw_data_cell_CL_X_…csv` (1 cluster) atau `raw_data_cell_3clusters_…csv`.

### Aturan keanggotaan: cluster mana pun

Entitas ikut bila **salah satu** cluster-nya dipilih — aturan yang sama dengan badge jumlah cell di
Scope (`clusterCellCounts`). Cara SQL-nya berbeda per jalur, karena tabelnya menyimpan keanggotaan
secara berbeda:

| Level / sumber | Klausa | Kenapa |
|----------------|--------|--------|
| Per Cell, `hasMultiCluster` | `EXISTS (SELECT 1 FROM cell_clusters cc WHERE … AND cc.cluster IN (…))` | `cell_counters` hanya menyimpan cluster **pertama**; `EXISTS` (bukan JOIN) supaya cell di dua cluster terpilih ditulis **sekali** |
| Per Cell, satu cluster/cell | `entity_cluster IN (…)` | cluster pertama = satu-satunya |
| Per eNodeB | `enodeb_id IN (…)` dari `state.enodebClusterMap` | `enodeb_counters` juga hanya cluster pertama, dan eNodeB tak punya tabel keanggotaan; lookup yang sama mengisi kolom `Cluster_N`-nya, jadi baris keluar **tepat** bila salah satu kolom itu menampilkan cluster terpilih |
| Per Cluster | `clusterCol IN (…)` (lewat JOIN bila multi-cluster) | baris **adalah** cluster; hanya baris cluster terpilih yang ditulis |

Contoh yang dipatok test: cell `CL_X` + `CORE`, dengan `CORE` hanya di kolom `Cluster 2`. Memilih
`CORE` mengekspornya; filter di `entity_cluster` akan mengekspor **nol** baris.

Bucket `outside cluster` (§21) bisa dipilih seperti cluster lain.

### Busy hour tetap network-wide

Jam sibuk dihitung **sebelum** filter, atas seluruh sumber (sama seperti tabel KPI, §28). Akibatnya
invarian yang dipegang fitur ini sederhana: **file yang difilter = file tanpa filter dikurangi baris
cluster lain** — tak ada baris tersisa yang berganti jam atau nilai hanya karena tetangganya
dibuang. Alternatif yang ditolak (jam puncak cluster terpilih) akan membuat baris cell yang sama
keluar di jam berbeda tergantung cluster apa yang ikut dicentang.

### Keamanan

Nama cluster datang dari renderer ⇒ sink SQL. `safeNameList`:

- `null`/`undefined` → `null` = **tanpa filter** (payload lama tetap berperilaku lama).
- Non-array (string, object, angka) → `[]` → klausa `1 = 0`. **Fail closed**: filter yang rusak tak
  boleh melebar jadi "export semua baris".
- Entri non-string **dibuang**, bukan di-`String()` — `String(null)` akan mengarang cluster bernama
  `"null"`, dan objek ber-`toString` akan menjalankan logika bentukan renderer di main process.
- Setiap nama (dan setiap `enodeb_id` hasil lookup) tetap lewat `sqlStr`; nama cluster sah yang
  mengandung `'` (mis. `KAB'X`) round-trip utuh. `ALLOWED_FUNCS` **tidak** ditambah.

> **Verifikasi:** `electron/clusterFilterExport.itest.ts` (17 test, engine DuckDB asli lewat handler
> IPC sungguhan, CSV dibaca balik). Asersi inti membandingkan file terfilter dengan file tanpa filter
> yang disaring di JS pada `Cluster_1/2` — harus **identik baris-per-baris**. Ikut dipatok: kolom KPI (`GROUP BY ALL`) tetap bernilai sama, cluster di
> kolom kedua, cell di dua cluster terpilih ditulis sekali, nama ber-`'`, bucket outside, filter
> kosong/tak dikenal/malformed → 0 baris dengan header utuh, nama injeksi → 0 baris dan tabel masih
> utuh sesudahnya, level Per Cluster (JOIN dan non-JOIN), eNodeB dengan keanggotaan penuh, dan busy
> hour: baris `CL_Y` tetap di jam 2 milik jaringan walau puncak cluster itu jam 1. **Mutation test**:
> memfilter cell & eNodeB di cluster pertama saja → 5 test gagal; menghitung busy hour atas cluster
> terpilih → test busy hour gagal. UI dikemudikan di Vite dev server dengan store di-seed dan
> `electronAPI` di-mock: checklist terisi dari sidebar, `3 cells in 2 clusters` untuk `CL_X`+`CORE`
> (bukan 4), payload `clusters` terkirim, `All clusters` mengirim `undefined`, seleksi kosong
> memunculkan error tanpa panggilan IPC, dan section hilang saat hanya 1 cluster. Console bersih.
> Jalankan `npm run test:integration` (§34).

---

## 46. Kolom Identitas Tak Pernah Jadi Counter (v1.18.1)

**File:** `electron/duckdb-handler.ts` (`NON_COUNTER`), test: `electron/identityColumns.itest.ts`.

**Aturan:** setiap ejaan header yang dibaca deteksi kunci — `findTimeKey`, `detectSystem`/`resolveCell`,
dan lookup `enbKey`/`neKey` di `enrichEnodebFile` — **wajib** terdaftar di `NON_COUNTER`. Filter
`!NON_COUNTER.has(lc) && !META_FIELDS.has(lc)` adalah satu-satunya sumber `counterCols`; staging DDL
(`stagingCols`), union/merge SQL (`buildCellMergeSql`/`buildEnodebMergeSql`), `state.counterColumns`
dan `cellTableCounters`/`enodebTableCounters` semuanya turunannya. Ejaan yang dibaca tapi tak terdaftar
menjadi identitas **dan** counter sekaligus: diwariskan ke `cell_counters`, dijumlahkan di export level
cluster (§43), ditawarkan sebagai auto-KPI (§26), dan ditulis sebagai kolom di setiap export raw.

| Jalur | Ejaan yang ditambahkan |
|---|---|
| File eNodeB (`enrichEnodebFile`) | `enodeb id`, `ne_name` |
| Fallback 4G `resolveCell` (file cell tanpa kolom `Cell`) | `cell_name`, `cell name`, `local cell id`, `cellid`, `enodebid`, `enodeb_name`, `enodeb function name`, `cell_type`, `cell fdd tdd indication` |
| Export PRS Huawei | `period (min)` (ber-spasi; set lama hanya punya `period(min)`) |

`ne_name`/`cell_name`/`enodeb_name`/`cell_type` sebenarnya sudah tertutup lewat `META_FIELDS`, tapi
tetap didaftarkan: `META_FIELDS` adalah kunci baris **output** yang dicadangkan, `NON_COUNTER` adalah
ejaan header **input**, dan mengubah salah satunya tak boleh diam-diam membuka lubang ini lagi.

**Counter sah tidak ikut terbuang:** pencocokan pada nama lengkap (lowercase), bukan substring —
`eNodeB ID Changes` atau `L.Cell.Unavail.Dur.Sys` tetap counter. Dicek terhadap 180 header 3 export
PRS asli (`docs/raw/`): selain `Period (min)`, tak ada yang cocok, dan `kpi_formulas.csv` tak merujuk
satu pun ejaan baru.

> **Menambah ejaan di deteksi kunci** (mis. `gNodeB ID` bila file level-node 5G kelak didukung) ⇒
> tambahkan juga ke `NON_COUNTER` dan ke `identityColumns.itest.ts`.

> **Verifikasi:** `electron/identityColumns.itest.ts` (9 test, engine DuckDB asli lewat handler IPC
> `kpi:parse`/`kpi:exportRaw`). Fixture file eNodeB `Start Time,eNodeB ID,NE Name,x_enb`: `counterColumns`
> persis `['att', 'x_enb']`, header export Per Cell / Per eNodeB / Per Cluster persis tanpa kolom
> `eNodeB ID`, dan `x_enb` tetap terwariskan per jam ke cell (kunci pewarisan utuh). Ikut dipatok:
> ejaan `eNodeB_ID`/`NE_Name`, kedua set ejaan fallback 4G (identitas tetap ter-resolve & cocok ke
> Cell List), tata letak header PRS Huawei, dan counter sah yang memuat kata identitas. Tanpa fix,
> 8 dari 9 test gagal (hanya kasus `eNodeB_ID`/`NE_Name` yang memang sudah tertutup).
> Jalankan `npm run test:integration` (§34).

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
