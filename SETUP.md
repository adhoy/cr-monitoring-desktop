# Panduan Menjalankan di PC Lain — KPI Monitoring Desktop

Dokumen ini menjelaskan **apa saja yang harus ada di PC lain** untuk menjalankan aplikasi ini,
dan langkah-langkahnya. Lihat juga `CLAUDE.md` (PRD lengkap) — khususnya **§5** untuk detail toolchain.

Ada **dua skenario**. Pilih sesuai kebutuhan:

| Skenario | Untuk siapa | Butuh toolchain C++? |
|----------|-------------|----------------------|
| **A. Pakai installer (.exe)** | Pengguna akhir yang hanya ingin memakai aplikasi | ❌ Tidak |
| **B. Jalankan dari source code** | Developer (ngoding, dev, atau mau build installer sendiri) | ✅ Ya |

> **Arsitektur:** build saat ini untuk **Windows 64-bit (x64)**. Installer & native addon DuckDB
> dikompilasi untuk x64 — jalankan di PC Windows x64. (ARM64 perlu rebuild terpisah.)

---

## Skenario A — Pakai Installer (.exe)  ✅ paling mudah

Cara ini untuk mendistribusikan aplikasi ke pengguna yang **tidak perlu** ngoding. Native addon
DuckDB sudah ikut terkompilasi di dalam installer, jadi **tidak perlu** Node, Visual Studio, atau Python.

### Yang harus ada di PC tujuan
- **Windows 10 / 11, 64-bit (x64)**
- Ruang disk ± **300–500 MB**
- (Tidak ada lagi — Electron membundel Chromium + Node runtime + DuckDB)

### Langkah
1. Di PC developer, build installer-nya:
   ```bash
   npm run build:win
   # Output: release/KPI Monitor Setup 1.18.0.exe  (NSIS installer)
   ```
2. Salin file `release/KPI Monitor Setup 1.18.0.exe` ke PC tujuan (USB / share / download).
3. Jalankan installer → ikuti wizard → aplikasi terpasang & bisa dibuka dari Start Menu.

> File CSV (Cell, eNodeB, Cell List, Formula KPI) dipilih pengguna lewat dialog di aplikasi —
> tidak perlu disiapkan saat instalasi.

---

## Skenario B — Jalankan dari Source Code  (developer)

Diperlukan jika ingin `npm run dev`, mengubah kode, atau membuat installer di PC tersebut.
DuckDB adalah **native Node.js addon** yang **harus dikompilasi** untuk ABI Electron yang dipakai
project ini (saat ini **Electron 43**) — inilah yang membutuhkan toolchain C++. Setiap kali versi
Electron dinaikkan, `npm run rebuild` wajib diulang.

### Prasyarat (wajib ada di PC)

| # | Komponen | Versi / Catatan |
|---|----------|-----------------|
| 1 | **Windows 64-bit** | Windows 10 / 11 x64 |
| 2 | **Node.js** | **≥ 18** (disarankan **20 LTS** atau lebih baru; mesin acuan pakai v24). npm ikut terpasang. |
| 3 | **Visual Studio + workload C++** | **VS 2022 (v17)** atau **VS 2026 (v18)** — Community/Build Tools, dengan workload **"Desktop development with C++"** (MSVC + Windows SDK) |
| 4 | **Python 3** | Diperlukan `node-gyp` (untuk kompilasi native addon) |
| 5 | **Git** | Opsional — untuk clone repo (boleh juga copy folder) |

> **Khusus Visual Studio 2026 (MSVC v18):** sudah ditangani oleh dependency project
> (`node-gyp` ^12.3.0, `@electron/rebuild` ^4.0.4) + patch `patches/duckdb+1.4.4.patch`
> (otomatis via `postinstall`). Jadi VS 2026 **didukung** — lihat `CLAUDE.md` §5 untuk latar belakangnya.

#### Cara cek prasyarat sudah ada
```powershell
node -v                      # harus v18+ (mis. v20.x / v24.x)
npm -v
python --version             # Python 3.x
# Cek Visual Studio + workload C++:
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -products * `
  -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property displayName
# Jika perintah di atas menampilkan nama VS → workload C++ sudah terpasang.
```
Jika workload C++ belum ada: buka **Visual Studio Installer → Modify → centang
"Desktop development with C++" → Install**.

### Langkah menjalankan
```bash
# 1. Ambil kode (clone atau copy folder project ini — TANPA folder node_modules)
git clone <repo-url> cr-monitoring-desktop
cd cr-monitoring-desktop

# 2. Install dependencies (postinstall otomatis meng-apply patch fmt DuckDB)
npm install

# 3. Kompilasi DuckDB untuk ABI Electron  ← WAJIB, ± 5–15 menit
npm run rebuild

# 4. Jalankan (Vite dev server + window Electron, hot reload)
npm run dev
```

> **Penting:** `npm run rebuild` **wajib** setelah `npm install` (atau setelah ganti versi Electron).
> Sengaja **bukan** bagian dari `npm install` agar `npm install` tetap berhasil di mesin tanpa
> toolchain. Apply patch (`postinstall`) tidak meng-compile, jadi aman.

> **Jangan copy `node_modules` dari PC lain.** `duckdb.node` dikompilasi spesifik untuk
> OS/arsitektur/ABI Electron mesin asalnya. Selalu `npm install` + `npm run rebuild` di PC baru.

### Membuat installer di PC ini (opsional)
```bash
npm run build:win        # → release/KPI Monitor Setup 1.18.0.exe
```
Sebelum build, sediakan ikon (lihat `CLAUDE.md` §15): `public/icon.ico` (wajib untuk Windows).

---

## Ringkasan Versi Acuan (di mesin developer saat ini)

| Item | Versi |
|------|-------|
| Aplikasi | **1.18.0** |
| OS | Windows 11 x64 |
| Node.js | v24.19.0 (x64) |
| Electron | **43.2.0** (Node ABI 148) |
| DuckDB (npm) | 1.4.4 (core v1.4.4) |
| Visual Studio | Community 2026 (v18.6) + workload C++ |

> ⚠️ **Electron dinaikkan dari 31 → 43 sejak v1.10.0.** ABI native ikut berubah, jadi `npm run rebuild`
> **wajib** diulang setelah menarik perubahan itu — tanpa itu aplikasi gagal start. Patch
> `patches/duckdb+1.4.4.patch` kini berisi **dua** perbaikan (guard `fmt/format.h` + `/std:c++17` di
> `binding.gyp` DuckDB); keduanya ter-apply otomatis lewat `postinstall`. Lihat `CLAUDE.md` §33.1.

---

## Troubleshooting (error yang pernah muncul saat build di PC baru)

| Gejala | Penyebab | Solusi |
|--------|----------|--------|
| `Could not find any Visual Studio installation to use` | node-gyp lama tak kenal versi VS, atau workload C++ belum ada | Pastikan workload **"Desktop development with C++"** terpasang. Project sudah pakai node-gyp ^12.3.0 & `@electron/rebuild` ^4.0.4 yang mengenali VS 2022/2026. |
| `error C2039: 'checked_array_iterator' is not a member of 'stdext'` | `fmt` bundled DuckDB pakai API MSVC yang dihapus di toolset baru | Sudah ditangani patch `patches/duckdb+1.4.4.patch` (apply otomatis via `postinstall`). Jika hilang, jalankan `npx patch-package`. |
| `Cannot find module '…/duckdb/lib/binding/duckdb.node'` saat `npm run dev` | DuckDB belum dikompilasi untuk Electron | Jalankan `npm run rebuild`, lalu ulangi `npm run dev`. |
| `python` tidak ditemukan / node-gyp gagal | Python 3 belum ada di PATH | Install Python 3 dan pastikan ada di PATH. |
| `error C2666` / `[synthesized expression 'y == x']` di `icu_66::Measure` | Header Electron 43 meminta **C++20**; ICU 66 bundled DuckDB tidak C++20-clean | Sudah ditangani patch `/std:c++17` di `binding.gyp` DuckDB (bagian dari `patches/duckdb+1.4.4.patch`). Jalankan `npx patch-package` lalu `npm run rebuild`. |
| Patch tidak ter-apply / versi duckdb berubah | `duckdb` ter-resolve ke versi lain dari `1.4.4` | Regen **kedua** patch: `npx patch-package duckdb --include '(format\.h\|binding\.gyp)$'`. |

Untuk diagnosa lebih dalam, buka DevTools di window Electron (`Ctrl+Shift+I`) — lihat `CLAUDE.md` §13 (PERF_TIMING).
