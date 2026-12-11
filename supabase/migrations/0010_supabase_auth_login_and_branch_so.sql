-- Migration 0010: Incremental Supabase Auth (Email/Username Login), Stock Allocations,
-- Report Download History, Supervisor Branch Account RLS, and Master Bootstrap Helper.
-- (For brand-new Supabase projects, run supabase/full_schema.sql in one step instead.)

alter table public.profiles
  add column if not exists email text,
  add column if not exists username text,
  add column if not exists approval_status text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
  add column if not exists requested_role text,
  add column if not exists rejection_reason text;

create unique index if not exists idx_profiles_email_lower
  on public.profiles (lower(email))
  where email is not null;

create unique index if not exists idx_profiles_username_lower
  on public.profiles (lower(username))
  where username is not null;

update public.profiles p
set
  email = coalesce(p.email, lower(u.email)),
  username = coalesce(p.username, split_part(lower(u.email), '@', 1))
from auth.users u
where u.id = p.user_id and (p.email is null or p.username is null);

alter table public.orders
  add column if not exists order_source text not null default 'central'
    check (order_source in ('central', 'branch'));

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

grant execute on function public.resolve_login_email(text) to anon, authenticated;

-- Ensure Supabase service_role retains full access on public schema
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

alter table public.stock_allocations enable row level security;
alter table public.report_download_history enable row level security;

drop policy if exists user_roles_insert_master_or_supervisor_branch on public.user_roles;
create policy user_roles_insert_master_or_supervisor_branch on public.user_roles
  for insert to authenticated
  with check (
    public.has_any_role(array['master']::public.app_role[])
    or (public.has_any_role(array['supervisor']::public.app_role[]) and role = 'outlet')
  );
