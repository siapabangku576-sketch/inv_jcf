-- Synthetic Demo Seed Data for CheeseOps (Jakarta Cheese Factory)
-- IMPORTANT: Contains ONLY synthetic / placeholder names, addresses, and phone numbers (555-xxxx).
-- NEVER use real customer PII in development or staging environments.

-- Note: Run after creating an initial admin auth.users record in Supabase Auth
-- Replace :admin_uid with your invited admin UUID when applying manually to staging.

do $$
declare
  v_admin_uid uuid;
  v_cat_cheesecake uuid;
  v_cat_tart uuid;
  v_cat_box uuid;
  v_cat_seasonal uuid;
begin
  select id into v_admin_uid from auth.users order by created_at asc limit 1;
  if v_admin_uid is null then
    raise notice 'Belum ada user di auth.users; lewati seed SQL dan gunakan skrip provisioning admin.';
    return;
  end if;

  insert into public.profiles(user_id, full_name, is_active)
  values (v_admin_uid, 'Admin Operasional JCF', true)
  on conflict (user_id) do nothing;

  insert into public.user_roles(user_id, role, granted_by)
  values (v_admin_uid, 'admin', v_admin_uid)
  on conflict do nothing;

  insert into public.product_categories(name) values
    ('Basque Cheesecake'),
    ('Cheese Tart'),
    ('Dessert Box'),
    ('Seasonal & Hampers')
  on conflict (name) do nothing;

  select id into v_cat_cheesecake from public.product_categories where name = 'Basque Cheesecake';
  select id into v_cat_tart from public.product_categories where name = 'Cheese Tart';
  select id into v_cat_box from public.product_categories where name = 'Dessert Box';
  select id into v_cat_seasonal from public.product_categories where name = 'Seasonal & Hampers';

  insert into public.outlets(code, name, contact_name, phone, address, area, notes, created_by) values
    ('CNDT', 'JCF Condet Central', 'PIC Demo Condet', '021-555-0101', 'Jl. Contoh Operasional No. 10, Jakarta Timur', 'Jakarta Timur', 'Pengiriman pagi sebelum jam 10:00 WIB', v_admin_uid),
    ('KMG',  'JCF Kemang Raya',   'PIC Demo Kemang', '021-555-0102', 'Jl. Contoh Selatan No. 22, Jakarta Selatan', 'Jakarta Selatan', 'Gunakan chiller box khusus', v_admin_uid),
    ('PIK',  'JCF Pantai Indah',  'PIC Demo PIK',    '021-555-0103', 'Ruko Contoh Boulevard Blok B-05, Jakarta Utara', 'Jakarta Utara', 'Area parkir loading belakang', v_admin_uid),
    ('BSD',  'JCF BSD City',      'PIC Demo BSD',    '021-555-0104', 'Jl. Contoh Raya Sektor 1, Tangerang Selatan', 'Tangerang Selatan', 'Rute tol siang', v_admin_uid),
    ('BKS',  'JCF Bekasi Barat',  'PIC Demo Bekasi', '021-555-0105', 'Jl. Contoh Patriot No. 88, Bekasi', 'Bekasi', 'Outlet cabang timur', v_admin_uid)
  on conflict (code) do nothing;

  insert into public.products(sku, name, category_id, base_unit, minimum_stock, sort_order, created_by) values
    ('JCF-BC-01', 'Original Basque Cheesecake 16cm', v_cat_cheesecake, 'Pcs', 25, 10, v_admin_uid),
    ('JCF-BC-02', 'Choco Lava Basque Cheesecake 16cm', v_cat_cheesecake, 'Pcs', 20, 20, v_admin_uid),
    ('JCF-BC-03', 'Matcha Kyoto Basque Cheesecake 16cm', v_cat_cheesecake, 'Pcs', 15, 30, v_admin_uid),
    ('JCF-CT-01', 'Classic Baked Cheese Tart', v_cat_tart, 'Pcs', 60, 40, v_admin_uid),
    ('JCF-CT-02', 'Salted Caramel Cheese Tart', v_cat_tart, 'Pcs', 40, 50, v_admin_uid),
    ('JCF-DB-01', 'Tiramisu Cheese Dessert Box', v_cat_box, 'Pcs', 30, 60, v_admin_uid),
    ('JCF-DB-02', 'Lotus Biscoff Cheese Box', v_cat_box, 'Pcs', 30, 70, v_admin_uid),
    ('JCF-SH-01', 'Mini Cheese Assorted Hampers', v_cat_seasonal, 'Pcs', 15, 80, v_admin_uid)
  on conflict (sku) do nothing;
end $$;
