-- Digital proof of delivery (POD) for shipped orders.
-- * public.delivery_proofs: one immutable record per order reference per branch.
-- * Storage bucket "delivery-proofs" (private): photo / signature images under <branch>/<ref>/...
-- * public.record_delivery_proof(...): the only write path; Admin, Administrator or Shipping,
--   branch access required, every line of the order must be Completed (packed). A courier
--   manifest is optional: production B2B does not use the manifest screen.

begin;

create table if not exists public.delivery_proofs (
  id uuid primary key default gen_random_uuid(),
  branch_id text not null,
  order_reference text not null check (length(order_reference) between 1 and 160),
  manifest_id text,
  received_by text not null check (length(btrim(received_by)) between 2 and 120),
  received_at timestamptz not null,
  notes text check (notes is null or length(notes) <= 500),
  photo_path text,
  signature_path text,
  recorded_by uuid not null,
  recorded_by_name text,
  created_at timestamptz not null default now(),
  constraint delivery_proofs_has_evidence check (photo_path is not null or signature_path is not null)
);

-- One proof per order per branch, case-insensitive.
create unique index if not exists delivery_proofs_branch_ref_uidx on public.delivery_proofs (branch_id, upper(order_reference));

alter table public.delivery_proofs enable row level security;
revoke all on public.delivery_proofs from public, anon, authenticated;
grant select on public.delivery_proofs to authenticated;

drop policy if exists delivery_proofs_read on public.delivery_proofs;
create policy delivery_proofs_read on public.delivery_proofs
  for select to authenticated
  using (wms_private.can_access_branch(branch_id));

-- Private bucket, images only, 2 MB per file.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('delivery-proofs', 'delivery-proofs', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists delivery_proofs_object_insert on storage.objects;
create policy delivery_proofs_object_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and coalesce(public.wms_current_role() in ('Administrator', 'Admin', 'Shipping'), false)
    and wms_private.can_access_branch((storage.foldername(name))[1])
  );

drop policy if exists delivery_proofs_object_read on storage.objects;
create policy delivery_proofs_object_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'delivery-proofs'
    and wms_private.can_access_branch((storage.foldername(name))[1])
  );
-- No update/delete policies: evidence files are immutable for app users.

create or replace function public.record_delivery_proof(
  p_branch_id text,
  p_order_reference text,
  p_received_by text,
  p_received_at timestamptz,
  p_notes text,
  p_photo_path text,
  p_signature_path text
) returns public.delivery_proofs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role text := public.wms_current_role();
  v_actor text;
  v_ref text := btrim(coalesce(p_order_reference, ''));
  v_prefix text;
  v_manifest text;
  v_canonical text;
  v_rows integer;
  v_shipped integer;
  v_completed integer;
  v_row public.delivery_proofs;
  v_path text;
begin
  if auth.uid() is null or v_role is null or v_role not in ('Administrator', 'Admin', 'Shipping')
     or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'Akses bukti terima ditolak untuk pengguna atau cabang ini.';
  end if;
  if v_ref = '' or length(v_ref) > 160 then
    raise exception 'Nomor order tidak valid.';
  end if;
  if length(btrim(coalesce(p_received_by, ''))) not between 2 and 120 then
    raise exception 'Nama penerima wajib diisi (2-120 karakter).';
  end if;
  if p_received_at is null or p_received_at > now() + interval '10 minutes' or p_received_at < now() - interval '60 days' then
    raise exception 'Waktu diterima tidak valid (tidak boleh di masa depan atau lebih dari 60 hari lalu).';
  end if;
  if p_notes is not null and length(p_notes) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;
  if nullif(btrim(coalesce(p_photo_path, '')), '') is null and nullif(btrim(coalesce(p_signature_path, '')), '') is null then
    raise exception 'Lampirkan foto atau tanda tangan penerima.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('pod:' || p_branch_id || ':' || upper(v_ref), 0));

  select count(*),
         count(*) filter (where d.payload->>'shipped' = 'true' or nullif(d.payload->>'shippedAt', '') is not null),
         count(*) filter (where d.payload->>'status' = 'Completed'),
         max(d.payload->>'manifestId'),
         min(btrim(d.payload->>'referenceNumber'))
    into v_rows, v_shipped, v_completed, v_manifest, v_canonical
    from public.wms_documents d
   where d.branch_id = p_branch_id
     and d.collection_name = 'orders'
     and d.payload->>'status' is distinct from 'Cancelled'
     and upper(btrim(d.payload->>'referenceNumber')) = upper(v_ref);
  if v_rows = 0 then
    raise exception 'Order % tidak ditemukan di cabang ini.', v_ref;
  end if;
  if v_completed <> v_rows then
    raise exception 'Order % belum selesai dikemas (Completed).', v_ref;
  end if;
  v_ref := v_canonical; -- use the order's own spelling for the folder and the record

  -- Files must already be uploaded to this branch/order folder of the private bucket.
  v_prefix := p_branch_id || '/' || regexp_replace(v_ref, '[^A-Za-z0-9._-]', '_', 'g') || '/';
  foreach v_path in array array[nullif(btrim(coalesce(p_photo_path, '')), ''), nullif(btrim(coalesce(p_signature_path, '')), '')] loop
    continue when v_path is null;
    if left(v_path, length(v_prefix)) <> v_prefix or v_path ~ '\.\.' then
      raise exception 'Lokasi file bukti tidak sesuai order.';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'delivery-proofs' and o.name = v_path) then
      raise exception 'File bukti belum terunggah. Coba simpan lagi.';
    end if;
  end loop;

  select coalesce(nullif(btrim(full_name), ''), email) into v_actor from public.profiles where id = auth.uid();

  begin
    insert into public.delivery_proofs (branch_id, order_reference, manifest_id, received_by, received_at, notes,
                                        photo_path, signature_path, recorded_by, recorded_by_name)
    values (p_branch_id, v_ref, v_manifest, btrim(p_received_by), p_received_at, nullif(btrim(coalesce(p_notes, '')), ''),
            nullif(btrim(coalesce(p_photo_path, '')), ''), nullif(btrim(coalesce(p_signature_path, '')), ''), auth.uid(), v_actor)
    returning * into v_row;
  exception when unique_violation then
    raise exception 'Bukti terima order % sudah tercatat.', v_ref;
  end;
  return v_row;
end;
$$;

revoke all on function public.record_delivery_proof(text, text, text, timestamptz, text, text, text) from public, anon;
grant execute on function public.record_delivery_proof(text, text, text, timestamptz, text, text, text) to authenticated;

commit;
