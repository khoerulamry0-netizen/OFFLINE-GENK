-- WMS baru: fungsi ERP API (jalankan SETELAH 01_schema.sql dan 02_supplement.sql).
-- Gabungan supabase/migrations/20261211120000_erp_api.sql + 20261211140000_erp_order_api.sql.
-- Aman dijalankan ulang (create if not exists / create or replace).

-- ERP integration API (WMS -> ERP), pull model.
--
-- An ERP (or middleware) calls two RPCs over HTTPS with the project's anon key plus a
-- per-branch API key:
--   POST /rest/v1/rpc/erp_events  {"p_api_key": "...", "p_after": 0, "p_limit": 200}
--   POST /rest/v1/rpc/erp_stock   {"p_api_key": "...", "p_warehouse_id": null}
--
-- Events are written by triggers into wms_private.erp_events (not exposed through the API):
--   order.created / order.completed / order.shipped / order.cancelled   (one per order line)
--   inbound.received                                                       (one per inbound line)
--   stock.changed                                                          (one per stock_movements row)
-- The ERP keeps the last event id it processed and passes it as p_after.
--
-- Only Admin/Administrator of the branch can create, rotate or revoke the key. The key is
-- shown once; only its SHA-256 hash is stored. No existing table or function is changed.

-- 1. Storage -----------------------------------------------------------------------------

create table if not exists wms_private.erp_api_keys (
  branch_id text primary key references public.branches(id) on delete cascade,
  key_hash text not null unique,
  key_prefix text not null,
  created_at timestamptz not null default now(),
  created_by text,
  last_used_at timestamptz
);
alter table wms_private.erp_api_keys enable row level security;

create table if not exists wms_private.erp_events (
  id bigint generated always as identity primary key,
  branch_id text not null,
  event_type text not null,
  document_id text,
  data jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists erp_events_branch_id_idx on wms_private.erp_events (branch_id, id);
create index if not exists erp_events_created_at_idx on wms_private.erp_events (created_at);
alter table wms_private.erp_events enable row level security;

revoke all on wms_private.erp_api_keys, wms_private.erp_events from public, anon, authenticated;

-- 2. Event capture -----------------------------------------------------------------------

create or replace function wms_private.erp_order_data(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'lineId', p->>'id',
    'referenceNumber', p->>'referenceNumber',
    'orderNumber', p->>'orderNumber',
    'noPo', p->>'noPo',
    'customerName', p->>'customerName',
    'orderType', p->>'orderType',
    'orderSource', p->>'orderSource',
    'warehouseId', coalesce(p->>'warehouseId', 'WH-CENTRAL'),
    'skuId', p->>'skuId',
    'skuName', p->>'skuName',
    'qty', p->'qty',
    'expiredDate', p->>'expiredDate',
    'location', p->>'location',
    'status', p->>'status',
    'bundleSkuId', p->>'bundleSkuId',
    'bundleQty', p->'bundleQty',
    'createdAt', coalesce(p->>'createdAt', p->>'timestamp'),
    'completedAt', p->>'completedAt',
    'shippedAt', p->>'shippedAt',
    'manifestId', p->>'manifestId'
  ))
$$;

create or replace function wms_private.capture_erp_document_event()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  p jsonb := new.payload;
  o jsonb := case when tg_op = 'UPDATE' then old.payload else null end;
  received_states text[] := array['RECEIVED', 'PUTAWAY'];
begin
  if new.collection_name = 'orders' then
    if o is null then
      insert into wms_private.erp_events(branch_id, event_type, document_id, data)
      values (new.branch_id, 'order.created', new.document_id, wms_private.erp_order_data(p));
    end if;
    if p->>'status' = 'Completed' and (o is null or o->>'status' is distinct from 'Completed') then
      insert into wms_private.erp_events(branch_id, event_type, document_id, data)
      values (new.branch_id, 'order.completed', new.document_id, wms_private.erp_order_data(p));
    end if;
    if p->>'status' = 'Cancelled' and o is not null and o->>'status' is distinct from 'Cancelled' then
      insert into wms_private.erp_events(branch_id, event_type, document_id, data)
      values (new.branch_id, 'order.cancelled', new.document_id, wms_private.erp_order_data(p));
    end if;
    if coalesce(p->>'shipped', 'false') = 'true' and coalesce(o->>'shipped', 'false') <> 'true' then
      insert into wms_private.erp_events(branch_id, event_type, document_id, data)
      values (new.branch_id, 'order.shipped', new.document_id, wms_private.erp_order_data(p));
    end if;
  elsif new.collection_name = 'inbound' then
    if upper(coalesce(p->>'status', '')) = any (received_states)
       and (o is null or not (upper(coalesce(o->>'status', '')) = any (received_states))) then
      insert into wms_private.erp_events(branch_id, event_type, document_id, data)
      values (new.branch_id, 'inbound.received', new.document_id, jsonb_strip_nulls(jsonb_build_object(
        'lineId', p->>'id',
        'poNumber', p->>'poNumber',
        'supplierName', p->>'supplierName',
        'grnNo', p->>'grnNo',
        'warehouseId', coalesce(p->>'warehouseId', 'WH-CENTRAL'),
        'skuId', p->>'skuId',
        'skuName', p->>'skuName',
        'expectedQty', p->'expectedQty',
        'receivedQty', p->'receivedQty',
        'acceptedQty', p->'acceptedQty',
        'damageQty', p->'damageQty',
        'expiredDate', p->>'expiredDate',
        'location', p->>'location',
        'status', p->>'status',
        'receivedAt', coalesce(p->>'grnDate', p->>'receivedAt', p->>'timestamp')
      )));
    end if;
  end if;
  return null;
exception when others then
  -- Never block a warehouse write because of the integration feed.
  raise warning 'erp event capture skipped: %', sqlerrm;
  return null;
end;
$$;

create or replace function wms_private.capture_erp_stock_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into wms_private.erp_events(branch_id, event_type, document_id, data)
  values (new.branch_id, 'stock.changed', new.document_id, jsonb_strip_nulls(jsonb_build_object(
    'movementId', new.id,
    'skuId', new.sku_id,
    'skuName', new.sku_name,
    'location', new.location,
    'expiredDate', new.expired_date,
    'qtyBefore', new.qty_before,
    'qtyAfter', new.qty_after,
    'delta', new.delta,
    'operationType', new.operation_type,
    'actorName', new.actor_name,
    'at', new.created_at
  )));
  return null;
exception when others then
  raise warning 'erp stock event capture skipped: %', sqlerrm;
  return null;
end;
$$;

revoke all on function wms_private.erp_order_data(jsonb) from public;
revoke all on function wms_private.capture_erp_document_event() from public;
revoke all on function wms_private.capture_erp_stock_event() from public;

drop trigger if exists zz_erp_document_event on public.wms_documents;
create trigger zz_erp_document_event
  after insert or update on public.wms_documents
  for each row
  when (new.collection_name in ('orders', 'inbound'))
  execute function wms_private.capture_erp_document_event();

drop trigger if exists zz_erp_stock_event on public.stock_movements;
create trigger zz_erp_stock_event
  after insert on public.stock_movements
  for each row execute function wms_private.capture_erp_stock_event();

-- 3. Key management (Admin/Administrator, logged in) -------------------------------------

create or replace function public.erp_api_key_status(p_branch_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare k wms_private.erp_api_keys%rowtype; v_branch text := upper(btrim(coalesce(p_branch_id, '')));
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat melihat API ERP.';
  end if;
  select * into k from wms_private.erp_api_keys where branch_id = v_branch;
  if not found then return jsonb_build_object('configured', false, 'branchId', v_branch); end if;
  return jsonb_build_object('configured', true, 'branchId', v_branch, 'keyPrefix', k.key_prefix,
    'createdAt', k.created_at, 'createdBy', k.created_by, 'lastUsedAt', k.last_used_at);
end;
$$;

create or replace function public.erp_api_key_rotate(p_branch_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_branch text := upper(btrim(coalesce(p_branch_id, '')));
  v_key text;
  v_actor text;
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat membuat API key ERP.';
  end if;
  if not exists (select 1 from public.branches where id = v_branch) then
    raise exception 'Cabang % tidak ditemukan.', v_branch;
  end if;
  v_key := 'wmsk_' || replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  select coalesce(nullif(btrim(full_name), ''), email) into v_actor from public.profiles where id = auth.uid();
  insert into wms_private.erp_api_keys(branch_id, key_hash, key_prefix, created_by)
  values (v_branch, encode(sha256(convert_to(v_key, 'UTF8')), 'hex'), left(v_key, 12), v_actor)
  on conflict (branch_id) do update
    set key_hash = excluded.key_hash, key_prefix = excluded.key_prefix,
        created_at = now(), created_by = excluded.created_by, last_used_at = null;
  return jsonb_build_object('branchId', v_branch, 'apiKey', v_key, 'keyPrefix', left(v_key, 12));
end;
$$;

create or replace function public.erp_api_key_revoke(p_branch_id text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_branch text := upper(btrim(coalesce(p_branch_id, '')));
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat mencabut API key ERP.';
  end if;
  delete from wms_private.erp_api_keys where branch_id = v_branch;
  return jsonb_build_object('branchId', v_branch, 'revoked', true);
end;
$$;

create or replace function public.erp_recent_events(p_branch_id text, p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_branch text := upper(btrim(coalesce(p_branch_id, '')));
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat melihat event ERP.';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', e.id, 'type', e.event_type, 'documentId', e.document_id,
      'createdAt', e.created_at, 'data', e.data) order by e.id desc)
    from (select * from wms_private.erp_events where branch_id = v_branch
          order by id desc limit greatest(1, least(coalesce(p_limit, 50), 200))) e
  ), '[]'::jsonb);
end;
$$;

-- 4. ERP-facing API (anon key + API key) -------------------------------------------------

create or replace function wms_private.erp_branch_for_key(p_api_key text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_branch text;
begin
  if p_api_key is null or p_api_key !~ '^wmsk_[0-9a-f]{64}$' then
    raise exception 'API key ERP tidak valid.' using errcode = '28000';
  end if;
  update wms_private.erp_api_keys set last_used_at = now()
  where key_hash = encode(sha256(convert_to(p_api_key, 'UTF8')), 'hex')
  returning branch_id into v_branch;
  if v_branch is null then
    raise exception 'API key ERP tidak valid.' using errcode = '28000';
  end if;
  return v_branch;
end;
$$;
revoke all on function wms_private.erp_branch_for_key(text) from public;

create or replace function public.erp_events(p_api_key text, p_after bigint default 0, p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_branch text := wms_private.erp_branch_for_key(p_api_key);
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 1000));
  v_events jsonb;
  v_last bigint;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'type', e.event_type, 'documentId', e.document_id,
           'createdAt', e.created_at, 'data', e.data) order by e.id), '[]'::jsonb),
         max(e.id)
    into v_events, v_last
  from (select * from wms_private.erp_events
        where branch_id = v_branch and id > greatest(coalesce(p_after, 0), 0)
        order by id limit v_limit) e;
  return jsonb_build_object(
    'branchId', v_branch,
    'events', v_events,
    'nextCursor', coalesce(v_last, greatest(coalesce(p_after, 0), 0)),
    'hasMore', jsonb_array_length(v_events) = v_limit
  );
end;
$$;

create or replace function public.erp_stock(p_api_key text, p_warehouse_id text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_branch text := wms_private.erp_branch_for_key(p_api_key);
  v_wh text := nullif(upper(btrim(coalesce(p_warehouse_id, ''))), '');
  v_items jsonb;
begin
  with stock as (
    select upper(btrim(payload->>'skuId')) sku,
           max(payload->>'skuName') sku_name,
           coalesce(payload->>'warehouseId', 'WH-CENTRAL') wh,
           sum((payload->>'qty')::numeric) on_hand,
           sum(case when wms_private.stock_pickable(payload) then (payload->>'qty')::numeric else 0 end) pickable
    from public.wms_documents
    where branch_id = v_branch and collection_name = 'stock' and document_id not like 'SYSTEM\_%'
      and jsonb_typeof(payload->'qty') = 'number'
      and (v_wh is null or upper(coalesce(payload->>'warehouseId', 'WH-CENTRAL')) = v_wh)
    group by 1, 3
  ), reserved as (
    select upper(btrim(payload->>'skuId')) sku,
           coalesce(payload->>'warehouseId', 'WH-CENTRAL') wh,
           sum((payload->>'qty')::numeric) qty
    from public.wms_documents
    where branch_id = v_branch and collection_name = 'orders' and payload->>'status' = 'Pending'
      and not coalesce(wms_private.order_deducted(payload), false)
      and (v_wh is null or upper(coalesce(payload->>'warehouseId', 'WH-CENTRAL')) = v_wh)
    group by 1, 2
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'skuId', s.sku, 'skuName', s.sku_name, 'warehouseId', s.wh,
           'onHand', s.on_hand, 'pickable', s.pickable,
           'reserved', coalesce(r.qty, 0),
           'available', greatest(s.pickable - coalesce(r.qty, 0), 0)
         ) order by s.sku, s.wh), '[]'::jsonb)
    into v_items
  from stock s left join reserved r on r.sku = s.sku and r.wh = s.wh;
  return jsonb_build_object('branchId', v_branch, 'generatedAt', now(), 'items', v_items);
end;
$$;

revoke all on function public.erp_api_key_status(text) from public, anon;
revoke all on function public.erp_api_key_rotate(text) from public, anon;
revoke all on function public.erp_api_key_revoke(text) from public, anon;
revoke all on function public.erp_recent_events(text, integer) from public, anon;
grant execute on function public.erp_api_key_status(text) to authenticated;
grant execute on function public.erp_api_key_rotate(text) to authenticated;
grant execute on function public.erp_api_key_revoke(text) to authenticated;
grant execute on function public.erp_recent_events(text, integer) to authenticated;

revoke all on function public.erp_events(text, bigint, integer) from public;
revoke all on function public.erp_stock(text, text) from public;
grant execute on function public.erp_events(text, bigint, integer) to anon, authenticated;
grant execute on function public.erp_stock(text, text) to anon, authenticated;

-- 5. Retention: keep 30 days of events --------------------------------------------------

create or replace function wms_private.prune_erp_events()
returns void language sql security definer set search_path = '' as $$
  delete from wms_private.erp_events where created_at < now() - interval '30 days';
$$;
revoke all on function wms_private.prune_erp_events() from public;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'wms-erp-events-prune';
    perform cron.schedule('wms-erp-events-prune', '30 18 * * *', 'select wms_private.prune_erp_events();');
  end if;
end;
$$;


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
