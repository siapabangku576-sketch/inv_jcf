# CheeseOps — Sistem Operasional Internal Jakarta Cheese Factory

Aplikasi web operasional internal berbasis **React + TypeScript + PostgreSQL (Supabase)** yang menggantikan alur spreadsheet untuk manajemen outlet, pesanan cabang (PO), produksi & reject, inventory berbasis ledger append-only, surat jalan (SJ), laporan, dan audit trail.

---

## Arsitektur & Struktur Proyek

```text
cheeseops/
├── client/                  # Frontend React 19 + TypeScript + Tailwind CSS + Vite
│   └── src/
│       ├── components/      # Layout sidebar responsif, badges, modal, pagination, toast
│       ├── context/         # AuthContext (session + RBAC permission helper)
│       ├── lib/             # API client (auto Bearer + Idempotency-Key + CSV export)
│       └── pages/           # 9 modul operasional + Login privat + Cetak A4 SJ/Laporan
├── server/                  # Backend API TypeScript (Express + security headers + rate limit)
│   ├── app.ts               # REST API tervalidasi Zod, RBAC, pagination, CSV formula-safe
│   ├── auth.ts              # Signed session tokens + password hashing + revocation
│   ├── security.ts          # Helmet CSP, CORS allowlist, rate limiter, redacted logger
│   └── store.ts             # Engine transaksional terkunci (FOR UPDATE lock) + seed sintetis
├── shared/                  # Shared types, RBAC matrix, Zod schemas, date/CSV/status utils
├── supabase/
│   ├── migrations/          # 0001–0006 SQL versioned: enum, table, view, trigger, RLS, RPC
│   └── seed.sql             # Data seed sintetis (tanpa nomor/alamat asli pelanggan)
├── importer/                # CLI & library migrasi spreadsheet dengan dry-run & reconciliation
├── tests/                   # Automated acceptance test suite (Vitest + Supertest)
├── .env.example             # Template environment tanpa secret
└── README.md                # Panduan setup, deploy, provisioning, backup & runbook insiden
```

---

## 1. Setup Lokal (Development)

### Prasyarat
- Node.js `>= 20` (teruji di Node `v24.20.0`)
- npm `>= 10`

### Langkah Menjalankan
```bash
# 1. Salin template environment (JANGAN commit .env)
cp .env.example .env

# 2. Instal dependensi
npm install

# 3. Jalankan backend API (port 4000) dan frontend Vite (port 5173) bersamaan
npm run dev
```
Buka `http://localhost:5173`.

### Akun Uji Sintetis (Hanya Mode Lokal / Non-Produksi)
Tidak ada pendaftaran publik. Di lingkungan pengembangan (`STORAGE_MODE=local`), tersedia 6 akun sintetis (kata sandi: `CheeseOps2026!`) untuk menguji setiap role:
- `admin@jcf.internal` — **Admin** (akses penuh, kelola role & pengaturan, baca audit)
- `supervisor@jcf.internal` — **Supervisor** (PO, produksi, persetujuan adjustment besar, SJ, baca audit)
- `produksi@jcf.internal` — **Produksi** (input produksi/reject & alokasi PO; kontak outlet tersembunyi)
- `gudang@jcf.internal` — **Gudang** (saldo/movement stok, adjustment ≤ ambang batas, draft SJ)
- `pengiriman@jcf.internal` — **Pengiriman** (buat/dispatch/deliver SJ, kontak outlet tujuan)
- `viewer@jcf.internal` — **Viewer** (read-only terbatas; tidak dapat mutasi atau ekspor CSV)

---

## 2. Deployment & Provisioning Supabase (Staging / Production)

1. **Jalankan SQL Migration secara berurutan** di proyek Supabase:
   - `supabase/migrations/0001_enums_and_extensions.sql`
   - `supabase/migrations/0002_core_tables.sql`
   - `supabase/migrations/0003_views_and_triggers.sql`
   - `supabase/migrations/0004_rls_and_grants.sql`
   - `supabase/migrations/0005_transactional_rpcs.sql`
   - `supabase/migrations/0006_additional_rpcs.sql`
2. **Konfigurasi Auth Supabase**:
   - Matikan **Enable Sign Ups** (nonaktifkan registrasi publik).
   - Aktifkan **MFA (TOTP)** wajib untuk Admin dan sangat disarankan untuk Supervisor.
   - Aktifkan refresh token rotation & session timeout.
3. **Provisioning Admin Pertama**:
   - Undang email admin melalui Supabase Auth Dashboard.
   - Masukkan baris ke `public.profiles` dan `public.user_roles` (`role = 'admin'`) lewat SQL editor terkontrol.
   - Selanjutnya seluruh pemberian/pencabutan role wajib melalui RPC `public.grant_role` / `public.revoke_role` agar teraudit.
4. **Secret Management**:
   - Simpan `SUPABASE_SERVICE_ROLE_KEY` dan `SESSION_SECRET` hanya di secret manager server/deployment.
   - **Dilarang** menaruh prefix `VITE_` pada secret atau memasukkannya ke repository/frontend.
   - Aplikasi akan **gagal start (fail-fast)** di `NODE_ENV=production` jika `ALLOWED_ORIGINS` atau variabel wajib kosong.
5. **Akses Jaringan**:
   - Deploy di belakang reverse proxy HTTPS (HSTS aktif) dengan pembatasan akses intranet/VPN sesuai kebutuhan internal.
   - Health endpoint publik aman tanpa data internal: `GET /api/health`.

---

## 3. Migrasi Data Spreadsheet (Dry-Run & Reconciliation)

Jangan pernah mengimpor spreadsheet live langsung ke produksi tanpa review dan sign-off pemilik data.

```bash
# Jalankan dry-run analisis & deteksi error formula (#REF!, #VALUE!, duplikasi)
npx tsx importer/cli.ts ./path/to/export-jcf.xlsx --dry-run --cutover=2026-11-01
```

Fitur keamanan importer:
- Memetakan tab `Data Pemesan`, `Inventory Kue`, `Rincian Data Pemesanan`, `Rincian SJ`, `Laporan Produksi kue`, dan `Data Adj`.
- Mengisolasi `#REF!`, `#VALUE!`, `#NAME?`, `#DIV/0!`, `#N/A`, duplikasi, dan angka tidak valid ke daftar `exceptions` tanpa mengarang nilai.
- Mempertahankan nomor PO/SJ historis agar tidak bentrok dengan transaksi baru.
- Tidak mencetak nomor telepon atau alamat pelanggan ke log umum.
- Menghasilkan ringkasan `counts` dan `reconciliation` untuk ditandatangani pemilik data sebelum impor final.

---

## 4. Backup, Restore & Incident / Secret Rotation Runbook

### Backup & Uji Restore
- Aktifkan **Daily Automated Encrypted Backup** + **Point-in-Time Recovery (PITR)** di Supabase/PostgreSQL.
- Target awal yang perlu dikonfirmasi pemilik sistem sebelum go-live: **RPO ≤ 1 jam**, **RTO ≤ 2 jam**.
- **Prosedur Uji Restore Berkala (Non-Production / Staging)**:
  1. Restore snapshot terbaru ke proyek database staging terpisah.
  2. Verifikasi jumlah baris `orders`, `inventory_movements`, `shipments`, dan `audit_logs`.
  3. Jalankan rekonsiliasi `SELECT product_id, SUM(qty_delta) FROM inventory_movements GROUP BY product_id` terhadap laporan terakhir.
  4. Pastikan seluruh RLS policy aktif (`SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'`).

### Incident & Secret Rotation Runbook
1. **Deteksi & Isolasi**: Pantau lonjakan HTTP `401`/`403`/`429`/`5xx`, kegagalan dispatch, atau perubahan role tak terduga di `audit_logs`.
2. **Pencabutan Akses Akun Terkompromi**:
   - Nonaktifkan `profiles.is_active = false` dan cabut seluruh sesi aktif di Supabase Auth (`Admin Sign Out`).
   - Cabut role aktif melalui `revoke_role` dengan alasan insiden.
3. **Rotasi Secret**:
   - Rotasi `SUPABASE_SERVICE_ROLE_KEY`, database password, dan `SESSION_SECRET` di secret manager.
   - Redeploy backend/Edge Functions dan verifikasi `/api/health`.
4. **Post-Incident**: Ekspor jejak `audit_logs` untuk rentang insiden, dokumentasikan akar masalah, dan perbarui kebijakan keamanan bila diperlukan.

---

## 5. Catatan Keputusan & Asumsi Implementasi

- Zona waktu bisnis default `Asia/Jakarta` (WIB); seluruh event disimpan dalam UTC (`timestamptz`) dan ditampilkan dalam WIB.
- Satu Surat Jalan (SJ) default untuk satu outlet tujuan; penggabungan beberapa PO diperbolehkan hanya jika berasal dari outlet yang sama.
- `good_qty` masuk stok ledger satu kali saat batch di-post; `reject_qty` wajib alasan (≥ 3 karakter) dan **tidak pernah** menambah stok.
- Satu satuan dasar dipakai per produk (`Pcs` default). Konversi box/dus ke pcs baru ditambahkan jika aturan konversi disepakati.
- Stok negatif ditolak secara default di level transaksi maupun database.
- Fitur retur kompleks, tanda tangan digital canvas, barcode, pembelian bahan baku, dan integrasi WhatsApp berada di luar ruang lingkup MVP sesuai dokumen spesifikasi.

---

## 6. Checklist Uji Penerimaan (Section 13)

Jalankan pengujian otomatis dengan:
```bash
npm test
```

| # | Kriteria Penerimaan | Status | Bukti |
|---|---|---|---|
| 1 | User tanpa sesi ditolak baca & mutasi (`401`) | Lulus | `tests/acceptance.test.ts` #1 |
| 2 | Viewer tidak bisa buat PO, produksi, adjustment, dispatch, audit (`403`) | Lulus | `tests/acceptance.test.ts` #2 |
| 3 | User produksi tidak bisa ubah role / adjustment / baca PII kontak outlet | Lulus | `tests/acceptance.test.ts` #2 & #3 |
| 4 | Request bersamaan PO/SJ menghasilkan nomor unik (counter lock) | Lulus | `tests/acceptance.test.ts` #4 |
| 5 | Retry dengan `Idempotency-Key` sama tidak menggandakan dokumen | Lulus | `tests/acceptance.test.ts` #5 |
| 6 | PO multi-item sukses; produk duplikat, qty ≤ 0, outlet nonaktif ditolak | Lulus | `tests/acceptance.test.ts` #6 |
| 7 | Reject wajib alasan & tidak pernah menambah stok | Lulus | `tests/acceptance.test.ts` #7 |
| 8 | Alokasi tidak bisa melebihi `good_qty` maupun kebutuhan PO | Lulus | `tests/acceptance.test.ts` #8 |
| 9 | Dispatch tidak bisa melebihi alokasi/stok; stok berkurang tepat 1× | Lulus | `tests/acceptance.test.ts` #9 |
| 10 | Dua dispatch bersamaan tidak menghasilkan stok negatif | Lulus | `tests/acceptance.test.ts` #10 |
| 11 | SJ tolak penggabungan PO lintas outlet | Lulus | `tests/acceptance.test.ts` #11 |
| 12 | Pembatalan PO/SJ pertahankan histori & wajib alasan | Lulus | `tests/acceptance.test.ts` #12 |
| 13 | Koreksi stok buat movement baru + audit; movement lama tetap utuh | Lulus | `tests/acceptance.test.ts` #13 |
| 14 | Laporan periodik cocok dengan ledger & dapat ditelusuri | Lulus | `tests/acceptance.test.ts` #14 |
| 15 | Export CSV aman dari formula injection + UTF-8 BOM | Lulus | `tests/acceptance.test.ts` #15 |
| 16 | RLS lengkap di `0004_rls_and_grants.sql` + proteksi admin terakhir | Lulus | `0004_rls_and_grants.sql` & #16 |
| 17 | Prosedur backup & restore terdokumentasi untuk staging sebelum go-live | Siap | Bagian 4 README |
| 18 | Pagination & batas ukuran halaman ditegakkan server-side (`≤ 100`) | Lulus | `tests/acceptance.test.ts` #18 |
#   i n v _ j c f  
 #   i n v _ j c f  
 