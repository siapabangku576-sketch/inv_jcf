-- Migration 0003: Immutability Triggers, Updated-At Triggers, and Read-Only Views
-- All views use SECURITY INVOKER so underlying table RLS applies to callers.

-- 1. Auto-update updated_at trigger
create or replace function public.tg_set_updated_at()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists set_updated_at_profiles on public.profiles;
create trigger set_updated_at_profiles before update on public.profiles
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_outlets on public.outlets;
create trigger set_updated_at_outlets before update on public.outlets
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_products on public.products;
create trigger set_updated_at_products before update on public.products
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_orders on public.orders;
create trigger set_updated_at_orders before update on public.orders
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_settings on public.app_settings;
create trigger set_updated_at_settings before update on public.app_settings
  for each row execute function public.tg_set_updated_at();

-- 2. Prevent changing immutable outlet code once created
create or replace function public.tg_immutable_outlet_code()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if new.code is distinct from old.code then
    raise exception 'Kode outlet tidak boleh diubah atau dipakai ulang setelah dibuat';
  end if;
  return new;
end;
$$;

drop trigger if exists immutable_outlet_code on public.outlets;
create trigger immutable_outlet_code before update on public.outlets
  for each row execute function public.tg_immutable_outlet_code();

-- 3. Append-only immutability protection on inventory_movements and audit_logs
create or replace function public.tg_block_mutation_append_only()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'Tabel % bersifat append-only; UPDATE dan DELETE dilarang', tg_table_name;
end;
$$;

drop trigger if exists block_update_delete_inventory_movements on public.inventory_movements;
create trigger block_update_delete_inventory_movements
  before update or delete on public.inventory_movements
  for each row execute function public.tg_block_mutation_append_only();

drop trigger if exists block_update_delete_audit_logs on public.audit_logs;
create trigger block_update_delete_audit_logs
  before update or delete on public.audit_logs
  for each row execute function public.tg_block_mutation_append_only();

-- 4. Inventory Balances View (SECURITY INVOKER, CTE-isolated aggregation)
create or replace view public.inventory_balances
with (security_invoker = true) as
with ledger as (
  select
    m.product_id,
    coalesce(sum(m.qty_delta), 0)::numeric(14,3) as on_hand
  from public.inventory_movements m
  group by m.product_id
),
alloc as (
  select
    pa.product_id,
    coalesce(sum(pa.qty), 0)::numeric(14,3) as total_allocated
  from public.production_allocations pa
  join public.production_batch_items pbi on pbi.id = pa.batch_item_id
  join public.production_batches pb on pb.id = pbi.batch_id
  where pb.status = 'posted'
  group by pa.product_id
),
shipped as (
  select
    si.product_id,
    coalesce(sum(si.qty), 0)::numeric(14,3) as total_shipped
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  where s.status in ('dispatched', 'delivered')
  group by si.product_id
)
select
  p.id as product_id,
  p.sku,
  p.name as product_name,
  p.category_id,
  pc.name as category_name,
  p.base_unit,
  p.minimum_stock,
  p.is_active,
  coalesce(l.on_hand, 0)::numeric(14,3) as on_hand,
  greatest(coalesce(a.total_allocated, 0) - coalesce(sh.total_shipped, 0), 0)::numeric(14,3) as allocated_unshipped,
  greatest(
    coalesce(l.on_hand, 0) - greatest(coalesce(a.total_allocated, 0) - coalesce(sh.total_shipped, 0), 0),
    0
  )::numeric(14,3) as free_stock,
  case
    when coalesce(l.on_hand, 0) <= 0 then 'HABIS'
    when coalesce(l.on_hand, 0) <= p.minimum_stock then 'MENIPIS'
    else 'AMAN'
  end as status
from public.products p
left join public.product_categories pc on pc.id = p.category_id
left join ledger l on l.product_id = p.id
left join alloc a on a.product_id = p.id
left join shipped sh on sh.product_id = p.id;

-- 5. Order Item Progress View (CTE per source to prevent join multiplication)
create or replace view public.order_item_progress
with (security_invoker = true) as
with alloc_by_item as (
  select
    pa.order_item_id,
    coalesce(sum(pa.qty), 0)::numeric(14,3) as allocated_good_qty
  from public.production_allocations pa
  join public.production_batch_items pbi on pbi.id = pa.batch_item_id
  join public.production_batches pb on pb.id = pbi.batch_id
  where pb.status = 'posted'
  group by pa.order_item_id
),
shipped_by_item as (
  select
    si.order_item_id,
    coalesce(sum(si.qty), 0)::numeric(14,3) as shipped_qty
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  where s.status in ('dispatched', 'delivered')
  group by si.order_item_id
)
select
  oi.id as order_item_id,
  oi.order_id,
  oi.product_id,
  p.name as product_name,
  p.sku as product_sku,
  oi.ordered_qty,
  oi.unit_snapshot,
  oi.notes,
  coalesce(a.allocated_good_qty, 0)::numeric(14,3) as allocated_good_qty,
  coalesce(s.shipped_qty, 0)::numeric(14,3) as shipped_qty,
  greatest(oi.ordered_qty - coalesce(a.allocated_good_qty, 0), 0)::numeric(14,3) as remaining_production,
  greatest(coalesce(a.allocated_good_qty, 0) - coalesce(s.shipped_qty, 0), 0)::numeric(14,3) as remaining_ship,
  oi.created_at
from public.order_items oi
join public.products p on p.id = oi.product_id
left join alloc_by_item a on a.order_item_id = oi.id
left join shipped_by_item s on s.order_item_id = oi.id;

-- 6. Order Progress View (derived status, never manually editable)
create or replace view public.order_progress
with (security_invoker = true) as
with item_agg as (
  select
    oip.order_id,
    count(*) as item_count,
    coalesce(sum(oip.ordered_qty), 0)::numeric(14,3) as total_ordered_qty,
    coalesce(sum(oip.allocated_good_qty), 0)::numeric(14,3) as total_allocated_qty,
    coalesce(sum(oip.shipped_qty), 0)::numeric(14,3) as total_shipped_qty,
    coalesce(sum(oip.remaining_production), 0)::numeric(14,3) as total_remaining_production,
    coalesce(sum(oip.remaining_ship), 0)::numeric(14,3) as total_remaining_ship,
    bool_and(oip.shipped_qty >= oip.ordered_qty) as all_shipped,
    bool_and(oip.allocated_good_qty >= oip.ordered_qty) as all_produced
  from public.order_item_progress oip
  group by oip.order_id
)
select
  o.id,
  o.order_no,
  o.outlet_id,
  ot.code as outlet_code,
  ot.name as outlet_name,
  o.order_date,
  o.requested_delivery_date,
  o.notes,
  o.cancelled_at,
  o.cancelled_by,
  o.cancellation_reason,
  o.created_at,
  o.created_by,
  o.updated_at,
  coalesce(ia.total_ordered_qty, 0) as total_ordered_qty,
  coalesce(ia.total_allocated_qty, 0) as total_allocated_qty,
  coalesce(ia.total_shipped_qty, 0) as total_shipped_qty,
  coalesce(ia.total_remaining_production, 0) as total_remaining_production,
  coalesce(ia.total_remaining_ship, 0) as total_remaining_ship,
  case
    when o.cancelled_at is not null and coalesce(ia.total_shipped_qty, 0) = 0 then 'Dibatalkan'
    when coalesce(ia.item_count, 0) > 0 and coalesce(ia.all_shipped, false) then 'Terkirim'
    when coalesce(ia.total_shipped_qty, 0) > 0 then 'Parsial'
    when coalesce(ia.total_allocated_qty, 0) <= 0 then 'Menunggu produksi'
    when coalesce(ia.item_count, 0) > 0 and coalesce(ia.all_produced, false) then 'Siap dikirim'
    else 'Produksi'
  end as status
from public.orders o
join public.outlets ot on ot.id = o.outlet_id
left join item_agg ia on ia.order_id = o.id;
