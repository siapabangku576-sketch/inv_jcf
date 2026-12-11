-- Migration 0005: Transactional Server RPCs (Row-Locked, Idempotent, Role-Checked, Audited)
-- All functions set search_path = pg_catalog, public and verify auth.uid() + active roles inside.

-- Helper: Roman numerals for month (1..12)
create or replace function public.month_to_roman(p_month int)
returns text
language sql
immutable
set search_path = pg_catalog, public
as $$
  select (array['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'])[p_month];
$$;

-- Helper: Locked atomic document counter increment
create or replace function public.next_document_number(
  p_doc_type public.document_type,
  p_business_date date,
  p_outlet_id uuid default null
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_period_month date := date_trunc('month', p_business_date)::date;
  v_month int := extract(month from p_business_date)::int;
  v_year int := extract(year from p_business_date)::int;
  v_outlet_code text := '';
  v_key text;
  v_next_val int;
  v_pattern text;
begin
  if p_doc_type = 'PO' then
    if p_outlet_id is null then
      raise exception 'outlet_id wajib untuk penomoran PO';
    end if;
    select code into v_outlet_code from public.outlets where id = p_outlet_id;
    if v_outlet_code is null then
      raise exception 'Outlet tidak ditemukan';
    end if;
    v_key := format('PO:%s:%s', p_outlet_id, to_char(v_period_month, 'YYYY-MM'));
    select po_pattern into v_pattern from public.app_settings where id = 1;
  else
    v_key := format('SJ:%s', to_char(v_period_month, 'YYYY-MM'));
    select sj_pattern into v_pattern from public.app_settings where id = 1;
  end if;

  insert into public.document_counters(counter_key, document_type, period_month, outlet_id, last_value)
  values (v_key, p_doc_type, v_period_month, case when p_doc_type = 'PO' then p_outlet_id else null end, 0)
  on conflict (counter_key) do nothing;

  select last_value + 1 into v_next_val
  from public.document_counters
  where counter_key = v_key
  for update;

  update public.document_counters
  set last_value = v_next_val, updated_at = now()
  where counter_key = v_key;

  return replace(
    replace(
      replace(
        replace(
          replace(v_pattern, '{KODE_OUTLET}', v_outlet_code),
          '{NNNN}', lpad(v_next_val::text, 4, '0')
        ),
        '{NNN}', lpad(v_next_val::text, 3, '0')
      ),
      '{ROMAWI_BULAN}', public.month_to_roman(v_month)
    ),
    '{TAHUN}', v_year::text
  );
end;
$$;

revoke all on function public.next_document_number(public.document_type, date, uuid) from public, anon, authenticated;

-- Helper: Internal audit writer
create or replace function public.write_audit_log(
  p_action text,
  p_entity_table text,
  p_entity_id text,
  p_before jsonb default null,
  p_after jsonb default null,
  p_reason text default null,
  p_request_id text default null
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.audit_logs(
    actor_user_id, actor_role_snapshot, action, entity_table, entity_id,
    request_id, before_data, after_data, reason
  )
  values (
    auth.uid(),
    public.current_roles_text(),
    p_action,
    p_entity_table,
    p_entity_id,
    p_request_id,
    p_before,
    p_after,
    p_reason
  );
end;
$$;

revoke all on function public.write_audit_log(text, text, text, jsonb, jsonb, text, text) from public, anon, authenticated;

-- 1. create_order
create or replace function public.create_order(
  p_outlet_id uuid,
  p_order_date date,
  p_requested_delivery_date date,
  p_notes text,
  p_items jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_outlet record;
  v_order_id uuid;
  v_order_no text;
  v_item jsonb;
  v_product record;
  v_resp jsonb;
begin
  if not public.has_any_role(array['admin','supervisor']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin atau supervisor yang dapat membuat PO';
  end if;

  if p_idempotency_key is not null then
    select response into v_existing
    from public.idempotency_requests
    where actor_user_id = v_uid and idempotency_key = p_idempotency_key and expires_at > now();
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  select * into v_outlet from public.outlets where id = p_outlet_id;
  if v_outlet is null or not v_outlet.is_active then
    raise exception 'Outlet tidak ditemukan atau sudah nonaktif';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'Minimal 1 item produk diperlukan';
  end if;

  v_order_no := public.next_document_number('PO', p_order_date, p_outlet_id);

  insert into public.orders(order_no, outlet_id, order_date, requested_delivery_date, notes, created_by)
  values (v_order_no, p_outlet_id, p_order_date, p_requested_delivery_date, p_notes, v_uid)
  returning id into v_order_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    if v_product is null or not v_product.is_active then
      raise exception 'Produk tidak ditemukan atau nonaktif';
    end if;
    if ((v_item->>'ordered_qty')::numeric) <= 0 then
      raise exception 'Qty pesanan harus lebih dari 0';
    end if;
    insert into public.order_items(order_id, product_id, ordered_qty, unit_snapshot, notes)
    values (
      v_order_id,
      v_product.id,
      (v_item->>'ordered_qty')::numeric(14,3),
      v_product.base_unit,
      v_item->>'notes'
    );
  end loop;

  v_resp := jsonb_build_object('id', v_order_id, 'order_no', v_order_no);

  perform public.write_audit_log('create_order', 'orders', v_order_id::text, null, v_resp, p_notes);

  if p_idempotency_key is not null then
    insert into public.idempotency_requests(actor_user_id, idempotency_key, operation, response, expires_at)
    values (v_uid, p_idempotency_key, 'create_order', v_resp, now() + interval '24 hours')
    on conflict (actor_user_id, idempotency_key) do nothing;
  end if;

  return v_resp;
end;
$$;

-- 2. cancel_order
create or replace function public.cancel_order(
  p_order_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_order record;
  v_shipped numeric;
begin
  if not public.has_any_role(array['admin','supervisor']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin atau supervisor yang dapat membatalkan PO';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Alasan pembatalan wajib minimal 5 karakter';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if v_order is null then
    raise exception 'PO tidak ditemukan';
  end if;
  if v_order.cancelled_at is not null then
    raise exception 'PO sudah dibatalkan sebelumnya';
  end if;

  select coalesce(sum(si.qty), 0) into v_shipped
  from public.shipment_items si
  join public.shipments s on s.id = si.shipment_id
  where si.order_id = p_order_id and s.status in ('dispatched', 'delivered');

  if v_shipped > 0 then
    raise exception 'PO yang sudah memiliki pengiriman tidak dapat dibatalkan; gunakan alur retur/penyesuaian';
  end if;

  update public.orders
  set cancelled_at = now(), cancelled_by = v_uid, cancellation_reason = trim(p_reason)
  where id = p_order_id;

  perform public.write_audit_log(
    'cancel_order', 'orders', p_order_id::text,
    jsonb_build_object('order_no', v_order.order_no, 'cancelled_at', null),
    jsonb_build_object('order_no', v_order.order_no, 'cancelled_at', now(), 'reason', trim(p_reason)),
    trim(p_reason)
  );

  return jsonb_build_object('id', p_order_id, 'status', 'Dibatalkan');
end;
$$;

-- 3. post_production_batch
create or replace function public.post_production_batch(
  p_production_date date,
  p_pic_name text,
  p_notes text,
  p_items jsonb,
  p_allocations jsonb default '[]'::jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_batch_id uuid;
  v_batch_no text;
  v_item jsonb;
  v_alloc jsonb;
  v_product record;
  v_batch_item_id uuid;
  v_good_qty numeric(14,3);
  v_reject_qty numeric(14,3);
  v_alloc_sum numeric(14,3);
  v_order_item record;
  v_already_alloc numeric(14,3);
  v_resp jsonb;
begin
  if not public.has_any_role(array['admin','supervisor','production']::public.app_role[]) then
    raise exception 'Akses ditolak: role tidak diizinkan mencatat produksi';
  end if;

  if p_idempotency_key is not null then
    select response into v_existing
    from public.idempotency_requests
    where actor_user_id = v_uid and idempotency_key = p_idempotency_key and expires_at > now();
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  v_batch_no := format('PRD/%s/%s', to_char(p_production_date, 'YYYYMMDD'), upper(substr(gen_random_uuid()::text, 1, 6)));

  insert into public.production_batches(
    batch_no, production_date, pic_user_id, pic_name_snapshot, status, notes, posted_at, posted_by, created_by
  )
  values (
    v_batch_no, p_production_date, v_uid, trim(p_pic_name), 'posted', p_notes, now(), v_uid, v_uid
  )
  returning id into v_batch_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    if v_product is null or not v_product.is_active then
      raise exception 'Produk tidak ditemukan atau nonaktif';
    end if;

    v_good_qty := (v_item->>'good_qty')::numeric(14,3);
    v_reject_qty := coalesce((v_item->>'reject_qty')::numeric(14,3), 0);

    insert into public.production_batch_items(
      batch_id, product_id, good_qty, reject_qty, reject_reason, unit_snapshot, notes
    )
    values (
      v_batch_id, v_product.id, v_good_qty, v_reject_qty,
      v_item->>'reject_reason', v_product.base_unit, v_item->>'notes'
    )
    returning id into v_batch_item_id;

    -- ONLY good_qty adds to inventory ledger (never reject_qty)
    if v_good_qty > 0 then
      insert into public.inventory_movements(
        product_id, movement_type, qty_delta, unit_snapshot, business_date,
        source_table, source_id, reason, created_by
      )
      values (
        v_product.id, 'production_good', v_good_qty, v_product.base_unit, p_production_date,
        'production_batches', v_batch_id, coalesce(p_notes, 'Hasil produksi bagus ' || v_batch_no), v_uid
      );
    end if;
  end loop;

  -- Process allocations with row-level locks on order_items
  for v_alloc in select * from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) loop
    select pbi.id, pbi.good_qty into v_batch_item_id, v_good_qty
    from public.production_batch_items pbi
    where pbi.batch_id = v_batch_id and pbi.product_id = (v_alloc->>'product_id')::uuid
    for update;

    if v_batch_item_id is null then
      raise exception 'Alokasi merujuk produk yang tidak ada pada batch ini';
    end if;

    select oi.* into v_order_item
    from public.order_items oi
    join public.orders o on o.id = oi.order_id
    where oi.id = (v_alloc->>'order_item_id')::uuid
      and oi.order_id = (v_alloc->>'order_id')::uuid
      and oi.product_id = (v_alloc->>'product_id')::uuid
      and o.cancelled_at is null
    for update of oi;

    if v_order_item is null then
      raise exception 'Baris PO tidak ditemukan atau PO sudah dibatalkan';
    end if;

    select coalesce(sum(qty), 0) into v_alloc_sum
    from public.production_allocations
    where batch_item_id = v_batch_item_id;

    if v_alloc_sum + (v_alloc->>'qty')::numeric(14,3) > v_good_qty then
      raise exception 'Total alokasi melebihi hasil produksi bagus pada batch ini';
    end if;

    select coalesce(sum(pa.qty), 0) into v_already_alloc
    from public.production_allocations pa
    join public.production_batch_items pbi on pbi.id = pa.batch_item_id
    join public.production_batches pb on pb.id = pbi.batch_id
    where pa.order_item_id = v_order_item.id and pb.status = 'posted';

    if v_already_alloc + (v_alloc->>'qty')::numeric(14,3) > v_order_item.ordered_qty then
      raise exception 'Alokasi melebihi sisa kebutuhan produksi pada PO';
    end if;

    insert into public.production_allocations(
      batch_item_id, product_id, order_item_id, order_id, qty, created_by
    )
    values (
      v_batch_item_id, v_order_item.product_id, v_order_item.id, v_order_item.order_id,
      (v_alloc->>'qty')::numeric(14,3), v_uid
    );
  end loop;

  v_resp := jsonb_build_object('id', v_batch_id, 'batch_no', v_batch_no, 'status', 'posted');
  perform public.write_audit_log('post_production_batch', 'production_batches', v_batch_id::text, null, v_resp, p_notes);

  if p_idempotency_key is not null then
    insert into public.idempotency_requests(actor_user_id, idempotency_key, operation, response, expires_at)
    values (v_uid, p_idempotency_key, 'post_production_batch', v_resp, now() + interval '24 hours')
    on conflict (actor_user_id, idempotency_key) do nothing;
  end if;

  return v_resp;
end;
$$;

-- 4. create_shipment_draft
create or replace function public.create_shipment_draft(
  p_outlet_id uuid,
  p_shipment_date date,
  p_pic_name text,
  p_additional_notes text,
  p_items jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_shipment_id uuid;
  v_shipment_no text;
  v_item jsonb;
  v_order record;
  v_oi record;
  v_resp jsonb;
begin
  if not public.has_any_role(array['admin','supervisor','shipping','warehouse']::public.app_role[]) then
    raise exception 'Akses ditolak: role tidak diizinkan membuat draft SJ';
  end if;

  if p_idempotency_key is not null then
    select response into v_existing
    from public.idempotency_requests
    where actor_user_id = v_uid and idempotency_key = p_idempotency_key and expires_at > now();
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  v_shipment_no := public.next_document_number('SJ', p_shipment_date, null);

  insert into public.shipments(
    shipment_no, outlet_id, shipment_date, status, pic_user_id, pic_name_snapshot, additional_notes, created_by
  )
  values (
    v_shipment_no, p_outlet_id, p_shipment_date, 'draft', v_uid, trim(p_pic_name), p_additional_notes, v_uid
  )
  returning id into v_shipment_id;

  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_order from public.orders where id = (v_item->>'order_id')::uuid;
    if v_order is null or v_order.cancelled_at is not null then
      raise exception 'PO tidak ditemukan atau sudah dibatalkan';
    end if;
    if v_order.outlet_id <> p_outlet_id then
      raise exception 'Semua PO dalam satu Surat Jalan harus berasal dari outlet tujuan yang sama';
    end if;

    insert into public.shipment_orders(shipment_id, order_id, outlet_id)
    values (v_shipment_id, v_order.id, p_outlet_id)
    on conflict (shipment_id, order_id) do nothing;

    select * into v_oi from public.order_items
    where id = (v_item->>'order_item_id')::uuid and order_id = v_order.id;

    if v_oi is null then
      raise exception 'Baris PO tidak valid';
    end if;

    insert into public.shipment_items(
      shipment_id, order_id, order_item_id, product_id, qty, unit_snapshot
    )
    values (
      v_shipment_id, v_order.id, v_oi.id, v_oi.product_id,
      (v_item->>'qty')::numeric(14,3), v_oi.unit_snapshot
    );
  end loop;

  v_resp := jsonb_build_object('id', v_shipment_id, 'shipment_no', v_shipment_no, 'status', 'draft');
  perform public.write_audit_log('create_shipment_draft', 'shipments', v_shipment_id::text, null, v_resp, p_additional_notes);

  if p_idempotency_key is not null then
    insert into public.idempotency_requests(actor_user_id, idempotency_key, operation, response, expires_at)
    values (v_uid, p_idempotency_key, 'create_shipment_draft', v_resp, now() + interval '24 hours')
    on conflict (actor_user_id, idempotency_key) do nothing;
  end if;

  return v_resp;
end;
$$;

-- 5. dispatch_shipment (consistent locking order: shipment -> order_items -> products)
create or replace function public.dispatch_shipment(
  p_shipment_id uuid,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_ship record;
  v_line record;
  v_prod record;
  v_on_hand numeric(14,3);
  v_alloc numeric(14,3);
  v_shipped numeric(14,3);
  v_rem_ship numeric(14,3);
  v_resp jsonb;
begin
  if not public.has_any_role(array['admin','supervisor','shipping']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin, supervisor, atau pengiriman yang dapat dispatch SJ';
  end if;

  if p_idempotency_key is not null then
    select response into v_existing
    from public.idempotency_requests
    where actor_user_id = v_uid and idempotency_key = p_idempotency_key and expires_at > now();
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  select * into v_ship from public.shipments where id = p_shipment_id for update;
  if v_ship is null then
    raise exception 'Surat jalan tidak ditemukan';
  end if;
  if v_ship.status <> 'draft' then
    raise exception 'Hanya Surat Jalan berstatus draft yang dapat di-dispatch (status saat ini: %)', v_ship.status;
  end if;

  -- Lock products in deterministic order to prevent deadlocks and negative stock races
  for v_prod in
    select si.product_id, sum(si.qty) as req_qty, max(si.unit_snapshot) as unit_snapshot
    from public.shipment_items si
    where si.shipment_id = p_shipment_id
    group by si.product_id
    order by si.product_id
  loop
    perform 1 from public.products where id = v_prod.product_id for update;

    select coalesce(sum(qty_delta), 0) into v_on_hand
    from public.inventory_movements
    where product_id = v_prod.product_id;

    if v_on_hand < v_prod.req_qty then
      raise exception 'Stok tidak mencukupi untuk produk % (saldo: %, diminta: %)',
        v_prod.product_id, v_on_hand, v_prod.req_qty;
    end if;
  end loop;

  -- Validate each shipment item against PO allocation & remaining ship qty
  for v_line in
    select si.* from public.shipment_items si
    where si.shipment_id = p_shipment_id
    order by si.order_item_id
  loop
    perform 1 from public.order_items where id = v_line.order_item_id for update;

    select coalesce(sum(pa.qty), 0) into v_alloc
    from public.production_allocations pa
    join public.production_batch_items pbi on pbi.id = pa.batch_item_id
    join public.production_batches pb on pb.id = pbi.batch_id
    where pa.order_item_id = v_line.order_item_id and pb.status = 'posted';

    select coalesce(sum(si2.qty), 0) into v_shipped
    from public.shipment_items si2
    join public.shipments s2 on s2.id = si2.shipment_id
    where si2.order_item_id = v_line.order_item_id and s2.status in ('dispatched', 'delivered');

    v_rem_ship := greatest(v_alloc - v_shipped, 0);
    if v_line.qty > v_rem_ship then
      raise exception 'Qty kirim (%) melebihi sisa alokasi yang siap dikirim (%) pada baris PO',
        v_line.qty, v_rem_ship;
    end if;
  end loop;

  -- Update status & record single negative movement per product for this shipment
  update public.shipments
  set status = 'dispatched', dispatched_at = now(), dispatched_by = v_uid
  where id = p_shipment_id;

  for v_prod in
    select si.product_id, sum(si.qty) as req_qty, max(si.unit_snapshot) as unit_snapshot
    from public.shipment_items si
    where si.shipment_id = p_shipment_id
    group by si.product_id
    order by si.product_id
  loop
    insert into public.inventory_movements(
      product_id, movement_type, qty_delta, unit_snapshot, business_date,
      source_table, source_id, reason, created_by
    )
    values (
      v_prod.product_id, 'shipment', -v_prod.req_qty, v_prod.unit_snapshot, v_ship.shipment_date,
      'shipments', p_shipment_id, 'Dispatch ' || v_ship.shipment_no, v_uid
    );
  end loop;

  v_resp := jsonb_build_object('id', p_shipment_id, 'shipment_no', v_ship.shipment_no, 'status', 'dispatched');
  perform public.write_audit_log('dispatch_shipment', 'shipments', p_shipment_id::text,
    jsonb_build_object('status', 'draft'), v_resp, null);

  if p_idempotency_key is not null then
    insert into public.idempotency_requests(actor_user_id, idempotency_key, operation, response, expires_at)
    values (v_uid, p_idempotency_key, 'dispatch_shipment', v_resp, now() + interval '24 hours')
    on conflict (actor_user_id, idempotency_key) do nothing;
  end if;

  return v_resp;
end;
$$;

-- 6. mark_shipment_delivered
create or replace function public.mark_shipment_delivered(
  p_shipment_id uuid,
  p_received_by_name text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ship record;
begin
  if not public.has_any_role(array['admin','supervisor','shipping']::public.app_role[]) then
    raise exception 'Akses ditolak';
  end if;
  if length(trim(coalesce(p_received_by_name, ''))) < 2 then
    raise exception 'Nama penerima wajib diisi';
  end if;

  select * into v_ship from public.shipments where id = p_shipment_id for update;
  if v_ship is null or v_ship.status <> 'dispatched' then
    raise exception 'Hanya Surat Jalan berstatus dispatched yang dapat ditandai terkirim';
  end if;

  update public.shipments
  set status = 'delivered', delivered_at = now(), received_by_name = trim(p_received_by_name)
  where id = p_shipment_id;

  perform public.write_audit_log('mark_shipment_delivered', 'shipments', p_shipment_id::text,
    jsonb_build_object('status', 'dispatched'),
    jsonb_build_object('status', 'delivered', 'received_by_name', trim(p_received_by_name)), null);

  return jsonb_build_object('id', p_shipment_id, 'status', 'delivered');
end;
$$;

-- 7. adjust_inventory
create or replace function public.adjust_inventory(
  p_product_id uuid,
  p_business_date date,
  p_qty_delta numeric(14,3),
  p_reason text,
  p_reverses_movement_id uuid default null,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing jsonb;
  v_product record;
  v_threshold numeric(14,3);
  v_on_hand numeric(14,3);
  v_new_balance numeric(14,3);
  v_mov_type public.inventory_movement_type;
  v_mov_id uuid;
  v_source_id uuid := gen_random_uuid();
  v_resp jsonb;
begin
  if not public.has_any_role(array['admin','supervisor','warehouse']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin, supervisor, atau gudang yang dapat melakukan adjustment stok';
  end if;
  if p_qty_delta = 0 then
    raise exception 'Qty adjustment tidak boleh 0';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Alasan adjustment wajib minimal 5 karakter';
  end if;

  select adjustment_approval_threshold into v_threshold from public.app_settings where id = 1;
  if abs(p_qty_delta) > v_threshold and not public.has_any_role(array['admin','supervisor']::public.app_role[]) then
    raise exception 'Adjustment melebihi ambang batas (%) memerlukan persetujuan supervisor atau admin', v_threshold;
  end if;

  if p_idempotency_key is not null then
    select response into v_existing
    from public.idempotency_requests
    where actor_user_id = v_uid and idempotency_key = p_idempotency_key and expires_at > now();
    if v_existing is not null then
      return v_existing;
    end if;
  end if;

  select * into v_product from public.products where id = p_product_id for update;
  if v_product is null then
    raise exception 'Produk tidak ditemukan';
  end if;

  select coalesce(sum(qty_delta), 0) into v_on_hand
  from public.inventory_movements
  where product_id = p_product_id;

  v_new_balance := v_on_hand + p_qty_delta;
  if v_new_balance < 0 then
    raise exception 'Adjustment ditolak: stok tidak boleh negatif (saldo saat ini: %, delta: %)', v_on_hand, p_qty_delta;
  end if;

  v_mov_type := case
    when p_reverses_movement_id is not null then 'correction'::public.inventory_movement_type
    when p_qty_delta > 0 then 'adjustment_in'::public.inventory_movement_type
    else 'adjustment_out'::public.inventory_movement_type
  end;

  insert into public.inventory_movements(
    product_id, movement_type, qty_delta, unit_snapshot, business_date,
    source_table, source_id, reason, created_by, reverses_movement_id
  )
  values (
    p_product_id, v_mov_type, p_qty_delta, v_product.base_unit, p_business_date,
    'manual_adjustment', v_source_id, trim(p_reason), v_uid, p_reverses_movement_id
  )
  returning id into v_mov_id;

  v_resp := jsonb_build_object(
    'movement_id', v_mov_id,
    'before_balance', v_on_hand,
    'after_balance', v_new_balance,
    'qty_delta', p_qty_delta
  );

  perform public.write_audit_log(
    'adjust_inventory', 'inventory_movements', v_mov_id::text,
    jsonb_build_object('on_hand', v_on_hand),
    jsonb_build_object('on_hand', v_new_balance, 'qty_delta', p_qty_delta, 'reverses_movement_id', p_reverses_movement_id),
    trim(p_reason)
  );

  if p_idempotency_key is not null then
    insert into public.idempotency_requests(actor_user_id, idempotency_key, operation, response, expires_at)
    values (v_uid, p_idempotency_key, 'adjust_inventory', v_resp, now() + interval '24 hours')
    on conflict (actor_user_id, idempotency_key) do nothing;
  end if;

  return v_resp;
end;
$$;

-- 8. grant_role / revoke_role (Admin only, prevents removing last active admin)
create or replace function public.grant_role(
  p_target_user_id uuid,
  p_role public.app_role,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if not public.has_any_role(array['admin']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin aktif yang dapat memberikan role';
  end if;

  if exists (
    select 1 from public.user_roles
    where user_id = p_target_user_id and role = p_role and revoked_at is null
  ) then
    return jsonb_build_object('status', 'already_granted');
  end if;

  insert into public.user_roles(user_id, role, granted_by)
  values (p_target_user_id, p_role, auth.uid());

  perform public.write_audit_log('grant_role', 'user_roles', p_target_user_id::text,
    null, jsonb_build_object('role', p_role), p_reason);

  return jsonb_build_object('status', 'granted', 'user_id', p_target_user_id, 'role', p_role);
end;
$$;

create or replace function public.revoke_role(
  p_target_user_id uuid,
  p_role public.app_role,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_other_admins int;
begin
  if not public.has_any_role(array['admin']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin aktif yang dapat mencabut role';
  end if;

  if p_role = 'admin' then
    select count(distinct ur.user_id) into v_other_admins
    from public.user_roles ur
    join public.profiles p on p.user_id = ur.user_id and p.is_active = true
    where ur.role = 'admin' and ur.revoked_at is null and ur.user_id <> p_target_user_id;

    if v_other_admins = 0 then
      raise exception 'Tidak dapat mencabut role admin terakhir tanpa pengganti aktif';
    end if;
  end if;

  update public.user_roles
  set revoked_at = now()
  where user_id = p_target_user_id and role = p_role and revoked_at is null;

  perform public.write_audit_log('revoke_role', 'user_roles', p_target_user_id::text,
    jsonb_build_object('role', p_role), jsonb_build_object('revoked_at', now()), p_reason);

  return jsonb_build_object('status', 'revoked', 'user_id', p_target_user_id, 'role', p_role);
end;
$$;

-- Restrict RPC execute grants strictly to authenticated (never anon or public)
revoke all on function public.create_order(uuid, date, date, text, jsonb, text) from public, anon;
revoke all on function public.cancel_order(uuid, text) from public, anon;
revoke all on function public.post_production_batch(date, text, text, jsonb, jsonb, text) from public, anon;
revoke all on function public.create_shipment_draft(uuid, date, text, text, jsonb, text) from public, anon;
revoke all on function public.dispatch_shipment(uuid, text) from public, anon;
revoke all on function public.mark_shipment_delivered(uuid, text) from public, anon;
revoke all on function public.adjust_inventory(uuid, date, numeric, text, uuid, text) from public, anon;
revoke all on function public.grant_role(uuid, public.app_role, text) from public, anon;
revoke all on function public.revoke_role(uuid, public.app_role, text) from public, anon;

grant execute on function public.create_order(uuid, date, date, text, jsonb, text) to authenticated;
grant execute on function public.cancel_order(uuid, text) to authenticated;
grant execute on function public.post_production_batch(date, text, text, jsonb, jsonb, text) to authenticated;
grant execute on function public.create_shipment_draft(uuid, date, text, text, jsonb, text) to authenticated;
grant execute on function public.dispatch_shipment(uuid, text) to authenticated;
grant execute on function public.mark_shipment_delivered(uuid, text) to authenticated;
grant execute on function public.adjust_inventory(uuid, date, numeric, text, uuid, text) to authenticated;
grant execute on function public.grant_role(uuid, public.app_role, text) to authenticated;
grant execute on function public.revoke_role(uuid, public.app_role, text) to authenticated;
