-- ERP -> WMS: create an outbound order through the ERP API key.
--
--   POST /rest/v1/rpc/erp_create_order  {"p_api_key": "...", "p_order": {...}}
--
-- The order lands exactly like an Excel import: Pending lines, allocated FEFO to pickable
-- stock that is not already reserved, stock NOT deducted yet (picking does that), one
-- ADJUSTMENT log per line and a batch record. Bundle SKUs are expanded into components.
-- All lines are created or none (insufficient stock rejects the whole order).
-- Re-sending the same orderNumber returns the existing order (safe retries).
-- Depends on 20261211120000_erp_api.sql (erp_branch_for_key).

create or replace function wms_private.erp_ed_sort(p_ed text)
returns date language plpgsql immutable set search_path = '' as $$
declare parts text[];
begin
  if p_ed ~ '^\d{1,2}/\d{1,2}/\d{4}$' then
    parts := string_to_array(p_ed, '/');
    return make_date(parts[3]::int, parts[2]::int, parts[1]::int);
  elsif p_ed ~ '^\d{4}-\d{2}-\d{2}$' then
    return p_ed::date;
  end if;
  return null; -- no expiry: allocated after dated stock
exception when others then
  return null;
end;
$$;
revoke all on function wms_private.erp_ed_sort(text) from public;

create or replace function wms_private.erp_order_summary(p_branch text, p_ref text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'referenceNumber', p_ref,
    'status', case when bool_and(payload->>'status' = 'Completed') then 'Completed'
                   when bool_and(payload->>'status' = 'Cancelled') then 'Cancelled' else 'Pending' end,
    'totalQty', coalesce(sum((payload->>'qty')::numeric), 0),
    'lines', coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'lineId', document_id, 'skuId', payload->>'skuId', 'qty', payload->'qty',
      'location', payload->>'location', 'expiredDate', payload->>'expiredDate',
      'status', payload->>'status', 'bundleSkuId', payload->>'bundleSkuId', 'bundleQty', payload->'bundleQty'
    )) order by document_id), '[]'::jsonb))
  from public.wms_documents
  where branch_id = p_branch and collection_name = 'orders' and payload->>'referenceNumber' = p_ref
$$;
revoke all on function wms_private.erp_order_summary(text, text) from public;

create or replace function public.erp_create_order(p_api_key text, p_order jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_branch text := wms_private.erp_branch_for_key(p_api_key);
  v_branch_op text;
  v_order_number text;
  v_customer text;
  v_wh text;
  v_type text;
  v_batch text;
  v_items jsonb;
  v_item jsonb;
  v_sku text;
  v_qty numeric;
  v_need jsonb := '{}'::jsonb;          -- component sku -> pcs needed
  v_src jsonb := '{}'::jsonb;           -- component sku -> list of origins (bundle object, or null for a plain line)
  v_cat jsonb;
  v_comp jsonb;
  v_existing text;
  v_req uuid := gen_random_uuid();
  v_now text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_short text[] := array[]::text[];
  v_alloc jsonb := '[]'::jsonb;
  v_left integer;
  v_take integer;
  v_free numeric;
  v_reserved numeric;
  v_stock record;
  v_line jsonb;
  v_id text;
  v_idx integer := 0;
  v_batch_id text;
  v_batch_row public.wms_documents%rowtype;
  v_batch_items jsonb := '[]'::jsonb;
  k text;
begin
  if jsonb_typeof(p_order) is distinct from 'object' then
    raise exception 'p_order harus berupa objek JSON.' using errcode = '22023';
  end if;

  v_order_number := btrim(coalesce(p_order->>'orderNumber', ''));
  if length(v_order_number) not between 1 and 128 or v_order_number ~ '[[:cntrl:]]' then
    raise exception 'orderNumber wajib diisi (1-128 karakter).' using errcode = '22023';
  end if;
  v_customer := left(btrim(coalesce(nullif(btrim(p_order->>'customerName'), ''), 'Customer ERP')), 200);
  v_wh := upper(btrim(coalesce(nullif(btrim(p_order->>'warehouseId'), ''), 'WH-CENTRAL')));
  v_batch := left(btrim(coalesce(nullif(btrim(p_order->>'batchNumber'), ''), v_order_number)), 128);
  if length(coalesce(p_order->>'customerAddress', '')) > 500 or length(coalesce(p_order->>'customerPhone', '')) > 40
     or length(coalesce(p_order->>'noPo', '')) > 128 or length(coalesce(p_order->>'notes', '')) > 500 then
    raise exception 'customerAddress maks 500, customerPhone maks 40, noPo maks 128, notes maks 500 karakter.' using errcode = '22023';
  end if;

  select operation_type into v_branch_op from public.branches where id = v_branch;
  v_type := upper(btrim(coalesce(p_order->>'orderType', '')));
  if v_type = '' then
    v_type := case when v_branch_op = 'ONLINE' then 'ONLINE' else 'B2B' end;
  end if;
  if v_type not in ('B2B', 'ONLINE') then
    raise exception 'orderType harus B2B atau ONLINE.' using errcode = '22023';
  end if;
  if v_branch_op in ('B2B', 'ONLINE') and v_branch_op <> v_type then
    raise exception 'Cabang ini hanya menerima order %.', v_branch_op using errcode = '22023';
  end if;

  v_items := p_order->'items';
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) not between 1 and 500 then
    raise exception 'items wajib berisi 1-500 baris {skuId, qty}.' using errcode = '22023';
  end if;

  -- One writer per branch at a time, same lock as every other WMS write.
  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || v_branch, 0));

  -- Idempotent retry / duplicate guard.
  select payload->>'referenceNumber' into v_existing
  from public.wms_documents
  where branch_id = v_branch and collection_name = 'orders'
    and upper(v_order_number) in (upper(btrim(coalesce(payload->>'orderNumber', ''))), upper(btrim(coalesce(payload->>'referenceNumber', ''))))
  order by (payload->>'status' = 'Cancelled'), document_id
  limit 1;
  if v_existing is not null then
    if exists (select 1 from public.wms_documents where branch_id = v_branch and collection_name = 'orders'
               and payload->>'referenceNumber' = v_existing and payload->>'orderSource' = 'ERP_API'
               and payload->>'status' <> 'Cancelled') then
      return jsonb_build_object('created', false, 'duplicate', true, 'branchId', v_branch, 'orderNumber', v_existing)
             || wms_private.erp_order_summary(v_branch, v_existing);
    end if;
    raise exception 'Nomor order % sudah ada di WMS (dibuat dari luar ERP API atau sudah dibatalkan). Gunakan nomor lain.', v_order_number
      using errcode = '23505';
  end if;

  -- Collect demand per component SKU (bundles expanded through the catalog).
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_sku := upper(btrim(coalesce(v_item->>'skuId', '')));
    if v_sku = '' or length(v_sku) > 128 or jsonb_typeof(v_item->'qty') is distinct from 'number' then
      raise exception 'Setiap item wajib punya skuId dan qty (angka).' using errcode = '22023';
    end if;
    v_qty := (v_item->>'qty')::numeric;
    if v_qty <= 0 or v_qty <> trunc(v_qty) or v_qty > 1000000 then
      raise exception 'qty SKU % harus bilangan bulat 1-1000000.', v_sku using errcode = '22023';
    end if;
    select payload into v_cat from public.wms_documents
    where branch_id = v_branch and collection_name = 'catalog' and upper(btrim(payload->>'skuId')) = v_sku
    limit 1;
    if v_cat is not null and jsonb_typeof(v_cat->'bundleComponents') = 'array' and jsonb_array_length(v_cat->'bundleComponents') > 0 then
      for v_comp in select value from jsonb_array_elements(v_cat->'bundleComponents') loop
        k := upper(btrim(coalesce(v_comp->>'skuId', '')));
        if k = '' or jsonb_typeof(v_comp->'qty') is distinct from 'number' or (v_comp->>'qty')::numeric <= 0 then
          raise exception 'Definisi bundle % di katalog WMS tidak valid.', v_sku using errcode = '22023';
        end if;
        v_need := jsonb_set(v_need, array[k], to_jsonb(coalesce((v_need->>k)::numeric, 0) + v_qty * (v_comp->>'qty')::numeric));
        v_src := jsonb_set(v_src, array[k], coalesce(v_src->k, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('bundleSkuId', v_sku, 'bundleQty', v_qty)));
      end loop;
    else
      if v_cat is null and not exists (select 1 from public.wms_documents where branch_id = v_branch
           and collection_name = 'stock' and upper(btrim(payload->>'skuId')) = v_sku) then
        raise exception 'SKU % tidak dikenal di WMS.', v_sku using errcode = '22023';
      end if;
      v_need := jsonb_set(v_need, array[v_sku], to_jsonb(coalesce((v_need->>v_sku)::numeric, 0) + v_qty));
      v_src := jsonb_set(v_src, array[v_sku], coalesce(v_src->v_sku, '[]'::jsonb) || '[null]'::jsonb);
    end if;
  end loop;

  -- FEFO allocation against free (unreserved) pickable stock.
  for k in select jsonb_object_keys(v_need) order by 1 loop
    v_left := (v_need->>k)::integer;
    for v_stock in
      select d.document_id, d.payload->>'skuId' sku_id,
             coalesce(nullif(d.payload->>'skuName', ''), d.payload->>'skuId') sku_name,
             d.payload->>'location' location,
             coalesce(nullif(d.payload->>'expiredDate', ''), 'No Expired') expired_date,
             (d.payload->>'qty')::numeric qty
      from public.wms_documents d
      where d.branch_id = v_branch and d.collection_name = 'stock' and left(d.document_id, 7) <> 'SYSTEM_'
        and upper(btrim(d.payload->>'skuId')) = k
        and upper(coalesce(d.payload->>'warehouseId', 'WH-CENTRAL')) = v_wh
        and jsonb_typeof(d.payload->'qty') = 'number' and (d.payload->>'qty')::numeric > 0
        and wms_private.stock_pickable(d.payload)
      order by wms_private.erp_ed_sort(d.payload->>'expiredDate') nulls last, d.payload->>'location', d.document_id
    loop
      exit when v_left <= 0;
      select coalesce(sum((o.payload->>'qty')::numeric), 0) into v_reserved
      from public.wms_documents o
      where o.branch_id = v_branch and o.collection_name = 'orders'
        and o.payload->>'status' = 'Pending' and not coalesce(wms_private.order_deducted(o.payload), false)
        and upper(coalesce(o.payload->>'warehouseId', 'WH-CENTRAL')) = v_wh
        and upper(btrim(o.payload->>'skuId')) = upper(btrim(v_stock.sku_id))
        and upper(btrim(o.payload->>'location')) = upper(btrim(v_stock.location))
        and coalesce(nullif(o.payload->>'expiredDate', ''), 'No Expired') = v_stock.expired_date;
      v_free := floor(v_stock.qty - v_reserved);
      continue when v_free <= 0;
      v_take := least(v_left, v_free)::integer;
      v_alloc := v_alloc || jsonb_build_array(jsonb_build_object(
        'skuId', v_stock.sku_id, 'skuName', v_stock.sku_name, 'location', v_stock.location,
        'expiredDate', v_stock.expired_date, 'qty', v_take,
        -- Tag the line only when the SKU came from exactly one bundle line.
        'bundle', case when jsonb_array_length(v_src->k) = 1 then v_src->k->0 else null end));
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 then
      v_short := v_short || format('%s kurang %s pcs', k, v_left);
    end if;
  end loop;

  if array_length(v_short, 1) > 0 then
    raise exception 'Stok tersedia tidak cukup: %.', array_to_string(v_short, '; ')
      using errcode = 'P0001', detail = 'Order tidak dibuat. Kirim ulang setelah stok tersedia.';
  end if;

  perform set_config('wms.reason', 'Order dari ERP API', true);
  perform set_config('wms.operation_id', v_req::text, true);

  for v_line in select value from jsonb_array_elements(v_alloc) loop
    v_id := 'ERP_' || replace(v_req::text, '-', '') || '_' || v_idx;
    v_item := jsonb_strip_nulls(jsonb_build_object(
      'id', v_id, 'timestamp', v_now,
      'referenceNumber', v_order_number, 'orderNumber', v_order_number, 'batchNumber', v_batch,
      'customerName', v_customer,
      'customerAddress', nullif(btrim(p_order->>'customerAddress'), ''),
      'customerPhone', nullif(btrim(p_order->>'customerPhone'), ''),
      'noPo', nullif(btrim(p_order->>'noPo'), ''),
      'notes', nullif(btrim(p_order->>'notes'), ''),
      'skuId', v_line->>'skuId', 'skuName', v_line->>'skuName',
      'location', v_line->>'location', 'expiredDate', v_line->>'expiredDate',
      'qty', (v_line->>'qty')::integer, 'warehouseId', v_wh,
      'status', 'Pending', 'stockDeducted', false, 'picked', false, 'scanned', false,
      'orderType', v_type, 'orderSource', 'ERP_API',
      'bundleSkuId', v_line->'bundle'->>'bundleSkuId',
      'bundleQty', v_line->'bundle'->'bundleQty'));
    insert into public.wms_documents(branch_id, collection_name, document_id, payload)
    values (v_branch, 'orders', v_id, v_item);
    insert into public.wms_documents(branch_id, collection_name, document_id, payload)
    values (v_branch, 'logs', 'LOG_' || v_id, jsonb_build_object(
      'id', 'LOG_' || v_id, 'timestamp', v_now, 'type', 'ADJUSTMENT',
      'skuId', v_item->>'skuId', 'skuName', v_item->>'skuName', 'qty', v_item->'qty',
      'locationFrom', 'Order ERP', 'locationTo', v_item->>'location', 'warehouseId', v_wh,
      'user', 'ERP API',
      'description', 'Order ERP ' || v_order_number || ': menunggu picking, stok fisik belum dipotong'));
    v_batch_items := v_batch_items || jsonb_build_array(v_item);
    v_idx := v_idx + 1;
  end loop;

  select * into v_batch_row from public.wms_documents
  where branch_id = v_branch and collection_name = 'batches' and payload->>'batchNumber' = v_batch
  order by document_id limit 1 for update;
  if found and v_batch_row.payload->>'shippingStatus' = 'SUDAH_TERKIRIM' then
    raise exception 'Batch % sudah dikirim. Gunakan batchNumber lain.', v_batch using errcode = '22023';
  end if;
  v_batch_id := coalesce(v_batch_row.document_id, 'BATCH-ERP-' || md5(v_batch));
  v_batch_items := coalesce(v_batch_row.payload->'items', '[]'::jsonb) || v_batch_items;
  insert into public.wms_documents(branch_id, collection_name, document_id, payload)
  values (v_branch, 'batches', v_batch_id,
    coalesce(v_batch_row.payload, '{}'::jsonb) || jsonb_build_object(
      'id', v_batch_id, 'batchNumber', v_batch,
      'createdAt', coalesce(v_batch_row.payload->>'createdAt', v_now), 'updatedAt', now(),
      'shippingStatus', 'BELUM_TERKIRIM', 'centralWmsStatus', 'BELUM_TERPOTONG',
      'customerName', v_customer, 'createdBy', coalesce(v_batch_row.payload->>'createdBy', 'ERP API'),
      'sourceReference', v_batch, 'items', v_batch_items,
      'totalPcs', (select sum((value->>'qty')::numeric) from jsonb_array_elements(v_batch_items)),
      'totalSkus', (select count(distinct value->>'skuId') from jsonb_array_elements(v_batch_items))))
  on conflict (branch_id, collection_name, document_id) do update set payload = excluded.payload;

  return jsonb_build_object('created', true, 'duplicate', false, 'branchId', v_branch,
           'orderNumber', v_order_number, 'warehouseId', v_wh, 'orderType', v_type)
         || wms_private.erp_order_summary(v_branch, v_order_number);
end;
$$;

revoke all on function public.erp_create_order(text, jsonb) from public;
grant execute on function public.erp_create_order(text, jsonb) to anon, authenticated;
