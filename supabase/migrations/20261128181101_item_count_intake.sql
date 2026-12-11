begin;
create function public.submit_item_count(p_branch text, p_entry jsonb)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  entry_id uuid;
  qty bigint;
  sku text := upper(btrim(coalesce(p_entry->>'skuId','')));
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
    or (sku='' and barcode='') or length(sku)>100 or length(barcode)>100
    or length(brand) not between 1 and 100 or length(rack) not between 1 and 100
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
    'id',entry_id,'timestamp',now(),'skuId',sku,'skuName',sku,'location',rack,
    'expiredDate',ed,'physicalQty',qty,'operator',coalesce(nullif(actor.full_name,''),actor.email),
    'countOperatorId',actor.id,'systemQty',0,'difference',qty,'status',case when qty=0 then 'MATCH' else 'PLUS' end,
    'notes','Count Barang',
    'itemCount',jsonb_build_object('barcode',barcode,'brand',brand,'reason',reason,'box',box,
      'warehouseId',warehouse,'state','PENDING')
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

revoke all on function public.submit_item_count(text,jsonb) from public,anon;
grant execute on function public.submit_item_count(text,jsonb) to authenticated;
create function public.reconcile_item_count(p_branch text, p_id uuid, p_sku text, p_note text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  entry public.wms_documents%rowtype;
  system_qty bigint;
  delta bigint;
  sku text := upper(btrim(coalesce(p_sku,'')));
begin
  select * into actor from public.profiles where id=auth.uid() and is_active;
  if not found or actor.role not in ('Admin','Administrator') or not wms_private.can_access_branch(p_branch) then
    raise exception 'Hanya admin cabang dapat melakukan rekonsiliasi';
  end if;
  if length(sku) not between 1 and 100 or length(coalesce(p_note,'')) > 500 then
    raise exception 'SKU atau catatan rekonsiliasi tidak valid';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('write-branch:' || p_branch, 0));
  select * into entry from public.wms_documents where branch_id=p_branch and collection_name='audits'
    and document_id=p_id::text for update;
  if not found or entry.payload#>>'{itemCount,state}' is distinct from 'PENDING' then
    raise exception 'Hasil hitung sudah diproses atau tidak ditemukan';
  end if;
  select coalesce(sum((d.payload->>'qty')::bigint),0) into system_qty
  from public.wms_documents d
  where d.branch_id=p_branch and d.collection_name='stock'
    and upper(btrim(d.payload->>'skuId'))=sku
    and upper(btrim(d.payload->>'location'))=entry.payload->>'location'
    and coalesce(d.payload->>'warehouseId','WH-CENTRAL')=entry.payload#>>'{itemCount,warehouseId}'
    and wms_private.transfer_expired_date(d.payload->>'expiredDate') =
        wms_private.transfer_expired_date(entry.payload->>'expiredDate')
    and (coalesce(d.payload->>'status','') ~* '(damage|rusak)' or coalesce(d.payload->>'location','') ~* '(damage|rusak)')
      = (entry.payload#>>'{itemCount,reason}'='DAMAGE');
  delta := (entry.payload->>'physicalQty')::bigint-system_qty;
  update public.wms_documents set payload=entry.payload || jsonb_build_object(
    'systemQty',system_qty,'difference',delta,'status',case when delta=0 then 'MATCH' when delta>0 then 'PLUS' else 'MINUS' end,
    'itemCount',(entry.payload->'itemCount') || jsonb_build_object(
      'state','RECONCILED','reviewedSkuId',sku,'reviewedBy',coalesce(nullif(actor.full_name,''),actor.email),
      'reviewedAt',now(),'reviewNote',coalesce(p_note,'')
    )
  ) where branch_id=p_branch and collection_name='audits' and document_id=p_id::text;
end;
$$;

revoke all on function public.reconcile_item_count(text,uuid,text,text) from public,anon;
grant execute on function public.reconcile_item_count(text,uuid,text,text) to authenticated;
commit;
