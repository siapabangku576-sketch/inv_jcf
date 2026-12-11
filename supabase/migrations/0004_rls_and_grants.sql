-- Migration 0004: Row Level Security (RLS), Role Helpers, and Least-Privilege Grants
-- Default deny on every public table; zero access for anon.

-- 1. Safe caller-bound role helpers (reads auth.uid() ONLY, never accepts arbitrary user_id)
create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.user_id = auth.uid()
      and p.is_active = true
  );
$$;

create or replace function public.has_any_role(p_roles public.app_role[])
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select
    auth.uid() is not null
    and public.is_active_user()
    and exists (
      select 1
      from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.revoked_at is null
        and ur.role = any(p_roles)
    );
$$;

create or replace function public.current_roles_text()
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(
    string_agg(ur.role::text, ',' order by ur.role::text),
    'none'
  )
  from public.user_roles ur
  where ur.user_id = auth.uid()
    and ur.revoked_at is null;
$$;

revoke all on function public.is_active_user() from public, anon;
revoke all on function public.has_any_role(public.app_role[]) from public, anon;
revoke all on function public.current_roles_text() from public, anon;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.has_any_role(public.app_role[]) to authenticated;
grant execute on function public.current_roles_text() to authenticated;

-- 2. Enable RLS on EVERY table in public schema
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.app_settings enable row level security;
alter table public.outlets enable row level security;
alter table public.product_categories enable row level security;
alter table public.products enable row level security;
alter table public.document_counters enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.production_batches enable row level security;
alter table public.production_batch_items enable row level security;
alter table public.production_allocations enable row level security;
alter table public.shipments enable row level security;
alter table public.shipment_orders enable row level security;
alter table public.shipment_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.audit_logs enable row level security;
alter table public.idempotency_requests enable row level security;

-- 3. Revoke broad privileges from public & anon; restrict direct table writes
revoke all on all tables in schema public from public, anon;
revoke all on all sequences in schema public from public, anon;

-- Grant read to authenticated where RLS governs row visibility
grant select on
  public.profiles,
  public.user_roles,
  public.app_settings,
  public.outlets,
  public.product_categories,
  public.products,
  public.orders,
  public.order_items,
  public.production_batches,
  public.production_batch_items,
  public.production_allocations,
  public.shipments,
  public.shipment_orders,
  public.shipment_items,
  public.inventory_movements,
  public.audit_logs,
  public.inventory_balances,
  public.order_item_progress,
  public.order_progress
to authenticated;

-- Master data tables that allow controlled direct insert/update under strict RLS
grant insert, update on public.outlets, public.product_categories, public.products to authenticated;
grant update (full_name) on public.profiles to authenticated;

-- Explicitly NO direct insert/update/delete for authenticated on transactional/ledger/security tables:
-- user_roles, document_counters, idempotency_requests, orders, order_items,
-- production_batches, production_batch_items, production_allocations,
-- shipments, shipment_orders, shipment_items, inventory_movements, audit_logs, app_settings
-- All mutations to these tables MUST go through SECURITY DEFINER transactional RPCs.

-- 4. Role-scoped View for Outlet Contact Protection
-- Only admin, supervisor, and shipping can view sensitive contact_name, phone, address.
create or replace view public.outlets_scoped
with (security_invoker = true) as
select
  o.id,
  o.code,
  o.name,
  case when public.has_any_role(array['admin','supervisor','shipping']::public.app_role[])
    then o.contact_name else null end as contact_name,
  case when public.has_any_role(array['admin','supervisor','shipping']::public.app_role[])
    then o.phone else null end as phone,
  case when public.has_any_role(array['admin','supervisor','shipping']::public.app_role[])
    then o.address else null end as address,
  o.area,
  case when public.has_any_role(array['admin','supervisor']::public.app_role[])
    then o.notes else null end as notes,
  o.is_active,
  o.created_at,
  o.updated_at
from public.outlets o;

grant select on public.outlets_scoped to authenticated;

-- 5. RLS Policies

-- profiles: user can read own profile; admin can read/manage all profiles
create policy profiles_select_own_or_admin on public.profiles
  for select to authenticated
  using (
    (auth.uid() = user_id and is_active = true)
    or public.has_any_role(array['admin','supervisor']::public.app_role[])
  );

create policy profiles_update_own_name on public.profiles
  for update to authenticated
  using (auth.uid() = user_id and is_active = true)
  with check (auth.uid() = user_id and is_active = true);

-- user_roles: user sees own active roles; admin sees all; direct writes denied
create policy user_roles_select_own_or_admin on public.user_roles
  for select to authenticated
  using (
    (auth.uid() = user_id and public.is_active_user())
    or public.has_any_role(array['admin']::public.app_role[])
  );

-- app_settings: active authenticated roles can read operational config
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

-- outlets: active staff can read; only admin/supervisor can create/update
create policy outlets_select on public.outlets
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

create policy outlets_insert on public.outlets
  for insert to authenticated
  with check (
    public.has_any_role(array['admin','supervisor']::public.app_role[])
    and created_by = auth.uid()
  );

create policy outlets_update on public.outlets
  for update to authenticated
  using (public.has_any_role(array['admin','supervisor']::public.app_role[]))
  with check (public.has_any_role(array['admin','supervisor']::public.app_role[]));

-- product_categories & products
create policy categories_select on public.product_categories
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

create policy categories_write on public.product_categories
  for all to authenticated
  using (public.has_any_role(array['admin','supervisor']::public.app_role[]))
  with check (public.has_any_role(array['admin','supervisor']::public.app_role[]));

create policy products_select on public.products
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

create policy products_insert on public.products
  for insert to authenticated
  with check (
    public.has_any_role(array['admin','supervisor']::public.app_role[])
    and created_by = auth.uid()
  );

create policy products_update on public.products
  for update to authenticated
  using (public.has_any_role(array['admin','supervisor']::public.app_role[]))
  with check (public.has_any_role(array['admin','supervisor']::public.app_role[]));

-- orders & order_items: read by all active internal roles; write via RPC only
create policy orders_select on public.orders
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

create policy order_items_select on public.order_items
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

-- production tables: read by admin, supervisor, production, warehouse, viewer
create policy production_batches_select on public.production_batches
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','viewer']::public.app_role[]));

create policy production_batch_items_select on public.production_batch_items
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','viewer']::public.app_role[]));

create policy production_allocations_select on public.production_allocations
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

-- shipments: read by admin, supervisor, warehouse, shipping, viewer
create policy shipments_select on public.shipments
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','warehouse','shipping','viewer']::public.app_role[]));

create policy shipment_orders_select on public.shipment_orders
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','warehouse','shipping','viewer']::public.app_role[]));

create policy shipment_items_select on public.shipment_items
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','warehouse','shipping','viewer']::public.app_role[]));

-- inventory_movements: read-only for operational roles; no direct client mutations
create policy inventory_movements_select on public.inventory_movements
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor','production','warehouse','shipping','viewer']::public.app_role[]));

-- audit_logs: read-only strictly for admin & supervisor
create policy audit_logs_select_admin_supervisor on public.audit_logs
  for select to authenticated
  using (public.has_any_role(array['admin','supervisor']::public.app_role[]));

-- document_counters & idempotency_requests: ZERO client policies (accessible only via SECURITY DEFINER RPCs)
