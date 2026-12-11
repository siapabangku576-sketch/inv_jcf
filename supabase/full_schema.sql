-- ============================================================================
-- CHEESEOPS ERP & WMS — JAKARTA CHEESE FACTORY
-- FULL STANDALONE SUPABASE DATABASE SCHEMA (SINGLE-RUN READY)
-- ============================================================================
-- Cara pakai di Supabase Dashboard:
--   1. Buka Supabase Dashboard -> SQL Editor -> New Query
--   2. Copy & paste seluruh isi file ini, lalu klik "Run"
--   3. Buat akun Master pertama di Authentication -> Users -> Add User
--   4. Jalankan: SELECT public.bootstrap_master_account('email-master@jcf.com');
--
-- Zona Waktu Bisnis : Asia/Jakarta (WIB, disimpan dalam UTC timestamptz)
-- Fitur Lengkap     : Auth Email/Username + Antrean Approval, 4 Role Utama
--                     (Master, Supervisor, Admin, Cabang/Toko), Gudang Pusat +
--                     In-Transit + Gudang Cabang, PO & Arsip, Produksi + Jam WIB,
--                     Surat Jalan + Master Kurir/Pengirim, Stock Opname (SO)
--                     Cabang & Bahan Baku, Bahan Baku Metode FIFO + Lot Layer +
--                     Pembelian Multi-Item + Resep (BOM) + Matriks 1-31 Hari,
--                     Laporan Kerugian Total berbasis HPP Hari Kejadian (Master
--                     & Supervisor), Chat Internal, Histori Unduhan Laporan, &
--                     Audit Log Append-Only.
-- ============================================================================

-- ============================================================================
-- 1. EXTENSIONS & ENUMS
-- ============================================================================
create extension if not exists pgcrypto;

do $$ begin
  create type public.app_role as enum (
    'master',
    'supervisor',
    'admin',
    'outlet',
    'production',
    'warehouse',
    'shipping',
    'viewer'
  );
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.document_type as enum ('PO', 'SJ');
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.shipment_status as enum ('draft', 'dispatched', 'delivered', 'cancelled');
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.inventory_movement_type as enum (
    'opening',
    'production_good',
    'shipment',
    'adjustment_in',
    'adjustment_out',
    'return_in',
    'return_out',
    'correction'
  );
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.production_batch_status as enum ('draft', 'posted', 'voided');
exception when duplicate_object then null;
end $$;

do $$ begin
  create type public.outlet_movement_type as enum (
    'opening_store',
    'receive_shipment',
    'daily_sale',
    'waste_damage',
    'internal_use',
    'stock_loss',
    'other_out',
    'adjustment_in'
  );
exception when duplicate_object then null;
end $$;

-- ============================================================================
-- 2. CORE MASTER & IDENTITY TABLES
-- ============================================================================

-- 2.1 Outlets / Regional Branches (created before profiles so profiles can FK to outlet_id)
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
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

-- 2.2 User Profiles (1:1 with Supabase auth.users, supports Email & Username login + Branch lock)
create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  email text not null unique,
  username text,
  full_name text not null check (length(trim(full_name)) >= 2),
  phone text,
  department text,
  bio text,
  avatar_url text,
  outlet_id uuid references public.outlets(id) on delete restrict,
  is_active boolean not null default true,
  approval_status text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
  requested_role text,
  rejection_reason text,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists idx_profiles_email_lower
  on public.profiles (lower(email));
create unique index if not exists idx_profiles_username_lower
  on public.profiles (lower(username))
  where username is not null;
create index if not exists idx_profiles_outlet_id
  on public.profiles (outlet_id)
  where outlet_id is not null;

-- 2.3 User Roles (Auditable grant/revoke history)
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
  on public.user_roles (user_id, role)
  where revoked_at is null;

-- 2.4 Application Settings (Singleton row id = 1)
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

-- 2.5 Product Categories & Master Products (with Official Photos & Dual Safety Stock)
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
  branch_minimum_stock numeric(14,3) not null default 5 check (branch_minimum_stock >= 0),
  image_url text,
  sort_order integer not null default 100 check (sort_order >= 0),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create index if not exists products_active_name_idx
  on public.products (is_active, sort_order, name);

-- ============================================================================
-- 3. OPERATIONAL WMS TABLES (PO, PRODUKSI, SURAT JALAN, LEDGER)
-- ============================================================================

-- 3.1 Document Counters (Concurrency-safe PO & SJ numbering)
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

-- 3.2 Purchase Orders (Pesanan Cabang — Pusat manual atau permintaan Cabang)
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  outlet_id uuid not null references public.outlets(id) on delete restrict,
  order_source text not null default 'central' check (order_source in ('central', 'branch')),
  order_date date not null,
  requested_delivery_date date,
  notes text,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id),
  cancellation_reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  unique (id, outlet_id),
  check (requested_delivery_date is null or requested_delivery_date >= order_date),
  check (
    (cancelled_at is null and cancelled_by is null and cancellation_reason is null)
    or (cancelled_at is not null and cancelled_by is not null and length(trim(cancellation_reason)) >= 3)
  )
);

create index if not exists orders_outlet_date_idx on public.orders (outlet_id, order_date desc);
create index if not exists orders_created_at_idx on public.orders (created_at desc);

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

create index if not exists order_items_order_idx on public.order_items (order_id);
create index if not exists order_items_product_idx on public.order_items (product_id);

-- 3.3 Production Batches, QC Items & Allocations (with Jam Produksi HH:mm WIB)
create table if not exists public.production_batches (
  id uuid primary key default gen_random_uuid(),
  batch_no text not null unique,
  production_date date not null,
  production_time text not null default '07:00' check (production_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  pic_user_id uuid references auth.users(id),
  pic_name_snapshot text not null check (length(trim(pic_name_snapshot)) >= 2),
  status public.production_batch_status not null default 'draft',
  notes text,
  posted_at timestamptz,
  posted_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  check ((status <> 'posted') or (posted_at is not null and posted_by is not null))
);

create index if not exists production_batches_date_time_idx
  on public.production_batches (production_date desc, production_time desc);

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

create index if not exists production_allocations_item_idx on public.production_allocations (order_item_id);
create index if not exists production_allocations_batch_idx on public.production_allocations (batch_item_id);

-- 3.4 Direct Free-Stock Allocations (Fulfill PO directly from Gudang Pusat Free Stock)
create table if not exists public.stock_allocations (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  order_item_id uuid not null,
  product_id uuid not null,
  qty numeric(14,3) not null check (qty > 0),
  notes text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  foreign key (order_item_id, order_id, product_id)
    references public.order_items(id, order_id, product_id) on delete restrict
);

create index if not exists stock_allocations_item_idx on public.stock_allocations (order_item_id);
create index if not exists stock_allocations_product_idx on public.stock_allocations (product_id);

-- 3.5 Shipments (Surat Jalan — 1 SJ strictly 1 Outlet)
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
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  unique (id, outlet_id),
  check (
    (status not in ('dispatched', 'delivered'))
    or (dispatched_at is not null and dispatched_by is not null)
  ),
  check ((status <> 'delivered') or delivered_at is not null)
);

create index if not exists shipments_outlet_date_idx on public.shipments (outlet_id, shipment_date desc);
create index if not exists shipments_status_date_idx on public.shipments (status, shipment_date desc);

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

create index if not exists shipment_items_order_item_idx on public.shipment_items (order_item_id);

-- 3.6 Central Warehouse Append-Only Inventory Ledger
create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete restrict,
  movement_type public.inventory_movement_type not null,
  qty_delta numeric(14,3) not null check (qty_delta <> 0),
  unit_snapshot text not null,
  business_date date not null,
  source_table text not null,
  source_id uuid not null,
  source_ref text,
  reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id),
  reverses_movement_id uuid references public.inventory_movements(id) on delete restrict,
  unique (source_table, source_id, product_id, movement_type)
);

create index if not exists inventory_movements_product_date_idx
  on public.inventory_movements (product_id, business_date desc);
create index if not exists inventory_movements_source_idx
  on public.inventory_movements (source_table, source_id);

-- 3.7 Regional Branch / Store Append-Only Inventory Ledger (Opening, GRN, Daily Sales, SO, Loss)
create table if not exists public.outlet_inventory_movements (
  id uuid primary key default gen_random_uuid(),
  outlet_id uuid not null references public.outlets(id) on delete restrict,
  product_id uuid not null references public.products(id) on delete restrict,
  movement_type public.outlet_movement_type not null,
  qty_delta numeric(14,3) not null check (qty_delta <> 0),
  unit_snapshot text not null default 'Pcs',
  business_date date not null default (now() at time zone 'Asia/Jakarta')::date,
  source_ref text,
  reason text,
  created_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id) on delete restrict
);

create index if not exists idx_outlet_inv_mov_outlet_product
  on public.outlet_inventory_movements (outlet_id, product_id);
create index if not exists idx_outlet_inv_mov_outlet_date
  on public.outlet_inventory_movements (outlet_id, business_date desc, created_at desc);
create index if not exists idx_outlet_inv_mov_type
  on public.outlet_inventory_movements (movement_type, business_date desc);

-- ============================================================================
-- 4. INTERNAL CHAT (WHATSAPP-STYLE), REPORT HISTORY, AUDIT & IDEMPOTENCY
-- ============================================================================

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references auth.users(id),
  recipient_id uuid not null references auth.users(id),
  message_type text not null check (message_type in ('text', 'image', 'file', 'voice')) default 'text',
  content text not null default '',
  attachment_url text,
  attachment_name text,
  attachment_mime text,
  attachment_size_bytes bigint,
  voice_duration_sec integer,
  status text not null check (status in ('sent', 'delivered', 'read')) default 'sent',
  delivered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint chat_no_self_message check (sender_id <> recipient_id)
);

create index if not exists idx_chat_messages_pair_time
  on public.chat_messages (least(sender_id, recipient_id), greatest(sender_id, recipient_id), created_at desc);
create index if not exists idx_chat_messages_recipient_status
  on public.chat_messages (recipient_id, status);

create table if not exists public.chat_reactions (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.chat_messages(id) on delete cascade,
  user_id uuid not null references auth.users(id),
  emoji text not null,
  created_at timestamptz not null default now(),
  unique (message_id, user_id)
);

create table if not exists public.report_download_history (
  id bigint generated always as identity primary key,
  downloaded_at timestamptz not null default now(),
  pic_user_id uuid not null references auth.users(id),
  pic_name text not null,
  pic_role text not null,
  report_type text not null,
  datasets text[] not null default '{}',
  date_from date,
  date_to date,
  format text not null default 'PDF'
);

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
  on public.audit_logs (entity_table, entity_id, created_at desc);
create index if not exists audit_logs_actor_idx
  on public.audit_logs (actor_user_id, created_at desc);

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

-- ============================================================================
-- 5. TRIGGERS (UPDATED_AT, IMMUTABILITY, & AUTO-SYNC SUPABASE AUTH USERS)
-- ============================================================================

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

drop trigger if exists set_updated_at_production_batches on public.production_batches;
create trigger set_updated_at_production_batches before update on public.production_batches
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_shipments on public.shipments;
create trigger set_updated_at_shipments before update on public.shipments
  for each row execute function public.tg_set_updated_at();

drop trigger if exists set_updated_at_settings on public.app_settings;
create trigger set_updated_at_settings before update on public.app_settings
  for each row execute function public.tg_set_updated_at();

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

drop trigger if exists block_update_delete_outlet_inventory_movements on public.outlet_inventory_movements;
create trigger block_update_delete_outlet_inventory_movements
  before update or delete on public.outlet_inventory_movements
  for each row execute function public.tg_block_mutation_append_only();

drop trigger if exists block_update_delete_audit_logs on public.audit_logs;
create trigger block_update_delete_audit_logs
  before update or delete on public.audit_logs
  for each row execute function public.tg_block_mutation_append_only();

-- Auto-sync Supabase Auth new users -> public.profiles & public.user_roles
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_full_name text;
  v_username text;
  v_role_text text;
  v_outlet_id uuid;
  v_is_self_reg boolean;
begin
  v_full_name := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    split_part(new.email, '@', 1)
  );
  v_username := coalesce(
    nullif(lower(trim(new.raw_user_meta_data ->> 'username')), ''),
    split_part(lower(new.email), '@', 1)
  );
  v_role_text := coalesce(
    nullif(lower(trim(new.raw_user_meta_data ->> 'role')), ''),
    'outlet'
  );
  v_is_self_reg := coalesce((new.raw_user_meta_data ->> 'self_registered') = 'true', false);
  if v_is_self_reg and v_role_text = 'master' then
    v_role_text := 'outlet';
  end if;
  if nullif(new.raw_user_meta_data ->> 'outlet_id', '') is not null then
    v_outlet_id := (new.raw_user_meta_data ->> 'outlet_id')::uuid;
  else
    v_outlet_id := null;
  end if;

  insert into public.profiles (
    user_id, email, username, full_name, phone, department, outlet_id,
    is_active, approval_status, requested_role, created_at, updated_at
  )
  values (
    new.id,
    lower(new.email),
    v_username,
    v_full_name,
    nullif(new.raw_user_meta_data ->> 'phone', ''),
    nullif(new.raw_user_meta_data ->> 'department', ''),
    v_outlet_id,
    not v_is_self_reg,
    case when v_is_self_reg then 'pending' else 'approved' end,
    v_role_text,
    now(),
    now()
  )
  on conflict (user_id) do update set
    email = excluded.email,
    username = coalesce(public.profiles.username, excluded.username),
    full_name = coalesce(nullif(public.profiles.full_name, ''), excluded.full_name),
    outlet_id = coalesce(public.profiles.outlet_id, excluded.outlet_id),
    updated_at = now();

  if not v_is_self_reg and v_role_text in ('master', 'supervisor', 'admin', 'outlet', 'production', 'warehouse', 'shipping', 'viewer') then
    if not exists (
      select 1 from public.user_roles ur
      where ur.user_id = new.id and ur.role = v_role_text::public.app_role and ur.revoked_at is null
    ) then
      insert into public.user_roles (user_id, role)
      values (new.id, v_role_text::public.app_role);
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ============================================================================
-- 6. SECURITY & AUTH HELPER FUNCTIONS
-- ============================================================================

create or replace function public.is_active_user()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid() and p.is_active = true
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
      select 1 from public.user_roles ur
      where ur.user_id = auth.uid()
        and ur.revoked_at is null
        and ur.role = any(p_roles)
    );
$$;

create or replace function public.has_app_role(p_role public.app_role)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select public.has_any_role(array[p_role]);
$$;

create or replace function public.current_user_outlet_id()
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select p.outlet_id from public.profiles p where p.user_id = auth.uid() limit 1;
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
  where ur.user_id = auth.uid() and ur.revoked_at is null;
$$;

-- Login RPC: Resolve Email OR Username -> Email for Supabase Auth signInWithPassword
create or replace function public.resolve_login_email(p_identifier text)
returns text
language sql
security definer
set search_path = pg_catalog, public
as $$
  select p.email
  from public.profiles p
  where p.is_active = true
    and (
      lower(p.email) = lower(trim(p_identifier))
      or lower(p.username) = lower(trim(p_identifier))
    )
  limit 1;
$$;

-- Convenience helper: Promote an existing Supabase Auth user to Master role in 1 line
create or replace function public.bootstrap_master_account(p_email text)
returns text
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid;
begin
  select id into v_uid from auth.users where lower(email) = lower(trim(p_email)) limit 1;
  if v_uid is null then
    raise exception 'User dengan email % belum dibuat di Supabase Authentication -> Users', p_email;
  end if;

  insert into public.profiles (user_id, email, username, full_name, department, is_active)
  values (
    v_uid,
    lower(trim(p_email)),
    split_part(lower(trim(p_email)), '@', 1),
    split_part(trim(p_email), '@', 1),
    'Direksi & Master Kontrol',
    true
  )
  on conflict (user_id) do update set
    is_active = true,
    updated_at = now();

  if not exists (
    select 1 from public.user_roles
    where user_id = v_uid and role = 'master' and revoked_at is null
  ) then
    insert into public.user_roles (user_id, role) values (v_uid, 'master');
  end if;

  return 'Akun ' || lower(trim(p_email)) || ' berhasil diaktifkan sebagai MASTER';
end;
$$;

revoke all on function public.is_active_user() from public, anon;
revoke all on function public.has_any_role(public.app_role[]) from public, anon;
revoke all on function public.has_app_role(public.app_role) from public, anon;
revoke all on function public.current_user_outlet_id() from public, anon;
revoke all on function public.current_roles_text() from public, anon;
revoke all on function public.bootstrap_master_account(text) from public, anon, authenticated;

grant execute on function public.is_active_user() to authenticated;
grant execute on function public.has_any_role(public.app_role[]) to authenticated;
grant execute on function public.has_app_role(public.app_role) to authenticated;
grant execute on function public.current_user_outlet_id() to authenticated;
grant execute on function public.current_roles_text() to authenticated;
grant execute on function public.resolve_login_email(text) to anon, authenticated;

-- ============================================================================
-- 7. OPERATIONAL VIEWS (SECURITY INVOKER — RESPECTS RLS)
-- ============================================================================

-- 7.1 Central Warehouse Inventory Balances (On-Hand, Reserved, Free Stock, In-Transit)
create or replace view public.inventory_balances
with (security_invoker = true) as
with ledger as (
  select m.product_id, coalesce(sum(m.qty_delta), 0)::numeric(14,3) as on_hand
  from public.inventory_movements m
  group by m.product_id
),
prod_alloc as (
  select pa.product_id, coalesce(sum(pa.qty), 0)::numeric(14,3) as qty
  from public.production_allocations pa
  join public.production_batch_items pbi on pbi.id = pa.batch_item_id
  join public.production_batches pb on pb.id = pbi.batch_id
  join public.orders o on o.id = pa.order_id
  where pb.status = 'posted' and o.cancelled_at is null
  group by pa.product_id
),
stock_alloc as (
  select sa.product_id, coalesce(sum(sa.qty), 0)::numeric(14,3) as qty
  from public.stock_allocations sa
  join public.orders o on o.id = sa.order_id
  where o.cancelled_at is null
  group by sa.product_id
),
shipped as (
  select si.product_id, coalesce(sum(si.qty), 0)::numeric(14,3) as total_shipped
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  join public.orders o on o.id = si.order_id
  where s.status in ('dispatched', 'delivered') and o.cancelled_at is null
  group by si.product_id
),
in_transit as (
  select si.product_id, coalesce(sum(si.qty), 0)::numeric(14,3) as in_transit_qty
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  where s.status = 'dispatched'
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
  p.branch_minimum_stock,
  p.image_url,
  p.is_active,
  coalesce(l.on_hand, 0)::numeric(14,3) as on_hand,
  greatest(
    coalesce(pa.qty, 0) + coalesce(sa.qty, 0) - coalesce(sh.total_shipped, 0),
    0
  )::numeric(14,3) as allocated_unshipped,
  greatest(
    coalesce(l.on_hand, 0) - greatest(coalesce(pa.qty, 0) + coalesce(sa.qty, 0) - coalesce(sh.total_shipped, 0), 0),
    0
  )::numeric(14,3) as free_stock,
  coalesce(it.in_transit_qty, 0)::numeric(14,3) as in_transit_qty,
  case
    when coalesce(l.on_hand, 0) <= 0 then 'HABIS'
    when coalesce(l.on_hand, 0) <= p.minimum_stock then 'MENIPIS'
    else 'AMAN'
  end as status
from public.products p
left join public.product_categories pc on pc.id = p.category_id
left join ledger l on l.product_id = p.id
left join prod_alloc pa on pa.product_id = p.id
left join stock_alloc sa on sa.product_id = p.id
left join shipped sh on sh.product_id = p.id
left join in_transit it on it.product_id = p.id;

-- 7.2 Order Item Progress View
create or replace view public.order_item_progress
with (security_invoker = true) as
with prod_alloc as (
  select pa.order_item_id, coalesce(sum(pa.qty), 0)::numeric(14,3) as qty
  from public.production_allocations pa
  join public.production_batch_items pbi on pbi.id = pa.batch_item_id
  join public.production_batches pb on pb.id = pbi.batch_id
  where pb.status = 'posted'
  group by pa.order_item_id
),
stock_alloc as (
  select sa.order_item_id, coalesce(sum(sa.qty), 0)::numeric(14,3) as qty
  from public.stock_allocations sa
  group by sa.order_item_id
),
shipped_by_item as (
  select si.order_item_id, coalesce(sum(si.qty), 0)::numeric(14,3) as shipped_qty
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
  (coalesce(pa.qty, 0) + coalesce(sa.qty, 0))::numeric(14,3) as allocated_good_qty,
  coalesce(s.shipped_qty, 0)::numeric(14,3) as shipped_qty,
  greatest(oi.ordered_qty - (coalesce(pa.qty, 0) + coalesce(sa.qty, 0)), 0)::numeric(14,3) as remaining_production,
  greatest((coalesce(pa.qty, 0) + coalesce(sa.qty, 0)) - coalesce(s.shipped_qty, 0), 0)::numeric(14,3) as remaining_ship,
  oi.created_at
from public.order_items oi
join public.products p on p.id = oi.product_id
left join prod_alloc pa on pa.order_item_id = oi.id
left join stock_alloc sa on sa.order_item_id = oi.id
left join shipped_by_item s on s.order_item_id = oi.id;

-- 7.3 Order Progress View (Derived operational status)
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
  o.order_source,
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
  o.updated_by,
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

-- 7.4 Regional Branch / Store Inventory Balances View
create or replace view public.v_outlet_inventory_balances
with (security_invoker = true) as
with store_ledger as (
  select outlet_id, product_id, coalesce(sum(qty_delta), 0)::numeric(14,3) as on_hand
  from public.outlet_inventory_movements
  group by outlet_id, product_id
),
branch_in_transit as (
  select s.outlet_id, si.product_id, coalesce(sum(si.qty), 0)::numeric(14,3) as in_transit_qty
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  where s.status = 'dispatched'
  group by s.outlet_id, si.product_id
)
select
  o.id as outlet_id,
  o.code as outlet_code,
  o.name as outlet_name,
  p.id as product_id,
  p.sku,
  p.name as product_name,
  p.base_unit,
  p.image_url,
  p.branch_minimum_stock as store_min_stock,
  coalesce(sl.on_hand, 0)::numeric(14,3) as on_hand,
  coalesce(bit.in_transit_qty, 0)::numeric(14,3) as in_transit_qty,
  case
    when coalesce(sl.on_hand, 0) <= 0 then 'HABIS'
    when coalesce(sl.on_hand, 0) <= p.branch_minimum_stock then 'MENIPIS'
    else 'AMAN'
  end as status
from public.outlets o
cross join public.products p
left join store_ledger sl on sl.outlet_id = o.id and sl.product_id = p.id
left join branch_in_transit bit on bit.outlet_id = o.id and bit.product_id = p.id
where o.is_active = true and p.is_active = true;

-- 7.5 Scoped Outlets View (Protects sensitive outlet contact info by role)
create or replace view public.outlets_scoped
with (security_invoker = true) as
select
  o.id,
  o.code,
  o.name,
  case when public.has_any_role(array['master','admin','supervisor','shipping']::public.app_role[])
    then o.contact_name else null end as contact_name,
  case when public.has_any_role(array['master','admin','supervisor','shipping']::public.app_role[])
    then o.phone else null end as phone,
  case when public.has_any_role(array['master','admin','supervisor','shipping']::public.app_role[])
    then o.address else null end as address,
  o.area,
  case when public.has_any_role(array['master','admin','supervisor']::public.app_role[])
    then o.notes else null end as notes,
  o.is_active,
  o.created_at,
  o.updated_at
from public.outlets o;

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS) & LEAST-PRIVILEGE GRANTS
-- ============================================================================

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
alter table public.stock_allocations enable row level security;
alter table public.shipments enable row level security;
alter table public.shipment_orders enable row level security;
alter table public.shipment_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.outlet_inventory_movements enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reactions enable row level security;
alter table public.report_download_history enable row level security;
alter table public.audit_logs enable row level security;
alter table public.idempotency_requests enable row level security;

revoke all on all tables in schema public from public, anon;
revoke all on all sequences in schema public from public, anon;

-- Ensure Supabase backend service_role retains full server-side access
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

grant select on
  public.profiles,
  public.user_roles,
  public.app_settings,
  public.outlets,
  public.outlets_scoped,
  public.product_categories,
  public.products,
  public.orders,
  public.order_items,
  public.production_batches,
  public.production_batch_items,
  public.production_allocations,
  public.stock_allocations,
  public.shipments,
  public.shipment_orders,
  public.shipment_items,
  public.inventory_movements,
  public.outlet_inventory_movements,
  public.chat_messages,
  public.chat_reactions,
  public.report_download_history,
  public.audit_logs,
  public.inventory_balances,
  public.order_item_progress,
  public.order_progress,
  public.v_outlet_inventory_balances
to authenticated;

grant insert, update on
  public.outlets,
  public.product_categories,
  public.products,
  public.chat_messages,
  public.chat_reactions
to authenticated;

grant insert on
  public.outlet_inventory_movements,
  public.report_download_history,
  public.user_roles
to authenticated;

grant update (full_name, phone, department, bio, avatar_url, last_seen_at)
  on public.profiles to authenticated;

-- 8.1 Profiles Policies
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (
    (auth.uid() = user_id and is_active = true)
    or public.has_any_role(array['master','supervisor','admin']::public.app_role[])
  );

drop policy if exists profiles_update_self_or_master on public.profiles;
create policy profiles_update_self_or_master on public.profiles
  for update to authenticated
  using (
    (auth.uid() = user_id and is_active = true and not public.has_app_role('viewer'))
    or public.has_app_role('master')
  )
  with check (
    (auth.uid() = user_id and is_active = true and not public.has_app_role('viewer'))
    or public.has_app_role('master')
  );

-- 8.2 User Roles Policies (Master full control; Supervisor may create strictly 'outlet' branch role)
drop policy if exists user_roles_select on public.user_roles;
create policy user_roles_select on public.user_roles
  for select to authenticated
  using (
    (auth.uid() = user_id and public.is_active_user())
    or public.has_any_role(array['master','supervisor']::public.app_role[])
  );

drop policy if exists user_roles_insert_master_or_supervisor_branch on public.user_roles;
create policy user_roles_insert_master_or_supervisor_branch on public.user_roles
  for insert to authenticated
  with check (
    public.has_app_role('master')
    or (public.has_app_role('supervisor') and role = 'outlet')
  );

-- 8.3 App Settings, Outlets & Products Policies
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings
  for select to authenticated
  using (public.is_active_user());

drop policy if exists outlets_select on public.outlets;
create policy outlets_select on public.outlets
  for select to authenticated
  using (
    public.has_any_role(array['master','supervisor','admin','production','warehouse','shipping','viewer']::public.app_role[])
    or (public.has_app_role('outlet') and id = public.current_user_outlet_id())
  );

drop policy if exists outlets_write on public.outlets;
create policy outlets_write on public.outlets
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists categories_select on public.product_categories;
create policy categories_select on public.product_categories
  for select to authenticated
  using (public.is_active_user());

drop policy if exists categories_write on public.product_categories;
create policy categories_write on public.product_categories
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists products_select on public.products;
create policy products_select on public.products
  for select to authenticated
  using (public.is_active_user());

drop policy if exists products_write on public.products;
create policy products_write on public.products
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

-- 8.4 Orders & Order Items Policies (Branches see only own outlet's orders)
drop policy if exists orders_select on public.orders;
create policy orders_select on public.orders
  for select to authenticated
  using (
    public.has_any_role(array['master','supervisor','admin','production','warehouse','shipping','viewer']::public.app_role[])
    or (public.has_app_role('outlet') and outlet_id = public.current_user_outlet_id())
  );

drop policy if exists order_items_select on public.order_items;
create policy order_items_select on public.order_items
  for select to authenticated
  using (
    exists (select 1 from public.orders o where o.id = order_items.order_id)
  );

-- 8.5 Production & Central Inventory Policies
drop policy if exists production_batches_select on public.production_batches;
create policy production_batches_select on public.production_batches
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production','warehouse','viewer']::public.app_role[]));

drop policy if exists production_batch_items_select on public.production_batch_items;
create policy production_batch_items_select on public.production_batch_items
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production','warehouse','viewer']::public.app_role[]));

drop policy if exists production_allocations_select on public.production_allocations;
create policy production_allocations_select on public.production_allocations
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production','warehouse','shipping','viewer']::public.app_role[]));

drop policy if exists stock_allocations_select on public.stock_allocations;
create policy stock_allocations_select on public.stock_allocations
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production','warehouse','shipping','viewer']::public.app_role[]));

drop policy if exists inventory_movements_select on public.inventory_movements;
create policy inventory_movements_select on public.inventory_movements
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production','warehouse','shipping','viewer']::public.app_role[]));

-- 8.6 Shipments Policies (Branches see only own outlet's non-draft shipments)
drop policy if exists shipments_select on public.shipments;
create policy shipments_select on public.shipments
  for select to authenticated
  using (
    public.has_any_role(array['master','supervisor','admin','warehouse','shipping','viewer']::public.app_role[])
    or (public.has_app_role('outlet') and outlet_id = public.current_user_outlet_id() and status <> 'draft')
  );

drop policy if exists shipment_orders_select on public.shipment_orders;
create policy shipment_orders_select on public.shipment_orders
  for select to authenticated
  using (exists (select 1 from public.shipments s where s.id = shipment_orders.shipment_id));

drop policy if exists shipment_items_select on public.shipment_items;
create policy shipment_items_select on public.shipment_items
  for select to authenticated
  using (exists (select 1 from public.shipments s where s.id = shipment_items.shipment_id));

-- 8.7 Regional Branch Inventory Ledger Policies (Strict per-branch isolation + Master/Supervisor full monitor)
drop policy if exists outlet_mov_select on public.outlet_inventory_movements;
create policy outlet_mov_select on public.outlet_inventory_movements
  for select to authenticated
  using (
    public.has_any_role(array['master','supervisor']::public.app_role[])
    or (public.has_app_role('outlet') and outlet_id = public.current_user_outlet_id())
  );

drop policy if exists outlet_mov_insert on public.outlet_inventory_movements;
create policy outlet_mov_insert on public.outlet_inventory_movements
  for insert to authenticated
  with check (
    public.has_app_role('master')
    or (
      public.has_app_role('outlet')
      and outlet_id = public.current_user_outlet_id()
      and created_by = auth.uid()
    )
  );

-- 8.8 Internal Chat Policies (Participants only)
drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages
  for select to authenticated
  using (auth.uid() = sender_id or auth.uid() = recipient_id);

drop policy if exists chat_messages_insert on public.chat_messages;
create policy chat_messages_insert on public.chat_messages
  for insert to authenticated
  with check (auth.uid() = sender_id);

drop policy if exists chat_messages_update on public.chat_messages;
create policy chat_messages_update on public.chat_messages
  for update to authenticated
  using (auth.uid() = recipient_id);

drop policy if exists chat_reactions_participants on public.chat_reactions;
create policy chat_reactions_participants on public.chat_reactions
  for all to authenticated
  using (
    exists (
      select 1 from public.chat_messages m
      where m.id = chat_reactions.message_id
        and (m.sender_id = auth.uid() or m.recipient_id = auth.uid())
    )
  );

-- 8.9 Report Download History & Audit Logs (Master & Supervisor only)
drop policy if exists report_dl_select on public.report_download_history;
create policy report_dl_select on public.report_download_history
  for select to authenticated
  using (public.has_any_role(array['master','supervisor']::public.app_role[]));

drop policy if exists report_dl_insert on public.report_download_history;
create policy report_dl_insert on public.report_download_history
  for insert to authenticated
  with check (
    public.has_any_role(array['master','supervisor']::public.app_role[])
    and pic_user_id = auth.uid()
  );

drop policy if exists audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using (public.has_any_role(array['master','supervisor']::public.app_role[]));

-- ============================================================================
-- 9. INITIAL MASTER DATA SEED (IDEMPOTENT — JAKARTA CHEESE FACTORY)
-- ============================================================================

insert into public.product_categories (id, name, is_active) values
  ('22222222-2222-4222-8222-222222222201', 'Basque Cheesecake', true),
  ('22222222-2222-4222-8222-222222222202', 'Cheese Tart', true),
  ('22222222-2222-4222-8222-222222222203', 'Dessert Box', true),
  ('22222222-2222-4222-8222-222222222204', 'Seasonal & Hampers', true)
on conflict (name) do nothing;

insert into public.outlets (id, code, name, contact_name, phone, address, area, notes, is_active) values
  ('33333333-3333-4333-8333-333333333301', 'CNDT', 'JCF Condet Central', 'PIC Condet', '021-555-0101', 'Jl. Raya Condet, Jakarta Timur', 'Jakarta Timur', 'Pengiriman pagi sebelum 10:00 WIB', true),
  ('33333333-3333-4333-8333-333333333302', 'KMG', 'JCF Kemang Raya', 'PIC Kemang', '021-555-0102', 'Jl. Kemang Raya, Jakarta Selatan', 'Jakarta Selatan', 'Wajib chiller box 4C', true),
  ('33333333-3333-4333-8333-333333333303', 'PIK', 'JCF Pantai Indah', 'PIC PIK', '021-555-0103', 'Ruko Boulevard PIK, Jakarta Utara', 'Jakarta Utara', 'Akses loading belakang', true),
  ('33333333-3333-4333-8333-333333333304', 'BSD', 'JCF BSD City', 'PIC BSD', '021-555-0104', 'Sektor 1 BSD City, Tangerang Selatan', 'Tangerang Selatan', 'Rute tol siang', true)
on conflict (code) do nothing;

insert into public.products (id, sku, name, category_id, base_unit, minimum_stock, branch_minimum_stock, image_url, sort_order, is_active) values
  ('44444444-4444-4444-8444-444444444401', 'JCF-BC-01', 'Original Basque Cheesecake 16cm', '22222222-2222-4222-8222-222222222201', 'Pcs', 25, 8, '/products/chiffon-extra-cheese.png', 10, true),
  ('44444444-4444-4444-8444-444444444402', 'JCF-BC-02', 'Choco Lava Basque Cheesecake 16cm', '22222222-2222-4222-8222-222222222201', 'Pcs', 20, 6, '/products/brownies-cheese.png', 20, true),
  ('44444444-4444-4444-8444-444444444403', 'JCF-BC-03', 'Matcha Kyoto Basque Cheesecake 16cm', '22222222-2222-4222-8222-222222222201', 'Pcs', 18, 6, '/products/brownies-almond.png', 30, true),
  ('44444444-4444-4444-8444-444444444404', 'JCF-CT-01', 'Classic Baked Cheese Tart', '22222222-2222-4222-8222-222222222202', 'Pcs', 50, 12, '/products/pie-susu.png', 40, true),
  ('44444444-4444-4444-8444-444444444405', 'JCF-CT-02', 'Salted Caramel Cheese Tart', '22222222-2222-4222-8222-222222222202', 'Pcs', 35, 10, '/products/banana-puff-choco-cheese.png', 50, true),
  ('44444444-4444-4444-8444-444444444406', 'JCF-DB-01', 'Tiramisu Cheese Dessert Box', '22222222-2222-4222-8222-222222222203', 'Pcs', 25, 8, '/products/bolen-cheese.jpg', 60, true),
  ('44444444-4444-4444-8444-444444444407', 'JCF-DB-02', 'Lotus Biscoff Cheese Box', '22222222-2222-4222-8222-222222222203', 'Pcs', 25, 8, '/products/bolen-choco-cheese.jpg', 70, true),
  ('44444444-4444-4444-8444-444444444408', 'JCF-SH-01', 'Mini Cheese Assorted Hampers', '22222222-2222-4222-8222-222222222204', 'Pcs', 15, 5, '/products/brownies-chocochips.png', 80, true)
on conflict (sku) do nothing;

-- ============================================================================
-- 10. MASTER PENGIRIM (COURIERS), BAHAN BAKU FIFO, LOT PEMBELIAN, BOM & SO
-- ============================================================================

-- 10.1 Master Pengirim / Kurir (Dropdown PIC Pengirim pada Surat Jalan)
create table if not exists public.couriers (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (length(trim(name)) >= 2),
  phone text,
  vehicle text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 10.2 Master Bahan Baku (Raw Materials) — Valuasi Metode FIFO (IDR)
create table if not exists public.raw_materials (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code = upper(code)),
  name text not null check (length(trim(name)) >= 2),
  category text not null,
  unit text not null check (unit in ('gram', 'ml', 'pcs', 'butir', 'kg', 'liter')),
  current_stock numeric(14, 2) not null default 0,
  minimum_stock numeric(14, 2) not null default 0 check (minimum_stock >= 0),
  avg_unit_cost numeric(14, 2) not null default 0 check (avg_unit_cost >= 0),
  fifo_next_unit_cost numeric(14, 2) not null default 0 check (fifo_next_unit_cost >= 0),
  is_active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Idempotent upgrade guards if raw_materials already existed before FIFO upgrade
alter table public.raw_materials
  add column if not exists fifo_next_unit_cost numeric(14, 2) not null default 0;

-- 10.3 Riwayat Pembelian Bahan Baku (Setiap baris = 1 Lot FIFO; mendukung multi-item batch)
create table if not exists public.raw_material_purchases (
  id uuid primary key default gen_random_uuid(),
  purchase_no text not null unique,
  purchase_batch_ref text,
  raw_material_id uuid not null references public.raw_materials(id) on delete restrict,
  purchase_date date not null,
  supplier_name text,
  qty numeric(14, 2) not null check (qty > 0),
  remaining_qty numeric(14, 2) not null default 0 check (remaining_qty >= 0),
  total_cost_idr numeric(16, 2) not null check (total_cost_idr > 0),
  unit_cost_idr numeric(14, 2) not null check (unit_cost_idr >= 0),
  avg_cost_after_idr numeric(14, 2) not null check (avg_cost_after_idr >= 0),
  notes text,
  pic_name text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.raw_material_purchases
  add column if not exists remaining_qty numeric(14, 2) not null default 0,
  add column if not exists purchase_batch_ref text;

-- 10.4 Resep / Bill of Materials (BOM) per Produk Kue (auto-deduct FIFO saat Produksi)
create table if not exists public.product_recipes (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id) on delete cascade,
  raw_material_id uuid not null references public.raw_materials(id) on delete restrict,
  qty_per_unit numeric(14, 3) not null check (qty_per_unit > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, raw_material_id)
);

-- 10.5 Log Pemakaian Bahan Baku (FIFO Produksi, Manual, Waste & Stock Opname SO)
create table if not exists public.raw_material_usages (
  id uuid primary key default gen_random_uuid(),
  usage_date date not null,
  usage_type text not null check (
    usage_type in (
      'production_auto',
      'production_adjusted',
      'manual_out',
      'waste',
      'adjustment_in',
      'so_loss',
      'so_surplus'
    )
  ),
  production_batch_id uuid references public.production_batches(id) on delete set null,
  batch_no text,
  product_id uuid references public.products(id) on delete set null,
  raw_material_id uuid not null references public.raw_materials(id) on delete restrict,
  qty_used numeric(14, 2) not null,
  good_qty_share numeric(14, 2) not null default 0,
  reject_qty_share numeric(14, 2) not null default 0,
  unit_cost_idr numeric(14, 2) not null default 0,
  total_cost_idr numeric(16, 2) not null default 0,
  reject_cost_idr numeric(16, 2) not null default 0,
  so_variance_idr numeric(16, 2) not null default 0,
  so_system_qty numeric(14, 2),
  so_physical_qty numeric(14, 2),
  fifo_breakdown text,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

alter table public.raw_material_usages
  add column if not exists so_variance_idr numeric(16, 2) not null default 0,
  add column if not exists so_system_qty numeric(14, 2),
  add column if not exists so_physical_qty numeric(14, 2),
  add column if not exists fifo_breakdown text;

-- Indexes untuk performa tinggi pada FIFO Replay, Matriks 1-31 Hari, & Audit Kerugian
create index if not exists idx_rm_purchases_date on public.raw_material_purchases(purchase_date desc);
create index if not exists idx_rm_purchases_fifo on public.raw_material_purchases(raw_material_id, purchase_date asc, created_at asc);
create index if not exists idx_rm_usages_date on public.raw_material_usages(usage_date desc);
create index if not exists idx_rm_usages_mat_date on public.raw_material_usages(raw_material_id, usage_date asc, created_at asc);
create index if not exists idx_rm_usages_batch on public.raw_material_usages(production_batch_id);
create index if not exists idx_rm_usages_type on public.raw_material_usages(usage_type, usage_date desc);
create index if not exists idx_product_recipes_prod on public.product_recipes(product_id);

-- ============================================================================
-- 11. RLS & GRANTS UNTUK COURIERS, BAHAN BAKU FIFO & PRIVASI BIAYA (RP)
-- ============================================================================

alter table public.couriers enable row level security;
alter table public.raw_materials enable row level security;
alter table public.raw_material_purchases enable row level security;
alter table public.product_recipes enable row level security;
alter table public.raw_material_usages enable row level security;

grant all on public.couriers,
  public.raw_materials,
  public.raw_material_purchases,
  public.product_recipes,
  public.raw_material_usages to service_role;

grant select, insert, update, delete on public.couriers,
  public.raw_materials,
  public.raw_material_purchases,
  public.product_recipes,
  public.raw_material_usages to authenticated;

drop policy if exists couriers_select_auth on public.couriers;
create policy couriers_select_auth on public.couriers
  for select to authenticated using (true);

drop policy if exists couriers_write_mgmt on public.couriers;
create policy couriers_write_mgmt on public.couriers
  for all to authenticated
  using (public.has_any_role(array['master','supervisor']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor']::public.app_role[]));

drop policy if exists raw_materials_select_auth on public.raw_materials;
create policy raw_materials_select_auth on public.raw_materials
  for select to authenticated using (true);

drop policy if exists raw_materials_write_staff on public.raw_materials;
create policy raw_materials_write_staff on public.raw_materials
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists product_recipes_select_auth on public.product_recipes;
create policy product_recipes_select_auth on public.product_recipes
  for select to authenticated using (true);

drop policy if exists product_recipes_write_staff on public.product_recipes;
create policy product_recipes_write_staff on public.product_recipes
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

-- Biaya Pembelian & Log Biaya FIFO: Master & Supervisor akses penuh, Admin bisa insert (produksi/SO)
drop policy if exists rm_purchases_select_mgmt on public.raw_material_purchases;
create policy rm_purchases_select_mgmt on public.raw_material_purchases
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists rm_purchases_write_staff on public.raw_material_purchases;
create policy rm_purchases_write_staff on public.raw_material_purchases
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists rm_usages_select_staff on public.raw_material_usages;
create policy rm_usages_select_staff on public.raw_material_usages
  for select to authenticated
  using (public.has_any_role(array['master','supervisor','admin']::public.app_role[]));

drop policy if exists rm_usages_write_staff on public.raw_material_usages;
create policy rm_usages_write_staff on public.raw_material_usages
  for all to authenticated
  using (public.has_any_role(array['master','supervisor','admin','production']::public.app_role[]))
  with check (public.has_any_role(array['master','supervisor','admin','production']::public.app_role[]));

-- ============================================================================
-- 12. SQL REPORTING VIEWS (FIFO STOK, LOT AKTIF, MATRIKS HARIAN, & AUDIT LOSS)
-- ============================================================================

-- 12.1 View Ringkasan Stok & Valuasi Sisa FIFO per Bahan Baku
create or replace view public.v_report_raw_materials_stock
with (security_invoker = true) as
with active_lots as (
  select
    raw_material_id,
    count(*) filter (where remaining_qty > 0) as jumlah_lot_aktif,
    coalesce(sum(remaining_qty * unit_cost_idr) filter (where remaining_qty > 0), 0) as valuasi_lot_fifo_idr
  from public.raw_material_purchases
  group by raw_material_id
)
select
  rm.code as kode_bahan,
  rm.name as nama_bahan_baku,
  rm.category as kategori,
  rm.unit as satuan,
  rm.current_stock as sisa_stok,
  rm.minimum_stock as batas_aman,
  coalesce(nullif(rm.fifo_next_unit_cost, 0), rm.avg_unit_cost) as harga_fifo_berikutnya_idr,
  coalesce(al.jumlah_lot_aktif, 0) as jumlah_lot_fifo_aktif,
  round(
    case
      when coalesce(al.valuasi_lot_fifo_idr, 0) > 0 then al.valuasi_lot_fifo_idr
      else rm.current_stock * rm.avg_unit_cost
    end
  ) as valuasi_sisa_fifo_idr,
  case
    when rm.current_stock < 0 then 'MINUS'
    when rm.current_stock = 0 then 'HABIS'
    when rm.current_stock <= rm.minimum_stock then 'MENIPIS'
    else 'AMAN'
  end as status_stok,
  rm.updated_at as terakhir_diperbarui
from public.raw_materials rm
left join active_lots al on al.raw_material_id = rm.id
where rm.is_active = true
order by rm.code;

-- 12.2 View Antrean Lot FIFO Aktif (Urutan tertua dipakai terlebih dahulu)
create or replace view public.v_report_raw_material_fifo_lots
with (security_invoker = true) as
select
  rm.code as kode_bahan,
  rm.name as nama_bahan_baku,
  rm.unit as satuan,
  p.purchase_no as no_lot_beli,
  p.purchase_date as tanggal_beli,
  p.supplier_name as supplier,
  p.qty as qty_awal,
  p.remaining_qty as sisa_lot_qty,
  p.unit_cost_idr as harga_satuan_idr,
  round(p.remaining_qty * p.unit_cost_idr) as nilai_sisa_lot_idr,
  p.pic_name as pic_pembelian
from public.raw_material_purchases p
join public.raw_materials rm on rm.id = p.raw_material_id
where p.remaining_qty > 0
order by rm.code, p.purchase_date asc, p.created_at asc;

-- 12.3 View Rekap Pemakaian, Reject & Selisih SO Bahan Baku Harian (FIFO)
create or replace view public.v_report_raw_material_usage_daily
with (security_invoker = true) as
select
  u.usage_date as tanggal,
  to_char(u.usage_date, 'YYYY-MM') as bulan,
  extract(day from u.usage_date)::int as tanggal_ke,
  extract(week from u.usage_date)::int as minggu_ke,
  rm.code as kode_bahan,
  rm.name as nama_bahan_baku,
  rm.unit as satuan,
  count(distinct u.production_batch_id) as jumlah_batch,
  coalesce(sum(u.qty_used) filter (where u.usage_type not in ('so_loss', 'so_surplus')), 0) as qty_pakai_produksi,
  round(coalesce(sum(u.total_cost_idr) filter (where u.usage_type not in ('so_loss', 'so_surplus')), 0)) as biaya_pakai_fifo_idr,
  round(coalesce(sum(u.reject_cost_idr), 0)) as loss_reject_qc_idr,
  round(coalesce(sum(u.so_variance_idr) filter (where u.usage_type in ('so_loss', 'so_surplus')), 0)) as selisih_so_idr
from public.raw_material_usages u
join public.raw_materials rm on rm.id = u.raw_material_id
group by u.usage_date, to_char(u.usage_date, 'YYYY-MM'), extract(day from u.usage_date), extract(week from u.usage_date), rm.code, rm.name, rm.unit
order by u.usage_date desc, biaya_pakai_fifo_idr desc;

-- 12.4 View Rekap Bulanan Bahan Baku (Pembelian vs Pemakaian FIFO vs Selisih SO vs Valuasi Sisa)
create or replace view public.v_report_raw_material_usage_monthly
with (security_invoker = true) as
with p_mon as (
  select
    to_char(purchase_date, 'YYYY-MM') as bulan,
    raw_material_id,
    sum(qty) as qty_beli,
    sum(total_cost_idr) as total_beli_idr
  from public.raw_material_purchases
  group by to_char(purchase_date, 'YYYY-MM'), raw_material_id
),
u_mon as (
  select
    to_char(usage_date, 'YYYY-MM') as bulan,
    raw_material_id,
    coalesce(sum(qty_used) filter (where usage_type not in ('so_loss', 'so_surplus')), 0) as qty_pakai,
    coalesce(sum(total_cost_idr) filter (where usage_type not in ('so_loss', 'so_surplus')), 0) as total_pakai_idr,
    coalesce(sum(reject_cost_idr), 0) as total_reject_idr,
    coalesce(sum(so_variance_idr) filter (where usage_type in ('so_loss', 'so_surplus')), 0) as total_so_variance_idr
  from public.raw_material_usages
  group by to_char(usage_date, 'YYYY-MM'), raw_material_id
),
months as (
  select bulan, raw_material_id from p_mon
  union
  select bulan, raw_material_id from u_mon
)
select
  m.bulan,
  rm.code as kode_bahan,
  rm.name as nama_bahan_baku,
  rm.unit as satuan,
  coalesce(p.qty_beli, 0) as qty_pembelian,
  round(coalesce(p.total_beli_idr, 0)) as total_pembelian_idr,
  coalesce(u.qty_pakai, 0) as qty_pemakaian,
  round(coalesce(u.total_pakai_idr, 0)) as total_pemakaian_fifo_idr,
  round(coalesce(u.total_reject_idr, 0)) as total_loss_reject_idr,
  round(coalesce(u.total_so_variance_idr, 0)) as total_selisih_so_idr,
  rm.current_stock as sisa_stok_sekarang,
  round(rm.current_stock * rm.avg_unit_cost) as valuasi_sisa_idr
from months m
join public.raw_materials rm on rm.id = m.raw_material_id
left join p_mon p on p.bulan = m.bulan and p.raw_material_id = m.raw_material_id
left join u_mon u on u.bulan = m.bulan and u.raw_material_id = m.raw_material_id
order by m.bulan desc, rm.code;

-- 12.5 View Audit Kerugian Eksekutif (Khusus Master & Supervisor — Reject QC, Susut Bahan, Hilang/Rusak Cabang & Gudang)
create or replace view public.v_report_executive_loss_audit
with (security_invoker = true) as
with product_bom_hpp as (
  select
    pr.product_id,
    round(sum(pr.qty_per_unit * coalesce(nullif(rm.fifo_next_unit_cost, 0), rm.avg_unit_cost))) as hpp_unit_idr
  from public.product_recipes pr
  join public.raw_materials rm on rm.id = pr.raw_material_id
  group by pr.product_id
)
-- A. Reject QC Produksi (berdasarkan biaya FIFO batch)
select
  pb.production_date as tanggal_kejadian,
  coalesce(pb.production_time, '07:00') || ' WIB' as jam_wib,
  'production_reject'::text as sumber_kode,
  'Reject QC Produksi'::text as kategori_kerugian,
  'Dapur Produksi Pusat'::text as lokasi,
  pb.batch_no as no_referensi,
  p.name as nama_barang_atau_bahan,
  pbi.reject_qty as qty_hilang_atau_reject,
  pbi.unit_snapshot as satuan,
  coalesce(bom.hpp_unit_idr, 0) as hpp_unit_idr,
  round(pbi.reject_qty * coalesce(bom.hpp_unit_idr, 0)) as total_kerugian_idr,
  coalesce(pbi.reject_reason, 'Reject QC') as alasan,
  pb.pic_name_snapshot as pic
from public.production_batch_items pbi
join public.production_batches pb on pb.id = pbi.batch_id
join public.products p on p.id = pbi.product_id
left join product_bom_hpp bom on bom.product_id = pbi.product_id
where pb.status = 'posted' and pbi.reject_qty > 0
  and public.has_any_role(array['master','supervisor']::public.app_role[])

union all

-- B. Susut SO & Waste Bahan Baku (FIFO Lot di tanggal kejadian)
select
  u.usage_date as tanggal_kejadian,
  to_char(u.created_at at time zone 'Asia/Jakarta', 'HH24:MI') || ' WIB' as jam_wib,
  u.usage_type as sumber_kode,
  case when u.usage_type = 'so_loss' then 'Susut SO Bahan Baku' else 'Bahan Baku Rusak / Waste' end as kategori_kerugian,
  'Gudang Bahan Baku Pusat'::text as lokasi,
  coalesce(u.batch_no, upper(u.usage_type)) as no_referensi,
  rm.name as nama_barang_atau_bahan,
  abs(u.qty_used) as qty_hilang_atau_reject,
  rm.unit as satuan,
  u.unit_cost_idr as hpp_unit_idr,
  round(case when u.usage_type = 'so_loss' then abs(u.so_variance_idr) else abs(u.total_cost_idr) end) as total_kerugian_idr,
  coalesce(u.notes, 'Susut / rusak bahan baku') as alasan,
  coalesce(pr.full_name, 'Gudang') as pic
from public.raw_material_usages u
join public.raw_materials rm on rm.id = u.raw_material_id
left join public.profiles pr on pr.user_id = u.created_by
where u.usage_type in ('so_loss', 'waste')
  and public.has_any_role(array['master','supervisor']::public.app_role[])

union all

-- C. Hilang / Rusak / Expired Cabang (HPP Produk Kue)
select
  om.business_date as tanggal_kejadian,
  to_char(om.created_at at time zone 'Asia/Jakarta', 'HH24:MI') || ' WIB' as jam_wib,
  om.movement_type::text as sumber_kode,
  case
    when om.movement_type = 'waste_damage' then 'Rusak / Basi / Expired Cabang'
    when om.movement_type = 'stock_loss' then 'Hilang / Selisih SO Cabang'
    else 'Keluar Lainnya Cabang'
  end as kategori_kerugian,
  o.name || ' (' || o.code || ')' as lokasi,
  coalesce(om.source_ref, 'OUT-LOSS') as no_referensi,
  p.name as nama_barang_atau_bahan,
  abs(om.qty_delta) as qty_hilang_atau_reject,
  om.unit_snapshot as satuan,
  coalesce(bom.hpp_unit_idr, 0) as hpp_unit_idr,
  round(abs(om.qty_delta) * coalesce(bom.hpp_unit_idr, 0)) as total_kerugian_idr,
  coalesce(om.reason, 'Kehilangan / kerusakan cabang') as alasan,
  coalesce(pr.full_name, 'Admin Cabang') as pic
from public.outlet_inventory_movements om
join public.outlets o on o.id = om.outlet_id
join public.products p on p.id = om.product_id
left join product_bom_hpp bom on bom.product_id = om.product_id
left join public.profiles pr on pr.user_id = om.created_by
where om.movement_type in ('stock_loss', 'waste_damage', 'other_out')
  and public.has_any_role(array['master','supervisor']::public.app_role[])

union all

-- D. Koreksi Kurang / Hilang Gudang Besar Pusat
select
  im.business_date as tanggal_kejadian,
  to_char(im.created_at at time zone 'Asia/Jakarta', 'HH24:MI') || ' WIB' as jam_wib,
  'warehouse_loss'::text as sumber_kode,
  'Koreksi Kurang / Hilang Gudang'::text as kategori_kerugian,
  'Gudang Besar Pusat'::text as lokasi,
  coalesce(im.source_ref, 'ADJ-OUT') as no_referensi,
  p.name as nama_barang_atau_bahan,
  abs(im.qty_delta) as qty_hilang_atau_reject,
  im.unit_snapshot as satuan,
  coalesce(bom.hpp_unit_idr, 0) as hpp_unit_idr,
  round(abs(im.qty_delta) * coalesce(bom.hpp_unit_idr, 0)) as total_kerugian_idr,
  coalesce(im.reason, 'Koreksi pengurangan stok gudang') as alasan,
  coalesce(pr.full_name, 'Admin Gudang') as pic
from public.inventory_movements im
join public.products p on p.id = im.product_id
left join product_bom_hpp bom on bom.product_id = im.product_id
left join public.profiles pr on pr.user_id = im.created_by
where im.movement_type = 'adjustment_out'
  and im.source_table = 'manual_adjustment'
  and public.has_any_role(array['master','supervisor']::public.app_role[])

order by tanggal_kejadian desc, jam_wib desc;

grant select on public.v_report_raw_materials_stock,
  public.v_report_raw_material_fifo_lots,
  public.v_report_raw_material_usage_daily,
  public.v_report_raw_material_usage_monthly,
  public.v_report_executive_loss_audit to authenticated, service_role;

-- ============================================================================
-- 13. INITIAL SEED COURIERS & BAHAN BAKU DASAR (IDEMPOTENT)
-- ============================================================================

insert into public.couriers (name, phone, vehicle, notes) values
  ('Arif Hidayat', '0812-5501-0101', 'GranMax Chiller B 9102 JCF', 'Pengirim utama rute Selatan & Pusat'),
  ('Dedi Kurniawan', '0812-5501-0102', 'BlindVan Chiller B 9204 JCF', 'Rute BSD & Tangerang'),
  ('Wahyu Saputra', '0812-5501-0103', 'GranMax Box B 9308 JCF', 'Rute PIK & Utara'),
  ('Raka Pratama', '0812-5501-0104', 'Cadangan / Express', 'Pengiriman darurat & pickup')
on conflict (name) do nothing;

insert into public.raw_materials (code, name, category, unit, current_stock, minimum_stock, avg_unit_cost, fifo_next_unit_cost) values
  ('BB-CC-01', 'Cream Cheese Anchor', 'Dairy & Keju', 'gram', 0, 15000, 145, 145),
  ('BB-WC-01', 'Whipping Cream Dairy', 'Dairy & Keju', 'ml', 0, 10000, 75, 75),
  ('BB-TL-01', 'Telur Ayam Omega', 'Telur & Segar', 'butir', 0, 180, 2500, 2500),
  ('BB-GL-01', 'Gula Kastor Halus', 'Bahan Kering', 'gram', 0, 8000, 19, 19),
  ('BB-TP-01', 'Tepung Terigu Protein Rendah', 'Bahan Kering', 'gram', 0, 6000, 15, 15),
  ('BB-CH-01', 'Dark Couverture Chocolate 54%', 'Cokelat & Perisa', 'gram', 0, 4000, 190, 190),
  ('BB-MT-01', 'Kyoto Ceremonial Matcha Powder', 'Cokelat & Perisa', 'gram', 0, 800, 700, 700),
  ('BB-TS-01', 'Tart Shell Butter Premix', 'Pastry & Crust', 'pcs', 0, 120, 3000, 3000),
  ('BB-LB-01', 'Lotus Biscoff Spread & Crumb', 'Cokelat & Perisa', 'gram', 0, 2000, 160, 160),
  ('BB-BX-01', 'Exclusive Box Kemasan JCF', 'Kemasan', 'pcs', 0, 150, 4000, 4000)
on conflict (code) do nothing;
