-- 12: Master Distributor + Master Logistik + peran Finance.
-- Jalankan setelah 11; aman dijalankan ulang.
--   * distributors / logistics: berlaku untuk semua cabang, ditulis hanya lewat fungsi di bawah.
--   * Status pembayaran: KIRIM = boleh diproses, HOLD = order boleh masuk tetapi picking terkunci,
--     TERMINATE = order baru ditolak. Dijaga trigger, jadi berlaku untuk form, impor, API ERP, dan semua layar picking.
--   * Pelanggan yang tidak ada di master dan Transfer Cabang tidak terpengaruh.
begin;

-- Sama dengan normalizeCustomerKey di src/utils/outboundEdPolicy.ts.
create or replace function wms_private.customer_key(p_name text)
returns text language sql immutable set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(lower(btrim(coalesce(p_name, ''))), '^(pt|cv|ud|fa|pd)\.?\s+', ''), '[^a-z0-9]+', ' ', 'g'))
$$;

create table if not exists public.logistics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  sla_days integer not null check (sla_days between 1 and 90),
  is_active boolean not null default true,
  notes text not null default '' check (length(notes) <= 500),
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
create unique index if not exists logistics_name_key on public.logistics (lower(btrim(name)));

create table if not exists public.distributors (
  id uuid primary key default gen_random_uuid(),
  code text not null check (length(btrim(code)) between 1 and 40),
  name text not null check (length(btrim(name)) between 1 and 200),
  name_key text not null check (name_key <> ''),
  address text not null default '' check (length(address) <= 500),
  phone text not null default '' check (length(phone) <= 40),
  logistic_id uuid references public.logistics(id),
  payment_status text not null default 'KIRIM' check (payment_status in ('KIRIM', 'HOLD', 'TERMINATE')),
  status_reason text not null default '' check (length(status_reason) <= 500),
  status_updated_at timestamptz not null default now(),
  status_updated_by text not null default '',
  notes text not null default '' check (length(notes) <= 500),
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);
create unique index if not exists distributors_code_key on public.distributors (upper(btrim(code)));
create unique index if not exists distributors_name_key on public.distributors (name_key);

create table if not exists public.distributor_status_history (
  id bigint generated always as identity primary key,
  distributor_id uuid not null references public.distributors(id),
  old_status text,
  new_status text not null,
  reason text not null default '',
  actor_id uuid,
  actor_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists distributor_status_history_distributor on public.distributor_status_history (distributor_id, created_at desc);

alter table public.logistics enable row level security;
alter table public.distributors enable row level security;
alter table public.distributor_status_history enable row level security;
revoke all on public.logistics, public.distributors, public.distributor_status_history from public, anon, authenticated;
grant select on public.logistics, public.distributors, public.distributor_status_history to authenticated;
drop policy if exists logistics_read on public.logistics;
create policy logistics_read on public.logistics for select to authenticated using ((select public.wms_current_role()) is not null);
drop policy if exists distributors_read on public.distributors;
create policy distributors_read on public.distributors for select to authenticated using ((select public.wms_current_role()) is not null);
drop policy if exists distributor_status_history_read on public.distributor_status_history;
create policy distributor_status_history_read on public.distributor_status_history for select to authenticated
  using ((select public.wms_current_role()) in ('Administrator', 'Admin', 'Finance'));

do $$ declare t text; begin
  foreach t in array array['distributors', 'logistics'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------- peran Finance
alter table public.profiles drop constraint if exists profiles_role_check;
alter table public.profiles add constraint profiles_role_check check (role in
  ('Administrator', 'Admin', 'Picker', 'Packer', 'Shipping', 'Viewer', 'Operator Opname', 'Operator Inbound', 'Finance'));

-- Ubah admin_manage_user yang sedang terpasang: terima Finance, dan hanya Administrator yang boleh memberikannya.
do $do$
declare def text; changed text;
begin
  select pg_get_functiondef('public.admin_manage_user(jsonb)'::regprocedure) into def;
  if position('''Finance''' in def) = 0 then
    changed := replace(def, '''Operator Opname'', ''Operator Inbound'')', '''Operator Opname'', ''Operator Inbound'', ''Finance'')');
    if changed = def then raise exception 'Daftar peran di admin_manage_user tidak ditemukan'; end if;
    def := changed;
    changed := replace(def, 'v_role = ''Administrator'' then', 'v_role in (''Administrator'', ''Finance'') then');
    if changed = def then raise exception 'Penjaga peran di admin_manage_user tidak ditemukan'; end if;
    changed := replace(changed, 'dapat memberikan akses Administrator.', 'dapat memberikan akses Administrator atau Finance.');
    execute changed;
  end if;
end $do$;

-- ---------------------------------------------------------------- tulis master
create or replace function wms_private.actor_name()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(btrim(full_name), ''), email, '') from public.profiles where id = auth.uid() and is_active
$$;

create or replace function public.save_logistic(p jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := nullif(p->>'id', '')::uuid; v_name text := btrim(coalesce(p->>'name', '')); v_sla integer;
begin
  if not public.wms_is_admin() then raise exception 'Hanya Admin yang dapat mengubah Master Logistik.'; end if;
  if length(v_name) not between 1 and 120 then raise exception 'Nama logistik wajib diisi (maksimal 120 karakter).'; end if;
  if coalesce(p->>'slaDays', '') !~ '^[0-9]{1,2}$' or (p->>'slaDays')::integer not between 1 and 90 then
    raise exception 'Target SLA harus 1-90 hari.';
  end if;
  v_sla := (p->>'slaDays')::integer;
  if exists (select 1 from public.logistics where lower(btrim(name)) = lower(v_name) and id is distinct from v_id) then
    raise exception 'Logistik "%" sudah terdaftar.', v_name;
  end if;
  if v_id is null then
    insert into public.logistics(name, sla_days, is_active, notes, updated_by)
    values (v_name, v_sla, coalesce((p->>'isActive')::boolean, true), left(btrim(coalesce(p->>'notes', '')), 500), wms_private.actor_name())
    returning id into v_id;
  else
    update public.logistics set name = v_name, sla_days = v_sla, is_active = coalesce((p->>'isActive')::boolean, true),
      notes = left(btrim(coalesce(p->>'notes', '')), 500), updated_at = now(), updated_by = wms_private.actor_name()
    where id = v_id;
    if not found then raise exception 'Logistik tidak ditemukan. Muat ulang data.'; end if;
  end if;
  return v_id;
end $$;

-- p_rows: [{id?, code, name, address, phone, logisticId, notes}]. Tanpa id dicocokkan dengan kode (impor Excel).
-- Status pembayaran tidak pernah diubah di sini.
create or replace function public.save_distributors(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r jsonb; v_id uuid; v_code text; v_name text; v_key text; v_logistic uuid; v_old public.distributors%rowtype;
  v_created integer := 0; v_updated integer := 0; v_actor text; v_role text := public.wms_current_role(); v_dup text;
begin
  if not public.wms_is_admin() then raise exception 'Hanya Admin yang dapat mengubah Master Distributor.'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then
    raise exception 'Data distributor harus berisi 1-5000 baris.';
  end if;
  v_actor := wms_private.actor_name();
  for r in select value from jsonb_array_elements(p_rows) loop
    v_code := upper(btrim(coalesce(r->>'code', '')));
    v_name := btrim(coalesce(r->>'name', ''));
    v_key := wms_private.customer_key(v_name);
    if length(v_code) not between 1 and 40 then raise exception 'Kode distributor wajib diisi, maksimal 40 karakter (%).', v_name; end if;
    if length(v_name) not between 1 and 200 or v_key = '' then raise exception 'Nama distributor % wajib diisi.', v_code; end if;
    if length(btrim(coalesce(r->>'address', ''))) > 500 or length(btrim(coalesce(r->>'phone', ''))) > 40 or length(btrim(coalesce(r->>'notes', ''))) > 500 then
      raise exception 'Alamat, telepon, atau catatan distributor % terlalu panjang.', v_code;
    end if;
    v_logistic := nullif(r->>'logisticId', '')::uuid;
    if v_logistic is not null and not exists (select 1 from public.logistics where id = v_logistic) then
      raise exception 'Logistik distributor % tidak ditemukan.', v_code;
    end if;
    v_id := nullif(r->>'id', '')::uuid;
    v_old := null;
    if v_id is not null then
      select * into v_old from public.distributors where id = v_id for update;
      if not found then raise exception 'Distributor % tidak ditemukan. Muat ulang data.', v_code; end if;
    else
      select * into v_old from public.distributors where upper(btrim(code)) = v_code for update;
    end if;
    -- Ganti nama akan melepas kunci Hold/Terminate dari order, jadi hanya untuk Administrator.
    if v_old.id is not null and v_old.payment_status <> 'KIRIM' and v_old.name_key <> v_key and v_role <> 'Administrator' then
      raise exception 'Nama distributor % berstatus % hanya dapat diganti Administrator.', v_code, v_old.payment_status;
    end if;
    select name into v_dup from public.distributors where name_key = v_key and id is distinct from v_old.id;
    if found then raise exception 'Nama "%" sudah dipakai distributor lain ("%").', v_name, v_dup; end if;
    if exists (select 1 from public.distributors where upper(btrim(code)) = v_code and id is distinct from v_old.id) then
      raise exception 'Kode distributor % sudah dipakai.', v_code;
    end if;
    if v_old.id is null then
      insert into public.distributors(code, name, name_key, address, phone, logistic_id, notes, status_updated_by, updated_by)
      values (v_code, v_name, v_key, btrim(coalesce(r->>'address', '')), btrim(coalesce(r->>'phone', '')), v_logistic, btrim(coalesce(r->>'notes', '')), v_actor, v_actor);
      v_created := v_created + 1;
    else
      update public.distributors set code = v_code, name = v_name, name_key = v_key, address = btrim(coalesce(r->>'address', '')),
        phone = btrim(coalesce(r->>'phone', '')), logistic_id = v_logistic, notes = btrim(coalesce(r->>'notes', '')), updated_at = now(), updated_by = v_actor
      where id = v_old.id;
      v_updated := v_updated + 1;
    end if;
  end loop;
  return jsonb_build_object('created', v_created, 'updated', v_updated);
end $$;

create or replace function public.set_distributor_status(p_id uuid, p_status text, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_old text; v_reason text := btrim(coalesce(p_reason, '')); v_actor text := wms_private.actor_name();
begin
  if coalesce(public.wms_current_role(), '') not in ('Administrator', 'Finance') then
    raise exception 'Status pembayaran hanya dapat diubah Finance atau Administrator.';
  end if;
  if p_status is null or p_status not in ('KIRIM', 'HOLD', 'TERMINATE') then raise exception 'Status pembayaran tidak valid.'; end if;
  if length(v_reason) > 500 or (p_status <> 'KIRIM' and length(v_reason) < 3) then
    raise exception 'Alasan Hold/Terminate wajib diisi (3-500 karakter).';
  end if;
  select payment_status into v_old from public.distributors where id = p_id for update;
  if not found then raise exception 'Distributor tidak ditemukan. Muat ulang data.'; end if;
  if v_old = p_status then return; end if;
  update public.distributors set payment_status = p_status, status_reason = v_reason, status_updated_at = now(), status_updated_by = v_actor where id = p_id;
  insert into public.distributor_status_history(distributor_id, old_status, new_status, reason, actor_id, actor_name)
  values (p_id, v_old, p_status, v_reason, auth.uid(), v_actor);
end $$;

revoke all on function public.save_logistic(jsonb), public.save_distributors(jsonb), public.set_distributor_status(uuid, text, text) from public, anon;
grant execute on function public.save_logistic(jsonb), public.save_distributors(jsonb), public.set_distributor_status(uuid, text, text) to authenticated;
revoke all on function wms_private.actor_name(), wms_private.customer_key(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- jaga order
create or replace function wms_private.guard_order_distributor()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p jsonb := new.payload; prev jsonb := '{}'; dist public.distributors%rowtype; ship public.logistics%rowtype; is_new boolean := false; starts boolean;
begin
  if new.collection_name <> 'orders' or nullif(p->>'branchTransferId', '') is not null
     or coalesce(p->>'status', '') = 'Cancelled' or nullif(current_setting('wms.restore_operation_id', true), '') is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    prev := old.payload;
  else
    -- UPSERT menjalankan BEFORE INSERT lebih dulu; baris yang sudah ada diperiksa oleh trigger UPDATE.
    if exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders' and d.document_id = new.document_id) then return new; end if;
  end if;
  starts := (nullif(p->>'pickingBy', '') is not null and p->>'pickingBy' is distinct from prev->>'pickingBy')
    or (coalesce(wms_private.order_deducted(p), false) and not coalesce(wms_private.order_deducted(prev), false));
  if not starts and tg_op = 'UPDATE' and p->>'customerName' is not distinct from prev->>'customerName' then return new; end if;

  if tg_op = 'UPDATE' and not coalesce(wms_private.order_deducted(prev), false)
     and wms_private.customer_key(p->>'customerName') is distinct from wms_private.customer_key(prev->>'customerName')
     and exists (select 1 from public.distributors where name_key = wms_private.customer_key(prev->>'customerName') and payment_status <> 'KIRIM') then
    raise exception 'Nama customer order % tidak dapat diganti selama distributornya berstatus Hold/Terminate.', p->>'referenceNumber';
  end if;

  select * into dist from public.distributors where name_key = wms_private.customer_key(p->>'customerName');
  if tg_op = 'INSERT' and dist.payment_status in ('HOLD', 'TERMINATE') then
    is_new := not exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = p->>'referenceNumber' and d.payload->>'status' is distinct from 'Cancelled');
    -- Pecahan baris saat packing (order sudah dipicking sebelum Hold) tetap boleh diselesaikan.
    starts := starts and not exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = p->>'referenceNumber' and coalesce(wms_private.order_deducted(d.payload), false));
  end if;
  if dist.payment_status = 'TERMINATE' and (is_new or starts) then
    raise exception 'Distributor % berstatus TERMINATE (kontrak berakhir). Order % ditolak.', dist.name, p->>'referenceNumber';
  end if;
  if dist.payment_status = 'HOLD' and starts then
    raise exception 'Distributor % berstatus HOLD (pembayaran). Order % belum boleh dipicking; hubungi Finance.', dist.name, p->>'referenceNumber';
  end if;

  -- Logistik + target SLA disalin ke order saat dibuat, supaya perubahan master tidak mengubah order lama.
  if tg_op = 'INSERT' and p->>'logisticName' is null then
    if dist.id is not null then p := p || jsonb_build_object('distributorId', dist.id); end if;
    if coalesce(p->>'logisticId', '') ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
      select * into ship from public.logistics where id = (p->>'logisticId')::uuid and is_active;
    elsif dist.logistic_id is not null then
      select * into ship from public.logistics where id = dist.logistic_id and is_active;
    end if;
    p := p - 'logisticId';
    if ship.id is not null then
      p := p || jsonb_build_object('logisticId', ship.id, 'logisticName', ship.name, 'logisticSlaDays', ship.sla_days);
    end if;
    new.payload := p;
  end if;
  return new;
end $$;
revoke all on function wms_private.guard_order_distributor() from public, anon, authenticated;

drop trigger if exists guard_order_distributor on public.wms_documents;
create trigger guard_order_distributor before insert or update on public.wms_documents
  for each row when (new.collection_name = 'orders') execute function wms_private.guard_order_distributor();

commit;
