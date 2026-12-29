# Setup WMS Baru (salinan dari TKS WMS)

Folder ini adalah salinan bersih TKS WMS (commit `7697abd`, 11 Des 2026) untuk gudang baru
dengan **GitHub baru, Supabase baru (akun baru), dan Vercel baru (akun baru)**.
Belum ada yang terhubung ke layanan apa pun.

## ⚠️ Aturan keamanan — JANGAN SENTUH project lain

Project lain di komputer ini TIDAK BOLEH disentuh:

| Project | Folder | Supabase ref | Vercel |
|---|---|---|---|
| TKS WMS (asal salinan) | `c:\amry app\new project\new project` | `lljhiottyfvgomzazwig` | team `khoerul2`, project `tks-wms` |
| TRUEBLUE | folder lain di `c:\amry app` | `suwaodhkmrvpzyuhzujf` | `trueblue-wms-1-1` |

- Supabase CLI dan Vercel CLI di komputer ini **sedang login ke akun TKS**. Jangan `logout`/`login`
  ulang. Untuk akun baru pakai token **per perintah** (env var), mis.
  `SUPABASE_ACCESS_TOKEN=<token-baru> npx supabase ... --project-ref <ref-baru>` dan
  `vercel ... --token <token-baru>`. Selalu sebut ref/scope baru secara eksplisit.
- Jangan pernah `supabase db push`, jangan `supabase link` tanpa memastikan ref-nya ref BARU.
- Token jangan disimpan di file proyek atau commit.
- Minta konfirmasi user sebelum menulis ke database, deploy, atau push.
- Commit tanpa trailer `Co-Authored-By` (Vercel pernah memblokir deploy karenanya).

## Yang sudah dikerjakan

- Disalin hanya file yang di-track git (tanpa `.env`, `.vercel`, `node_modules`, data).
- Riwayat git baru (belum ada remote).
- `npm run build` **tidak lagi** menyalin `dist` ke folder induk (`scripts/copy-dist-to-root.mjs` dihapus)
  — di lokasi ini itu akan menulis ke `c:\amry app\dist` dan `c:\dist`.
- Pesan kamera scanner tidak lagi menyebut `tks-wms.vercel.app`.
- `BUKA_WMS_LIVE.url` (shortcut ke TKS) dihapus.
- `supabase/setup-baru/01_schema.sql` — struktur database TKS live (dump 11 Des 2026, tanpa data):
  17 tabel, 77 fungsi, 18 policy RLS, 11 trigger. **Gunakan ini, bukan `supabase/migrations/`**
  (riwayat migrasi produksi TKS tidak sinkron dengan folder migrasi; banyak dipasang manual)
  dan bukan `supabase/00_SETUP_BARU_LENGKAP.sql` (usang).
- `supabase/setup-baru/02_supplement.sql` — yang tidak ikut dump: pg_cron, trigger
  `auth.users` → profil otomatis (role Viewer), baris `admin_guard`, cabang `CENTER`
  (isi `__BRANCH_NAME__` dulu), bucket privat `delivery-proofs` + 2 policy storage,
  cron backup harian 12:00 UTC.
- `supabase/setup-baru/03_erp.sql` — fungsi ERP API (bundling + order dari ERP), jalankan setelah 01 dan 02.
- `supabase/setup-baru/04_production_code.sql` — Kode Produksi opsional sebagai bagian identitas lot (stok, order, transfer, retur, hitung stok, ERP). Jalankan setelah 01–03; aman dijalankan ulang.
- `supabase/setup-baru/05_grn_letterhead.sql` — izinkan Operator Inbound membaca pengaturan Kop GRN (menu Master Data → Kop GRN). Jalankan setelah 04; aman dijalankan ulang.
- `supabase/setup-baru/11_protect_stock_out.sql` — dokumen Pengeluaran Stok Non-Jual (`stock_out`) tidak bisa diubah/dihapus, sama seperti log mutasi. Jalankan setelah 10; aman dijalankan ulang.
- `supabase/setup-baru/12_master_distributor_logistic.sql` — Master Distributor (status Kirim/Hold/Terminate), Master Logistik (target SLA), dan peran Finance. Jalankan setelah 11, lalu deploy ulang Edge Function `admin-users`; aman dijalankan ulang.
- `supabase/setup-baru/13_shipments.sql` — menu Pengiriman & Resi: kirim, nomor resi, tanggal diterima (fungsi `update_shipments`). Jalankan setelah 12; aman dijalankan ulang.
- `supabase/setup-baru/14_work_times.sql` — waktu mulai picking/packing permanen (`pickStartAt`, `packStartAt`) untuk menu SLA & Produktivitas, termasuk mengisi order lama dari log audit. Jalankan setelah 13; aman dijalankan ulang.
- `supabase/setup-baru/15_lock_direct_writes.sql` — tutup jalur tulis langsung ke `wms_documents`; semua simpan lewat fungsi server. Jalankan setelah 14; aman dijalankan ulang.
- `supabase/setup-baru/16_audit_fixes.sql` — Hold/Terminate untuk nama berawalan, barang rusak transfer ke KARANTINA, bersih-bersih sub-gudang, backup harian disimpan 30 hari. Jalankan setelah 15; aman dijalankan ulang.
- `supabase/setup-baru/17_transit_pickable.sql` — stok di lokasi transit (mis. TRANSIT OFFLINE) bisa dipick; TRANSIT-UR tetap ditahan. Jalankan setelah 16; aman dijalankan ulang.
- Pembaruan dari TKS (11 Des 2026): bundling, API ERP, order ERP, laporan Akurasi Stok, mode Handheld Scanner,
  pemecahan file besar, backup restore drill. Drill butuh `WMS_PROJECT_REF` (project Supabase gudang ini);
  menolak project TKS dan TRUEBLUE.

## Langkah berikutnya

1. **Input dari user**: nama gudang/aplikasi, data awal (kosong atau salin katalog SKU TKS),
   Supabase Project Ref + Access Token (akun baru), Vercel token (akun baru), URL repo GitHub kosong.
2. **Branding**: ganti teks "TKS" (± 20 file di `src/`, `index.html`, `metadata.json`, logo di `public/`),
   juga `PANDUAN_SETUP_KLIEN_BARU.md`.
3. **Database baru**: jalankan `01_schema.sql` lalu `02_supplement.sql` ke project BARU
   (SQL Editor, atau `npx supabase db query --project-ref <baru> --file ...` dengan token baru).
   Verifikasi: tabel, RLS aktif, fungsi, bucket, cron.
4. **Auth**: buat user Administrator pertama (Authentication → Users → Add user, Auto Confirm),
   lalu di tabel `profiles` set `role = 'Administrator'`, `is_active = true`, `branch_id = 'CENTER'`.
5. **Edge Functions**: deploy `admin-users` (dipakai menu kelola user) dan `return-drive-admin`.
   Secret: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` otomatis tersedia;
   `GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON` hanya bila fitur Drive retur dipakai.
6. **Vercel baru**: buat project, set env `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY`
   (dari Supabase baru → Project Settings → API), deploy production.
7. **GitHub**: `git remote add origin <url-baru>` lalu push.
8. Uji login, tambah gudang/SKU, inbound, order → picking → packing di URL baru.

## Cek cepat

- `npm install` lalu `npx tsc --noEmit -p .` dan `npm run build`.
- Tes: `node --import tsx --test scripts/*.test.mjs` (183 tes lulus di TKS sebelum disalin).
