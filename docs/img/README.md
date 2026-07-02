# Screenshot — Panduan Penggunaan

Folder ini menampung gambar yang dirujuk oleh `PANDUAN-PENGGUNAAN.md` dan `QUICK-START.md`.
Slot gambar sudah disiapkan di dokumen; tinggal mengisi file PNG dengan nama yang **persis** seperti
daftar di bawah.

## Daftar gambar yang dibutuhkan

| Nama file | Isi yang difoto | Dipakai di |
|-----------|-----------------|------------|
| `01-empty-state.png` | Layar awal (Empty State) — 4 langkah + tombol Load Demo Data | Panduan §3, Quick Start |
| `02-pilih-file.png` | Section **Data Files** dengan chip file hijau ✓ | Panduan §5 |
| `03-generate-progress.png` | Progress bar per-file saat Generate berjalan | Panduan §5 |
| `04-data-siap.png` | Layar "Data Siap Dianalisis" (ringkasan baris/cluster/eNodeB/cell) | Panduan §5 |
| `05-sidebar.png` | Sidebar lengkap (Data Files, **Granularity**, Time Ranges, Scope, KPIs + tombol) | Panduan §6 |
| `06-view-toggle.png` | Header atas: toggle Table/Chart/Split + tombol Export Raw, dll. | Panduan §7 |
| `07-table.png` | Tampilan Table komparasi Before/After/Δ + badge tren | Panduan §7 |
| `08-chart-timeline.png` | Chart mode Timeline dengan pita Before/After | Panduan §9 |
| `09-chart-daycompare.png` | Chart mode Day Compare (garis per hari, sumbu 0–23) | Panduan §9 |

## Panduan pengambilan screenshot

1. Jalankan aplikasi (`npm run dev`) atau buka versi terinstal.
2. Gunakan **Load Demo Data** agar tampilan terisi tanpa perlu file asli.
3. Ambil screenshot jendela (Windows: `Alt+PrintScreen` untuk jendela aktif, atau **Snipping Tool**
   `Win+Shift+S` untuk area tertentu).
4. Simpan sebagai **PNG** dengan nama persis dari tabel di atas, ke folder ini (`docs/img/`).
5. Rekomendasi: lebar ≥ 1280 px, mode terang (Light) agar konsisten, dan crop seputar area relevan.

> Setelah file diisi, tautan gambar di dokumen otomatis tampil — tidak perlu mengubah markdown.
