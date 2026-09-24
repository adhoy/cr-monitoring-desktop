# Quick Start — KPI Monitor (Desktop)

> Panduan ringkas 1 halaman. Untuk detail lengkap, lihat **`PANDUAN-PENGGUNAAN.md`**.

KPI Monitor membandingkan KPI jaringan LTE/eNodeB pada periode **Before** vs **After** sebuah aksi
optimasi. Alurnya **dua fase**: **Generate** (siapkan data) → **Calculate** (hitung komparasi).

![Layar awal](docs/img/01-empty-state.png)

---

## 5 Langkah Cepat

| # | Langkah | Aksi |
|---|---------|------|
| 1 | **Buka aplikasi** | Lewat shortcut, atau `npm run dev`. Ingin coba tanpa data? Klik **Load Demo Data** lalu lompat ke langkah 5. |
| 2 | **Pilih file CSV** | Sidebar → **Data Files** → klik zona pemilih → pilih **Cell KPI CSV** (wajib min. 1 file Cell atau eNodeB). Opsional: **Cell List** (untuk cluster) & **Formula KPI** (tanpa ini, KPI dibuat otomatis per counter — *Auto-KPI*). |
| 3 | **Generate** | Klik tombol **⟶ Generate**. Tunggu progress 0→100% sampai muncul **"Data Siap Dianalisis"**. |
| 4 | **Atur parameter** | Pilih **Granularity** (Hourly / Daily — Daily punya mode *Normal* / *Busy Hour*). Set rentang **Before** & **After** (jangan tumpang tindih) — atau pakai **Auto** agar Before = After − N hari. Pilih **Scope** (All/Cluster/eNodeB/Cell) dan **centang KPI**. |
| 5 | **Calculate & lihat hasil** | Klik **↻ Calculate** → lihat **Table / Chart / Trend / Split** di header. Ubah parameter & Calculate lagi tanpa Generate ulang. |

---

## Yang Wajib Diingat

- ⚠️ **Before tidak boleh overlap After** — jika akhir Before ≥ awal After, tombol Calculate terkunci.
- 📂 **Cell List = exact match** (`eNodeB ID + Local Cell ID`). Cell yang tak terdaftar masuk bucket
  **"outside cluster"**.
- ⚠️ **KPI ⚠ merah** = counter formula tidak ada di CSV → hasilnya kosong. Gunakan tombol
  **"Keluarkan KPI dari agregasi"**.
- 🔁 **Calculate bisa diulang** (ganti rentang/scope/KPI). **Generate ulang** hanya perlu saat
  menambah/menghapus file.
- 📅 **Daily / Busy Hour** — di **Granularity**, pilih *Daily* → *Busy Hour* lalu pilih **KPI acuan**:
  per hari diambil **jam tersibuk** (puncak KPI acuan) untuk semua KPI. Date picker jadi level-hari &
  chart Timeline jadi 1 titik/hari.
- 🧮 **Tanpa Formula KPI** → **Auto-KPI** (1 KPI per counter); pilih operator **AVG/SUM/MAX/MIN** per KPI.
- 🔢 Daftar **Clusters** menampilkan **jumlah cell unik** tiap cluster.
- ⏪ **Range mode Auto** — Before dihitung otomatis = After digeser mundur **N hari** (default 7 =
  hari yang sama minggu lalu). Input Before jadi hanya-baca dengan badge `auto −Nd`.
- 📊 **Cluster value** (scope cluster) — **Weighted** = total cluster (cell besar mendominasi);
  **Median / P10 / P90** = distribusi antar-cell. KPI volume tetap Weighted (ditandai **Σ**).
  Badge **`n`** di tabel = berapa cell membentuk distribusinya.

---

## Membaca Hasil (sekilas)

- **Table** — per entitas: nilai **Before**, **After**, **Δ**, dan badge tren **↑** (baik) /
  **↓** (buruk) / **→** (stabil).
- **Chart › Timeline** — **satu garis agregat**; warna mengikuti periode Before/After. Per panel bisa
  dipilih **Line / Bar / Area** dan **KPI kedua di sumbu kanan** (`＋ 2nd KPI`).
- **Chart › Day Compare** — profil antar-jam (00:00–23:00), satu garis per hari.
- **Chart › Per Object** — **satu garis per objek** (cell / eNodeB / cluster, mengikuti Scope) untuk
  menemukan *yang mana* yang bermasalah. Maksimal 20 garis; header menulis `20 cells of 4626`.
- **Trend** (tab) — chart yang sama **tanpa** pita & pill Before/After. Untuk screenshot laporan atau
  KPI yang memang tidak sedang dikomparasi.
- **Cluster bar** di atas hasil — filter cepat ke satu cluster (tanpa Calculate ulang).
- **Export Raw Data** (header) — ekspor baris ter-enrich ke CSV. Pilih **Level**: `Per Cell` /
  `Per eNodeB` (baris per entitas per jam) atau **`Per Cluster`** (satu baris per cluster per jam,
  counter digulung memakai operator yang Anda pilih di panel KPI, plus kolom `Cell_Count`).
  Section **Clusters** → `Selected clusters` untuk mengekspor **hanya cell dalam cluster yang dipilih**.

![Tampilan Table](docs/img/07-table.png)

---

**Butuh bantuan?** → [adhy.permana05@gmail.com](mailto:adhy.permana05@gmail.com)
