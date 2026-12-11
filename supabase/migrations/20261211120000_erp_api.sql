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
