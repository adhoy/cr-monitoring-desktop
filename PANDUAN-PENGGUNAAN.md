# Panduan Penggunaan — KPI Monitor (Desktop)

**Aplikasi:** KPI Hourly Monitoring (Electron + DuckDB)
**Versi:** 1.18.0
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
7. [Membaca Hasil: Table, Chart, Trend, Split](#7-membaca-hasil-table-chart-trend-split)
8. [Filter Cluster, Scope, & KPI](#8-filter-cluster-scope--kpi)
9. [Mode Chart: Timeline, Day Compare & Per Object](#9-mode-chart-timeline-day-compare--per-object)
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
| **Cluster value** | Cara menghitung angka sebuah cluster: **Weighted** (total) atau **Median / P10 / P90** antar-cell. |
| **KPI volume** | KPI yang menanyakan *total* (payload, traffic, erlang) — selalu dihitung Weighted, ditandai **Σ**. |
| **Range mode** | **Manual** (isi Before sendiri) atau **Auto** (Before = After digeser mundur N hari). |

**Alur dua fase (penting):**

1. **Generate (Parse)** — membaca & menyiapkan data CSV ke dalam DuckDB. Dilakukan sekali setelah
   memilih file.
2. **Calculate (Compute)** — menghitung komparasi Before/After. **Bisa diulang** tanpa parse ulang,
   misalnya saat Anda mengubah rentang waktu, scope, atau pilihan KPI.

---

## 3. Menjalankan Aplikasi

### Opsi A — Aplikasi terinstal (end-user)
Buka **KPI Monitor** dari Start Menu / shortcut desktop (hasil installer `KPI Monitor Setup 1.18.0.exe`).

> Installer memasang aplikasi ke **Program Files** (per-machine), jadi Windows akan meminta
> konfirmasi admin sekali saat instalasi. Ini disengaja — lihat `SECURITY.md`.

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

**Kolom cluster.** Satu cell boleh tergabung di beberapa cluster — tulis di kolom bernomor
`Cluster 1`, `Cluster 2`, … (`Cluster_3`, `Cluster-3` juga dikenali), maksimal **5** kolom. Kolom
tanpa nomor (`Cluster`, `Cluster Name`, `Area`) mengisi slot yang masih kosong.

> **Posisi kolom dipertahankan** (v1.12.1+): `Cluster 3` di Cell List keluar sebagai `Cluster_3` di
> Export Raw, dan kolom yang sengaja Anda kosongkan tetap kosong — tidak lagi menggeser kolom
> sesudahnya. Isian `NIL` / `N/A` / `-` dianggap **kosong**, bukan nama cluster.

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
│ 8. Lihat hasil di Table / Chart / Trend / Split                 │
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
   Anda bebas mengubahnya. Bila **Range mode = Auto**, Before langsung mengikuti aturan offset
   (After − N hari), bukan paruh pertama data.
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

> **Dialog ingat folder terakhir.** Sejak v1.13.2, picker terbuka di folder tempat Anda terakhir
> memilih file — diingat **per jenis file** (counter / Cell List / Formula), dengan cadangan ke folder
> terakhir mana pun. Jadi Cell List yang baru pertama kali dipilih mendarat di sebelah counter CSV,
> bukan di Documents. Ingatan ini bertahan setelah aplikasi ditutup; hanya **path folder** yang
> disimpan, tidak ada isi data.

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
Dua rentang waktu: **Before** (titik warna A) dan **After** (titik warna B), masing-masing `From` … `To`.

Tiap batas waktu diisi lewat **input tanggal + dropdown jam `00:00`–`23:00`** (bukan lagi
`datetime-local`). Dropdown jam sengaja dipakai agar selalu **format 24 jam** — dan karena engine
memang bekerja per jam, menit tidak pernah dipakai.

#### Manual ↔ Auto

Di atas kedua rentang ada toggle **Manual / Auto**:

| Mode | Before | After |
|------|--------|-------|
| **Manual** (default) | diisi sendiri | diisi sendiri |
| **Auto** | **dihitung otomatis** = After digeser mundur **N hari**, hanya-baca, dengan badge `auto −Nd` | diisi sendiri |

Di mode Auto muncul field **`Before = After − N days`** (isi 1–365, default **7**). Contoh: After
`30 Agu 2026 13:00 → 17:00` dengan offset 7 ⇒ Before otomatis `23 Agu 2026 13:00 → 17:00`.

> **Kenapa 7 hari default?** Itu hari yang sama minggu sebelumnya — baseline lazim untuk KPI
> jaringan karena bentuk trafik hari-kerja tetap terjaga. Pakai `1` untuk komparasi H-1.
>
> Pergeseran memakai **hitungan hari kalender**, jadi jam dinding yang Anda pilih tetap sama
> persis walau melewati pergantian DST.

#### Peringatan

- ⚠️ **Overlap** — jika **akhir Before ≥ awal After**, muncul peringatan merah
  *"Before end overlaps After start — fix ranges"* dan tombol Calculate dinonaktifkan. Ini juga
  bisa terjadi di mode Auto bila jendela After lebih panjang daripada offset-nya.
- ⚠️ **Before di luar data** (mode Auto) — bila hasil pergeseran jatuh **sebelum** awal data yang
  ter-parse, muncul *"Derived Before starts before the parsed data — shorten the offset or switch
  to Manual"*. Perkecil offset atau kembali ke Manual.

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

#### Filter by Cluster (hanya saat Scope = **cell**)

Daftar Cells bisa sangat panjang (ribuan baris). Saat scope `cell` dipilih dan data punya lebih dari
satu cluster, muncul **Filter by Cluster** di atas daftar Cells: centang satu/beberapa cluster →
daftar Cells menyusut ke cell milik cluster itu saja. Kosong = semua cluster.

> Alur cepat *"proses semua cell di cluster X"*: pilih cluster di filter → klik **All** pada daftar
> Cells (tombol All bekerja atas opsi yang **sedang tampil**).

#### Cluster value (hanya saat Scope = **cluster**)

Menentukan **bagaimana angka sebuah cluster dihitung** dari cell-cell di dalamnya:

| Pilihan | Arti |
|---------|------|
| **Weighted** (default) | Satu total untuk seluruh cluster — `SUM(pembilang) / SUM(penyebut)` atas semua cell-jam. Cell bervolume besar **mendominasi**. |
| **Median** | KPI dihitung **per cell dulu**, lalu diambil nilai tengahnya antar-cell — menggambarkan **cell tipikal**. |
| **P10** | Persentil ke-10 antar-cell (ekor bawah). |
| **P90** | Persentil ke-90 antar-cell (ekor atas). |

Kedua pendekatan itu sama-sama benar, tapi menjawab pertanyaan yang berbeda. Contoh nyata — cluster
berisi 5 cell, salah satunya membawa hampir semua trafik:

```
CSSR per cell:  A 10%   B 90%   C 50%   D 99%   E 0,056%  (E = cell bervolume besar)

Weighted → 2,70 %   ← praktis nilai cell E memakai nama cluster
Median   → 50,0 %   ← cell yang tipikal di cluster ini
```

Pakai **Weighted** untuk "berapa angka cluster secara total", **Median** untuk "seperti apa cell pada
umumnya", **P10/P90** untuk melihat ekor distribusi (cell terburuk/terbaik).

> **P10 belum tentu "yang buruk".** P10 selalu ekor bawah, tapi sisi mana yang buruk mengikuti arah
> KPI: untuk CSSR (`UP`) yang menyakitkan ada di **P10**, untuk Drop Rate (`DOWN`) ada di **P90**.
> Karena itu tiap KPI di daftar KPIs menampilkan chip yang mengejanya per KPI (`P10 · worst`,
> `P90 · best`, dst.).

> **KPI volume tetap Weighted.** "Payload cell median" tidak menjawab apa pun — yang ditanyakan
> adalah totalnya. Aplikasi menebak KPI volume dari namanya (traffic, payload, volume, erlang,
> byte, GB…) dan menandainya **Σ** di daftar KPIs; klik chip itu untuk mengoreksi tebakan.

> Pilihan ini berlaku **hanya di scope cluster** — di scope cell barisnya memang sudah cell itu
> sendiri. Mengubahnya saat hasil sudah tampil akan **otomatis Calculate ulang**. **Busy hour tetap
> Weighted**, karena "jam puncak jaringan" adalah pertanyaan tentang total.

### KPIs
Daftar KPI dari Formula CSV (atau **Auto-KPI** bila Formula tidak diunggah, lihat
[§4.4](#44-formula-kpi-csv-opsional--satu-file)). Centang yang ingin dibandingkan. Header menampilkan
`N / total selected` dan tombol **All / None**.

- Pada mode **Auto-KPI**, tiap baris KPI punya **dropdown operator** (AVG/SUM/MAX/MIN) di sampingnya.
- Saat **Cluster value** bukan Weighted, tiap baris KPI punya **chip roll-up**: **Σ** = KPI ini
  dihitung Weighted (KPI volume), selain itu tertulis nama roll-up aktif (`Median`, `P10 · worst`, …).
  **Klik chip untuk membalik**nya — berguna kalau tebakan otomatis "ini KPI volume" meleset. Pilihan
  Anda bertahan walau data di-Generate ulang.
- KPI yang counter-nya **tidak ada** di data ditandai **⚠ merah** dengan keterangan counter hilang
  (lihat [§12](#12-peringatan--validasi)).
- Tombol besar di bawah berperan ganda: **Generate** (saat belum parse) atau **Calculate** (saat data
  siap). Saat proses berjalan, labelnya jadi *"Parsing…"* / *"Computing…"* dan dinonaktifkan.

Di bagian bawah sidebar ada tautan **support email**. Tombol **‹** di header sidebar untuk
meng-collapse sidebar (buka lagi via **›** di header atas).

---

## 7. Membaca Hasil: Table, Chart, Trend, Split

Di **header atas** ada toggle tampilan: **Table · Chart · Trend · Split**.

Header juga menampilkan ringkasan `… rows · … cells`, tombol **Export Raw Data**, **Design System**
(referensi warna/tipografi + About), dan toggle tema **Dark/Light** (default **Dark**).

![Toggle Table / Chart / Trend / Split di header](docs/img/06-view-toggle.png)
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

> **Badge `n`** — saat **Cluster value** bukan Weighted (lihat [§6 — Scope](#6-panel-sidebar--penjelasan-detail)),
> tiap nilai menampilkan `n 12` = jumlah cell yang membentuk distribusinya (`n 12 → 14` bila populasi
> Before dan After berbeda). Median atas 4 cell dan atas 400 terlihat identik di kolom nilai tanpa
> angka ini. Populasi bisa berbeda antar-window karena cell yang baru on-air di periode After memang
> tidak punya baris di Before.

### Tampilan Chart
Satu atau lebih panel chart (multi-panel via **Add Chart**). Tiap panel menampilkan KPI pilihannya;
di mode **Timeline** header panel juga memuat **StatPill** ringkasan **Before / After / Δ** (menjadi
`Δ₁` / `Δ₂` bila panel memplot dua KPI). Detail tiap mode chart di
[§9](#9-mode-chart-timeline-day-compare--per-object).

> **StatPill = baris tabel.** Angka Before/After di header panel dihitung dengan cara yang **persis
> sama** dengan baris tabel (satu agregat atas seluruh window), bukan rata-rata titik per jam. Jadi
> kalau tabel menulis `91,0`, pill juga menulis `91,0` — termasuk setelah Anda mengganti chip cluster.

### Tampilan Trend
Permukaan chart yang **sama persis** dengan tab Chart — mode Timeline/Day Compare/Per Object, jenis
chart, dual axis, Y-axis, kolom & resize, filter cluster, export CSV — hanya **tanpa anotasi
Before/After**:

| Pada mode **Timeline** | Chart | Trend |
|---|-------|-------|
| Pita periode + label `BEFORE`/`AFTER` | ada | **tidak** |
| Warna garis | berganti mengikuti periode | **satu warna datar** |
| Pill `Before` / `After` / `Δ` | ada | **tidak** |

Mode **Day Compare** dan **Per Object** memang tidak pernah punya pita maupun pill, jadi di kedua mode
itu tab Chart dan Trend tampil identik.

Gunakan Trend saat chart-nya dibaca **apa adanya sebagai deret waktu** — screenshot untuk laporan,
atau KPI yang kebetulan sedang tidak dikomparasi — karena di situ framing Before/After justru
mengklaim sesuatu yang tidak Anda maksud.

> Susunan panel (**Add Chart**, KPI tiap panel, mode chart, Range) **dibagi** antara tab Chart dan
> Trend: panel yang Anda susun di satu tab langsung ada di tab satunya. Yang tidak ikut berpindah
> hanya pengaturan tampilan per-sesi (Y-axis, jumlah kolom, ukuran kartu, jenis chart).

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
- **Cluster value** (Weighted/Median/P10/P90) dan **chip Σ** per KPI: mengubahnya saat hasil tampil
  di scope cluster → **otomatis Calculate ulang**.
- **Filter by Cluster** (scope cell): hanya menyaring *daftar pilihan* Cells di sidebar — hasil belum
  berubah sampai Anda mengubah centang Cells lalu Calculate.

---

## 9. Mode Chart: Timeline, Day Compare & Per Object

Di toolbar chart ada toggle **Timeline · Day Compare · Per Object**, toggle **Y-axis**, toggle
**kolom (1/2)**, dan kartu chart yang **bisa di-resize**. Ketiga mode berlaku baik di tab **Chart**
maupun **Trend**.

| Mode | Menjawab | Satu garis = |
|------|----------|--------------|
| **Timeline** (default) | "Bagaimana kondisi jaringan sepanjang waktu?" | **satu agregat** seluruh scope |
| **Day Compare** | "Bagaimana profil per jam, hari ini vs hari itu?" | satu **hari** terpilih |
| **Per Object** | "**Yang mana** yang menarik turun?" | satu **objek** (cell / eNodeB / cluster) |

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

### Per Object

Timeline meruntuhkan seluruh scope jadi **satu garis agregat** — jawaban yang benar untuk "bagaimana
kondisi jaringan", dan jawaban yang salah untuk "**cell mana** yang bermasalah". Satu cell yang anjlok
hilang ditelan tetangganya: tiga cell bernilai 10% / 90% / 20% meringkas jadi **40%**, angka yang tidak
dimiliki satu cell pun.

**Per Object** menggambar **satu garis per objek**, dan objeknya ditentukan **Scope di sidebar**:

| Scope | Satu garis = | Nama di legend |
|-------|--------------|----------------|
| **enodeb** | tiap **cell** di bawah eNodeB yang dicentang | `155034_53` (eNodeB ID + Local Cell ID) |
| **cluster** | tiap cluster yang dicentang | nama cluster |
| **cell** | cell yang dicentang | `155034_53` |
| **all** | tiap cluster | nama cluster |

> **Kenapa `eNodeBID_CI`, bukan Local Cell ID saja?** Local Cell ID **tidak unik antar-site** — cell 1
> di dua eNodeB berbeda adalah dua cell yang berbeda, jadi harus jadi dua garis, bukan satu rata-rata
> yang tidak dimiliki keduanya.

Tiap garis punya **chip legend berwarna** di bawah chart (nama + warnanya), karena di mode ini warna
adalah **satu-satunya** pembeda garis.

**Batas 20 garis.** Scope cell tanpa seleksi bisa cocok dengan ribuan cell — di jumlah itu warna
berulang dan legend berhenti berguna. Aplikasi menggambar maksimal **20 objek** dan **mengatakannya**
di header panel: `20 cells of 4626 · 662 points`. Kalau tulisan `of N` muncul, persempit seleksi Scope
untuk melihat sisanya.

Tooltip diurutkan dari nilai terbesar dan dipotong di 12 baris (`+N more`) — 20 baris angka pada satu
titik waktu tidak terbaca, dan yang Anda cari biasanya ada di ujung daftar.

> **Tanpa framing Before/After, bahkan di tab Chart.** Mode ini tidak menggambar pita periode maupun
> pill Before/After/Δ: pita butuh kanal warna yang sudah dipakai objek, dan satu pill yang meringkas
> seluruh scope di atas chart berisi 20 objek akan menyesatkan. Pemilih **jenis chart** dan **2nd KPI**
> juga tidak muncul — mode ini memang satu KPI, garis saja.
>
> Yang tetap ikut: **Cluster value** (§6 — garis cluster memakai roll-up yang sama dengan tabel),
> **Daily / Busy Hour**, chip cluster, Y-axis, kolom & resize, dan export CSV.

### Kontrol chart lain

- **Jenis chart: Line / Bar / Area** *(hanya mode Timeline)* — dropdown di header tiap panel, default
  **Line**. Bar cocok untuk KPI bervolume (counter mentah, PRB, jumlah attempt); untuk KPI rasio pakai
  Line/Area.
  > **Bar selalu mulai dari nol** walau toggle Y di Auto-fit — bar mengkodekan nilai lewat *panjang
  > dari baseline*, jadi baseline terpotong membuat 98% vs 99% terlihat seperti selisih 10×. Panel
  > menampilkan penanda `Y: 0-based` supaya ini tidak terbaca sebagai toggle yang rusak.
- **2nd KPI (right axis)** *(hanya mode Timeline)* — dropdown **`＋ 2nd KPI (right axis)`** di header
  panel memplot **KPI kedua pada sumbu Y kanan**, dengan jenis chart-nya sendiri. Contoh lazim: CSSR
  (%) sebagai garis di kiri + Payload (GB) sebagai bar di kanan. Pilih opsi kosong untuk kembali ke
  satu KPI.
  > Saat dua KPI aktif, **warna berpindah makna**: warna menandai **KPI** (kiri vs kanan), bukan lagi
  > periode — jadi pita Before/After dibedakan lewat **arah arsir** (`/` untuk Before, `\` untuk
  > After) plus label teksnya.
  >
  > ⚠️ **Titik potong dua garis pada dua skala tidak bermakna.** Perpotongan yang terlihat adalah
  > akibat pilihan domain masing-masing sumbu, bukan temuan. Untuk menyimpulkan dua KPI benar-benar
  > bergerak bersama, pakai **dua panel terpisah** (Add Chart + 1 Column — sudah sejajar di sumbu waktu).
- **Y: Auto-fit ↔ 0-based** — Auto-fit men-zoom sumbu Y ke rentang data (baik untuk KPI rapat seperti
  availability 98–99%); 0-based selalu mulai dari nol.
- **1 Column / 2 Columns** — tata letak panel.
- **Resize kartu** — tarik sudut kanan-bawah (◢) untuk ubah lebar & tinggi; **klik-ganda** untuk reset.
- **Export CSV** — tombol di header panel menulis data chart itu ke CSV (panel dual axis → dua kolom
  nilai, di-join pada timestamp).

> Semua kontrol chart bersifat **session-local** (tidak tersimpan setelah aplikasi ditutup).

---

## 10. Export Raw Data

Tombol **Export Raw Data** di header (muncul setelah Generate) mengekspor **baris data yang sudah
di-enrich** (timestamp ter-parse, cell ter-resolve, kolom cluster terisi) ke file CSV. Berguna untuk
verifikasi data atau pemrosesan lanjutan di Excel/tool lain.

Halaman export punya lima pilihan:

### Data Source
`Cell` atau `eNodeB` — hanya bisa dipilih bila **kedua** jenis file counter dimuat; selain itu
otomatis mengikuti yang ada.

### Level

| Level | Satu baris = | Kolom identitas |
|-------|--------------|-----------------|
| **Per Cell** / **Per eNodeB** (default) | satu **entitas** per jam | `Date · Hour · CellName · eNodeB_ID · NE_Name · CI` lalu `Cluster_1..N` |
| **Per Cluster** | satu **cluster** per jam | `Date · Hour · Cluster · Cell_Count` |

**Per Cluster** menggulung baris-baris cell jadi satu baris per cluster, sehingga Anda tidak perlu
mem-pivot sendiri di Excel. Dua hal penting:

- **Counter di-agregasi memakai operator yang Anda pilih di panel KPI** (AVG/SUM/MAX/MIN per counter,
  mode Auto-KPI). Jadi angka di CSV sama dengan KPI yang sedang ditampilkan aplikasi. Counter yang
  tidak punya operator KPI (saat memakai Formula file) di-**SUM**. Panel menampilkan rekapnya
  (`AVG ×4 · SUM ×2`) supaya keputusan itu terlihat **sebelum** export.
- **`Cell_Count`** (atau `eNodeB_Count`) selalu ikut. Tanpa angka itu, cluster-jam hasil agregasi
  3 cell terbaca identik dengan yang dari 20 cell.

> Cell yang terdaftar di **dua** cluster ikut dihitung di **kedua** barisnya, dan bucket
> **`outside cluster`** muncul sebagai barisnya sendiri — sama persis dengan cara tabel KPI
> mengelompokkan.

### Clusters — export hanya cluster tertentu
Muncul bila data punya lebih dari satu cluster.

| Pilihan | Isi file |
|---------|----------|
| **All clusters** (default) | semua cell/eNodeB |
| **Selected clusters** | **hanya** cell/eNodeB yang menjadi anggota cluster yang Anda centang |

- Daftar cluster (dengan kotak pencarian dan jumlah cell per cluster) **sudah terisi** dengan cluster
  yang Anda centang di sidebar (Scope → Cluster), tapi export tetap **All clusters** sampai Anda
  memilih `Selected clusters`.
- Sebuah cell ikut bila **salah satu** cluster-nya dicentang — termasuk cluster yang di Cell List
  Anda letakkan di kolom `Cluster 2..5`. Cell yang anggota dua cluster tercentang ditulis **sekali**,
  lengkap dengan semua kolom `Cluster_1..N`-nya. Di bawah daftar tertulis berapa cell yang akan ikut.
- Bucket **`outside cluster`** bisa dicentang seperti cluster lain.
- Berlaku untuk semua **Level**: di **Per Cluster**, hanya baris cluster yang dicentang yang ditulis.
- Dengan **Busy hour only**, jam sibuk tetap **jam sibuk jaringan** — baris yang keluar sama persis
  dengan file tanpa filter, hanya tanpa cluster lain.
- Nama file mendapat nama cluster (`raw_data_cell_CL_X_…csv`) atau jumlahnya (`…_3clusters_…`).

### Day Range
Rentang hari yang diekspor.

### Granularity — "Busy hour only"
Checkbox ini **hanya muncul** bila aplikasi sedang di mode **Daily → Busy Hour** ([§6](#6-panel-sidebar--penjelasan-detail)).
Aktif → export **satu baris per entitas (atau cluster) per hari**, pada **jam sibuk jaringan** hari
itu; kolom `Hour` berisi jam puncaknya. Nama file mendapat akhiran `_busyhour`.

### Kolom cluster & kolom KPI

- **`Cluster_1..N`** (level Per Cell / Per eNodeB) bersifat **posisional**: `Cluster_3` di file export
  = kolom `Cluster 3` di Cell List Anda, dan kolom yang Anda kosongkan di Cell List tetap kosong di
  export. Jumlah kolomnya = jumlah kolom cluster di Cell List (maksimal 5).
- Entitas **outside cluster** mendapat isian `Outside Cluster 1..N` di **semua** kolom cluster —
  sengaja mencolok supaya terlihat saat dibuka.
- **Kolom KPI** ikut diekspor bila Anda memuat **Formula KPI CSV** — satu kolom per KPI, diletakkan
  **sebelum** kolom counter. (Mode Auto-KPI tidak menambah kolom KPI, karena isinya cuma duplikasi
  counter.) Di level **Per Cluster**, kolom KPI berisi **nilai cluster ter-bobot** — dihitung dari
  total pembilang ÷ total penyebut seluruh cell, bukan rata-rata rasio per cell.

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

### Before hasil mode Auto jatuh di luar data
Di mode **Auto**, offset yang terlalu panjang untuk dataset yang pendek membuat window Before mulai
**sebelum** data yang ter-parse. Muncul peringatan *"Derived Before starts before the parsed data"* —
perkecil offset, atau pindah ke **Manual** dan isi Before sendiri. Aplikasi sengaja **tidak**
mengecilkan offset diam-diam, supaya angka yang tampil selalu mencerminkan apa yang Anda pilih.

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
| Angka cluster terasa "dibajak" satu cell besar | Itu perilaku **Weighted**. Ganti **Cluster value** → **Median** untuk melihat cell tipikal ([§6](#6-panel-sidebar--penjelasan-detail)). |
| Chart Per Object cuma menampilkan sebagian objek | Batas 20 garis. Header panel menulis `N of TOTAL` — persempit seleksi Scope. |
| Chart Per Object kosong | Seleksi Scope tidak cocok dengan data (mis. cell yang dicentang tak punya baris di rentang chart). Periksa centang Scope & `Range` chart. |
| Before di mode Auto merah / di luar data | Offset terlalu panjang untuk dataset yang ada. Perkecil `Before = After − N days`, atau kembali ke **Manual**. |
| Kolom `Cluster_2..5` di export tidak sesuai Cell List | Sudah diperbaiki sejak v1.12.1 — kolomnya kini posisional. Pastikan memakai versi 1.12.1+. |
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
- **Weighted** — nilai cluster dari total seluruh cell (`SUM(a)/SUM(b)`); cell besar mendominasi.
- **Median / P10 / P90** — nilai cluster dari **distribusi antar-cell**: KPI dihitung per cell dulu,
  baru diambil statistiknya.
- **Σ (sigma)** — penanda bahwa satu KPI tetap dihitung Weighted meski roll-up cluster aktif.
- **`n`** — jumlah cell yang membentuk distribusi sebuah nilai cluster (badge di tabel).
- **Trend (tab)** — chart yang sama tanpa anotasi Before/After.
- **Per Object** — mode chart dengan satu garis per cell/eNodeB/cluster, bukan satu garis agregat.
- **Dual axis** — dua KPI dalam satu panel, KPI kedua diukur pada sumbu Y kanan.

---

*Dokumen ini menjelaskan cara penggunaan aplikasi. Untuk arsitektur teknis & detail engine, lihat
`CLAUDE.md`. Untuk instalasi di PC lain, lihat `SETUP.md`.*
