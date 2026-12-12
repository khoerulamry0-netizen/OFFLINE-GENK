-- OFFLINE DIVISION WMS: Transfer Cabang through Picking B2B / Validasi Packing B2B.
-- New flow (the old direct "ship" from DRAFT still works):
--   DRAFT --to_picking--> PICKING  (client first creates Pending B2B orders with
--        payload.branchTransferId = transfer id, orderSource BRANCH_TRANSFER)
--   PICKING --ship_picked--> SHIPPED  (all linked orders Completed; stock was already
--        deducted by picking, so nothing is deducted here; items are rebuilt from the
--        lots actually picked)
--   then IN_TRANSIT / RECEIVED as before.
-- Run after 01-05. Safe to run again.

alter table public.branch_transfers add column if not exists picking_reference text;

alter table public.branch_transfers drop constraint if exists branch_transfers_status_check;
alter table public.branch_transfers add constraint branch_transfers_status_check
  check (status = any (array['DRAFT','PICKING','SHIPPED','IN_TRANSIT','RECEIVED','CANCELLED']));

CREATE OR REPLACE FUNCTION "wms_private"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
 t public.branch_transfers%rowtype; item jsonb; rec jsonb; s jsonb; snapshot jsonb;
 packed jsonb='[]'; idx integer=0; qty numeric; good numeric; damaged numeric; available numeric; loc text; dest_id text; actor_name text;
 seen text[]='{}'; log_id text; existing_qty numeric; role_name text;
 ref text; mismatch integer; open_orders integer; event_notes text;
begin
 select role,coalesce(nullif(full_name,''),email) into role_name,actor_name from public.profiles where id=auth.uid() and is_active;
 if auth.uid() is null or role_name is null or role_name not in ('Administrator','Admin','Picker','Packer') then raise exception 'Akses operasi transfer ditolak';end if;
 if p_id is null or length(coalesce(p_notes,''))>2000 then raise exception 'Permintaan tidak valid';end if;
 event_notes=coalesce(p_notes,'');
 -- Serializes retries for a transfer even before its row exists.
 perform set_config('wms.reason',coalesce(p_notes,''),true);
 perform pg_advisory_xact_lock(hashtextextended(p_id::text,0));
 select * into t from public.branch_transfers where id=p_id for update;
 if p_action='create' then
  if not wms_private.can_access_branch(p_source) then raise exception 'Akses cabang asal ditolak';end if;
  if p_source is null or p_destination is null or p_source=p_destination or not exists(select 1 from public.branches where id=p_destination) then raise exception 'Cabang tujuan tidak valid';end if;
  if t.id is not null then
   if t.source_branch<>p_source or t.destination_branch<>p_destination or t.request_items is distinct from p_items then raise exception 'ID permintaan sudah dipakai';end if;
   return to_jsonb(t);
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'Isi 1 sampai 100 baris barang';end if;
  for item in select value from jsonb_array_elements(p_items) loop
   qty=(item->>'qty')::numeric;
   if qty is null or qty<=0 or qty<>trunc(qty) or qty>1000000000 or coalesce(item->>'stock_id','')='' or (item->>'stock_id')=any(seen) then raise exception 'Barang atau jumlah tidak valid/duplikat';end if;
   seen=array_append(seen,item->>'stock_id');
   select payload into s from public.wms_documents where branch_id=p_source and collection_name='stock' and document_id=item->>'stock_id';
   if s is null or coalesce((s->>'qty')::numeric,0)<qty then raise exception 'Stok asal tidak cukup';end if;
   packed=packed||jsonb_build_array(jsonb_build_object('stock_id',item->>'stock_id','qty',qty,'stock',s,'normalized_ed',wms_private.transfer_expired_date(s->>'expiredDate')));
  end loop;
  insert into public.branch_transfers(id,source_branch,destination_branch,request_items,items,notes,created_by,events)
  values(p_id,p_source,p_destination,p_items,packed,coalesce(p_notes,''),auth.uid(),jsonb_build_array(jsonb_build_object('status','DRAFT','at',now(),'by',auth.uid(),'name',actor_name)))
  returning * into t;
  return to_jsonb(t);
 end if;
 if t.id is null then raise exception 'Transfer tidak ditemukan';end if;
 if p_action in ('ship','transit','cancel','to_picking','ship_picked') then
  if not wms_private.can_access_branch(t.source_branch) then raise exception 'Hanya cabang asal yang dapat mengirim';end if;
 elsif p_action='receive' then
  if not wms_private.can_access_branch(t.destination_branch) then raise exception 'Hanya cabang tujuan yang dapat menerima';end if;
 else raise exception 'Aksi tidak valid';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||case when p_action='receive' then t.destination_branch else t.source_branch end,0));
 perform set_config('wms.operation_id',t.id::text||':'||p_action,true);
 perform set_config('wms.operation_type','BRANCH_TRANSFER_'||upper(p_action),true);
 -- Orders created for this transfer in Picking B2B that are not cancelled.
 select count(*) into open_orders from public.wms_documents d
  where d.branch_id=t.source_branch and d.collection_name='orders' and d.payload->>'branchTransferId'=t.id::text
   and coalesce(d.payload->>'status','') <> 'Cancelled';
 if p_action='cancel' then
  if t.status='CANCELLED' then return to_jsonb(t);end if;
  if t.status not in ('DRAFT','PICKING') or length(trim(coalesce(p_notes,'')))=0 then raise exception 'Hanya draft / picking dapat dibatalkan; isi alasan';end if;
  if open_orders>0 then raise exception 'Batalkan dulu order picking % di Riwayat Order B2B',coalesce(t.picking_reference,'');end if;
  t.status='CANCELLED';
 elsif p_action='ship' then
  if t.status in ('SHIPPED','IN_TRANSIT','RECEIVED') then return to_jsonb(t);end if;
  if t.status<>'DRAFT' then raise exception 'Status transfer tidak dapat dikirim';end if;
  if open_orders>0 then raise exception 'Transfer ini sudah punya order picking. Selesaikan lewat Picking & Packing B2B';end if;
  -- Stable locking order prevents deadlocks for overlapping outgoing transfers.
  perform 1 from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='stock'
   and d.document_id in (select value->>'stock_id' from jsonb_array_elements(t.items)) order by d.document_id for update;
  for item in select value from jsonb_array_elements(t.items) loop
   qty=(item->>'qty')::numeric;
   select payload into s from public.wms_documents where branch_id=t.source_branch and collection_name='stock' and document_id=item->>'stock_id';
   if s is null or coalesce((s->>'qty')::numeric,0)<qty then raise exception 'Stok berubah atau tidak cukup. Transfer tidak dikirim';end if;
   if (s->>'skuId') is distinct from (item->'stock'->>'skuId') or (s->>'expiredDate') is distinct from (item->'stock'->>'expiredDate') or wms_private.production_code_key(s->>'productionCode') is distinct from wms_private.production_code_key(item->'stock'->>'productionCode') then raise exception 'Identitas stok berubah';end if;
   update public.wms_documents set payload=jsonb_set(payload,'{qty}',to_jsonb((s->>'qty')::numeric-qty)),updated_at=now(),updated_by=auth.uid()
    where branch_id=t.source_branch and collection_name='stock' and document_id=item->>'stock_id';
   log_id='BTO_'||t.id::text||'_'||idx;
   insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
   values(t.source_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_OUT','qty',qty,'skuId',s->>'skuId','skuName',s->>'skuName','expiredDate',s->>'expiredDate','productionCode',nullif(wms_private.production_code_key(s->>'productionCode'),''),'locationFrom',s->>'location','locationTo',t.destination_branch,'description','Transfer cabang '||t.id::text,'user',actor_name),auth.uid());
   idx=idx+1;
  end loop;
  t.status='SHIPPED';
 elsif p_action='to_picking' then
  ref=upper(trim(coalesce(p_items->>'reference','')));
  if length(ref) not between 1 and 80 then raise exception 'Nomor order picking tidak valid';end if;
  if t.status='PICKING' then
   if t.picking_reference is distinct from ref then raise exception 'Transfer sudah masuk picking dengan nomor %',t.picking_reference;end if;
   return to_jsonb(t);
  end if;
  if t.status<>'DRAFT' then raise exception 'Hanya draft yang dapat dikirim ke picking';end if;
  if open_orders=0 then raise exception 'Order picking untuk transfer ini belum tersimpan';end if;
  if exists(select 1 from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='orders'
     and d.payload->>'branchTransferId'=t.id::text and coalesce(d.payload->>'status','')<>'Cancelled'
     and (upper(trim(coalesce(d.payload->>'referenceNumber','')))<>ref or d.payload->>'status'<>'Pending')) then
   raise exception 'Order picking transfer harus satu nomor % dan masih Pending',ref;
  end if;
  -- Order totals per SKU must equal the transfer totals per SKU.
  select count(*) into mismatch from (
   select upper(trim(d.payload->>'skuId')) sku,sum((d.payload->>'qty')::numeric) q from public.wms_documents d
    where d.branch_id=t.source_branch and d.collection_name='orders' and d.payload->>'branchTransferId'=t.id::text and d.payload->>'status'='Pending' group by 1) o
   full join (select upper(trim(value->'stock'->>'skuId')) sku,sum((value->>'qty')::numeric) q from jsonb_array_elements(t.items) group by 1) i using(sku)
   where o.q is distinct from i.q;
  if mismatch>0 then raise exception 'Isi order picking tidak sama dengan isi transfer';end if;
  t.status='PICKING';t.picking_reference=ref;event_notes='Masuk antrian Picking B2B: '||ref;
 elsif p_action='ship_picked' then
  if t.status in ('SHIPPED','IN_TRANSIT','RECEIVED') then return to_jsonb(t);end if;
  if t.status<>'PICKING' then raise exception 'Transfer belum masuk picking';end if;
  perform 1 from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='orders'
   and d.payload->>'branchTransferId'=t.id::text order by d.document_id for update;
  if exists(select 1 from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='orders'
     and d.payload->>'branchTransferId'=t.id::text and coalesce(d.payload->>'status','')<>'Cancelled'
     and (d.payload->>'status'<>'Completed' or coalesce(d.payload->>'stockDeducted','')<>'true')) then
   raise exception 'Picking & packing order % belum selesai',t.picking_reference;
  end if;
  if not exists(select 1 from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='orders'
     and d.payload->>'branchTransferId'=t.id::text and d.payload->>'status'='Completed') then
   raise exception 'Order picking % dibatalkan. Batalkan transfer ini',t.picking_reference;
  end if;
  select count(*) into mismatch from (
   select upper(trim(d.payload->>'skuId')) sku,sum((d.payload->>'qty')::numeric) q from public.wms_documents d
    where d.branch_id=t.source_branch and d.collection_name='orders' and d.payload->>'branchTransferId'=t.id::text and d.payload->>'status'='Completed' group by 1) o
   full join (select upper(trim(value->'stock'->>'skuId')) sku,sum((value->>'qty')::numeric) q from jsonb_array_elements(t.items) group by 1) i using(sku)
   where o.q is distinct from i.q;
  if mismatch>0 then raise exception 'Jumlah yang dipacking tidak sama dengan isi transfer';end if;
  -- Rebuild the shipped lines from the lots actually picked (picker may change location/lot).
  select coalesce(jsonb_agg(jsonb_build_object('stock_id',g.k,'qty',g.q,'stock',g.snap,'normalized_ed',wms_private.transfer_expired_date(g.snap->>'expiredDate')) order by g.k),'[]'::jsonb)
   into packed from (
    select x.k,sum(x.q) q,(array_agg(x.snap order by x.doc_id))[1] snap from (
     select d.document_id doc_id,(d.payload->>'qty')::numeric q,
      upper(trim(d.payload->>'skuId'))||'|'||coalesce(d.payload->>'expiredDate','')||'|'||upper(trim(coalesce(d.payload->>'location','')))||'|'||coalesce(nullif(d.payload->>'warehouseId',''),'WH-CENTRAL')||'|'||coalesce(wms_private.production_code_key(d.payload->>'productionCode'),'') k,
      jsonb_strip_nulls(jsonb_build_object('skuId',upper(trim(d.payload->>'skuId')),'skuName',d.payload->>'skuName','brand',nullif(d.payload->>'brand',''),
       'expiredDate',d.payload->>'expiredDate','productionCode',nullif(wms_private.production_code_key(d.payload->>'productionCode'),''),
       'location',upper(trim(coalesce(d.payload->>'location',''))),'warehouseId',coalesce(nullif(d.payload->>'warehouseId',''),'WH-CENTRAL'))) snap
     from public.wms_documents d where d.branch_id=t.source_branch and d.collection_name='orders' and d.payload->>'branchTransferId'=t.id::text and d.payload->>'status'='Completed'
    ) x group by x.k
   ) g;
  if jsonb_array_length(packed) not between 1 and 100 then raise exception 'Lot hasil picking lebih dari 100 baris';end if;
  -- Stock was already deducted by picking: only write the transfer-out history.
  for item in select value from jsonb_array_elements(packed) loop
   s=item->'stock';
   log_id='BTO_'||t.id::text||'_'||idx;
   insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
   values(t.source_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_OUT','qty',(item->>'qty')::numeric,'skuId',s->>'skuId','skuName',s->>'skuName','expiredDate',s->>'expiredDate','productionCode',s->>'productionCode','locationFrom',s->>'location','locationTo',t.destination_branch,'description','Transfer cabang '||t.id::text||' via picking & packing '||coalesce(t.picking_reference,''),'user',actor_name),auth.uid());
   idx=idx+1;
  end loop;
  t.items=packed;t.status='SHIPPED';event_notes='Packing selesai: '||coalesce(t.picking_reference,'');
 elsif p_action='transit' then
  if t.status in ('IN_TRANSIT','RECEIVED') then return to_jsonb(t);end if;
  if t.status<>'SHIPPED' then raise exception 'Transfer harus dikirim dahulu';end if;
  t.status='IN_TRANSIT';
 elsif p_action='receive' then
  if t.status='RECEIVED' then
   if t.receipt is distinct from p_items then raise exception 'Transfer sudah diterima dengan rincian lain';end if;
   return to_jsonb(t);
  end if;
  if t.status<>'IN_TRANSIT' then raise exception 'Transfer harus dalam perjalanan';end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)<>jsonb_array_length(t.items) then raise exception 'Rincian penerimaan tidak lengkap';end if;
  -- Serialize destination receipts; protects first insert and aggregate quantity.
  perform pg_advisory_xact_lock(hashtextextended('branch-receipt:'||t.destination_branch,0));
  for item in select value from jsonb_array_elements(t.items) loop
   rec=p_items->idx; qty=(item->>'qty')::numeric;
   good=(rec->>'good')::numeric;damaged=(rec->>'damaged')::numeric;loc=upper(trim(coalesce(rec->>'location','')));
   if good is null or damaged is null or good<0 or damaged<0 or good<>trunc(good) or damaged<>trunc(damaged) or good+damaged>qty or length(loc) not between 1 and 80 then raise exception 'Jumlah/lokasi penerimaan tidak valid';end if;
   if (damaged>0 or good+damaged<qty) and length(trim(coalesce(p_notes,'')))=0 then raise exception 'Isi catatan kerusakan atau selisih';end if;
   if loc='RAK KAYU' then loc='RACK DISPLAY';end if;
   snapshot=jsonb_set(item->'stock','{expiredDate}',to_jsonb(item->>'normalized_ed'));
   dest_id=upper(trim(snapshot->>'skuId'))||'_'||regexp_replace(coalesce(nullif(snapshot->>'expiredDate',''),'No Expired'),'[/ .-]','_','g')||'_'||regexp_replace(loc,'[/ .-]','_','g')||wms_private.production_code_id_suffix(snapshot->>'productionCode');
   if good>0 then
    s=snapshot - 'warehouseName' - 'warehouseId' - 'totalQtySku' - 'qtyCtn' - 'qtyInner' - 'qtyLoose';
    s=s||jsonb_build_object('id',dest_id,'location',loc,'qty',good,'warehouseId','WH-CENTRAL');
    insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
    values(t.destination_branch,'stock',dest_id,s,auth.uid())
    on conflict(branch_id,collection_name,document_id) do update set
     payload=public.wms_documents.payload||jsonb_build_object('qty',coalesce((public.wms_documents.payload->>'qty')::numeric,0)+good),
     updated_at=now(),updated_by=auth.uid();
   end if;
   log_id='BTI_'||t.id::text||'_'||idx;
   insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
   values(t.destination_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_IN','qty',good,'skuId',snapshot->>'skuId','skuName',snapshot->>'skuName','expiredDate',snapshot->>'expiredDate','productionCode',nullif(wms_private.production_code_key(snapshot->>'productionCode'),''),'locationFrom',t.source_branch,'locationTo',loc,'description','Transfer '||t.id::text||'; rusak='||damaged||'; kurang='||(qty-good-damaged)||'; '||coalesce(p_notes,''),'user',actor_name),auth.uid());
   idx=idx+1;
  end loop;
  t.status='RECEIVED';t.receipt=p_items;t.receipt_notes=p_notes;
 end if;
 update public.branch_transfers set status=t.status,items=t.items,picking_reference=t.picking_reference,receipt=t.receipt,receipt_notes=t.receipt_notes,updated_at=now(),
 events=events||jsonb_build_array(jsonb_build_object('status',t.status,'at',now(),'by',auth.uid(),'name',actor_name,'notes',event_notes))
 where id=t.id returning * into t;
 return to_jsonb(t);
end;
$$;
