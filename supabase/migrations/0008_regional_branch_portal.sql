-- 0008_regional_branch_portal.sql
-- Adds per-region/per-branch login accounts (role 'outlet'), branch-level store inventory ledger,
-- daily sales & non-sale shrinkage tracking, and Master/Supervisor multi-branch visibility.

-- 1. Extend app_role enum with 'outlet' (Cabang / Toko Daerah)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'app_role' AND e.enumlabel = 'outlet'
  ) THEN
    ALTER TYPE public.app_role ADD VALUE 'outlet';
  END IF;
END$$;

-- 2. Bind regional branch users to their assigned outlet_id
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS outlet_id uuid REFERENCES public.outlets(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_profiles_outlet_id ON public.profiles(outlet_id);

-- 3. Create append-only per-store inventory movements ledger
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'outlet_movement_type') THEN
    CREATE TYPE public.outlet_movement_type AS ENUM (
      'opening_store',
      'receive_shipment',
      'daily_sale',
      'waste_damage',
      'internal_use',
      'stock_loss',
      'other_out',
      'adjustment_in'
    );
  END IF;
END$$;

CREATE TABLE IF NOT EXISTS public.outlet_inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  outlet_id uuid NOT NULL REFERENCES public.outlets(id) ON DELETE RESTRICT,
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  movement_type public.outlet_movement_type NOT NULL,
  qty_delta numeric(14, 3) NOT NULL CHECK (qty_delta <> 0),
  unit_snapshot text NOT NULL,
  business_date date NOT NULL,
  source_ref text,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES public.profiles(user_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_outlet_inv_mov_outlet_product
  ON public.outlet_inventory_movements(outlet_id, product_id);
CREATE INDEX IF NOT EXISTS idx_outlet_inv_mov_outlet_date
  ON public.outlet_inventory_movements(outlet_id, business_date DESC);

-- Prevent mutation / deletion on append-only branch inventory ledger
CREATE OR REPLACE FUNCTION public.prevent_outlet_movement_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'outlet_inventory_movements is append-only; use adjustment_in/other_out instead';
END;
$$;

DROP TRIGGER IF EXISTS trg_outlet_inv_mov_no_update ON public.outlet_inventory_movements;
CREATE TRIGGER trg_outlet_inv_mov_no_update
  BEFORE UPDATE OR DELETE ON public.outlet_inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_outlet_movement_mutation();

-- 4. Row-Level Security for per-branch isolation + Master/Supervisor full view
ALTER TABLE public.outlet_inventory_movements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS outlet_inv_mov_select ON public.outlet_inventory_movements;
CREATE POLICY outlet_inv_mov_select ON public.outlet_inventory_movements
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role IN ('master', 'supervisor')
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid() AND p.outlet_id = outlet_inventory_movements.outlet_id
    )
  );

DROP POLICY IF EXISTS outlet_inv_mov_insert ON public.outlet_inventory_movements;
CREATE POLICY outlet_inv_mov_insert ON public.outlet_inventory_movements
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role IN ('master', 'supervisor')
    )
    OR EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid() AND p.outlet_id = outlet_inventory_movements.outlet_id
    )
  );

-- 5. Convenience view for live store balances per outlet & product
CREATE OR REPLACE VIEW public.v_outlet_inventory_balances AS
SELECT
  o.id AS outlet_id,
  o.code AS outlet_code,
  o.name AS outlet_name,
  p.id AS product_id,
  p.sku,
  p.name AS product_name,
  p.base_unit,
  COALESCE(SUM(m.qty_delta), 0)::numeric(14, 3) AS on_hand
FROM public.outlets o
CROSS JOIN public.products p
LEFT JOIN public.outlet_inventory_movements m
  ON m.outlet_id = o.id AND m.product_id = p.id
WHERE o.is_active = true AND p.is_active = true
GROUP BY o.id, o.code, o.name, p.id, p.sku, p.name, p.base_unit;
