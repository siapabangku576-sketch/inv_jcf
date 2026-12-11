-- Migration 0002: Core Relational Tables, Constraints & Indexes
-- Avoids floats for quantities; uses numeric(14,3) and strict composite FKs.

-- 1. Identity & Roles
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  full_name text not null check (length(trim(full_name)) >= 2),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_roles (
  user_id uuid not null references auth.users(id) on delete restrict,
  role public.app_role not null,
  granted_by uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (user_id, role, granted_at),
  check (revoked_at is null or revoked_at >= granted_at)
);
create index if not exists user_roles_active_idx
  on public.user_roles(user_id, role)
  where revoked_at is null;

-- 2. Application Settings (singleton row guarded by id = 1)
create table if not exists public.app_settings (
  id smallint primary key default 1 check (id = 1),
  company_name text not null default 'Jakarta Cheese Factory',
  po_pattern text not null default 'PO/{KODE_OUTLET}/{NNN}/{ROMAWI_BULAN}/{TAHUN}',
  sj_pattern text not null default 'SJ/{NNNN}/{ROMAWI_BULAN}/{TAHUN}',
  adjustment_approval_threshold numeric(14,3) not null default 50 check (adjustment_approval_threshold >= 1),
  allow_negative_stock boolean not null default false,
  require_receiver_signature_on_print boolean not null default true,
  business_timezone text not null default 'Asia/Jakarta',
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- 3. Outlets & Products
create table if not exists public.outlets (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(code) and code ~ '^[A-Z0-9_-]{2,20}$'),
  name text not null check (length(trim(name)) >= 2),
  contact_name text,
  phone text,
  address text,
  area text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);

create table if not exists public.product_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) >= 2),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text unique,
  name text not null check (length(trim(name)) >= 2),
  category_id uuid references public.product_categories(id) on delete restrict,
  base_unit text not null default 'Pcs' check (length(trim(base_unit)) >= 1),
  minimum_stock numeric(14,3) not null default 0 check (minimum_stock >= 0),
  sort_order integer not null default 100 check (sort_order >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);
create index if not exists products_active_name_idx on public.products(is_active, sort_order, name);

-- 4. Document Counters, Orders, Order Items
create table if not exists public.document_counters (
  counter_key text primary key,
  document_type public.document_type not null,
  period_month date not null,
  outlet_id uuid references public.outlets(id) on delete restrict,
  last_value integer not null default 0 check (last_value >= 0),
  updated_at timestamptz not null default now(),
  check (
    (document_type = 'PO' and outlet_id is not null)
    or (document_type = 'SJ' and outlet_id is null)
  )
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  outlet_id uuid not null references public.outlets(id) on delete restrict,
  order_date date not null,
  requested_delivery_date date,
  notes text,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  cancellation_reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  unique (id, outlet_id),
  check (requested_delivery_date is null or requested_delivery_date >= order_date),
  check (
    (cancelled_at is null and cancelled_by is null and cancellation_reason is null)
    or (cancelled_at is not null and cancelled_by is not null and length(trim(cancellation_reason)) >= 5)
  )
);
create index if not exists orders_outlet_date_idx on public.orders(outlet_id, order_date desc);
create index if not exists orders_created_at_idx on public.orders(created_at desc);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  ordered_qty numeric(14,3) not null check (ordered_qty > 0),
  unit_snapshot text not null,
  notes text,
  created_at timestamptz not null default now(),
  unique (order_id, product_id),
  unique (id, order_id, product_id)
);
create index if not exists order_items_order_idx on public.order_items(order_id);
create index if not exists order_items_product_idx on public.order_items(product_id);

-- 5. Production Batches, Items, Allocations
create table if not exists public.production_batches (
  id uuid primary key default gen_random_uuid(),
  batch_no text not null unique,
  production_date date not null,
  pic_user_id uuid references auth.users(id),
  pic_name_snapshot text not null check (length(trim(pic_name_snapshot)) >= 2),
  status public.production_batch_status not null default 'draft',
  notes text,
  posted_at timestamptz,
  posted_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  check ((status <> 'posted') or (posted_at is not null and posted_by is not null))
);
create index if not exists production_batches_date_idx on public.production_batches(production_date desc);

create table if not exists public.production_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.production_batches(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  good_qty numeric(14,3) not null check (good_qty >= 0),
  reject_qty numeric(14,3) not null default 0 check (reject_qty >= 0),
  reject_reason text,
  unit_snapshot text not null,
  notes text,
  unique (batch_id, product_id),
  unique (id, product_id),
  check (good_qty + reject_qty > 0),
  check (reject_qty = 0 or length(trim(coalesce(reject_reason, ''))) >= 3)
);

create table if not exists public.production_allocations (
  id uuid primary key default gen_random_uuid(),
  batch_item_id uuid not null,
  product_id uuid not null,
  order_item_id uuid not null,
  order_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  foreign key (batch_item_id, product_id)
    references public.production_batch_items(id, product_id) on delete restrict,
  foreign key (order_item_id, order_id, product_id)
    references public.order_items(id, order_id, product_id) on delete restrict
);
create index if not exists production_allocations_item_idx on public.production_allocations(order_item_id);
create index if not exists production_allocations_batch_idx on public.production_allocations(batch_item_id);

-- 6. Shipments (Surat Jalan)
create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  shipment_no text not null unique,
  outlet_id uuid not null references public.outlets(id) on delete restrict,
  shipment_date date not null,
  status public.shipment_status not null default 'draft',
  pic_user_id uuid references auth.users(id),
  pic_name_snapshot text not null check (length(trim(pic_name_snapshot)) >= 2),
  additional_notes text,
  dispatched_at timestamptz,
  dispatched_by uuid references auth.users(id),
  delivered_at timestamptz,
  received_by_name text,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  cancellation_reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  unique (id, outlet_id),
  check (
    (status not in ('dispatched', 'delivered'))
    or (dispatched_at is not null and dispatched_by is not null)
  ),
  check ((status <> 'delivered') or delivered_at is not null)
);
create index if not exists shipments_outlet_date_idx on public.shipments(outlet_id, shipment_date desc);
create index if not exists shipments_status_date_idx on public.shipments(status, shipment_date desc);

create table if not exists public.shipment_orders (
  shipment_id uuid not null,
  order_id uuid not null,
  outlet_id uuid not null,
  primary key (shipment_id, order_id),
  foreign key (shipment_id, outlet_id)
    references public.shipments(id, outlet_id) on delete restrict,
  foreign key (order_id, outlet_id)
    references public.orders(id, outlet_id) on delete restrict
);

create table if not exists public.shipment_items (
  id uuid primary key default gen_random_uuid(),
  shipment_id uuid not null,
  order_id uuid not null,
  order_item_id uuid not null,
  product_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  unit_snapshot text not null,
  created_at timestamptz not null default now(),
  foreign key (shipment_id, order_id)
    references public.shipment_orders(shipment_id, order_id) on delete restrict,
  foreign key (order_item_id, order_id, product_id)
    references public.order_items(id, order_id, product_id) on delete restrict,
  unique (shipment_id, order_item_id)
);
create index if not exists shipment_items_order_item_idx on public.shipment_items(order_item_id);

-- 7. Inventory Ledger, Audit Log, Idempotency
create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete restrict,
  movement_type public.inventory_movement_type not null,
  qty_delta numeric(14,3) not null check (qty_delta <> 0),
  unit_snapshot text not null,
  business_date date not null,
  source_table text not null,
  source_id uuid not null,
  reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  reverses_movement_id uuid references public.inventory_movements(id) on delete restrict,
  unique (source_table, source_id, product_id, movement_type)
);
create index if not exists inventory_movements_product_date_idx
  on public.inventory_movements(product_id, business_date desc);
create index if not exists inventory_movements_source_idx
  on public.inventory_movements(source_table, source_id);

create table if not exists public.audit_logs (
  id bigint generated always as identity primary key,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role_snapshot text,
  action text not null,
  entity_table text not null,
  entity_id text not null,
  request_id text,
  before_data jsonb,
  after_data jsonb,
  reason text,
  ip_hash text,
  user_agent_summary text,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_entity_idx
  on public.audit_logs(entity_table, entity_id, created_at desc);
create index if not exists audit_logs_actor_idx
  on public.audit_logs(actor_user_id, created_at desc);

create table if not exists public.idempotency_requests (
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key text not null,
  operation text not null,
  response jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (actor_user_id, idempotency_key),
  check (length(idempotency_key) between 16 and 200)
);
