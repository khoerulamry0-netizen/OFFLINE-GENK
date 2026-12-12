-- OFFLINE DIVISION WMS: Stock Opname Scan (sesi SO, blind count multi-batch, rekonsiliasi).
-- so_sessions   : one stock opname session per branch (OPEN / RECOUNT / CLOSED)
-- so_reference  : reference stock per warehouse + SKU (WMS snapshot or ERP Excel).
--                 Hidden from Operator Opname (blind count).
-- so_counts     : physical counts per rack / SKU / batch, round 1 (Count 1) or 2 (Recount)
-- All writes go through the security-definer functions below. Run after 01-07. Safe to run again.

create table if not exists public.so_sessions (
  id uuid primary key,
  branch_id text not null references public.branches(id),
  name text not null check (length(name) between 1 and 120),
  status text not null default 'OPEN' check (status in ('OPEN', 'RECOUNT', 'CLOSED')),
  reference_source text not null default 'WMS' check (reference_source in ('WMS', 'EXCEL')),
  created_by uuid,
  created_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  events jsonb not null default '[]'::jsonb
);
create index if not exists so_sessions_branch_idx on public.so_sessions (branch_id, created_at desc);

create table if not exists public.so_reference (
  session_id uuid not null references public.so_sessions(id) on delete cascade,
  warehouse_id text not null,
  sku_id text not null,
  barcode text not null default '',
  sku_name text not null default '',
  qty bigint not null check (qty >= 0),
  primary key (session_id, warehouse_id, sku_id)
);

create table if not exists public.so_counts (
  id uuid primary key,
  session_id uuid not null references public.so_sessions(id) on delete cascade,
  branch_id text not null,
  round smallint not null check (round in (1, 2)),
  warehouse_id text not null,
  zone text not null check (zone in ('BESAR', 'KECIL')),
  location text not null,
  sku_id text not null default '',
  barcode text not null default '',
  sku_name text not null default '',
  unregistered boolean not null default false,
  batch_code text not null default '',
  expired_date text not null default '',
  cartons integer not null default 0,
  pcs_per_carton integer not null default 0,
  inners integer not null default 0,
  pcs_per_inner integer not null default 0,
  loose integer not null default 0,
  qty bigint not null check (qty >= 0),
  counter_id uuid,
  counter_name text,
  created_at timestamptz not null default now()
);
create index if not exists so_counts_session_idx on public.so_counts (session_id, created_at desc);

alter table public.so_sessions enable row level security;
alter table public.so_reference enable row level security;
alter table public.so_counts enable row level security;

drop policy if exists so_sessions_read on public.so_sessions;
create policy so_sessions_read on public.so_sessions for select to authenticated
  using (wms_private.can_access_branch(branch_id) or (select wms_private.is_inventory_viewer()));

drop policy if exists so_counts_read on public.so_counts;
create policy so_counts_read on public.so_counts for select to authenticated
  using (wms_private.can_access_branch(branch_id) or (select wms_private.is_inventory_viewer()));

drop policy if exists so_reference_read on public.so_reference;
create policy so_reference_read on public.so_reference for select to authenticated
  using (
    (select public.wms_current_role()) in ('Administrator', 'Admin', 'Viewer')
    and exists (select 1 from public.so_sessions s where s.id = session_id
                and (wms_private.can_access_branch(s.branch_id) or (select wms_private.is_inventory_viewer())))
  );

revoke all on public.so_sessions, public.so_reference, public.so_counts from anon;
grant select on public.so_sessions, public.so_reference, public.so_counts to authenticated;

-- Admin: create / status / reference / delete a session.
create or replace function public.so_session_action(
  p_id uuid, p_action text, p_branch text default null, p_name text default null,
  p_status text default null, p_reference jsonb default null, p_source text default null)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  actor public.profiles%rowtype; s public.so_sessions%rowtype; r jsonb; n integer;
begin
  select * into actor from public.profiles where id = auth.uid() and is_active;
  if not found or actor.role not in ('Administrator', 'Admin') then raise exception 'Hanya Admin yang dapat mengatur sesi Stock Opname'; end if;
  if p_id is null then raise exception 'ID sesi tidak valid'; end if;
  perform pg_advisory_xact_lock(hashtextextended('so-session:' || p_id::text, 0));
  select * into s from public.so_sessions where id = p_id for update;

  if p_action = 'create' then
    if s.id is not null then return to_jsonb(s); end if;
    if not wms_private.can_access_branch(p_branch) then raise exception 'Akses cabang ditolak'; end if;
    if length(btrim(coalesce(p_name, ''))) not between 1 and 120 then raise exception 'Nama sesi wajib diisi (maks. 120 karakter)'; end if;
    insert into public.so_sessions (id, branch_id, name, reference_source, created_by, created_by_name, events)
    values (p_id, p_branch, btrim(p_name), case when p_source = 'EXCEL' then 'EXCEL' else 'WMS' end, actor.id,
            coalesce(nullif(actor.full_name, ''), actor.email),
            jsonb_build_array(jsonb_build_object('status', 'OPEN', 'at', now(), 'name', coalesce(nullif(actor.full_name, ''), actor.email))))
    returning * into s;
    p_action := 'set_reference';
  end if;
  if s.id is null then raise exception 'Sesi tidak ditemukan'; end if;
  if not wms_private.can_access_branch(s.branch_id) then raise exception 'Akses cabang ditolak'; end if;

  if p_action = 'set_reference' then
    if s.status = 'CLOSED' then raise exception 'Sesi Stock Opname berstatus CLOSED tidak boleh diubah.'; end if;
    if jsonb_typeof(p_reference) is distinct from 'array' or jsonb_array_length(p_reference) > 50000 then raise exception 'Data acuan stok tidak valid'; end if;
    for r in select value from jsonb_array_elements(p_reference) loop
      if length(btrim(coalesce(r->>'warehouseId', ''))) not between 1 and 100 or length(btrim(coalesce(r->>'skuId', ''))) not between 1 and 100
         or coalesce(r->>'qty', '') !~ '^[0-9]{1,12}$' then
        raise exception 'Baris acuan tidak valid: %', left(r::text, 200);
      end if;
    end loop;
    delete from public.so_reference where session_id = s.id;
    insert into public.so_reference (session_id, warehouse_id, sku_id, barcode, sku_name, qty)
    select s.id, x.wh, x.sku, max(x.bc), max(x.nm), sum(x.q)
    from (select btrim(value->>'warehouseId') wh, upper(btrim(value->>'skuId')) sku, left(btrim(coalesce(value->>'barcode', '')), 100) bc,
                 left(btrim(coalesce(value->>'skuName', '')), 200) nm, (value->>'qty')::bigint q
          from jsonb_array_elements(p_reference)) x
    group by x.wh, x.sku;
    get diagnostics n = row_count;
    update public.so_sessions set reference_source = case when p_source = 'EXCEL' then 'EXCEL' else 'WMS' end, updated_at = now(),
      events = events || jsonb_build_array(jsonb_build_object('status', 'REFERENCE', 'at', now(), 'name', coalesce(nullif(actor.full_name, ''), actor.email), 'notes', n || ' SKU acuan ' || coalesce(p_source, 'WMS')))
    where id = s.id returning * into s;
  elsif p_action = 'set_status' then
    if coalesce(p_status, '') not in ('OPEN', 'RECOUNT', 'CLOSED') then raise exception 'Status tidak valid'; end if;
    update public.so_sessions set status = p_status, updated_at = now(),
      events = events || jsonb_build_array(jsonb_build_object('status', p_status, 'at', now(), 'name', coalesce(nullif(actor.full_name, ''), actor.email)))
    where id = s.id returning * into s;
  elsif p_action = 'delete' then
    if s.status = 'CLOSED' then raise exception 'Sesi Stock Opname berstatus CLOSED tidak boleh dihapus atau diubah.'; end if;
    delete from public.so_sessions where id = s.id;
    return jsonb_build_object('deleted', true);
  else
    raise exception 'Aksi tidak valid';
  end if;
  return to_jsonb(s);
end;
$$;

-- Counter: save all batch rows of one SKU at one rack (idempotent by row id, for the offline queue).
create or replace function public.so_submit_counts(p_session uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path to '' as $$
declare
  actor public.profiles%rowtype; s public.so_sessions%rowtype; r jsonb; inserted integer := 0;
  c integer; ppc integer; i integer; ppi integer; l integer; q bigint; zone text; ed text;
begin
  select * into actor from public.profiles where id = auth.uid() and is_active;
  if not found or actor.role not in ('Operator Opname', 'Admin', 'Administrator') then raise exception 'Akses Stock Opname ditolak'; end if;
  select * into s from public.so_sessions where id = p_session;
  if s.id is null then raise exception 'Sesi Stock Opname tidak ditemukan'; end if;
  if not wms_private.can_access_branch(s.branch_id) then raise exception 'Akses cabang ditolak'; end if;
  if s.status = 'CLOSED' then raise exception 'Sesi SO sudah berstatus CLOSED. Input data tidak diizinkan.'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 50 then raise exception 'Isi 1 sampai 50 baris batch'; end if;
  for r in select value from jsonb_array_elements(p_rows) loop
    zone := coalesce(r->>'zone', '');
    if (r->>'id') is null or coalesce(r->>'round', '') not in ('1', '2') or zone not in ('BESAR', 'KECIL')
       or length(btrim(coalesce(r->>'warehouseId', ''))) not between 1 and 100
       or length(btrim(coalesce(r->>'location', ''))) not between 1 and 80
       or (btrim(coalesce(r->>'skuId', '')) = '' and btrim(coalesce(r->>'barcode', '')) = '')
       or length(coalesce(r->>'skuId', '')) > 100 or length(coalesce(r->>'barcode', '')) > 100
       or length(coalesce(r->>'batchCode', '')) > 100 or length(coalesce(r->>'skuName', '')) > 200 then
      raise exception 'Baris hitung tidak valid';
    end if;
    c := coalesce(nullif(r->>'cartons', ''), '0')::integer; ppc := coalesce(nullif(r->>'pcsPerCarton', ''), '0')::integer;
    i := coalesce(nullif(r->>'inners', ''), '0')::integer; ppi := coalesce(nullif(r->>'pcsPerInner', ''), '0')::integer;
    l := coalesce(nullif(r->>'loose', ''), '0')::integer;
    if least(c, ppc, i, ppi, l) < 0 or greatest(c, ppc, i, ppi, l) > 100000000 then raise exception 'Jumlah tidak valid'; end if;
    q := c::bigint * ppc + i::bigint * ppi + l;
    if q <= 0 then raise exception 'Baris batch masih 0 pcs. Isi jumlah barang atau hapus baris kosong.'; end if;
    ed := btrim(coalesce(r->>'expiredDate', ''));
    if ed <> '' and (ed !~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' or to_char(to_date(ed, 'DD/MM/YYYY'), 'DD/MM/YYYY') <> ed) then raise exception 'Exp Date tidak valid (DD/MM/YYYY)'; end if;
    insert into public.so_counts (id, session_id, branch_id, round, warehouse_id, zone, location, sku_id, barcode, sku_name, unregistered,
      batch_code, expired_date, cartons, pcs_per_carton, inners, pcs_per_inner, loose, qty, counter_id, counter_name)
    values ((r->>'id')::uuid, s.id, s.branch_id, (r->>'round')::smallint, btrim(r->>'warehouseId'), zone, upper(btrim(r->>'location')),
      upper(btrim(coalesce(r->>'skuId', ''))), btrim(coalesce(r->>'barcode', '')), btrim(coalesce(r->>'skuName', '')), coalesce((r->>'unregistered')::boolean, false),
      upper(wms_private.production_code_key(r->>'batchCode')), ed, c, ppc, i, ppi, l, q, actor.id, coalesce(nullif(actor.full_name, ''), actor.email))
    on conflict (id) do nothing;
    if found then inserted := inserted + 1; end if;
  end loop;
  return inserted;
end;
$$;

-- Delete one count row: the counter who made it, or an Admin. Not when the session is CLOSED.
create or replace function public.so_delete_count(p_id uuid)
returns void language plpgsql security definer set search_path to '' as $$
declare actor public.profiles%rowtype; c public.so_counts%rowtype; st text;
begin
  select * into actor from public.profiles where id = auth.uid() and is_active;
  if not found or actor.role not in ('Operator Opname', 'Admin', 'Administrator') then raise exception 'Akses Stock Opname ditolak'; end if;
  select * into c from public.so_counts where id = p_id;
  if c.id is null then return; end if;
  select status into st from public.so_sessions where id = c.session_id;
  if st = 'CLOSED' then raise exception 'Sesi Stock Opname berstatus CLOSED tidak boleh dihapus atau diubah.'; end if;
  if not wms_private.can_access_branch(c.branch_id) or (actor.role = 'Operator Opname' and c.counter_id is distinct from actor.id) then
    raise exception 'Hanya petugas yang menghitung atau Admin yang dapat menghapus';
  end if;
  delete from public.so_counts where id = p_id;
end;
$$;

revoke all on function public.so_session_action(uuid, text, text, text, text, jsonb, text) from public, anon;
revoke all on function public.so_submit_counts(uuid, jsonb) from public, anon;
revoke all on function public.so_delete_count(uuid) from public, anon;
grant execute on function public.so_session_action(uuid, text, text, text, text, jsonb, text) to authenticated;
grant execute on function public.so_submit_counts(uuid, jsonb) to authenticated;
grant execute on function public.so_delete_count(uuid) to authenticated;
