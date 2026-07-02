# Panduan Penggunaan — KPI Monitor (Desktop)

**Aplikasi:** KPI Hourly Monitoring (Electron + DuckDB)
**Versi:** 1.7.1
**Kontak support:** [adhy.permana05@gmail.com](mailto:adhy.permana05@gmail.com)

Dokumen ini adalah **panduan penggunaan untuk end-user / analis jaringan**. Fokusnya cara
mengoperasikan aplikasi — bukan cara membangun/instalasinya (untuk itu lihat `SETUP.md` dan
`README.md`).

> 📷 **Tentang screenshot:** gambar pada dokumen ini merujuk ke folder `docs/img/`. Slot gambar
> sudah disiapkan namun file PNG-nya belum diisi — silakan ambil screenshot aplikasi dan simpan
> dengan nama yang sesuai (lihat `docs/img/README.md` untuk daftar lengkap & panduan pengambilan).
> Sampai diisi, tautan gambar akan tampil sebagai ikon "broken image" — ini normal.

---

## Daftar Isi

1. [Apa yang Dilakukan Aplikasi Ini](#1-apa-yang-dilakukan-aplikasi-ini)
2. [Konsep Dasar yang Perlu Dipahami](#2-konsep-dasar-yang-perlu-dipahami)
3. [Menjalankan Aplikasi](#3-menjalankan-aplikasi)
4. [Menyiapkan File CSV](#4-menyiapkan-file-csv)
5. [Alur Penggunaan Langkah-demi-Langkah](#5-alur-penggunaan-langkah-demi-langkah)
6. [Panel Sidebar — Penjelasan Detail](#6-panel-sidebar--penjelasan-detail)
7. [Membaca Hasil: Tabel, Chart, Split](#7-membaca-hasil-tabel-chart-split)
8. [Filter Cluster, Scope, & KPI](#8-filter-cluster-scope--kpi)
9. [Mode Chart: Timeline & Day Compare](#9-mode-chart-timeline--day-compare)
10. [Export Raw Data](#10-export-raw-data)
11. [Coba Cepat dengan Demo Data](#11-coba-cepat-dengan-demo-data)
12. [Peringatan & Validasi](#12-peringatan--validasi)
13. [Troubleshooting](#13-troubleshooting)
14. [Glosarium](#14-glosarium)

---

## 1. Apa yang Dilakukan Aplikasi Ini

KPI Monitor adalah alat **komparasi KPI jaringan LTE/eNodeB**. Tujuannya menjawab pertanyaan:

> "Setelah saya melakukan optimasi/perubahan di jaringan pada tanggal X, apakah KPI membaik
> atau memburuk dibanding sebelumnya?"

Aplikasi membandingkan dua rentang waktu:

- **Before** — periode *sebelum* aksi/optimasi.
- **After** — periode *sesudah* aksi/optimasi.

Untuk setiap KPI terpilih (misalnya Availability, RRC Success Rate, Throughput), aplikasi menghitung
nilai agregat pada periode Before vs After, lalu menampilkan selisihnya (Δ) beserta indikator tren
(naik / turun / stabil) — per cluster, per eNodeB, atau per cell.

Data diproses oleh **DuckDB** (database kolumnar berperforma tinggi) yang berjalan di balik layar,
sehingga agregasi jutaan baris bisa selesai dalam hitungan ratusan milidetik.

---

## 2. Konsep Dasar yang Perlu Dipahami

| Istilah | Arti singkat |
|---------|--------------|
| **Counter** | Angka mentah per jam dari elemen jaringan (mis. jumlah RRC attempt, PRB used). |
| **KPI** | Hasil rumus dari beberapa counter (mis. `RRC Success = RRC Suc / RRC Att × 100`). |
| **Formula KPI** | File CSV yang mendefinisikan nama KPI + rumus SQL-nya. |
| **Cell List** | File CSV yang memetakan tiap cell ke **cluster**-nya (keanggotaan area). |
| **Scope** | Tingkat agregasi hasil: All / Cluster / eNodeB / Cell. |
| **Before / After** | Dua rentang waktu yang dibandingkan. |
| **Cluster** | Kelompok cell/eNodeB (area geografis/logis) yang didefinisikan di Cell List. |
| **Outside Cluster** | Cell/eNodeB yang **tidak ada** di Cell List → dikelompokkan ke satu bucket khusus. |
| **Granularity** | Tingkat waktu analisis: **Hourly** (per jam, default) atau **Daily** (per hari). |
| **Busy Hour** | Jam tersibuk dalam sehari (jam puncak KPI acuan). Mode Daily memakai hanya jam ini. |
| **Auto-KPI** | KPI yang dibuat otomatis dari tiap kolom counter saat **Formula KPI tidak diunggah**. |

**Alur dua fase (penting):**

1. **Generate (Parse)** — membaca & menyiapkan data CSV ke dalam DuckDB. Dilakukan sekali setelah
   memilih file.
2. **Calculate (Compute)** — menghitung komparasi Before/After. **Bisa diulang** tanpa parse ulang,
   misalnya saat Anda mengubah rentang waktu, scope, atau pilihan KPI.

---

## 3. Menjalankan Aplikasi

### Opsi A — Aplikasi terinstal (end-user)
Buka **KPI Monitor** dari Start Menu / shortcut desktop (hasil installer `KPI Monitor Setup 1.7.1.exe`).

### Opsi B — Dari source (developer)
```bash
npm install
npm run rebuild   # wajib sekali setelah install (kompilasi DuckDB native)
npm run dev       # buka jendela aplikasi dengan hot-reload
```

> Detail prasyarat & troubleshooting build ada di `SETUP.md` / `README.md`.

Saat dibuka pertama kali, Anda akan melihat **layar kosong (Empty State)** dengan ringkasan 4 langkah
dan tombol **Load Demo Data**.

![Layar awal (Empty State) dengan 4 langkah & tombol Load Demo Data](docs/img/01-empty-state.png)
> *Gambar 1 — Layar awal: sidebar kiri untuk konfigurasi, area tengah berisi panduan 4 langkah dan tombol Load Demo Data.*

---

## 4. Menyiapkan File CSV

Aplikasi menerima **4 jenis file**, semuanya CSV. Minimal Anda butuh **satu file counter**
(Cell atau eNodeB) untuk bisa menjalankan analisis.

### 4.1 Cell KPI CSV (counter level cell) — *bisa banyak file*
Berisi counter per jam per cell. Kolom kunci:

- **Timestamp** — format `M/D/YYYY H:MM:SS AM/PM`, contoh: `5/24/2026 12:00:00 AM`.
- **Cell** — compound string Ericsson, contoh:
  ```
  eNodeB Function Name=E_GRT034M41_MEKARMUKTI, Local Cell ID=53, Cell Name=..., eNodeB ID=155034, Cell FDD TDD indication=CELL_FDD
  ```
  Dari sini aplikasi mengekstrak: nama cell, cell id, eNodeB id, nama eNodeB, tipe cell.
- **Kolom counter** — sisanya, nama bebas sesuai header (mis. `RRC_Att`, `DL_PRB_Used`, dst.).

### 4.2 eNodeB KPI CSV (counter level eNodeB) — *bisa banyak file*
Counter agregat di level eNodeB. Aplikasi dapat mewariskan (inherit) nilai eNodeB ke cell-cell di
bawahnya per jam bila diperlukan.

### 4.3 Cell List CSV (opsional, tapi disarankan) — *satu file*
Memetakan setiap cell ke cluster-nya. Kunci pencocokan **harus persis**:

- Untuk file Cell: **eNodeB ID + Local Cell ID**.
- Untuk file eNodeB: **eNodeB ID** atau **NE Name**.

> ⚠️ **Penting (v1.2.0+):** keanggotaan cluster memakai **exact match**. Cell yang tidak punya
> pasangan `eNodeB ID + Local Cell ID` yang persis di Cell List akan masuk bucket **"outside
> cluster"**. Jadi Cell List harus mencantumkan tiap cell secara eksplisit. Lihat
> [§12](#12-peringatan--validasi).

Tanpa Cell List, semua data tetap bisa diproses (cluster diambil dari kolom `Cluster` di CSV bila
ada), tetapi scope **Cluster** menjadi kurang berarti.

### 4.4 Formula KPI CSV (opsional) — *satu file*
Mendefinisikan KPI yang muncul di sidebar. Kolom:

| Kolom | Deskripsi |
|-------|-----------|
| `KPI Name` | Nama KPI yang tampil di UI |
| `SQL Formula` | Rumus SQL, mis. `SUM(RRC_Suc) / NULLIF(SUM(RRC_Att),0) * 100` |
| `Direction` | `UP` (makin tinggi makin baik) atau `DOWN` (makin rendah makin baik) |
| `Unit` *(opsional)* | Satuan untuk tampilan, mis. `%`, `Mbps` (kalau kosong, diambil dari `(...)` di nama) |

> Rumus boleh memakai gaya `[nama kolom]` (bracket) — aplikasi otomatis mengonversinya ke
> format DuckDB `"nama kolom"`. Counter dengan spasi/titik/kurung (mis.
> `L.Traffic.DL.PktDelay.Time.QCI.1 (ms)`) didukung.

#### Mode "Raw-only" — tanpa Formula KPI (Auto-KPI)
Jika Anda **tidak** mengunggah Formula KPI, aplikasi otomatis membuat **satu KPI per kolom counter**
(disebut **Auto-KPI**). Tiap Auto-KPI bisa Anda pilih operator agregasinya lewat **dropdown di
samping nama KPI** di sidebar: **AVG** (default), **SUM**, **MAX**, atau **MIN**. Praktis untuk
mengeksplorasi data mentah tanpa menyiapkan file rumus. 15 KPI pertama otomatis tercentang agar
tabel/chart tetap ringan; sisanya tetap ada di daftar.

> Mengubah operator butuh **Calculate** ulang untuk diterapkan. Mengganti/menghapus Formula KPI saat
> data sudah ter-Generate akan otomatis beralih ke/dari Auto-KPI tanpa perlu Generate ulang.

---

## 5. Alur Penggunaan Langkah-demi-Langkah

```
┌─ FASE 1: GENERATE ─────────────────────────────────────────────┐
│ 1. Pilih file CSV (Cell / eNodeB / Cell List / Formula)         │
│ 2. Klik tombol "⟶ Generate"                                     │
│ 3. Tunggu progress per-file 0→100% → status "Data Siap"         │
└────────────────────────────────────────────────────────────────┘
┌─ FASE 2: CALCULATE ────────────────────────────────────────────┐
│ 4. Atur rentang Before & After                                  │
│ 5. Pilih Scope (All / Cluster / eNodeB / Cell)                  │
│ 6. Centang KPI yang ingin dibandingkan                          │
│ 7. Klik "↻ Calculate"                                           │
│ 8. Lihat hasil di Tabel / Chart / Split                         │
│    (ulangi langkah 4–7 sesuka hati tanpa parse ulang)           │
└────────────────────────────────────────────────────────────────┘
```

![Memilih file CSV di section Data Files](docs/img/02-pilih-file.png)
> *Gambar 2 — Langkah 1: klik zona pemilih file untuk membuka dialog native Windows. File termuat tampil sebagai chip hijau ✓ beserta jumlah baris.*

![Progress parsing per-file saat Generate](docs/img/03-generate-progress.png)
> *Gambar 3 — Langkah 2–3: progress bar per-file 0→100% selama proses Generate.*

![Layar "Data Siap Dianalisis"](docs/img/04-data-siap.png)
> *Gambar 4 — Setelah Generate: ringkasan jumlah baris, cluster, eNodeB, dan cell. Tombol berubah menjadi "↻ Calculate".*

**Langkah rinci:**

1. **Pilih file.** Di sidebar kiri, bagian **Data Files**, klik tiap zona pemilih file untuk membuka
   dialog file native Windows. Pilih CSV. Cell & eNodeB mendukung multi-pilih (bisa tambah file lagi
   via tombol "Add more"). Setiap file yang berhasil dimuat tampil sebagai chip hijau ✓ dengan jumlah
   baris.
2. **Generate.** Klik tombol besar di bawah sidebar — saat ini berlabel **"⟶ Generate"**. Progress
   per-file akan muncul di area utama. Setelah selesai, muncul layar **"Data Siap Dianalisis"** dengan
   ringkasan jumlah baris, cluster, eNodeB, dan cell.
3. **Auto-isi rentang.** Aplikasi otomatis mengisi rentang Before/After awal berdasarkan rentang data.
   Anda bebas mengubahnya.
4. **Atur Before/After, Scope, KPI** (lihat [§6](#6-panel-sidebar--penjelasan-detail)).
5. **Calculate.** Tombol kini berubah jadi **"↻ Calculate"**. Klik untuk menghitung. Setelah selesai,
   area utama berpindah ke tampilan hasil (Tabel/Chart).
6. **Iterasi.** Ubah apa pun di sidebar lalu klik **Calculate** lagi — tidak perlu Generate ulang
   kecuali Anda menambah/menghapus file.

> **Catatan:** menambah/menghapus file counter akan me-reset status ke "perlu Generate ulang".

---

## 6. Panel Sidebar — Penjelasan Detail

Sidebar kiri berisi 5 section yang bisa di-collapse (klik judulnya): **Data Files**, **Granularity**,
**Time Ranges**, **Scope**, **KPIs**.

![Sidebar lengkap: Data Files, Granularity, Time Ranges, Scope, KPIs](docs/img/05-sidebar.png)
> *Gambar 5 — Sidebar dengan kelima section dan tombol Generate/Calculate di bawah.*

### Data Files
Empat zona pemilih file (lihat [§4](#4-menyiapkan-file-csv)). Badge angka di judul menunjukkan total
file termuat. Klik **×** pada chip untuk menghapus file.

### Granularity (Hourly / Daily / Busy Hour)
Mengatur **tingkat waktu** analisis. Ini memengaruhi **tabel dan chart sekaligus**.

- **Hourly** (default) — analisis per jam, perilaku standar.
- **Daily** — menggulung data ke level **harian**. Saat Daily dipilih, **input tanggal Before/After
  berubah jadi pilihan tanggal saja** (tanpa jam), dan chart **Timeline otomatis 1 titik per hari**.
  Muncul sub-pilihan:
  - **Normal** — nilai harian = agregasi **seluruh 24 jam** tiap hari.
  - **Busy Hour** — untuk tiap hari, aplikasi mencari **jam puncak** (jam tersibuk) dari **KPI acuan**
    yang Anda pilih (dropdown muncul di bawahnya), lalu **semua KPI diambil hanya pada jam itu**. Jam
    puncak ditentukan dari **nilai tertinggi (MAX)** KPI acuan secara **agregat jaringan (global per
    hari)** — satu jam sibuk per hari untuk seluruh seleksi.

> **Cara pakai Busy Hour:** Granularity → *Daily* → *Busy Hour* → pilih *KPI acuan* (mis. Throughput
> atau Traffic) → atur rentang tanggal → **Calculate**. Tabel tetap berformat Before/After per
> entitas, tetapi nilainya **hanya dari jam sibuk tiap hari**.
>
> Mengubah toggle Granularity/mode/KPI acuan saat hasil sudah tampil akan **otomatis menghitung
> ulang** agar tabel & chart konsisten.

### Time Ranges
Dua rentang waktu memakai input `datetime-local` (tanggal + jam):

- **Before** (titik warna A) — `From` … `To`.
- **After** (titik warna B) — `From` … `To`.

> ⚠️ Jika **akhir Before ≥ awal After**, muncul peringatan merah *"Before end overlaps After start"*
> dan tombol Calculate dinonaktifkan. Pastikan kedua jendela tidak tumpang tindih.

### Scope
Empat pilihan tingkat agregasi hasil:

| Scope | Hasil dikelompokkan per | Filter tambahan |
|-------|--------------------------|-----------------|
| **all** | Seluruh data sebagai satu baris | — |
| **cluster** | Cluster | Multi-select daftar cluster |
| **enodeb** | eNodeB | Multi-select daftar eNodeB |
| **cell** | Cell | Multi-select daftar cell |

Saat memilih cluster/enodeb/cell, muncul daftar centang (dengan tombol **All / None**) untuk membatasi
entitas yang dihitung. Bila kosong, tampil pesan *"Generate or upload data first"*.

> Pada daftar **Clusters**, tiap cluster menampilkan **badge angka = jumlah cell unik** di cluster itu
> (cell yang benar-benar ada di data). Untuk cell yang tergabung di lebih dari satu cluster, ia dihitung
> di tiap cluster-nya.

### KPIs
Daftar KPI dari Formula CSV (atau **Auto-KPI** bila Formula tidak diunggah, lihat
[§4.4](#44-formula-kpi-csv-opsional--satu-file)). Centang yang ingin dibandingkan. Header menampilkan
`N / total selected` dan tombol **All / None**.

- Pada mode **Auto-KPI**, tiap baris KPI punya **dropdown operator** (AVG/SUM/MAX/MIN) di sampingnya.
- KPI yang counter-nya **tidak ada** di data ditandai **⚠ merah** dengan keterangan counter hilang
  (lihat [§12](#12-peringatan--validasi)).
- Tombol besar di bawah berperan ganda: **Generate** (saat belum parse) atau **Calculate** (saat data
  siap). Saat proses berjalan, labelnya jadi *"Parsing…"* / *"Computing…"* dan dinonaktifkan.

Di bagian bawah sidebar ada tautan **support email**. Tombol **‹** di header sidebar untuk
meng-collapse sidebar (buka lagi via **›** di header atas).

---

## 7. Membaca Hasil: Tabel, Chart, Split

Di **header atas** ada toggle tampilan: **Table · Chart · Split**.

Header juga menampilkan ringkasan `… rows · … cells`, tombol **Export Raw Data**, **Design System**
(referensi warna/tipografi + About), dan toggle tema **Dark/Light**.

![Toggle Table / Chart / Split di header](docs/img/06-view-toggle.png)
> *Gambar 6 — Header atas: toggle tampilan, ringkasan baris/cell, tombol Export Raw Data, Design System, dan tema Dark/Light.*

### Tampilan Table
Tabel komparasi: tiap baris satu entitas (sesuai scope), tiap KPI menampilkan nilai **Before**,
**After**, **Δ (selisih)**, dan **badge tren**:

- **↑ hijau** — membaik (mempertimbangkan arah `Direction` KPI).
- **↓ merah** — memburuk.
- **→ abu** — stabil.

![Tampilan Table komparasi Before/After/Δ](docs/img/07-table.png)
> *Gambar 7 — Tampilan Table: nilai Before, After, Δ, dan badge tren per KPI per entitas.*

Di bawah **Cluster** bar, Anda bisa memfilter hasil ke satu cluster (lihat [§8](#8-filter-cluster-scope--kpi)).

### Tampilan Chart
Satu atau lebih panel chart (multi-panel via **Add Chart**). Tiap panel menampilkan satu KPI dengan
header **StatPill** ringkasan Before / After / Δ. Detail mode chart di [§9](#9-mode-chart-timeline--day-compare).

### Tampilan Split
Tabel dan Chart berdampingan untuk analisis simultan.

---

## 8. Filter Cluster, Scope, & KPI

- **Cluster bar** (di atas area hasil): chip **All Clusters** + satu chip per cluster. Mengklik chip
  memfilter tabel & chart ke cluster itu (termasuk chip **outside cluster** bila ada cell di luar
  Cell List). Filter ini tidak butuh Calculate ulang — hasil di-refresh seketika.
- **Scope** (sidebar): mengubah tingkat agregasi → **butuh Calculate ulang**.
- **KPI** (sidebar): menambah/mengurangi KPI → **butuh Calculate ulang**.
- **Granularity** (Hourly/Daily/Busy Hour): mengubah toggle saat hasil tampil → **otomatis Calculate
  ulang** (tabel & chart langsung menyesuaikan).

---

## 9. Mode Chart: Timeline & Day Compare

Di toolbar chart ada toggle **Timeline** ↔ **Day Compare**, toggle **Y-axis**, toggle **kolom (1/2)**,
dan kartu chart yang **bisa di-resize**.

### Timeline (default)
Satu garis agregat kontinu sepanjang rentang data (`Range` bisa diatur di toolbar chart). **Warna
garis mengikuti periode**: segmen dalam jendela **Before** berwarna A, dalam **After** berwarna B,
sisanya netral. Pita latar tipis + garis batas **BEFORE/AFTER** menandai kedua jendela. Mengubah
rentang Before/After di sidebar langsung memperbarui pewarnaan (tanpa hitung ulang).

> Saat **Granularity = Daily** ([§6](#6-panel-sidebar--penjelasan-detail)), sumbu-X Timeline otomatis
> jadi **per-hari (1 titik/hari)** — Normal memakai agregat seharian, Busy Hour memakai jam sibuk hari
> itu.

![Chart mode Timeline dengan pita Before/After](docs/img/08-chart-timeline.png)
> *Gambar 8 — Timeline: garis agregat berwarna mengikuti periode Before (A) / After (B), dengan pita & garis batas.*

### Day Compare
Untuk **satu KPI per panel**, membandingkan **pola antar-jam** (sumbu X = jam 00:00–23:00), di mana
**setiap hari terpilih** menjadi satu garis. Pilih hari lewat **Days picker** (multi-pilih, boleh tidak
berurutan). Berguna melihat profil harian KPI dan membandingkan hari sebelum vs sesudah optimasi.

![Chart mode Day Compare: satu garis per hari pada sumbu 0–23](docs/img/09-chart-daycompare.png)
> *Gambar 9 — Day Compare: profil antar-jam (00:00–23:00), satu garis per hari terpilih.*

### Kontrol chart lain
- **Y: Auto-fit ↔ 0-based** — Auto-fit men-zoom sumbu Y ke rentang data (baik untuk KPI rapat seperti
  availability 98–99%); 0-based selalu mulai dari nol.
- **1 Kolom / 2 Kolom** — tata letak panel.
- **Resize kartu** — tarik sudut kanan-bawah (◢) untuk ubah lebar & tinggi; **klik-ganda** untuk reset.

> Semua kontrol chart bersifat **session-local** (tidak tersimpan setelah aplikasi ditutup).

---

## 10. Export Raw Data

Tombol **Export Raw Data** di header (muncul setelah Generate) mengekspor **baris data yang sudah
di-enrich** (timestamp ter-parse, cell ter-resolve, kolom cluster terisi) ke file CSV.

- Entitas di dalam cluster mendapat kolom `Cluster_1..N`.
- Entitas **outside cluster** mendapat kolom `Outside Cluster 1..N`.

Berguna untuk verifikasi data atau pemrosesan lanjutan di Excel/tool lain.

---

## 11. Coba Cepat dengan Demo Data

Di layar kosong, klik **Load Demo Data**. Aplikasi menulis dataset contoh ke file sementara lalu
menjalankan Generate + Calculate otomatis — Anda langsung melihat hasil tanpa menyiapkan file. Cocok
untuk mengenal antarmuka sebelum memakai data asli.

---

## 12. Peringatan & Validasi

### KPI counter hilang
Bila KPI terpilih merujuk counter yang **tidak ada** di CSV yang sudah di-parse:

- Muncul **banner merah** di atas daftar KPI: *"N KPI terpilih tidak punya data counter — hasilnya
  akan kosong"* + tombol **"Keluarkan N KPI dari agregasi"** (deselect sekaligus).
- Baris KPI bermasalah ter-tint merah, ada ikon **⚠** (hover untuk daftar counter hilang), dan tombol
  **"keluarkan"** per KPI.
- Anda tetap boleh menjalankan Calculate; KPI kosong otomatis dilewati.

> Validasi ini muncul **sebelum** Calculate karena daftar counter sudah diketahui sejak fase Generate.

### Before/After tumpang tindih
Lihat [§6 — Time Ranges](#6-panel-sidebar--penjelasan-detail). Perbaiki agar jendela tidak overlap.

### Outside cluster
Cell/eNodeB di luar Cell List dikelompokkan ke bucket **"outside cluster"** dan muncul sebagai chip di
cluster bar serta baris di tabel. Jika banyak entitas tak terduga masuk ke sini, kemungkinan Cell List
Anda belum mencantumkan cell-cell tersebut secara eksplisit (ingat: pencocokan **exact** `eNodeB ID +
Local Cell ID`).

---

## 13. Troubleshooting

| Gejala | Kemungkinan penyebab & solusi |
|--------|-------------------------------|
| Tombol Generate non-aktif | Belum ada file Cell/eNodeB yang dipilih. |
| Tombol Calculate non-aktif | Belum pilih KPI, rentang Before/After belum lengkap, atau Before/After overlap. |
| Banyak entitas "outside cluster" | Cell List tidak mencantumkan cell secara eksplisit (exact match `eNodeB ID + Local Cell ID`). Lengkapi Cell List. |
| KPI hasilnya kosong / ⚠ | Counter di formula tidak ada di CSV. Cek nama kolom (case & unit sensitif) atau keluarkan KPI tersebut. |
| Timestamp tidak terbaca | Pastikan format `M/D/YYYY H:MM:SS AM/PM`. |
| Hasil cluster aneh tanpa Cell List | Scope Cluster mengandalkan Cell List; muat file Cell List. |
| Aplikasi terasa lambat saat parse besar | Wajar untuk file besar; parse bersifat inkremental — menambah 1 file tidak mem-parse ulang file lain (kecuali Cell List berubah). |
| Ingin melihat timing performa | Buka DevTools (`Ctrl+Shift+I`) → Console; setiap Calculate mencetak tabel `PERF_TIMING`. |

Masih bermasalah? Kirim email ke **[adhy.permana05@gmail.com](mailto:adhy.permana05@gmail.com)**
(tautan juga ada di footer sidebar dan menu Design System → About).

---

## 14. Glosarium

- **eNodeB** — base station LTE.
- **Cell** — sektor/sel di bawah satu eNodeB (diidentifikasi oleh Local Cell ID dalam eNodeB).
- **Counter** — metrik mentah per jam dari elemen jaringan.
- **KPI** — indikator turunan dari counter melalui rumus SQL.
- **Cluster** — pengelompokan area cell/eNodeB (didefinisikan via Cell List).
- **Before / After** — dua jendela waktu yang dibandingkan.
- **Scope** — granularitas baris hasil: All / Cluster / eNodeB / Cell.
- **Δ (Delta)** — selisih nilai After − Before untuk sebuah KPI.
- **Direction** — arah "lebih baik" sebuah KPI: `UP` atau `DOWN`.
- **Outside cluster** — bucket untuk entitas yang tak terdaftar di Cell List.
- **Enrichment** — proses parsing & pengayaan data mentah CSV sebelum masuk DuckDB.

---

*Dokumen ini menjelaskan cara penggunaan aplikasi. Untuk arsitektur teknis & detail engine, lihat
`CLAUDE.md`. Untuk instalasi di PC lain, lihat `SETUP.md`.*
