-- =============================================================================
-- CheeseOps WMS (Jakarta Cheese Factory)
-- Migration 0011: Master Pengirim (Couriers), Bahan Baku (Raw Materials),
-- Pembelian Average Cost (IDR), Resep Produk (BOM), Pemakaian Produksi & Views
-- Jalankan di Supabase SQL Editor setelah full_schema.sql
-- =============================================================================

-- 1. MASTER PENGIRIM / KURIR (Dropdown PIC Pengirim di Surat Jalan)
CREATE TABLE IF NOT EXISTS public.couriers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  phone text,
  vehicle text,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. MASTER BAHAN BAKU (RAW MATERIALS) + HARGA RATA-RATA TERTIMBANG (IDR)
CREATE TABLE IF NOT EXISTS public.raw_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  category text NOT NULL,
  unit text NOT NULL CHECK (unit IN ('gram', 'ml', 'pcs', 'butir', 'kg', 'liter')),
  current_stock numeric(14, 2) NOT NULL DEFAULT 0,
  minimum_stock numeric(14, 2) NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
  avg_unit_cost numeric(14, 2) NOT NULL DEFAULT 0 CHECK (avg_unit_cost >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES auth.users(id),
  updated_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. RIWAYAT PEMBELIAN BAHAN BAKU (LOT FIFO MASUK)
CREATE TABLE IF NOT EXISTS public.raw_material_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_no text NOT NULL UNIQUE,
  raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  purchase_date date NOT NULL,
  supplier_name text,
  qty numeric(14, 2) NOT NULL CHECK (qty > 0),
  remaining_qty numeric(14, 2) NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
  total_cost_idr numeric(16, 2) NOT NULL CHECK (total_cost_idr > 0),
  unit_cost_idr numeric(14, 2) NOT NULL CHECK (unit_cost_idr >= 0),
  avg_cost_after_idr numeric(14, 2) NOT NULL CHECK (avg_cost_after_idr >= 0),
  notes text,
  pic_name text NOT NULL,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. RESEP / BILL OF MATERIALS (BOM) PER PRODUK KUE
CREATE TABLE IF NOT EXISTS public.product_recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  qty_per_unit numeric(14, 3) NOT NULL CHECK (qty_per_unit > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, raw_material_id)
);

-- 5. LOG PEMAKAIAN BAHAN BAKU (FIFO PRODUKSI, MANUAL & STOCK OPNAME)
CREATE TABLE IF NOT EXISTS public.raw_material_usages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  usage_date date NOT NULL,
  usage_type text NOT NULL CHECK (usage_type IN ('production_auto', 'production_adjusted', 'manual_out', 'waste', 'adjustment_in', 'so_loss', 'so_surplus')),
  production_batch_id uuid REFERENCES public.production_batches(id) ON DELETE SET NULL,
  batch_no text,
  product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  raw_material_id uuid NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
  qty_used numeric(14, 2) NOT NULL,
  good_qty_share numeric(14, 2) NOT NULL DEFAULT 0,
  reject_qty_share numeric(14, 2) NOT NULL DEFAULT 0,
  unit_cost_idr numeric(14, 2) NOT NULL DEFAULT 0,
  total_cost_idr numeric(16, 2) NOT NULL DEFAULT 0,
  reject_cost_idr numeric(16, 2) NOT NULL DEFAULT 0,
  so_variance_idr numeric(16, 2) NOT NULL DEFAULT 0,
  so_system_qty numeric(14, 2),
  so_physical_qty numeric(14, 2),
  fifo_breakdown text,
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rm_purchases_date ON public.raw_material_purchases(purchase_date DESC);
CREATE INDEX IF NOT EXISTS idx_rm_usages_date ON public.raw_material_usages(usage_date DESC);
CREATE INDEX IF NOT EXISTS idx_rm_usages_batch ON public.raw_material_usages(production_batch_id);
CREATE INDEX IF NOT EXISTS idx_product_recipes_prod ON public.product_recipes(product_id);

-- RLS & Grants
ALTER TABLE public.couriers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_material_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.raw_material_usages ENABLE ROW LEVEL SECURITY;

GRANT ALL ON public.couriers, public.raw_materials, public.raw_material_purchases,
  public.product_recipes, public.raw_material_usages TO service_role;
GRANT SELECT ON public.couriers, public.raw_materials, public.raw_material_purchases,
  public.product_recipes, public.raw_material_usages TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='couriers' AND policyname='couriers_auth_read') THEN
    CREATE POLICY couriers_auth_read ON public.couriers FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='raw_materials' AND policyname='raw_materials_auth_read') THEN
    CREATE POLICY raw_materials_auth_read ON public.raw_materials FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='raw_material_purchases' AND policyname='rm_purchases_auth_read') THEN
    CREATE POLICY rm_purchases_auth_read ON public.raw_material_purchases FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='product_recipes' AND policyname='product_recipes_auth_read') THEN
    CREATE POLICY product_recipes_auth_read ON public.product_recipes FOR SELECT TO authenticated USING (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='raw_material_usages' AND policyname='rm_usages_auth_read') THEN
    CREATE POLICY rm_usages_auth_read ON public.raw_material_usages FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

-- =============================================================================
-- REPORTING SQL VIEWS (SIAP QUERY HARIAN / MINGGUAN / BULANAN DI SUPABASE)
-- =============================================================================

-- View 1: Sisa Stok & Valuasi Rupiah Masing-Masing Bahan Baku
CREATE OR REPLACE VIEW public.v_report_raw_materials_stock
WITH (security_invoker = true) AS
SELECT
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.category AS kategori,
  rm.unit AS satuan,
  rm.current_stock AS sisa_stok,
  rm.minimum_stock AS batas_aman,
  rm.avg_unit_cost AS harga_rata_rata_idr,
  ROUND(rm.current_stock * rm.avg_unit_cost) AS valuasi_sisa_idr,
  CASE
    WHEN rm.current_stock < 0 THEN 'MINUS'
    WHEN rm.current_stock = 0 THEN 'HABIS'
    WHEN rm.current_stock <= rm.minimum_stock THEN 'MENIPIS'
    ELSE 'AMAN'
  END AS status_stok,
  rm.updated_at AS terakhir_diperbarui
FROM public.raw_materials rm
WHERE rm.is_active = true
ORDER BY rm.code;

-- View 2: Rekap Pemakaian & Biaya Bahan Baku Harian (per Tanggal & Bahan)
CREATE OR REPLACE VIEW public.v_report_raw_material_usage_daily
WITH (security_invoker = true) AS
SELECT
  u.usage_date AS tanggal,
  to_char(u.usage_date, 'YYYY-MM') AS bulan,
  EXTRACT(WEEK FROM u.usage_date)::int AS minggu_ke,
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.unit AS satuan,
  COUNT(DISTINCT u.production_batch_id) AS jumlah_batch,
  SUM(u.qty_used) AS total_qty_pakai,
  ROUND(SUM(u.total_cost_idr)) AS total_biaya_pakai_idr,
  ROUND(SUM(u.reject_cost_idr)) AS total_loss_reject_idr
FROM public.raw_material_usages u
JOIN public.raw_materials rm ON rm.id = u.raw_material_id
GROUP BY u.usage_date, to_char(u.usage_date, 'YYYY-MM'), EXTRACT(WEEK FROM u.usage_date), rm.code, rm.name, rm.unit
ORDER BY u.usage_date DESC, total_biaya_pakai_idr DESC;

-- View 3: Rekap Bulanan Bahan Baku (Pembelian Rp vs Pemakaian Rp vs Loss Reject Rp)
CREATE OR REPLACE VIEW public.v_report_raw_material_usage_monthly
WITH (security_invoker = true) AS
WITH p_mon AS (
  SELECT
    to_char(purchase_date, 'YYYY-MM') AS bulan,
    raw_material_id,
    SUM(qty) AS qty_beli,
    SUM(total_cost_idr) AS total_beli_idr
  FROM public.raw_material_purchases
  GROUP BY to_char(purchase_date, 'YYYY-MM'), raw_material_id
),
u_mon AS (
  SELECT
    to_char(usage_date, 'YYYY-MM') AS bulan,
    raw_material_id,
    SUM(qty_used) AS qty_pakai,
    SUM(total_cost_idr) AS total_pakai_idr,
    SUM(reject_cost_idr) AS total_reject_idr
  FROM public.raw_material_usages
  GROUP BY to_char(usage_date, 'YYYY-MM'), raw_material_id
),
months AS (
  SELECT bulan, raw_material_id FROM p_mon
  UNION
  SELECT bulan, raw_material_id FROM u_mon
)
SELECT
  m.bulan,
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.unit AS satuan,
  COALESCE(p.qty_beli, 0) AS qty_pembelian,
  ROUND(COALESCE(p.total_beli_idr, 0)) AS total_pembelian_idr,
  COALESCE(u.qty_pakai, 0) AS qty_pemakaian,
  ROUND(COALESCE(u.total_pakai_idr, 0)) AS total_pemakaian_idr,
  ROUND(COALESCE(u.total_reject_idr, 0)) AS total_loss_reject_idr,
  rm.current_stock AS sisa_stok_sekarang,
  ROUND(rm.current_stock * rm.avg_unit_cost) AS valuasi_sisa_idr
FROM months m
JOIN public.raw_materials rm ON rm.id = m.raw_material_id
LEFT JOIN p_mon p ON p.bulan = m.bulan AND p.raw_material_id = m.raw_material_id
LEFT JOIN u_mon u ON u.bulan = m.bulan AND u.raw_material_id = m.raw_material_id
ORDER BY m.bulan DESC, rm.code;

GRANT SELECT ON public.v_report_raw_materials_stock,
  public.v_report_raw_material_usage_daily,
  public.v_report_raw_material_usage_monthly TO authenticated, service_role;

-- Seed default couriers idempotently
INSERT INTO public.couriers (name, phone, vehicle, notes) VALUES
  ('Arif Hidayat', '0812-5501-0101', 'GranMax Chiller B 9102 JCF', 'Pengirim utama rute Selatan & Pusat'),
  ('Dedi Kurniawan', '0812-5501-0102', 'BlindVan Chiller B 9204 JCF', 'Rute BSD & Tangerang'),
  ('Wahyu Saputra', '0812-5501-0103', 'GranMax Box B 9308 JCF', 'Rute PIK & Utara'),
  ('Raka Pratama', '0812-5501-0104', 'Cadangan / Express', 'Pengiriman darurat & pickup')
ON CONFLICT (name) DO NOTHING;
