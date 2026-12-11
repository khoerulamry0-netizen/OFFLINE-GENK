-- Audit 2026-12-10, findings #3 and #4.
--
-- #3 Viewer read scope. 20261209194500 let Viewer read every collection in every
--    branch. Viewer now reads all collections of its own branch (every menu still
--    works read-only), and keeps the earlier network-wide read of stock, warehouses
--    and catalog only. The marketplace webhook secret is readable by Admin and
--    Administrator only, whatever the role's other read rules say.
-- #4 Marketplace webhook secret. The hardcoded fallback 'TRUEBLUE_WEBHOOK_2026' is
--    removed: each branch must save its own secret (save_marketplace_webhook_secret)
--    before the webhook accepts a call.

begin;

-- #3 ---------------------------------------------------------------------------
alter policy wms_documents_read_authenticated on public.wms_documents
using (
  wms_private.can_access_branch(branch_id)
  or (
    collection_name = any (array['stock'::text, 'warehouses'::text, 'catalog'::text])
    and (select wms_private.is_inventory_viewer())
  )
);

drop policy if exists documents_webhook_secret_admin_read on public.wms_documents;
create policy documents_webhook_secret_admin_read
on public.wms_documents as restrictive for select to authenticated
using (
  not (collection_name = 'settings' and document_id = 'marketplace_webhook_config')
  or (select public.wms_is_admin())
);

-- #4 ---------------------------------------------------------------------------
create or replace function public.save_marketplace_webhook_secret(p_branch_id text, p_secret text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch text := upper(btrim(coalesce(p_branch_id, '')));
  v_secret text := btrim(coalesce(p_secret, ''));
  v_actor text;
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat mengatur secret webhook.';
  end if;
  if length(v_secret) not between 16 and 128 or v_secret !~ '^[A-Za-z0-9._~-]+$' then
    raise exception 'Secret webhook harus 16–128 karakter (huruf, angka, . _ ~ -).';
  end if;
  if upper(v_secret) = 'TRUEBLUE_WEBHOOK_2026' then
    raise exception 'Secret bawaan lama tidak boleh dipakai. Buat secret baru.';
  end if;

  select coalesce(nullif(btrim(full_name), ''), email) into v_actor
  from public.profiles where id = auth.uid();

  perform set_config('wms.reason', 'Atur secret webhook marketplace', true);
  insert into public.wms_documents(branch_id, collection_name, document_id, payload)
  values (v_branch, 'settings', 'marketplace_webhook_config',
    jsonb_build_object('secretKey', v_secret, 'updatedAt', now(), 'updatedBy', v_actor))
  on conflict (branch_id, collection_name, document_id) do update
    set payload = public.wms_documents.payload || excluded.payload;

  return jsonb_build_object('saved', true, 'branchId', v_branch);
end;
$$;

revoke all on function public.save_marketplace_webhook_secret(text, text) from public, anon;
grant execute on function public.save_marketplace_webhook_secret(text, text) to authenticated;

create or replace function public.marketplace_order_webhook(
  payload jsonb,
  p_secret text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_branch_id text;
  v_warehouse_id text;
  v_branch_op text;
  v_order_number text;
  v_customer_name text;
  v_no_po text;
  v_source text;
  v_explicit_type text;
  v_order_type text;
  v_configured_secret text;
  v_items jsonb;
  v_item jsonb;
  v_sku text;
  v_need_num numeric;
  v_stock record;
  v_reserved numeric;
  v_free integer;
  v_need integer;
  v_take integer;
  v_import_items jsonb := '[]'::jsonb;
  v_req_id uuid := gen_random_uuid();
  v_idx integer := 0;
  v_now_iso text;
  v_actor text;
begin
  if auth.uid() is null or not public.wms_is_admin() then
    raise exception 'Webhook simulator hanya dapat dijalankan oleh Admin atau Administrator yang login.';
  end if;

  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Payload webhook harus berupa JSON object.';
  end if;

  v_branch_id := upper(trim(coalesce(nullif(payload->>'branchId', ''), nullif(payload->>'branch_id', ''), 'CENTER')));
  if not wms_private.can_access_branch(v_branch_id) then
    raise exception 'Akses cabang % ditolak untuk webhook.', v_branch_id;
  end if;

  select d.payload->>'secretKey' into v_configured_secret
  from public.wms_documents d
  where d.branch_id = v_branch_id
    and d.collection_name = 'settings'
    and d.document_id = 'marketplace_webhook_config'
  limit 1;

  v_configured_secret := nullif(trim(coalesce(v_configured_secret, '')), '');
  if v_configured_secret is null or upper(v_configured_secret) = 'TRUEBLUE_WEBHOOK_2026' then
    raise exception 'Secret webhook cabang % belum diatur. Simpan secret baru di menu Webhook Marketplace.', v_branch_id;
  end if;
  if trim(coalesce(p_secret, '')) is distinct from v_configured_secret then
    raise exception 'Secret key webhook tidak cocok.';
  end if;

  select coalesce(operation_type, 'HYBRID') into v_branch_op
  from public.branches where id = v_branch_id;
  if not found then
    raise exception 'Cabang % tidak ditemukan.', v_branch_id;
  end if;

  v_warehouse_id := upper(trim(coalesce(nullif(payload->>'warehouseId', ''), nullif(payload->>'warehouse_id', ''), 'WH-CENTRAL')));
  v_order_number := left(trim(coalesce(payload->>'orderNumber', payload->>'order_sn', '')), 128);
  v_customer_name := left(trim(coalesce(nullif(payload->>'customerName', ''), nullif(payload->>'buyer', ''), 'Marketplace Buyer')), 200);
  v_no_po := left(trim(coalesce(payload->>'noPo', '')), 128);

  if length(v_order_number) not between 1 and 128 then
    raise exception 'orderNumber wajib diisi (1–128 karakter).';
  end if;

  v_source := upper(regexp_replace(trim(coalesce(
    payload->>'orderSource',
    payload->>'order_source',
    payload->>'marketplace',
    payload->>'platform',
    payload->>'source',
    ''
  )), '\s+', '_', 'g'));

  v_explicit_type := upper(trim(coalesce(payload->>'orderType', payload->>'order_type', '')));
  if v_explicit_type in ('B2B', 'ONLINE') then
    v_order_type := v_explicit_type;
  elsif v_source in ('SHOPEE', 'TIKTOK', 'TIKTOK_SHOP', 'TOKOPEDIA', 'LAZADA', 'BLIBLI', 'MABANG', 'JUBELIO') then
    v_order_type := 'ONLINE';
  else
    v_order_type := 'UNASSIGNED';
  end if;

  if v_order_type in ('B2B', 'ONLINE') and v_branch_op <> 'HYBRID' and v_branch_op <> v_order_type then
    raise exception 'Order bertipe % tidak diizinkan masuk ke cabang bertipe %.', v_order_type, v_branch_op;
  end if;

  v_items := coalesce(payload->'items', '[]'::jsonb);
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Payload webhook wajib menyertakan minimal 1 item SKU.';
  end if;

  v_now_iso := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  select coalesce(nullif(full_name, ''), email) into v_actor from public.profiles where id = auth.uid();

  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || v_branch_id, 0));

  for v_item in select value from jsonb_array_elements(v_items) loop
    v_sku := upper(trim(coalesce(v_item->>'skuId', v_item->>'sku', '')));
    v_need_num := coalesce((v_item->>'qty')::numeric, 0);
    if v_sku = '' or v_need_num <= 0 or floor(v_need_num) <> v_need_num then
      raise exception 'Item webhook wajib memiliki skuId dan qty bilangan bulat > 0.';
    end if;
    v_need := v_need_num::integer;

    for v_stock in
      select
        d.payload->>'skuId' as sku_id,
        coalesce(nullif(d.payload->>'skuName', ''), d.payload->>'skuId') as sku_name,
        d.payload->>'location' as location,
        coalesce(nullif(d.payload->>'expiredDate', ''), 'No Expired') as expired_date,
        (d.payload->>'qty')::numeric as qty
      from public.wms_documents d
      where d.branch_id = v_branch_id
        and d.collection_name = 'stock'
        and left(d.document_id, 7) <> 'SYSTEM_'
        and upper(trim(d.payload->>'skuId')) = v_sku
        and coalesce(d.payload->>'warehouseId', 'WH-CENTRAL') = v_warehouse_id
        and (d.payload->>'qty')::numeric > 0
        and wms_private.stock_pickable(d.payload)
      order by
        case when coalesce(d.payload->>'expiredDate', 'No Expired') in ('No Expired', '--', '-') then 1 else 0 end,
        d.payload->>'expiredDate',
        d.document_id
    loop
      exit when v_need <= 0;

      select coalesce(sum((o.payload->>'qty')::numeric), 0) into v_reserved
      from public.wms_documents o
      where o.branch_id = v_branch_id
        and o.collection_name = 'orders'
        and coalesce(o.payload->>'status', 'Pending') = 'Pending'
        and coalesce((o.payload->>'stockDeducted')::boolean, false) = false
        and coalesce(o.payload->>'warehouseId', 'WH-CENTRAL') = v_warehouse_id
        and upper(trim(o.payload->>'skuId')) = upper(trim(v_stock.sku_id))
        and upper(trim(o.payload->>'location')) = upper(trim(v_stock.location))
        and coalesce(nullif(o.payload->>'expiredDate', ''), 'No Expired') = v_stock.expired_date;

      v_free := greatest(0, floor(v_stock.qty - v_reserved))::integer;
      if v_free <= 0 then
        continue;
      end if;

      v_take := least(v_need, v_free);
      v_import_items := v_import_items || jsonb_build_array(jsonb_build_object(
        'id', 'IMP_' || replace(v_req_id::text, '-', '') || '_' || v_idx::text,
        'orderNumber', v_order_number,
        'referenceNumber', v_order_number,
        'customerName', v_customer_name,
        'noPo', v_no_po,
        'batchNumber', coalesce(nullif(trim(payload->>'batchNumber'), ''), 'WEBHOOK-' || to_char(now(), 'YYYYMMDD')),
        'skuId', v_stock.sku_id,
        'skuName', v_stock.sku_name,
        'location', v_stock.location,
        'expiredDate', v_stock.expired_date,
        'qty', v_take,
        'warehouseId', v_warehouse_id,
        'status', 'Pending',
        'stockDeducted', false,
        'picked', false,
        'scanned', false,
        'timestamp', v_now_iso,
        'orderType', v_order_type,
        'orderSource', coalesce(nullif(v_source, ''), 'WEBHOOK_UNKNOWN')
      ));
      v_idx := v_idx + 1;
      v_need := v_need - v_take;
    end loop;

    if v_need > 0 then
      raise exception 'Stok pickable SKU % di cabang % (%) tidak mencukupi (kurang % pcs).', v_sku, v_branch_id, v_warehouse_id, v_need;
    end if;
  end loop;

  perform wms_private.import_wms_orders(v_req_id, v_branch_id, v_warehouse_id, v_import_items);

  return jsonb_build_object(
    'success', true,
    'requestId', v_req_id,
    'orderNumber', v_order_number,
    'orderType', v_order_type,
    'orderSource', coalesce(nullif(v_source, ''), 'WEBHOOK_UNKNOWN'),
    'allocatedRows', v_idx,
    'actor', coalesce(v_actor, 'Admin WMS')
  );
end;
$$;


revoke all on function public.marketplace_order_webhook(jsonb, text) from public, anon;
grant execute on function public.marketplace_order_webhook(jsonb, text) to authenticated;

commit;
