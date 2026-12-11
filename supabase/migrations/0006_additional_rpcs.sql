-- Migration 0006: Additional Transactional RPCs (update_order, cancel_shipment, update_app_settings)

create or replace function public.update_order(
  p_order_id uuid,
  p_requested_delivery_date date,
  p_notes text,
  p_items jsonb,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_order record;
  v_item jsonb;
  v_existing_item record;
  v_alloc numeric(14,3);
  v_shipped numeric(14,3);
  v_product record;
  v_before jsonb;
  v_after jsonb;
begin
  if not public.has_any_role(array['admin','supervisor']::public.app_role[]) then
    raise exception 'Akses ditolak: perubahan PO memerlukan izin admin atau supervisor';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Alasan perubahan PO wajib minimal 5 karakter';
  end if;

  select * into v_order from public.orders where id = p_order_id for update;
  if v_order is null then
    raise exception 'PO tidak ditemukan';
  end if;
  if v_order.cancelled_at is not null then
    raise exception 'PO yang dibatalkan tidak dapat diubah';
  end if;

  select jsonb_build_object(
    'notes', v_order.notes,
    'requested_delivery_date', v_order.requested_delivery_date,
    'items', coalesce((select jsonb_agg(jsonb_build_object('product_id', product_id, 'ordered_qty', ordered_qty)) from public.order_items where order_id = p_order_id), '[]'::jsonb)
  ) into v_before;

  -- Validate each incoming item against already allocated/shipped qty
  for v_item in select * from jsonb_array_elements(p_items) loop
    select * into v_product from public.products where id = (v_item->>'product_id')::uuid;
    if v_product is null or not v_product.is_active then
      raise exception 'Produk tidak ditemukan atau nonaktif';
    end if;

    select * into v_existing_item from public.order_items
    where order_id = p_order_id and product_id = v_product.id for update;

    if v_existing_item is not null then
      select coalesce(sum(pa.qty), 0) into v_alloc
      from public.production_allocations pa
      join public.production_batch_items pbi on pbi.id = pa.batch_item_id
      join public.production_batches pb on pb.id = pbi.batch_id
      where pa.order_item_id = v_existing_item.id and pb.status = 'posted';

      select coalesce(sum(si.qty), 0) into v_shipped
      from public.shipment_items si
      join public.shipments s on s.id = si.shipment_id
      where si.order_item_id = v_existing_item.id and s.status in ('dispatched', 'delivered');

      if (v_item->>'ordered_qty')::numeric(14,3) < greatest(v_alloc, v_shipped) then
        raise exception 'Qty baru tidak boleh lebih kecil dari qty yang sudah dialokasikan/dikirim (%)', greatest(v_alloc, v_shipped);
      end if;

      update public.order_items
      set ordered_qty = (v_item->>'ordered_qty')::numeric(14,3),
          notes = v_item->>'notes'
      where id = v_existing_item.id;
    else
      insert into public.order_items(order_id, product_id, ordered_qty, unit_snapshot, notes)
      values (
        p_order_id, v_product.id, (v_item->>'ordered_qty')::numeric(14,3),
        v_product.base_unit, v_item->>'notes'
      );
    end if;
  end loop;

  update public.orders
  set requested_delivery_date = p_requested_delivery_date,
      notes = p_notes
  where id = p_order_id;

  v_after := jsonb_build_object(
    'notes', p_notes,
    'requested_delivery_date', p_requested_delivery_date,
    'items', p_items
  );

  perform public.write_audit_log('update_order', 'orders', p_order_id::text, v_before, v_after, trim(p_reason));

  return jsonb_build_object('id', p_order_id, 'order_no', v_order.order_no, 'updated', true);
end;
$$;

create or replace function public.cancel_shipment(
  p_shipment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid uuid := auth.uid();
  v_ship record;
  v_mov record;
begin
  if not public.has_any_role(array['admin','supervisor','shipping']::public.app_role[]) then
    raise exception 'Akses ditolak: role tidak dapat membatalkan Surat Jalan';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 5 then
    raise exception 'Alasan pembatalan wajib minimal 5 karakter';
  end if;

  select * into v_ship from public.shipments where id = p_shipment_id for update;
  if v_ship is null then
    raise exception 'Surat Jalan tidak ditemukan';
  end if;
  if v_ship.status = 'cancelled' then
    raise exception 'Surat Jalan sudah dibatalkan';
  end if;
  if v_ship.status = 'delivered' then
    raise exception 'Surat Jalan yang sudah diterima tidak dapat dibatalkan langsung; buat transaksi retur';
  end if;

  -- If already dispatched, require admin/supervisor and create reversing return_in movements (never delete ledger)
  if v_ship.status = 'dispatched' then
    if not public.has_any_role(array['admin','supervisor']::public.app_role[]) then
      raise exception 'Pembatalan SJ yang sudah dispatched memerlukan izin admin atau supervisor';
    end if;

    for v_mov in
      select * from public.inventory_movements
      where source_table = 'shipments' and source_id = p_shipment_id and movement_type = 'shipment'
    loop
      insert into public.inventory_movements(
        product_id, movement_type, qty_delta, unit_snapshot, business_date,
        source_table, source_id, reason, created_by, reverses_movement_id
      )
      values (
        v_mov.product_id, 'return_in', abs(v_mov.qty_delta), v_mov.unit_snapshot,
        (now() at time zone 'Asia/Jakarta')::date,
        'shipments', p_shipment_id, 'Pembatalan/Retur ' || v_ship.shipment_no || ': ' || trim(p_reason),
        v_uid, v_mov.id
      );
    end loop;
  end if;

  update public.shipments
  set status = 'cancelled',
      cancelled_at = now(),
      cancelled_by = v_uid,
      cancellation_reason = trim(p_reason)
  where id = p_shipment_id;

  perform public.write_audit_log(
    'cancel_shipment', 'shipments', p_shipment_id::text,
    jsonb_build_object('status', v_ship.status),
    jsonb_build_object('status', 'cancelled', 'reason', trim(p_reason)),
    trim(p_reason)
  );

  return jsonb_build_object('id', p_shipment_id, 'status', 'cancelled');
end;
$$;

create or replace function public.update_app_settings(
  p_company_name text,
  p_po_pattern text,
  p_sj_pattern text,
  p_adjustment_threshold numeric(14,3),
  p_require_sig boolean
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_before jsonb;
  v_after jsonb;
begin
  if not public.has_any_role(array['admin']::public.app_role[]) then
    raise exception 'Akses ditolak: hanya admin yang dapat mengubah pengaturan sistem';
  end if;

  select to_jsonb(s) into v_before from public.app_settings s where id = 1 for update;

  update public.app_settings
  set company_name = coalesce(nullif(trim(p_company_name), ''), company_name),
      po_pattern = coalesce(nullif(trim(p_po_pattern), ''), po_pattern),
      sj_pattern = coalesce(nullif(trim(p_sj_pattern), ''), sj_pattern),
      adjustment_approval_threshold = coalesce(p_adjustment_threshold, adjustment_approval_threshold),
      require_receiver_signature_on_print = coalesce(p_require_sig, require_receiver_signature_on_print),
      updated_by = auth.uid()
  where id = 1
  returning to_jsonb(app_settings.*) into v_after;

  perform public.write_audit_log('update_app_settings', 'app_settings', '1', v_before, v_after, 'Perubahan pengaturan sistem');
  return v_after;
end;
$$;

revoke all on function public.update_order(uuid, date, text, jsonb, text) from public, anon;
revoke all on function public.cancel_shipment(uuid, text) from public, anon;
revoke all on function public.update_app_settings(text, text, text, numeric, boolean) from public, anon;
grant execute on function public.update_order(uuid, date, text, jsonb, text) to authenticated;
grant execute on function public.cancel_shipment(uuid, text) to authenticated;
grant execute on function public.update_app_settings(text, text, text, numeric, boolean) to authenticated;
