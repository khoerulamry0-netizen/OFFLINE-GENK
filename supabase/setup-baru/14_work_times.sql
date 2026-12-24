-- 14: Waktu mulai picking dan packing yang permanen (pickStartAt, packStartAt) untuk Dashboard SLA & Produktivitas.
-- Jalankan setelah 13; aman dijalankan ulang.
-- pickingStartedAt/packingStartedAt dihapus aplikasi begitu proses selesai, jadi server menyimpan salinannya sendiri
-- dengan jam server. Order lama diisi dari log audit (activity_events).
begin;

create or replace function wms_private.stamp_work_times()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p jsonb := new.payload - array['pickStartAt', 'packStartAt']; prev jsonb; v_now jsonb := to_jsonb(clock_timestamp());
  v_pick jsonb; v_pack jsonb; v_deducted boolean;
begin
  if nullif(current_setting('wms.restore_operation_id', true), '') is not null then return new; end if;
  if tg_op = 'INSERT' then
    -- UPSERT menjalankan BEFORE INSERT lebih dulu; baris yang sudah ada ditangani trigger UPDATE.
    if exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders' and d.document_id = new.document_id) then return new; end if;
    -- Baris pecahan mengikuti waktu order induknya; nilai kiriman aplikasi tidak dipakai.
    select d.payload->'pickStartAt', d.payload->'packStartAt' into v_pick, v_pack from public.wms_documents d
      where d.branch_id = new.branch_id and d.collection_name = 'orders' and d.payload->>'referenceNumber' = p->>'referenceNumber'
        and d.payload->>'status' is distinct from 'Cancelled' and d.payload ? 'pickStartAt'
      order by d.document_id limit 1;
    new.payload := p || jsonb_strip_nulls(jsonb_build_object('pickStartAt', v_pick, 'packStartAt', v_pack));
    return new;
  end if;

  prev := old.payload;
  if prev->>'referenceNumber' is not distinct from p->>'referenceNumber' then
    v_pick := prev->'pickStartAt'; v_pack := prev->'packStartAt';
  end if;
  v_deducted := coalesce(wms_private.order_deducted(p), false);
  if p->>'status' = 'Pending' and not v_deducted then
    v_pack := null;
    if nullif(p->>'pickingBy', '') is null then v_pick := null;
    elsif v_pick is null or p->>'pickingBy' is distinct from prev->>'pickingBy' then v_pick := v_now; end if;
  elsif p->>'status' = 'Pending' then
    if nullif(p->>'packingBy', '') is null then v_pack := null;
    elsif v_pack is null or p->>'packingBy' is distinct from prev->>'packingBy' then v_pack := v_now; end if;
  end if;
  new.payload := p || jsonb_strip_nulls(jsonb_build_object('pickStartAt', v_pick, 'packStartAt', v_pack));
  return new;
end $$;
revoke all on function wms_private.stamp_work_times() from public, anon, authenticated;

drop trigger if exists stamp_work_times on public.wms_documents;

-- Isi order lama. Order yang sedang dipacking dilewati agar pekerjaan packer tidak terganggu.
do $$
declare o record; v_pick timestamptz; v_pack timestamptz; v_add jsonb;
begin
  perform set_config('wms.reason', 'SQL 14: waktu mulai picking/packing dari log audit', true);
  for o in
    select branch_id, document_id, payload from public.wms_documents
    where collection_name = 'orders' and payload->>'status' in ('Pending', 'Completed') and nullif(payload->>'pickedAt', '') is not null
      and nullif(payload->>'packingBy', '') is null and not payload ? 'pickStartAt'
  loop
    select max(e.created_at) into v_pick from public.activity_events e
      where e.branch_id = o.branch_id and e.entity_type = 'orders' and e.entity_id = o.document_id and e.action = 'UPDATE'
        and nullif(e.after_data->>'pickingBy', '') is not null and nullif(e.before_data->>'pickingBy', '') is null
        and e.created_at <= (o.payload->>'pickedAt')::timestamptz;
    v_pack := null;
    if o.payload->>'status' = 'Completed' then
      select max(e.created_at) into v_pack from public.activity_events e
        where e.branch_id = o.branch_id and e.entity_type = 'orders' and e.entity_id = o.document_id and e.action = 'UPDATE'
          and nullif(e.after_data->>'packingBy', '') is not null and nullif(e.before_data->>'packingBy', '') is null
          and e.created_at between (o.payload->>'pickedAt')::timestamptz and (o.payload->>'completedAt')::timestamptz;
    end if;
    v_add := jsonb_strip_nulls(jsonb_build_object('pickStartAt', v_pick, 'packStartAt', v_pack));
    if v_add <> '{}'::jsonb then
      update public.wms_documents set payload = payload || v_add
      where branch_id = o.branch_id and collection_name = 'orders' and document_id = o.document_id;
    end if;
  end loop;
end $$;

create trigger stamp_work_times before insert or update on public.wms_documents
  for each row when (new.collection_name = 'orders') execute function wms_private.stamp_work_times();

commit;
