-- =============================================================================
-- CheeseOps WMS (Jakarta Cheese Factory)
-- Migration 0012: Upgrade FIFO Lot Layer, Multi-Item Purchase Ref, Stock Opname
-- Bahan Baku (SO Variance) & Executive Loss Audit View (Master & Supervisor)
-- Aman dijalankan berulang kali (100% Idempotent) di Supabase SQL Editor.
-- =============================================================================

-- 1. Upgrade kolom FIFO & Batch Ref pada tabel Bahan Baku
ALTER TABLE public.raw_materials
  ADD COLUMN IF NOT EXISTS fifo_next_unit_cost numeric(14, 2) NOT NULL DEFAULT 0;

ALTER TABLE public.raw_material_purchases
  ADD COLUMN IF NOT EXISTS remaining_qty numeric(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS purchase_batch_ref text;

ALTER TABLE public.raw_material_usages
  ADD COLUMN IF NOT EXISTS so_variance_idr numeric(16, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS so_system_qty numeric(14, 2),
  ADD COLUMN IF NOT EXISTS so_physical_qty numeric(14, 2),
  ADD COLUMN IF NOT EXISTS fifo_breakdown text;

-- Perbarui constraint usage_type agar menerima so_loss & so_surplus
DO $$
DECLARE
  con_name text;
BEGIN
  SELECT tc.constraint_name INTO con_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.check_constraints cc ON cc.constraint_name = tc.constraint_name
  WHERE tc.table_schema = 'public'
    AND tc.table_name = 'raw_material_usages'
    AND cc.check_clause ILIKE '%usage_type%'
  LIMIT 1;

  IF con_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.raw_material_usages DROP CONSTRAINT %I', con_name);
  END IF;

  ALTER TABLE public.raw_material_usages
    ADD CONSTRAINT raw_material_usages_usage_type_check CHECK (
      usage_type IN (
        'production_auto',
        'production_adjusted',
        'manual_out',
        'waste',
        'adjustment_in',
        'so_loss',
        'so_surplus'
      )
    );
END $$;

-- 2. Index tambahan untuk FIFO Replay & Matriks 1-31 Hari
CREATE INDEX IF NOT EXISTS idx_rm_purchases_fifo
  ON public.raw_material_purchases(raw_material_id, purchase_date ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_rm_usages_mat_date
  ON public.raw_material_usages(raw_material_id, usage_date ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_rm_usages_type
  ON public.raw_material_usages(usage_type, usage_date DESC);

-- 3. Views Laporan FIFO, Antrean Lot Aktif, Matriks Harian & Audit Kerugian Eksekutif
CREATE OR REPLACE VIEW public.v_report_raw_materials_stock
WITH (security_invoker = true) AS
WITH active_lots AS (
  SELECT
    raw_material_id,
    COUNT(*) FILTER (WHERE remaining_qty > 0) AS jumlah_lot_aktif,
    COALESCE(SUM(remaining_qty * unit_cost_idr) FILTER (WHERE remaining_qty > 0), 0) AS valuasi_lot_fifo_idr
  FROM public.raw_material_purchases
  GROUP BY raw_material_id
)
SELECT
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.category AS kategori,
  rm.unit AS satuan,
  rm.current_stock AS sisa_stok,
  rm.minimum_stock AS batas_aman,
  COALESCE(NULLIF(rm.fifo_next_unit_cost, 0), rm.avg_unit_cost) AS harga_fifo_berikutnya_idr,
  COALESCE(al.jumlah_lot_aktif, 0) AS jumlah_lot_fifo_aktif,
  ROUND(
    CASE
      WHEN COALESCE(al.valuasi_lot_fifo_idr, 0) > 0 THEN al.valuasi_lot_fifo_idr
      ELSE rm.current_stock * rm.avg_unit_cost
    END
  ) AS valuasi_sisa_fifo_idr,
  CASE
    WHEN rm.current_stock < 0 THEN 'MINUS'
    WHEN rm.current_stock = 0 THEN 'HABIS'
    WHEN rm.current_stock <= rm.minimum_stock THEN 'MENIPIS'
    ELSE 'AMAN'
  END AS status_stok,
  rm.updated_at AS terakhir_diperbarui
FROM public.raw_materials rm
LEFT JOIN active_lots al ON al.raw_material_id = rm.id
WHERE rm.is_active = true
ORDER BY rm.code;

CREATE OR REPLACE VIEW public.v_report_raw_material_fifo_lots
WITH (security_invoker = true) AS
SELECT
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.unit AS satuan,
  p.purchase_no AS no_lot_beli,
  p.purchase_date AS tanggal_beli,
  p.supplier_name AS supplier,
  p.qty AS qty_awal,
  p.remaining_qty AS sisa_lot_qty,
  p.unit_cost_idr AS harga_satuan_idr,
  ROUND(p.remaining_qty * p.unit_cost_idr) AS nilai_sisa_lot_idr,
  p.pic_name AS pic_pembelian
FROM public.raw_material_purchases p
JOIN public.raw_materials rm ON rm.id = p.raw_material_id
WHERE p.remaining_qty > 0
ORDER BY rm.code, p.purchase_date ASC, p.created_at ASC;

CREATE OR REPLACE VIEW public.v_report_raw_material_usage_daily
WITH (security_invoker = true) AS
SELECT
  u.usage_date AS tanggal,
  to_char(u.usage_date, 'YYYY-MM') AS bulan,
  EXTRACT(DAY FROM u.usage_date)::int AS tanggal_ke,
  EXTRACT(WEEK FROM u.usage_date)::int AS minggu_ke,
  rm.code AS kode_bahan,
  rm.name AS nama_bahan_baku,
  rm.unit AS satuan,
  COUNT(DISTINCT u.production_batch_id) AS jumlah_batch,
  COALESCE(SUM(u.qty_used) FILTER (WHERE u.usage_type NOT IN ('so_loss', 'so_surplus')), 0) AS qty_pakai_produksi,
  ROUND(COALESCE(SUM(u.total_cost_idr) FILTER (WHERE u.usage_type NOT IN ('so_loss', 'so_surplus')), 0)) AS biaya_pakai_fifo_idr,
  ROUND(COALESCE(SUM(u.reject_cost_idr), 0)) AS loss_reject_qc_idr,
  ROUND(COALESCE(SUM(u.so_variance_idr) FILTER (WHERE u.usage_type IN ('so_loss', 'so_surplus')), 0)) AS selisih_so_idr
FROM public.raw_material_usages u
JOIN public.raw_materials rm ON rm.id = u.raw_material_id
GROUP BY u.usage_date, to_char(u.usage_date, 'YYYY-MM'), EXTRACT(DAY FROM u.usage_date), EXTRACT(WEEK FROM u.usage_date), rm.code, rm.name, rm.unit
ORDER BY u.usage_date DESC, biaya_pakai_fifo_idr DESC;

CREATE OR REPLACE VIEW public.v_report_executive_loss_audit
WITH (security_invoker = true) AS
WITH product_bom_hpp AS (
  SELECT
    pr.product_id,
    ROUND(SUM(pr.qty_per_unit * COALESCE(NULLIF(rm.fifo_next_unit_cost, 0), rm.avg_unit_cost))) AS hpp_unit_idr
  FROM public.product_recipes pr
  JOIN public.raw_materials rm ON rm.id = pr.raw_material_id
  GROUP BY pr.product_id
)
SELECT
  pb.production_date AS tanggal_kejadian,
  COALESCE(pb.production_time, '07:00') || ' WIB' AS jam_wib,
  'production_reject'::text AS sumber_kode,
  'Reject QC Produksi'::text AS kategori_kerugian,
  'Dapur Produksi Pusat'::text AS lokasi,
  pb.batch_no AS no_referensi,
  p.name AS nama_barang_atau_bahan,
  pbi.reject_qty AS qty_hilang_atau_reject,
  pbi.unit_snapshot AS satuan,
  COALESCE(bom.hpp_unit_idr, 0) AS hpp_unit_idr,
  ROUND(pbi.reject_qty * COALESCE(bom.hpp_unit_idr, 0)) AS total_kerugian_idr,
  COALESCE(pbi.reject_reason, 'Reject QC') AS alasan,
  pb.pic_name_snapshot AS pic
FROM public.production_batch_items pbi
JOIN public.production_batches pb ON pb.id = pbi.batch_id
JOIN public.products p ON p.id = pbi.product_id
LEFT JOIN product_bom_hpp bom ON bom.product_id = pbi.product_id
WHERE pb.status = 'posted' AND pbi.reject_qty > 0
  AND public.has_any_role(ARRAY['master','supervisor']::public.app_role[])

UNION ALL

SELECT
  u.usage_date AS tanggal_kejadian,
  to_char(u.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') || ' WIB' AS jam_wib,
  u.usage_type AS sumber_kode,
  CASE WHEN u.usage_type = 'so_loss' THEN 'Susut SO Bahan Baku' ELSE 'Bahan Baku Rusak / Waste' END AS kategori_kerugian,
  'Gudang Bahan Baku Pusat'::text AS lokasi,
  COALESCE(u.batch_no, upper(u.usage_type)) AS no_referensi,
  rm.name AS nama_barang_atau_bahan,
  ABS(u.qty_used) AS qty_hilang_atau_reject,
  rm.unit AS satuan,
  u.unit_cost_idr AS hpp_unit_idr,
  ROUND(CASE WHEN u.usage_type = 'so_loss' THEN ABS(u.so_variance_idr) ELSE ABS(u.total_cost_idr) END) AS total_kerugian_idr,
  COALESCE(u.notes, 'Susut / rusak bahan baku') AS alasan,
  COALESCE(pr.full_name, 'Gudang') AS pic
FROM public.raw_material_usages u
JOIN public.raw_materials rm ON rm.id = u.raw_material_id
LEFT JOIN public.profiles pr ON pr.user_id = u.created_by
WHERE u.usage_type IN ('so_loss', 'waste')
  AND public.has_any_role(ARRAY['master','supervisor']::public.app_role[])

UNION ALL

SELECT
  om.business_date AS tanggal_kejadian,
  to_char(om.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') || ' WIB' AS jam_wib,
  om.movement_type::text AS sumber_kode,
  CASE
    WHEN om.movement_type = 'waste_damage' THEN 'Rusak / Basi / Expired Cabang'
    WHEN om.movement_type = 'stock_loss' THEN 'Hilang / Selisih SO Cabang'
    ELSE 'Keluar Lainnya Cabang'
  END AS kategori_kerugian,
  o.name || ' (' || o.code || ')' AS lokasi,
  COALESCE(om.source_ref, 'OUT-LOSS') AS no_referensi,
  p.name AS nama_barang_atau_bahan,
  ABS(om.qty_delta) AS qty_hilang_atau_reject,
  om.unit_snapshot AS satuan,
  COALESCE(bom.hpp_unit_idr, 0) AS hpp_unit_idr,
  ROUND(ABS(om.qty_delta) * COALESCE(bom.hpp_unit_idr, 0)) AS total_kerugian_idr,
  COALESCE(om.reason, 'Kehilangan / kerusakan cabang') AS alasan,
  COALESCE(pr.full_name, 'Admin Cabang') AS pic
FROM public.outlet_inventory_movements om
JOIN public.outlets o ON o.id = om.outlet_id
JOIN public.products p ON p.id = om.product_id
LEFT JOIN product_bom_hpp bom ON bom.product_id = om.product_id
LEFT JOIN public.profiles pr ON pr.user_id = om.created_by
WHERE om.movement_type IN ('stock_loss', 'waste_damage', 'other_out')
  AND public.has_any_role(ARRAY['master','supervisor']::public.app_role[])

UNION ALL

SELECT
  im.business_date AS tanggal_kejadian,
  to_char(im.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') || ' WIB' AS jam_wib,
  'warehouse_loss'::text AS sumber_kode,
  'Koreksi Kurang / Hilang Gudang'::text AS kategori_kerugian,
  'Gudang Besar Pusat'::text AS lokasi,
  COALESCE(im.source_ref, 'ADJ-OUT') AS no_referensi,
  p.name AS nama_barang_atau_bahan,
  ABS(im.qty_delta) AS qty_hilang_atau_reject,
  im.unit_snapshot AS satuan,
  COALESCE(bom.hpp_unit_idr, 0) AS hpp_unit_idr,
  ROUND(ABS(im.qty_delta) * COALESCE(bom.hpp_unit_idr, 0)) AS total_kerugian_idr,
  COALESCE(im.reason, 'Koreksi pengurangan stok gudang') AS alasan,
  COALESCE(pr.full_name, 'Admin Gudang') AS pic
FROM public.inventory_movements im
JOIN public.products p ON p.id = im.product_id
LEFT JOIN product_bom_hpp bom ON bom.product_id = im.product_id
LEFT JOIN public.profiles pr ON pr.user_id = im.created_by
WHERE im.movement_type = 'adjustment_out'
  AND im.source_table = 'manual_adjustment'
  AND public.has_any_role(ARRAY['master','supervisor']::public.app_role[])

ORDER BY tanggal_kejadian DESC, jam_wib DESC;

GRANT SELECT ON public.v_report_raw_materials_stock,
  public.v_report_raw_material_fifo_lots,
  public.v_report_raw_material_usage_daily,
  public.v_report_executive_loss_audit TO authenticated, service_role;
