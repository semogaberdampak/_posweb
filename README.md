# POS Terintegrasi

Stack: Vite + React + TypeScript + Tailwind v4 + TanStack Query + Supabase.

## Mulai
1. Supabase → SQL Editor → jalankan `supabase/schema.sql` (di proyek kosong).
2. Buat user pertama di Authentication → Users, lalu di SQL Editor:
   `insert into profiles(id, full_name, branch_id, role_id) select '<UUID_USER>', 'Nama', (select id from branches where code='PUSAT'), (select id from roles where name='superadmin');`
3. `cp .env.example .env` lalu isi URL + anon key.
4. `npm install` → `npm run dev`

## Struktur (modular per fitur)
`src/features/<fitur>/` berisi halaman, api, dan komponen fitur itu saja:
auth · layout · pos · products · stock · sales · finance · print · users · settings.
Fitur baru = folder baru + 1 baris di tabel `features` (SQL) + 1 route di `App.tsx` + 1 item NAV di `Layout.tsx`.

## Aturan keamanan
- Hanya anon key di frontend. `service_role` TIDAK PERNAH di repo/frontend.
- Hak akses ditegakkan di database (RLS/RPC); guard di React hanya UX.
- Header keamanan (CSP, HSTS, X-Frame-Options, Permissions-Policy) sudah diatur di `vercel.json`; setelah deploy, pastikan tidak ada yang diblokir di konsol browser.
- Edge Function `create-user`/`reset-password` menolak semua permintaan sampai secret `ALLOWED_ORIGIN` diisi dengan alamat web aplikasi (mis. `https://pos.takom.id`).
- Produksi: aktifkan MFA dan matikan sign-up publik di Supabase Auth.

## Impor produk dari Excel (sekali jalan)
1. SQL Editor → jalankan `supabase/manual_migrations/002_products_import.sql`.
2. Salin `.env.import.example` → `.env.import`, isi `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` (Project Settings → API). File ini TIDAK ikut Git.
3. Uji coba: `npm run import:products -- database.xlsx --dry-run` (cek `import-report/`).
4. Impor: `npm run import:products -- database.xlsx` (produk yang sudah ada dilewati; `--update` untuk menimpa).
Kolom Excel: A kode, B nama, O harga, AK pengarang; kolom lain tersimpan di `attributes` dan tampil sebagai card.

## Urutan migrasi database
`schema.sql` → `manual_migrations/002_products_import.sql` → `003_costs_and_line_discount.sql` → `004_stock_views.sql` → `005_user_permissions.sql` → `006_email_domain.sql` → `007_revoke_sessions.sql` → `008_active_branch.sql` → `009_stock_tools.sql` → `010_print_templates.sql` → `011_sales_recap.sql` → `012_sales_export.sql` → `013_stock_move.sql` → `014_finance.sql` → `015_report_range.sql` → `016_branch_short_top_products.sql` → `017_sale_idempotency.sql` → `018_daily_close.sql` → `019_closing_status.sql` → `020_kasir_only_global_branch.sql` → `021_membership.sql` → `022_member_active_period.sql` → `023_import_products.sql` → `024_app_settings_nav_order.sql` → `025_notifications.sql` → `026_print_templates_per_branch.sql` → `027_store_member_kbs.sql` → `028_kbs_receipt_name_only.sql` → `029_member_kbs_page.sql` → `030_branches_page.sql` → `031_audit_page.sql` → `032_recap_by_cashier.sql` → `033_purchase_orders.sql` → `034_profile_employee_no.sql` → `035_products_import_speed.sql` → `036_import_products_safe_rows.sql` → `037_import_members_safe_rows.sql` → `038_sales_delete.sql`
(`schema.sql` hanya untuk database kosong; ada penjaganya, jangan dijalankan ulang setelah migrasi.)
(003: harga beli dipindah ke tabel rahasia `product_costs`, dan diskon per produk).

## Stok awal dari Excel (kolom stokOnHand)
`npm run import:products -- database.xlsx --stock-branch=PUSAT` (kode cabang harus sudah ada di tabel `branches`).
Hanya mengisi stok yang belum ada; stok yang sudah ada tidak diubah. `stokGudLain` dan `stokKonsinyasi` tidak diimpor.

## Untuk agen AI / pengembang lanjutan
Baca `AGENTS.md` (konteks, keputusan, aturan keamanan, status). Uji SQL: `npm run test:sql`.

## Stok awal per cabang
`npm run import:stock -- stok_cabang.xlsx --branch=KODE --dry-run` lalu tanpa `--dry-run`. File: kolom `kode`, `jumlah` (hasil hitung fisik cabang itu).

## Pengguna & hak akses
Setelah migrasi 005, pasang Edge Function `supabase/functions/create-user` (lihat AGENTS.md §8). Superadmin mengatur hak di menu Pengguna & Role.

## Tes
`npm run test:sql` (SQL), `npm run test:e2e` (alur 7 cabang lengkap), `npm run test:csv` (pembaca CSV stok), `npm run test:print` (format cetak), `npm run test:backup` + `npm run test:restore` (backup & pemulihan). Pemeriksaan data nyata: `supabase/checks/integritas_stok.sql`.

## Halaman tambahan
- **Cabang** (`/cabang`, fitur `branches`, migrasi 030): tambah/ubah cabang, singkatan, aktif/nonaktifkan. Bawaan hanya superadmin.
- **Riwayat Aktivitas** (`/riwayat`, fitur `audit`, migrasi 031): membaca audit log dengan filter tanggal/aksi/pelaku.
- **Rekap per kasir** (migrasi 032): tabel “Per kasir” di Rekap Penjualan dan halaman Tutup Kasir (transaksi, penjualan, tunai, void).
- **Purchase Order** (`/pembelian`, fitur `purchasing`, migrasi 033): pesanan pembelian sederhana; “Terima” menambah stok cabang tujuan, harga beli tidak berubah. Supplier masih teks bebas.

## Backup & pemulihan
- `npm run backup` → folder `backups/pos-...` (16 tabel + daftar akun, tanpa kata sandi).
- `npm run backup:verify` → periksa sidik jari & jumlah baris.
- `npm run restore` → membuat `restore-...sql` dari backup terbaru; tempel di Supabase SQL Editor (role `postgres`) untuk memulihkan data. Hanya menambah baris yang belum ada; akun login tidak ikut (lihat AGENTS.md bagian Backup).
- Jadwal harian Windows: `scripts/schedule-backup.ps1`.
- Berkas `restore-*.sql` berisi data pelanggan & harga beli: jangan di-commit (sudah di `.gitignore`).

Catatan: dev di alamat yang dicetak `npm run dev` (bawaan http://127.0.0.1:3000/) . Di akar domain (Vercel) tanpa pengaturan tambahan; bila di subfolder isi `VITE_BASE=/_posweb/` (lihat .env.example). Tes tambahan: `npm run test:printing`, `npm run test:merge`.

## Keuangan & cetak USB
Halaman **Keuangan** (`/keuangan`, butuh hak `finance`; laba butuh `cost_prices`). Tes: `npm run test:finance`, `npm run test:escpos`, `npm run test:sidebar`. Cetak USB langsung (eksperimental) diaktifkan di Pengaturan → Printer struk.
