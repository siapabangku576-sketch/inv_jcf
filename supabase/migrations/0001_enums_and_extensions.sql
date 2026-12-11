-- Migration 0001: Extensions & Enums for CheeseOps (Jakarta Cheese Factory)
-- Business Timezone: Asia/Jakarta (stored in UTC timestamptz)

create extension if not exists pgcrypto;

do $$ begin
  create type public.app_role as enum (
    'admin', 'supervisor', 'production', 'warehouse', 'shipping', 'viewer'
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
