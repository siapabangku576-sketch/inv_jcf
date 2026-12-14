# Panduan Deploy CheeseOps (`inv_jcf`) ke Cloudflare Pages + Custom Subdomain

Panduan ini dirancang **tanpa mengubah perilaku aplikasi yang sudah ada** (`npm run dev`, `npm run build`, `npm test`, Express server, PDF, Excel/CSV, Chat, Realtime SSE, dan Supabase Auth tetap berjalan 100% sama).

---

## Arsitektur Deployment

```text
Browser (https://jcf.domainutama.com)
   │
   │  DNS: CNAME (Proxy OFF / DNS-only / awan abu-abu)
   │       jcf.domainutama.com  ──▶  <project>.pages.dev
   ▼
Cloudflare Pages (Akun Cloudflare B)
   ├── Static SPA (`dist/`)          ──▶ React + Vite UI, aset, routing SPA otomatis
   └── Pages Function (`functions/api/[[path]].ts`)  [Worker Edge Proxy]
          │  Same-origin proxy untuk `/api/*` (REST, PDF, Excel, Chat files, SSE)
          ▼
Node.js Backend (`server/index.ts`)
   └── Render / Railway / Fly.io / VPS (Docker) / PC via Cloudflare Tunnel
```

### Kenapa Backend Tetap di Node.js + Proxy lewat Pages Function?
1. **`functions/api/[[path]].ts`** adalah Cloudflare Worker bawaan Cloudflare Pages yang otomatis ter-deploy bersama `*.pages.dev`.
2. Semua request frontend ke `/api/*` (termasuk **Realtime SSE `/api/realtime/stream`**, **PDF Surat Jalan/Dashboard**, **Export Excel/CSV**, dan **lampiran Chat/Voice Note**) tetap **same-origin** di subdomain Anda — tanpa masalah CORS.
3. Server backend (`server/`) tidak perlu ditulis ulang karena `CheeseOpsStore` (state operasional in-memory bersama seluruh user), `RealtimeHub` (SSE live presence/chat), dan `pdfkit` (baca font & logo dari disk) membutuhkan runtime Node.js persisten, bukan isolate Worker stateless.

---

## Langkah 1 — Deploy Backend Node.js (`server/`)

Pilih salah satu host Node.js/Docker berikut:

### Opsi A: Render.com (Paling Cepat — 1 Klik via `render.yaml`)
1. Login ke [Render](https://render.com) → **New +** → **Blueprint** → pilih repo GitHub `inv_jcf`.
2. Render otomatis membaca `render.yaml` (`inv-jcf-api`, region Singapore, health check `/api/health`).
3. Sesuaikan Environment Variables di Render:
   - `NODE_ENV` = `production`
   - `STORAGE_MODE` = `local` *(atau `supabase` jika memakai Supabase Auth penuh)*
   - `SESSION_SECRET` = otomatis digenerate (minimal 32 karakter)
   - `ALLOWED_ORIGINS` = `https://jcf.domainutama.com,https://<project>.pages.dev,https://*.pages.dev`
   - *(Opsional jika pakai Supabase)* `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
4. Setelah status **Live**, catat URL backend-nya, misalnya:
   `https://inv-jcf-api.onrender.com`
5. Tes cepat: buka `https://inv-jcf-api.onrender.com/api/health` → harus mengembalikan `{"status":"ok",...}`.

### Opsi B: Railway / Fly.io / VPS Docker
Repo sudah memiliki `Dockerfile` siap pakai:
```bash
docker build -t inv-jcf-api .
docker run -d --name inv-jcf-api -p 4000:4000 \
  -e NODE_ENV=production \
  -e STORAGE_MODE=local \
  -e SESSION_SECRET="ganti-dengan-minimal-32-karakter-acak-yang-kuat" \
  -e ALLOWED_ORIGINS="https://jcf.domainutama.com,https://<project>.pages.dev,https://*.pages.dev" \
  -v inv_jcf_uploads:/app/data/uploads \
  inv-jcf-api
```

### Opsi C: Server Lokal / Kantor via Cloudflare Tunnel
Jika backend dijalankan di PC/server kantor (`npm start` di port `4000`), buat tunnel:
```bash
cloudflared tunnel --url http://127.0.0.1:4000
```
*(Untuk permanen gunakan Named Tunnel di akun Cloudflare Pages Anda)* lalu pakai URL tunnel HTTPS-nya sebagai `API_ORIGIN`.

---

## Langkah 2 — Deploy Frontend + Pages Function ke Cloudflare Pages

1. Login ke **Cloudflare Dashboard** (akun tempat project Pages akan di-host).
2. Masuk ke **Workers & Pages** → **Create** → **Pages** → **Connect to Git** → pilih repo `inv_jcf`.
3. Isi Build Settings:
   - **Production branch**: `main`
   - **Framework preset**: `None` (atau `Vite`)
   - **Build command**: `npm run build`
   - **Build output directory**: `dist`
4. Masuk ke **Settings** → **Environment variables** (set di **Production** dan **Preview**):
   - `API_ORIGIN` = `https://inv-jcf-api.onrender.com` *(URL backend dari Langkah 1, tanpa slash di akhir)*
   - *(Opsional jika frontend memakai login Supabase Auth langsung)*:
     - `VITE_SUPABASE_URL`
     - `VITE_SUPABASE_ANON_KEY`
   - `VITE_API_BASE_URL` **biarkan kosong** agar seluruh `/api/*` otomatis lewat Pages Function proxy (same-origin).
5. Klik **Save and Deploy** (atau **Retry deployment** setelah menambahkan `API_ORIGIN`).
6. Tes di URL bawaan Cloudflare Pages (`https://<project>.pages.dev`):
   - Buka `https://<project>.pages.dev/api/health` → harus merespons `{"status":"ok",...}` dari backend.
   - Coba login dan buka halaman operasional.

---

## Langkah 3 — Hubungkan Subdomain Lintas Akun Cloudflare (CNAME Proxy OFF)

Karena domain utama berada di **akun Cloudflare yang berbeda**:

1. **Di Akun Cloudflare Pages (Akun B)**:
   - Buka project Pages `inv-jcf` → tab **Custom domains** → **Set up a custom domain**.
   - Masukkan subdomain yang diinginkan, misal: `jcf.domainutama.com` → klik **Continue**.
   - Cloudflare akan menampilkan instruksi DNS `CNAME` menuju `<project>.pages.dev` (dan terkadang record TXT verifikasi jika diminta).

2. **Di Akun Cloudflare Domain Utama (Akun A)**:
   - Buka zone `domainutama.com` → menu **DNS** → **Records** → **Add record**:
     - **Type**: `CNAME`
     - **Name**: `jcf` *(sesuai subdomain)*
     - **Target**: `<project>.pages.dev`
     - **Proxy status**: **OFF (DNS only / awan abu-abu)** ⚠️ *Wajib OFF agar SSL Cloudflare Pages di Akun B bisa terbit dan tidak bentrok cross-account!*
     - **TTL**: `Auto`
   - Jika Akun B juga meminta record `TXT` untuk verifikasi SSL/domain, tambahkan record `TXT` tersebut di Akun A juga.

3. **Tunggu Verifikasi SSL (biasanya 1–5 menit)**:
   - Kembali ke tab **Custom domains** di Akun B hingga status berubah menjadi **Active** (HTTPS otomatis aktif).
   - Buka `https://jcf.domainutama.com` — aplikasi, API, Realtime SSE, PDF, Excel, dan Chat siap dipakai untuk semua user.

---

## Catatan Penting Produksi
- **Data Persistence**: Saat ini `server/store.ts` menyimpan data transaksi di RAM proses Node.js (dan lampiran chat di `data/uploads`). Jika memakai tier gratis Render yang auto-sleep setelah idle 15 menit, restart container akan mereset state in-memory ke seed awal. Untuk operasional live 24/7 tanpa reset, gunakan VPS/Railway/Render berbayar (always-on) atau migrasikan layer store ke PostgreSQL Supabase (`supabase/migrations/` sudah tersedia di repo).
- **Demo Accounts**: Ketika `NODE_ENV=production`, endpoint `/api/auth/demo-accounts` otomatis dinonaktifkan (404) demi keamanan; login tetap berjalan normal dengan akun yang ada.
