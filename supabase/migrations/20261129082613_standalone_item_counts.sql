begin;
create or replace function public.submit_item_count(p_branch text, p_entry jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  entry_id uuid;
  qty bigint;
  sku text := upper(btrim(coalesce(p_entry->>'skuId','')));
  item_name text := btrim(coalesce(p_entry->>'skuName',''));
  barcode text := btrim(coalesce(p_entry->>'barcode',''));
  brand text := btrim(coalesce(p_entry->>'brand',''));
  rack text := upper(btrim(coalesce(p_entry->>'location','')));
  warehouse text := btrim(coalesce(p_entry->>'warehouseId',''));
  ed text := btrim(coalesce(p_entry->>'expiredDate',''));
  reason text := p_entry->>'reason';
  box text := btrim(coalesce(p_entry->>'box',''));
  entry_payload jsonb;
begin
  select * into actor from public.profiles where id=auth.uid() and is_active;
  if not found or actor.role not in ('Operator Opname','Admin','Administrator')
     or not wms_private.can_access_branch(p_branch) then
    raise exception 'Akses Count Barang ditolak';
  end if;
  if jsonb_typeof(p_entry) is distinct from 'object'
    or (sku='' and barcode='' and item_name='') or length(sku)>100 or length(barcode)>100
    or length(brand)>100 or length(rack) not between 1 and 100
    or length(warehouse) not between 1 and 100 or length(box)>100
    or coalesce(reason,'') not in ('GOOD','DAMAGE')
    or coalesce(p_entry->>'qty','') !~ '^[0-9]{1,16}$' then
    raise exception 'Data hitung tidak valid';
  end if;
  if ed <> 'No Expired' then
    if ed !~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' or to_char(to_date(ed,'DD/MM/YYYY'),'DD/MM/YYYY') <> ed then
      raise exception 'Tanggal kedaluwarsa tidak valid';
    end if;
  end if;
  qty := (p_entry->>'qty')::bigint;
  entry_id := (p_entry->>'id')::uuid;
  if entry_id is null or qty > 9007199254740991 then raise exception 'ID atau Qty hitung tidak valid'; end if;
  entry_payload := jsonb_build_object(
    'id',entry_id,'timestamp',now(),'skuId',sku,'skuName',coalesce(nullif(item_name,''),sku),'location',rack,
    'expiredDate',ed,'physicalQty',qty,'operator',coalesce(nullif(actor.full_name,''),actor.email),
    'countOperatorId',actor.id,'systemQty',0,'difference',qty,'status',case when qty=0 then 'MATCH' else 'PLUS' end,
    'notes','Count Barang',
    'itemCount',jsonb_build_object('barcode',barcode,'brand',brand,'reason',reason,'box',box,
      'warehouseId',warehouse,'state','RECORDED')
  );
  insert into public.wms_documents(branch_id,collection_name,document_id,payload)
  values(p_branch,'audits',entry_id::text,entry_payload)
  on conflict(branch_id,collection_name,document_id) do nothing;
  if not found and not exists (
    select 1 from public.wms_documents d where d.branch_id=p_branch and d.collection_name='audits'
    and d.document_id=entry_id::text and d.payload->>'countOperatorId'=actor.id::text
    and d.payload - array['timestamp','itemCount','systemQty','difference','status'] =
        entry_payload - array['timestamp','itemCount','systemQty','difference','status']
    and (d.payload->'itemCount') - array['state','reviewedAt','reviewedBy','reviewedSkuId','reviewNote'] =
        (entry_payload->'itemCount') - 'state'
  ) then raise exception 'ID hasil hitung sudah digunakan'; end if;
end;
$$;

create or replace function public.delete_item_count(p_branch text, p_id uuid, p_state text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor_role text;
begin
  select role into actor_role from public.profiles where id = auth.uid() and is_active;
  if not found or actor_role not in ('Admin', 'Administrator', 'Operator Opname')
      or wms_private.can_access_branch(p_branch) is not true then
    raise exception 'Akses Count Barang ditolak';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('write-branch:' || p_branch, 0));
  delete from public.wms_documents
  where branch_id = p_branch and collection_name = 'audits' and document_id = p_id::text
    and (actor_role in ('Admin', 'Administrator') or payload->>'countOperatorId' = auth.uid()::text)
    and p_state in ('RECORDED', 'PENDING', 'RECONCILED') and payload#>>'{itemCount,state}' = p_state;
  if not found then
    raise exception 'Hasil hitung telah berubah atau sudah dihapus. Muat ulang daftar.';
  end if;
end;
$$;
revoke all on function public.delete_item_count(text, uuid, text) from public, anon;
grant execute on function public.delete_item_count(text, uuid, text) to authenticated;
revoke execute on function public.reconcile_item_count(text,uuid,text,text) from authenticated;
commit;
