-- 0009_erp_wms_enhancements.sql
-- Adds production_time (WIB HH:mm) on production_batches, per-item safety stock (branch_minimum_stock)
-- and product image_url on products, plus updated_by PIC tracking on products & outlets.

ALTER TABLE public.production_batches
  ADD COLUMN IF NOT EXISTS production_time text NOT NULL DEFAULT '07:00'
  CHECK (production_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS branch_minimum_stock numeric(14, 3) NOT NULL DEFAULT 5 CHECK (branch_minimum_stock >= 0),
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES public.profiles(user_id) ON DELETE RESTRICT;

ALTER TABLE public.outlets
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES public.profiles(user_id) ON DELETE RESTRICT;
