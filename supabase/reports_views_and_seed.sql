-- ============================================================================
-- CHEESEOPS ERP & WMS — JAKARTA CHEESE FACTORY
-- SQL LAPORAN OPERASIONAL LENGKAP (VIEWS) + SEED DATA CONTOH SIAP LIHAT
-- ============================================================================
-- Cara pakai di Supabase Dashboard -> SQL Editor -> New Query -> Run:
--   1. Pastikan supabase/full_schema.sql sudah dijalankan sebelumnya.
--   2. Jalankan seluruh file ini (idempoten — aman dijalankan ulang).
--   3. Langsung buka Table Editor / SQL Editor untuk melihat semua laporan:
--        SELECT * FROM public.v_report_production_qc;
--        SELECT * FROM public.v_report_production_daily_summary;
--        SELECT * FROM public.v_report_orders_po;
--        SELECT * FROM public.v_report_shipments_sj;
--        SELECT * FROM public.v_report_central_inventory;
--        SELECT * FROM public.v_report_branch_inventory_summary;
--        SELECT * FROM public.v_report_branch_non_sale_losses;
--        SELECT * FROM public.v_report_executive_daily_trend;
-- ============================================================================

-- ============================================================================
-- 1. LAPORAN PRODUKSI & QUALITY CONTROL (PER BATCH + JAM WIB + % REJECT)
-- ============================================================================
create or replace view public.v_report_production_qc
with (security_invoker = true) as
with alloc_by_batch_item as (
  select
    pa.batch_item_id,
    coalesce(sum(pa.qty), 0)::numeric(14,3) as allocated_qty
  from public.production_allocations pa
  join public.orders o on o.id = pa.order_id
  where o.cancelled_at is null
  group by pa.batch_item_id
)
select
  pb.id as batch_id,
  pb.batch_no,
  pb.production_date,
  pb.production_time as production_time_wib,
  pb.status as batch_status,
  p.sku,
  p.name as product_name,
  pc.name as category_name,
  pbi.unit_snapshot as unit,
  pbi.good_qty,
  pbi.reject_qty,
  (pbi.good_qty + pbi.reject_qty)::numeric(14,3) as total_output_qty,
  case
    when (pbi.good_qty + pbi.reject_qty) > 0
      then round((pbi.reject_qty / (pbi.good_qty + pbi.reject_qty)) * 100, 1)
    else 0
  end as reject_rate_pct,
  coalesce(pbi.reject_reason, '-') as reject_reason,
  coalesce(al.allocated_qty, 0)::numeric(14,3) as allocated_to_po_qty,
  greatest(pbi.good_qty - coalesce(al.allocated_qty, 0), 0)::numeric(14,3) as free_stock_added_qty,
  pb.pic_name_snapshot as pic_produksi,
  coalesce(cr.full_name, 'Sistem') as dibuat_oleh,
  coalesce(up.full_name, cr.full_name, 'Sistem') as edit_terakhir_oleh,
  coalesce(pbi.notes, pb.notes, '') as catatan,
  pb.created_at,
  pb.updated_at
from public.production_batches pb
join public.production_batch_items pbi on pbi.batch_id = pb.id
join public.products p on p.id = pbi.product_id
left join public.product_categories pc on pc.id = p.category_id
left join alloc_by_batch_item al on al.batch_item_id = pbi.id
left join public.profiles cr on cr.user_id = pb.created_by
left join public.profiles up on up.user_id = pb.updated_by
where pb.status <> 'voided'
order by pb.production_date desc, pb.production_time desc, pb.batch_no desc;

-- ============================================================================
-- 2. RINGKASAN PRODUKSI HARIAN & ANALISA % REJECT
-- ============================================================================
create or replace view public.v_report_production_daily_summary
with (security_invoker = true) as
select
  production_date,
  count(distinct batch_id) as jumlah_batch,
  coalesce(sum(good_qty), 0)::numeric(14,3) as total_good_qty,
  coalesce(sum(reject_qty), 0)::numeric(14,3) as total_reject_qty,
  coalesce(sum(total_output_qty), 0)::numeric(14,3) as total_output_qty,
  case
    when coalesce(sum(total_output_qty), 0) > 0
      then round((sum(reject_qty) / sum(total_output_qty)) * 100, 1)
    else 0
  end as reject_rate_pct,
  coalesce(sum(allocated_to_po_qty), 0)::numeric(14,3) as total_alokasi_po,
  coalesce(sum(free_stock_added_qty), 0)::numeric(14,3) as total_masuk_stok_bebas
from public.v_report_production_qc
group by production_date
order by production_date desc;

-- ============================================================================
-- 3. LAPORAN PESANAN CABANG (PO) — AKTIF, ARSIP TERKIRIM, & DIBATALKAN
-- ============================================================================
create or replace view public.v_report_orders_po
with (security_invoker = true) as
select
  op.id as order_id,
  op.order_no,
  op.order_date,
  op.requested_delivery_date,
  case when op.order_source = 'branch' then 'Permintaan Cabang' else 'Input Manual Pusat' end as sumber_pesanan,
  op.outlet_code,
  op.outlet_name,
  op.status,
  case
    when op.status = 'Terkirim' then 'Arsip Terkirim'
    when op.status = 'Dibatalkan' then 'Dibatalkan'
    else 'PO Aktif'
  end as kategori_tab,
  op.total_ordered_qty,
  op.total_allocated_qty,
  op.total_shipped_qty,
  op.total_remaining_production,
  op.total_remaining_ship,
  case
    when op.total_ordered_qty > 0
      then round((op.total_shipped_qty / op.total_ordered_qty) * 100, 1)
    else 0
  end as pemenuhan_pct,
  coalesce(cr.full_name, 'Sistem') as dibuat_oleh,
  coalesce(up.full_name, cr.full_name, 'Sistem') as edit_terakhir_oleh,
  coalesce(op.notes, '') as catatan,
  op.cancellation_reason,
  op.created_at,
  op.updated_at
from public.order_progress op
left join public.profiles cr on cr.user_id = op.created_by
left join public.profiles up on up.user_id = op.updated_by
order by op.order_date desc, op.created_at desc;

-- ============================================================================
-- 4. LAPORAN SURAT JALAN (SJ) — AKTIF VS ARSIP DELIVERED VS ARSIP CANCEL
-- ============================================================================
create or replace view public.v_report_shipments_sj
with (security_invoker = true) as
with sj_qty as (
  select shipment_id, coalesce(sum(qty), 0)::numeric(14,3) as total_qty, count(*) as jumlah_item
  from public.shipment_items
  group by shipment_id
),
sj_orders as (
  select
    so.shipment_id,
    string_agg(o.order_no, ', ' order by o.order_no) as daftar_po
  from public.shipment_orders so
  join public.orders o on o.id = so.order_id
  group by so.shipment_id
)
select
  s.id as shipment_id,
  s.shipment_no,
  s.shipment_date,
  ot.code as outlet_code,
  ot.name as outlet_name,
  s.status,
  case
    when s.status in ('draft', 'dispatched') then 'SJ Aktif'
    when s.status = 'delivered' then 'Arsip Delivered'
    else 'Arsip Cancel'
  end as kategori_arsip,
  coalesce(sq.total_qty, 0)::numeric(14,3) as total_qty,
  coalesce(sq.jumlah_item, 0) as jumlah_sku,
  coalesce(so.daftar_po, '-') as daftar_po,
  s.pic_name_snapshot as pic_pengirim,
  coalesce(s.received_by_name, 'Belum ACC Cabang') as penerima_cabang,
  s.dispatched_at,
  s.delivered_at,
  s.cancellation_reason,
  coalesce(cr.full_name, 'Sistem') as dibuat_oleh,
  coalesce(up.full_name, cr.full_name, 'Sistem') as edit_terakhir_oleh,
  coalesce(s.additional_notes, '') as catatan
from public.shipments s
join public.outlets ot on ot.id = s.outlet_id
left join sj_qty sq on sq.shipment_id = s.id
left join sj_orders so on so.shipment_id = s.id
left join public.profiles cr on cr.user_id = s.created_by
left join public.profiles up on up.user_id = s.updated_by
order by s.shipment_date desc, s.created_at desc;

-- ============================================================================
-- 5. LAPORAN SALDO & KESEHATAN STOK GUDANG PUSAT (TERMASUK IN-TRANSIT)
-- ============================================================================
create or replace view public.v_report_central_inventory
with (security_invoker = true) as
select
  ib.product_id,
  ib.sku,
  ib.product_name,
  ib.category_name,
  ib.base_unit,
  ib.on_hand as stok_fisik_pusat,
  ib.allocated_unshipped as stok_terpesan_po,
  ib.free_stock as stok_bebas_available,
  ib.in_transit_qty as stok_in_transit_di_jalan,
  ib.minimum_stock as batas_aman_pusat,
  ib.branch_minimum_stock as batas_aman_cabang,
  ib.status as status_stok
from public.inventory_balances ib
where ib.is_active = true
order by
  case ib.status when 'HABIS' then 0 when 'MENIPIS' then 1 else 2 end,
  ib.product_name asc;

-- ============================================================================
-- 6. LAPORAN RINGKASAN STOK, PENJUALAN & LOSS PER CABANG / TOKO DAERAH
-- ============================================================================
create or replace view public.v_report_branch_inventory_summary
with (security_invoker = true) as
with mov_agg as (
  select
    outlet_id,
    coalesce(sum(qty_delta), 0)::numeric(14,3) as stok_fisik_cabang,
    coalesce(sum(case when movement_type = 'receive_shipment' then qty_delta else 0 end), 0)::numeric(14,3) as total_terima_grn,
    coalesce(sum(case when movement_type = 'daily_sale' then abs(qty_delta) else 0 end), 0)::numeric(14,3) as total_penjualan_harian,
    coalesce(sum(case when movement_type in ('waste_damage', 'stock_loss', 'internal_use', 'other_out') then abs(qty_delta) else 0 end), 0)::numeric(14,3) as total_non_penjualan_loss
  from public.outlet_inventory_movements
  group by outlet_id
),
transit_agg as (
  select
    s.outlet_id,
    coalesce(sum(si.qty), 0)::numeric(14,3) as stok_in_transit
  from public.shipments s
  join public.shipment_items si on si.shipment_id = s.id
  where s.status = 'dispatched'
  group by s.outlet_id
)
select
  o.id as outlet_id,
  o.code as outlet_code,
  o.name as outlet_name,
  o.area,
  coalesce(ma.stok_fisik_cabang, 0)::numeric(14,3) as stok_fisik_cabang,
  coalesce(ta.stok_in_transit, 0)::numeric(14,3) as stok_in_transit,
  coalesce(ma.total_terima_grn, 0)::numeric(14,3) as total_terima_grn,
  coalesce(ma.total_penjualan_harian, 0)::numeric(14,3) as total_penjualan_harian,
  coalesce(ma.total_non_penjualan_loss, 0)::numeric(14,3) as total_non_penjualan_loss
from public.outlets o
left join mov_agg ma on ma.outlet_id = o.id
left join transit_agg ta on ta.outlet_id = o.id
where o.is_active = true
order by o.code asc;

-- Detail Catatan Kehilangan & Pengeluaran Non-Penjualan Semua Cabang (Master & Supervisor)
create or replace view public.v_report_branch_non_sale_losses
with (security_invoker = true) as
select
  m.id,
  m.business_date as tanggal,
  m.source_ref as no_referensi,
  o.code as outlet_code,
  o.name as outlet_name,
  m.movement_type as kategori_loss,
  p.sku,
  p.name as product_name,
  abs(m.qty_delta)::numeric(14,3) as qty_keluar,
  m.unit_snapshot as satuan,
  coalesce(m.reason, '-') as catatan_cabang,
  coalesce(pr.full_name, 'PIC Cabang') as pic_cabang,
  m.created_at
from public.outlet_inventory_movements m
join public.outlets o on o.id = m.outlet_id
join public.products p on p.id = m.product_id
left join public.profiles pr on pr.user_id = m.created_by
where m.movement_type in ('waste_damage', 'stock_loss', 'internal_use', 'other_out')
order by m.business_date desc, m.created_at desc;

-- ============================================================================
-- 7. LAPORAN TREN EKSEKUTIF HARIAN (PO vs PRODUKSI vs REJECT vs KIRIM)
-- ============================================================================
create or replace view public.v_report_executive_daily_trend
with (security_invoker = true) as
with dates as (
  select order_date as tanggal from public.orders where cancelled_at is null
  union
  select production_date as tanggal from public.production_batches where status <> 'voided'
  union
  select shipment_date as tanggal from public.shipments where status in ('dispatched', 'delivered')
),
po_d as (
  select o.order_date as tanggal, coalesce(sum(oi.ordered_qty), 0)::numeric(14,3) as po_qty
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  where o.cancelled_at is null
  group by o.order_date
),
prod_d as (
  select
    pb.production_date as tanggal,
    coalesce(sum(pbi.good_qty), 0)::numeric(14,3) as good_qty,
    coalesce(sum(pbi.reject_qty), 0)::numeric(14,3) as reject_qty
  from public.production_batches pb
  join public.production_batch_items pbi on pbi.batch_id = pb.id
  where pb.status <> 'voided'
  group by pb.production_date
),
ship_d as (
  select s.shipment_date as tanggal, coalesce(sum(si.qty), 0)::numeric(14,3) as shipped_qty
  from public.shipments s
  join public.shipment_items si on si.shipment_id = s.id
  where s.status in ('dispatched', 'delivered')
  group by s.shipment_date
)
select
  d.tanggal,
  coalesce(p.po_qty, 0)::numeric(14,3) as qty_po_dipesan,
  coalesce(pr.good_qty, 0)::numeric(14,3) as qty_produksi_bagus,
  coalesce(pr.reject_qty, 0)::numeric(14,3) as qty_reject_qc,
  case
    when (coalesce(pr.good_qty, 0) + coalesce(pr.reject_qty, 0)) > 0
      then round((coalesce(pr.reject_qty, 0) / (coalesce(pr.good_qty, 0) + coalesce(pr.reject_qty, 0))) * 100, 1)
    else 0
  end as reject_rate_pct,
  coalesce(sh.shipped_qty, 0)::numeric(14,3) as qty_terkirim_sj
from dates d
left join po_d p on p.tanggal = d.tanggal
left join prod_d pr on pr.tanggal = d.tanggal
left join ship_d sh on sh.tanggal = d.tanggal
order by d.tanggal desc;

grant select on
  public.v_report_production_qc,
  public.v_report_production_daily_summary,
  public.v_report_orders_po,
  public.v_report_shipments_sj,
  public.v_report_central_inventory,
  public.v_report_branch_inventory_summary,
  public.v_report_branch_non_sale_losses,
  public.v_report_executive_daily_trend
to authenticated, service_role;

-- ============================================================================
-- 8. SEED DATA OPERASIONAL CONTOH (IDEMPOTEN — AGAR LAPORAN LANGSUNG TERISI)
-- ============================================================================
do $$
declare
  v_actor uuid;
  v_today date := (now() at time zone 'Asia/Jakarta')::date;
  v_p1 uuid := '44444444-4444-4444-8444-444444444401'; -- Original Basque Cheesecake
  v_p2 uuid := '44444444-4444-4444-8444-444444444402'; -- Choco Lava Basque Cheesecake
  v_p3 uuid := '44444444-4444-4444-8444-444444444403'; -- Matcha Kyoto Basque Cheesecake
  v_p4 uuid := '44444444-4444-4444-8444-444444444404'; -- Classic Baked Cheese Tart
  v_p5 uuid := '44444444-4444-4444-8444-444444444405'; -- Salted Caramel Cheese Tart
  v_p6 uuid := '44444444-4444-4444-8444-444444444406'; -- Tiramisu Cheese Dessert Box
  v_o_cndt uuid := '33333333-3333-4333-8333-333333333301';
  v_o_kmg  uuid := '33333333-3333-4333-8333-333333333302';
  v_o_pik  uuid := '33333333-3333-4333-8333-333333333303';
  v_o_bsd  uuid := '33333333-3333-4333-8333-333333333304';

  v_po1 uuid := '66666666-6666-4666-8666-666666666601';
  v_po2 uuid := '66666666-6666-4666-8666-666666666602';
  v_po3 uuid := '66666666-6666-4666-8666-666666666603';
  v_po1_i1 uuid := '66666666-6666-4666-8666-666666666701';
  v_po1_i2 uuid := '66666666-6666-4666-8666-666666666702';
  v_po2_i1 uuid := '66666666-6666-4666-8666-666666666703';
  v_po3_i1 uuid := '66666666-6666-4666-8666-666666666704';

  v_b1 uuid := '77777777-7777-4777-8777-777777777701';
  v_b2 uuid := '77777777-7777-4777-8777-777777777702';
  v_b3 uuid := '77777777-7777-4777-8777-777777777703';
  v_b1_i1 uuid := '77777777-7777-4777-8777-777777777801';
  v_b1_i2 uuid := '77777777-7777-4777-8777-777777777802';
  v_b2_i1 uuid := '77777777-7777-4777-8777-777777777803';
  v_b3_i1 uuid := '77777777-7777-4777-8777-777777777804';

  v_sj1 uuid := '88888888-8888-4888-8888-888888888801';
  v_sj2 uuid := '88888888-8888-4888-8888-888888888802';
begin
  -- Pilih user Master (masterrules@gmail.com) atau user pertama yang tersedia di auth.users
  select id into v_actor from auth.users where lower(email) = 'masterrules@gmail.com' limit 1;
  if v_actor is null then
    select id into v_actor from auth.users order by created_at asc limit 1;
  end if;
  if v_actor is null then
    raise notice 'Lewati seed transaksi: belum ada user di auth.users. Buat 1 user terlebih dahulu lalu jalankan ulang.';
    return;
  end if;

  -- Pastikan profil Master Rules terisi
  insert into public.profiles (user_id, email, username, full_name, department, is_active, approval_status)
  select u.id, lower(u.email), split_part(lower(u.email), '@', 1), coalesce(u.raw_user_meta_data ->> 'full_name', 'Master Rules'), 'Direksi & Master Kontrol', true, 'approved'
  from auth.users u where u.id = v_actor
  on conflict (user_id) do nothing;

  -- 1. Saldo Awal Gudang Pusat (idempoten via unique constraint)
  insert into public.inventory_movements (product_id, movement_type, qty_delta, unit_snapshot, business_date, source_table, source_id, source_ref, reason, created_by)
  values
    (v_p1, 'opening', 40, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555501', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor),
    (v_p2, 'opening', 30, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555502', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor),
    (v_p3, 'opening', 18, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555503', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor),
    (v_p4, 'opening', 80, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555504', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor),
    (v_p5, 'opening', 22, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555505', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor),
    (v_p6, 'opening', 35, 'Pcs', date_trunc('month', v_today)::date, 'cutover_opening', '55555555-5555-4555-8555-555555555506', 'SALDO-AWAL', 'Saldo awal cutover Gudang Pusat', v_actor)
  on conflict (source_table, source_id, product_id, movement_type) do nothing;

  -- 2. Pesanan Cabang (PO)
  insert into public.orders (id, order_no, outlet_id, order_source, order_date, requested_delivery_date, notes, created_by)
  values
    (v_po1, 'PO/CNDT/001/XII/2026', v_o_cndt, 'branch', v_today - 2, v_today - 1, 'Restock rutin etalase Condet', v_actor),
    (v_po2, 'PO/KMG/001/XII/2026',  v_o_kmg,  'central', v_today - 1, v_today, 'Order weekend Kemang Raya', v_actor),
    (v_po3, 'PO/PIK/001/XII/2026',  v_o_pik,  'branch', v_today, v_today + 1, 'Permintaan restock chiller PIK', v_actor)
  on conflict (order_no) do nothing;

  insert into public.order_items (id, order_id, product_id, ordered_qty, unit_snapshot)
  values
    (v_po1_i1, v_po1, v_p1, 25, 'Pcs'),
    (v_po1_i2, v_po1, v_p4, 35, 'Pcs'),
    (v_po2_i1, v_po2, v_p2, 20, 'Pcs'),
    (v_po3_i1, v_po3, v_p1, 30, 'Pcs')
  on conflict (order_id, product_id) do nothing;

  -- 3. Batch Produksi & QC (dengan Jam Produksi WIB & Alasan Reject)
  insert into public.production_batches (id, batch_no, production_date, production_time, pic_user_id, pic_name_snapshot, status, notes, posted_at, posted_by, created_by)
  values
    (v_b1, 'PROD/202612/001', v_today - 2, '07:15', v_actor, 'Budi Santoso (Shift 1)', 'posted', 'Oven kloter pagi Condet', now() - interval '2 days', v_actor, v_actor),
    (v_b2, 'PROD/202612/002', v_today - 1, '10:30', v_actor, 'Budi Santoso (Shift 1)', 'posted', 'Kloter siang Choco Lava', now() - interval '1 day', v_actor, v_actor),
    (v_b3, 'PROD/202612/003', v_today,     '14:45', v_actor, 'Raka Pratama (Shift 2)', 'posted', 'Kloter sore Basque & Tart', now(), v_actor, v_actor)
  on conflict (batch_no) do nothing;

  insert into public.production_batch_items (id, batch_id, product_id, good_qty, reject_qty, reject_reason, unit_snapshot)
  values
    (v_b1_i1, v_b1, v_p1, 35, 2, 'Pinggiran terlalu gosong', 'Pcs'),
    (v_b1_i2, v_b1, v_p4, 50, 1, 'Kulit tart retak saat lepas loyang', 'Pcs'),
    (v_b2_i1, v_b2, v_p2, 28, 2, 'Isian lava bocor saat QC', 'Pcs'),
    (v_b3_i1, v_b3, v_p1, 30, 1, 'Permukaan retak', 'Pcs')
  on conflict (batch_id, product_id) do nothing;

  -- Ledger masuk dari Produksi Bagus (Reject tidak menambah stok)
  insert into public.inventory_movements (product_id, movement_type, qty_delta, unit_snapshot, business_date, source_table, source_id, source_ref, reason, created_by)
  values
    (v_p1, 'production_good', 35, 'Pcs', v_today - 2, 'production_batches', v_b1, 'PROD/202612/001', 'Hasil produksi bagus Shift 1', v_actor),
    (v_p4, 'production_good', 50, 'Pcs', v_today - 2, 'production_batches', v_b1, 'PROD/202612/001', 'Hasil produksi bagus Shift 1', v_actor),
    (v_p2, 'production_good', 28, 'Pcs', v_today - 1, 'production_batches', v_b2, 'PROD/202612/002', 'Hasil produksi bagus Shift 1', v_actor),
    (v_p1, 'production_good', 30, 'Pcs', v_today,     'production_batches', v_b3, 'PROD/202612/003', 'Hasil produksi bagus Shift 2', v_actor)
  on conflict (source_table, source_id, product_id, movement_type) do nothing;

  -- Alokasi Produksi ke PO
  if not exists (select 1 from public.production_allocations where batch_item_id = v_b1_i1) then
    insert into public.production_allocations (batch_item_id, product_id, order_item_id, order_id, qty, created_by) values
      (v_b1_i1, v_p1, v_po1_i1, v_po1, 25, v_actor),
      (v_b1_i2, v_p4, v_po1_i2, v_po1, 35, v_actor),
      (v_b2_i1, v_p2, v_po2_i1, v_po2, 20, v_actor),
      (v_b3_i1, v_p1, v_po3_i1, v_po3, 18, v_actor);
  end if;

  -- 4. Surat Jalan (SJ Delivered -> Arsip Delivered, & SJ Dispatched -> In-Transit)
  insert into public.shipments (id, shipment_no, outlet_id, shipment_date, status, pic_name_snapshot, dispatched_at, dispatched_by, delivered_at, received_by_name, created_by)
  values
    (v_sj1, 'SJ/0001/XII/2026', v_o_cndt, v_today - 1, 'delivered', 'Arif Hidayat', now() - interval '1 day', v_actor, now() - interval '20 hours', 'JCF Condet Central (Rina)', v_actor),
    (v_sj2, 'SJ/0002/XII/2026', v_o_kmg,  v_today,     'dispatched', 'Arif Hidayat', now() - interval '2 hours', v_actor, null, null, v_actor)
  on conflict (shipment_no) do nothing;

  insert into public.shipment_orders (shipment_id, order_id, outlet_id) values
    (v_sj1, v_po1, v_o_cndt),
    (v_sj2, v_po2, v_o_kmg)
  on conflict do nothing;

  insert into public.shipment_items (shipment_id, order_id, order_item_id, product_id, qty, unit_snapshot) values
    (v_sj1, v_po1, v_po1_i1, v_p1, 25, 'Pcs'),
    (v_sj1, v_po1, v_po1_i2, v_p4, 35, 'Pcs'),
    (v_sj2, v_po2, v_po2_i1, v_p2, 20, 'Pcs')
  on conflict (shipment_id, order_item_id) do nothing;

  -- Potong stok Gudang Pusat untuk SJ Dispatched & Delivered
  insert into public.inventory_movements (product_id, movement_type, qty_delta, unit_snapshot, business_date, source_table, source_id, source_ref, reason, created_by)
  values
    (v_p1, 'shipment', -25, 'Pcs', v_today - 1, 'shipments', v_sj1, 'SJ/0001/XII/2026', 'Pengiriman ke JCF Condet Central', v_actor),
    (v_p4, 'shipment', -35, 'Pcs', v_today - 1, 'shipments', v_sj1, 'SJ/0001/XII/2026', 'Pengiriman ke JCF Condet Central', v_actor),
    (v_p2, 'shipment', -20, 'Pcs', v_today,     'shipments', v_sj2, 'SJ/0002/XII/2026', 'Pengiriman In-Transit ke JCF Kemang Raya', v_actor)
  on conflict (source_table, source_id, product_id, movement_type) do nothing;

  -- 5. Ledger Stok Cabang (GRN, Penjualan Harian, & Catatan Kehilangan/Rusak Non-Penjualan)
  if not exists (select 1 from public.outlet_inventory_movements where source_ref = 'SJ/0001/XII/2026') then
    insert into public.outlet_inventory_movements (outlet_id, product_id, movement_type, qty_delta, unit_snapshot, business_date, source_ref, reason, created_by) values
      (v_o_cndt, v_p1, 'receive_shipment', 25, 'Pcs', v_today - 1, 'SJ/0001/XII/2026', 'Diterima di cabang JCF Condet Central', v_actor),
      (v_o_cndt, v_p4, 'receive_shipment', 35, 'Pcs', v_today - 1, 'SJ/0001/XII/2026', 'Diterima di cabang JCF Condet Central', v_actor),
      (v_o_cndt, v_p1, 'daily_sale',      -14, 'Pcs', v_today,     'SALE/CNDT/001',    'Penjualan kasir shift pagi & siang', v_actor),
      (v_o_cndt, v_p4, 'waste_damage',     -2, 'Pcs', v_today,     'OUT/CNDT/001',     'Kemasan rusak saat penataan display pagi', v_actor),
      (v_o_kmg,  v_p2, 'opening_store',    15, 'Pcs', v_today - 2, 'OPEN/KMG/001',     'Stok awal chiller Kemang Raya', v_actor),
      (v_o_kmg,  v_p2, 'internal_use',     -2, 'Pcs', v_today,     'OUT/KMG/001',      'Sampling / tester pelanggan VIP', v_actor),
      (v_o_bsd,  v_p1, 'opening_store',    12, 'Pcs', v_today - 1, 'OPEN/BSD/001',     'Stok awal BSD City', v_actor),
      (v_o_bsd,  v_p1, 'stock_loss',       -1, 'Pcs', v_today,     'SO/BSD/001',       'Stock Opname (SO): Selisih fisik chiller -1 pcs', v_actor);
  end if;

  raise notice 'Seed data operasional & laporan CheeseOps berhasil dimuat!';
end $$;
