-- 13: Pengiriman (kirim, nomor resi, tanggal diterima).
-- Jalankan setelah 12; aman dijalankan ulang.
-- Data disimpan di order: shipped, shippedAt, shippedBy, resiNumber, logisticId/Name/SlaDays,
-- deliveredDate (YYYY-MM-DD, WIB), deliveredTo, deliveredBy.
begin;

create index if not exists wms_documents_order_reference on public.wms_documents (branch_id, (payload->>'referenceNumber'))
  where collection_name = 'orders';

-- p_rows: [{ref, action, ...}], semua berhasil atau semua batal.
--   ship:      shippedAt (ISO), resi?, logisticId?
--   resi:      resi ('' = hapus)
--   deliver:   deliveredDate, deliveredTo?   (boleh dipakai lagi untuk koreksi)
--   undo_deliver / undo_ship: reason (khusus Admin)
create or replace function public.update_shipments(p_branch_id text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; v_role text := public.wms_current_role(); v_actor text := wms_private.actor_name();
  v_ref text; v_action text; v_label text; v_first jsonb; v_patch jsonb; v_drop text[]; v_resi text; v_reason text;
  v_shipped_at timestamptz; v_done_at timestamptz; v_date date; v_ship public.logistics%rowtype;
  v_today date := (now() at time zone 'Asia/Jakarta')::date; v_count integer := 0;
begin
  if auth.uid() is null or coalesce(v_role, '') not in ('Administrator', 'Admin', 'Shipping') or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'Akses Pengiriman ditolak untuk pengguna atau cabang ini.';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 1000 then
    raise exception 'Pilih 1-1000 order.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || p_branch_id, 0));
  perform set_config('wms.operation_id', gen_random_uuid()::text, true);
  perform set_config('wms.operation_type', 'SHIPMENT', true);

  for r in select value from jsonb_array_elements(p_rows) loop
    v_ref := coalesce(r->>'ref', ''); v_action := coalesce(r->>'action', '');
    v_patch := '{}'; v_drop := array[]::text[]; v_reason := btrim(coalesce(r->>'reason', ''));

    perform 1 from public.wms_documents d where d.branch_id = p_branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = v_ref order by d.document_id for update;
    select d.payload into v_first from public.wms_documents d where d.branch_id = p_branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = v_ref and d.payload->>'status' is distinct from 'Cancelled'
      order by d.document_id limit 1;
    if v_first is null then raise exception 'Order % tidak ditemukan di cabang %.', v_ref, p_branch_id; end if;
    v_label := coalesce(nullif(v_first->>'orderNumber', ''), v_ref);
    if nullif(v_first->>'branchTransferId', '') is not null then raise exception 'Order % adalah Transfer Cabang; penerimaannya lewat menu Transfer Cabang.', v_label; end if;
    if exists (select 1 from public.wms_documents d where d.branch_id = p_branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = v_ref and d.payload->>'status' not in ('Completed', 'Cancelled')) then
      raise exception 'Order % belum selesai packing.', v_label;
    end if;

    if v_action in ('ship', 'resi') and r ? 'resi' then
      v_resi := btrim(coalesce(r->>'resi', ''));
      if length(v_resi) > 300 or v_resi ~ '[[:cntrl:]]' then raise exception 'Nomor resi order % tidak valid (maksimal 300 karakter).', v_label; end if;
      if v_resi = '' then v_drop := v_drop || 'resiNumber'::text; else v_patch := v_patch || jsonb_build_object('resiNumber', v_resi); end if;
    end if;

    if v_action = 'ship' then
      if coalesce(v_first->>'shipped', '') = 'true' then raise exception 'Order % sudah dikirim.', v_label; end if;
      v_shipped_at := nullif(r->>'shippedAt', '')::timestamptz;
      if v_shipped_at is null then raise exception 'Waktu kirim order % wajib diisi.', v_label; end if;
      if v_shipped_at > now() + interval '5 minutes' then raise exception 'Waktu kirim order % tidak boleh di masa depan.', v_label; end if;
      select max(nullif(d.payload->>'completedAt', '')::timestamptz) into v_done_at from public.wms_documents d
        where d.branch_id = p_branch_id and d.collection_name = 'orders' and d.payload->>'referenceNumber' = v_ref and d.payload->>'status' = 'Completed';
      -- Input waktu di layar hanya sampai menit.
      if v_shipped_at < date_trunc('minute', v_done_at) then
        raise exception 'Waktu kirim order % lebih awal dari selesai packing (%).', v_label, to_char(v_done_at at time zone 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI');
      end if;
      if nullif(r->>'logisticId', '') is not null then
        select * into v_ship from public.logistics where id = (r->>'logisticId')::uuid and is_active;
        if not found then raise exception 'Logistik order % tidak ditemukan atau nonaktif.', v_label; end if;
        v_patch := v_patch || jsonb_build_object('logisticId', v_ship.id, 'logisticName', v_ship.name, 'logisticSlaDays', v_ship.sla_days);
      end if;
      v_patch := v_patch || jsonb_build_object('shipped', true, 'shippedBy', v_actor,
        'shippedAt', to_char(v_shipped_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
      perform set_config('wms.reason', 'Order dikirim', true);
    elsif v_action = 'resi' then
      if not (r ? 'resi') then raise exception 'Nomor resi order % wajib dikirim.', v_label; end if;
      perform set_config('wms.reason', 'Update nomor resi', true);
    elsif v_action = 'deliver' then
      if coalesce(v_first->>'shipped', '') <> 'true' then raise exception 'Order % belum dikirim.', v_label; end if;
      if coalesce(r->>'deliveredDate', '') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'Tanggal diterima order % wajib diisi.', v_label; end if;
      v_date := (r->>'deliveredDate')::date;
      if v_date > v_today then raise exception 'Tanggal diterima order % tidak boleh di masa depan.', v_label; end if;
      if v_date < ((v_first->>'shippedAt')::timestamptz at time zone 'Asia/Jakarta')::date then
        raise exception 'Tanggal diterima order % lebih awal dari tanggal kirim.', v_label;
      end if;
      if length(btrim(coalesce(r->>'deliveredTo', ''))) > 120 then raise exception 'Nama penerima order % terlalu panjang.', v_label; end if;
      v_patch := jsonb_build_object('deliveredDate', to_char(v_date, 'YYYY-MM-DD'), 'deliveredBy', v_actor);
      if btrim(coalesce(r->>'deliveredTo', '')) = '' then v_drop := v_drop || 'deliveredTo'::text;
      else v_patch := v_patch || jsonb_build_object('deliveredTo', btrim(r->>'deliveredTo')); end if;
      perform set_config('wms.reason', 'Paket diterima customer', true);
    elsif v_action in ('undo_deliver', 'undo_ship') then
      if v_role not in ('Administrator', 'Admin') then raise exception 'Pembatalan pengiriman hanya untuk Admin.'; end if;
      if length(v_reason) not between 3 and 500 then raise exception 'Alasan pembatalan wajib diisi (3-500 karakter).'; end if;
      if v_action = 'undo_deliver' then
        if v_first->>'deliveredDate' is null then raise exception 'Order % belum berstatus diterima.', v_label; end if;
        v_drop := array['deliveredDate', 'deliveredTo', 'deliveredBy'];
      else
        if coalesce(v_first->>'shipped', '') <> 'true' then raise exception 'Order % belum dikirim.', v_label; end if;
        if v_first->>'deliveredDate' is not null then raise exception 'Batalkan dulu status diterima order %.', v_label; end if;
        if nullif(v_first->>'manifestId', '') is not null then raise exception 'Order % ada di manifest %. Batalkan lewat manifest.', v_label, v_first->>'manifestId'; end if;
        v_drop := array['shipped', 'shippedAt', 'shippedBy', 'resiNumber'];
      end if;
      perform set_config('wms.reason', case v_action when 'undo_ship' then 'Batal kirim: ' else 'Batal diterima: ' end || v_reason, true);
    else
      raise exception 'Aksi pengiriman tidak valid.';
    end if;

    update public.wms_documents d set payload = (d.payload - v_drop) || v_patch
    where d.branch_id = p_branch_id and d.collection_name = 'orders' and d.payload->>'referenceNumber' = v_ref and d.payload->>'status' = 'Completed';
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;
revoke all on function public.update_shipments(text, jsonb) from public, anon;
grant execute on function public.update_shipments(text, jsonb) to authenticated;

commit;
