-- 04: optional production code (kode produksi) as part of stock identity, like expiredDate.
-- Lots without a production code keep exactly the same stock id and stock key as before.
-- Generated from 01_schema.sql / 03_erp.sql by patching only the lines that build or compare stock identity.
-- Safe to run more than once (create or replace / add column if not exists).

create or replace function wms_private.production_code_key(v text) returns text
    language sql immutable set search_path = ''
    as $$ select left(upper(regexp_replace(btrim(coalesce(v, '')), '\s+', ' ', 'g')), 64) $$;

create or replace function wms_private.production_code_id_suffix(v text) returns text
    language sql immutable set search_path = ''
    as $$ select case when wms_private.production_code_key(v) = '' then ''
                      else '_PC_' || regexp_replace(wms_private.production_code_key(v), '[/ .-]', '_', 'g') end $$;

alter table public.stock_movements add column if not exists production_code text;


CREATE OR REPLACE FUNCTION "wms_private"."stock_key"("p" "jsonb") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$ select upper(trim(coalesce(nullif(p->>'warehouseId',''),'WH-CENTRAL')))||'|'||upper(trim(p->>'skuId'))||'|'||upper(trim(p->>'location'))||'|'||upper(wms_private.stock_expired_date_key(coalesce(p->>'expiredDate','No Expired')))||case when wms_private.production_code_key(p->>'productionCode')<>'' then '|PC:'||wms_private.production_code_key(p->>'productionCode') else '' end $$;

CREATE OR REPLACE FUNCTION "wms_private"."record_stock_movement"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare previous numeric=0; following numeric=0; p jsonb; b text;d text; actor text;
begin
 if tg_op='DELETE' then p=old.payload;b=old.branch_id;d=old.document_id;else p=new.payload;b=new.branch_id;d=new.document_id;end if;
 if (case when tg_op='DELETE' then old.collection_name else new.collection_name end)<>'stock' or left(d,7)='SYSTEM_' then return null;end if;
 if tg_op<>'INSERT' then previous=coalesce((old.payload->>'qty')::numeric,0);end if;
 if tg_op<>'DELETE' then following=coalesce((new.payload->>'qty')::numeric,0);end if;
 if previous=following then return null;end if;
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 insert into public.stock_movements(branch_id,document_id,sku_id,sku_name,location,expired_date,production_code,qty_before,qty_after,delta,operation_id,operation_type,actor_id,actor_name)
 values(b,d,p->>'skuId',p->>'skuName',p->>'location',p->>'expiredDate',nullif(wms_private.production_code_key(p->>'productionCode'),''),previous,following,following-previous,
 coalesce(nullif(current_setting('wms.operation_id',true),''),'tx:'||txid_current()::text),
 coalesce(nullif(current_setting('wms.operation_type',true),''),tg_op),auth.uid(),actor);
 return null;
end;$$;

CREATE OR REPLACE FUNCTION "wms_private"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
 t public.branch_transfers%rowtype; item jsonb; rec jsonb; s jsonb; snapshot jsonb;
 packed jsonb='[]'; idx integer=0; qty numeric; good numeric; damaged numeric; available numeric; loc text; dest_id text; actor_name text;
 seen text[]='{}'; log_id text; existing_qty numeric; role_name text;
begin
 select role,coalesce(nullif(full_name,''),email) into role_name,actor_name from public.profiles where id=auth.uid() and is_active;
 if auth.uid() is null or role_name is null or role_name not in ('Administrator','Admin','Picker','Packer') then raise exception 'Akses operasi transfer ditolak';end if;
 if p_id is null or length(coalesce(p_notes,''))>2000 then raise exception 'Permintaan tidak valid';end if;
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
 if p_action in ('ship','transit','cancel') then
  if not wms_private.can_access_branch(t.source_branch) then raise exception 'Hanya cabang asal yang dapat mengirim';end if;
 elsif p_action='receive' then
  if not wms_private.can_access_branch(t.destination_branch) then raise exception 'Hanya cabang tujuan yang dapat menerima';end if;
 else raise exception 'Aksi tidak valid';
 end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||case when p_action='receive' then t.destination_branch else t.source_branch end,0));
 perform set_config('wms.operation_id',t.id::text||':'||p_action,true);
 perform set_config('wms.operation_type','BRANCH_TRANSFER_'||upper(p_action),true);
 if p_action='cancel' then
  if t.status='CANCELLED' then return to_jsonb(t);end if;
  if t.status<>'DRAFT' or length(trim(coalesce(p_notes,'')))=0 then raise exception 'Hanya draft dapat dibatalkan; isi alasan';end if;
  t.status='CANCELLED';
 elsif p_action='ship' then
  if t.status in ('SHIPPED','IN_TRANSIT','RECEIVED') then return to_jsonb(t);end if;
  if t.status<>'DRAFT' then raise exception 'Status transfer tidak dapat dikirim';end if;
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
 update public.branch_transfers set status=t.status,receipt=t.receipt,receipt_notes=t.receipt_notes,updated_at=now(),
 events=events||jsonb_build_array(jsonb_build_object('status',t.status,'at',now(),'by',auth.uid(),'name',actor_name,'notes',coalesce(p_notes,'')))
 where id=t.id returning * into t;
 return to_jsonb(t);
end;
$$;

CREATE OR REPLACE FUNCTION "wms_private"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare item jsonb;o jsonb;s jsonb;stock_id text;loc text;ed text;wh text;qty numeric;revision_now bigint;expected bigint;actor text;cancelled jsonb='[]';log_id text;name text;
begin
 if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(p_branch_id) then raise exception 'Hanya admin cabang yang dapat membatalkan order';end if;
 if length(trim(coalesce(p_reason,''))) not between 5 and 1000 then raise exception 'Isi alasan pembatalan 5–1000 karakter';end if;
 if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then raise exception 'Pilih 1–100 order';end if;
 if (select count(distinct value->>'id') from jsonb_array_elements(p_items))<>jsonb_array_length(p_items) then raise exception 'Order duplikat';end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 perform set_config('wms.operation_id','CANCEL_ORDERS:'||gen_random_uuid()::text,true);
 perform set_config('wms.operation_type','ORDER_CANCELLATION',true);
 perform set_config('wms.reason',trim(p_reason),true);
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 for item in select value from jsonb_array_elements(p_items) order by value->>'id' loop
  select payload,revision into o,revision_now from public.wms_documents where branch_id=p_branch_id and collection_name='orders' and document_id=item->>'id' for update;
  if o is null then raise exception 'Order tidak ditemukan';end if;
  if o->>'status'='Cancelled' then cancelled=cancelled||jsonb_build_array(item->>'id');continue;end if;
  expected=(item->>'expected_revision')::bigint;
  if expected is null or expected<>revision_now then raise exception using errcode='40001',message='Order berubah. Muat data terbaru sebelum membatalkan.';end if;
  if coalesce((o->>'shipped')::boolean,false) or o->>'shippedAt' is not null then raise exception 'Order sudah dikirim. Catat pengembalian barang melalui alur retur';end if;
  qty=(o->>'qty')::numeric;
  if qty is null or qty<=0 or qty<>trunc(qty) then raise exception 'Jumlah order tidak valid';end if;
  if coalesce((o->>'stockDeducted')::boolean,(o->>'status'='Completed' or coalesce((o->>'picked')::boolean,false) or coalesce((o->>'isPicked')::boolean,false))) then
   if length(trim(coalesce(o->>'expiredDate','')))=0 then raise exception 'ED asal order tidak lengkap. Periksa lot stok sebelum pembatalan';end if;
   ed=wms_private.transfer_expired_date(o->>'expiredDate');
   loc=upper(trim(coalesce(o->>'location','')));wh=upper(trim(coalesce(o->>'warehouseId','WH-CENTRAL')));
   if length(loc) not between 1 and 128 or length(trim(coalesce(o->>'skuId','')))=0 then raise exception 'Lokasi atau SKU asal order tidak lengkap';end if;
   if loc='RAK KAYU' then loc='RACK DISPLAY';end if;
   stock_id=case when wh in ('','WH-CENTRAL') then '' else wh||'_' end||upper(trim(o->>'skuId'))||'_'||regexp_replace(ed,'[/ .-]','_','g')||'_'||regexp_replace(loc,'[/ .-]','_','g')||wms_private.production_code_id_suffix(o->>'productionCode');
   s=jsonb_build_object('id',stock_id,'skuId',upper(trim(o->>'skuId')),'skuName',o->>'skuName','expiredDate',ed,'location',loc,'warehouseId',wh,'qty',qty)||case when wms_private.production_code_key(o->>'productionCode')<>'' then jsonb_build_object('productionCode',wms_private.production_code_key(o->>'productionCode')) else '{}'::jsonb end;
   insert into public.wms_documents(branch_id,collection_name,document_id,payload)
   values(p_branch_id,'stock',stock_id,s)
   on conflict(branch_id,collection_name,document_id) do update
   set payload=public.wms_documents.payload||jsonb_build_object('qty',coalesce((public.wms_documents.payload->>'qty')::numeric,0)+qty);
  end if;
  update public.wms_documents set payload=payload||jsonb_build_object('status','Cancelled','stockDeducted',false,'cancelledAt',now(),'cancelledBy',auth.uid(),'cancelledByName',actor,'cancellationReason',trim(p_reason))
  where branch_id=p_branch_id and collection_name='orders' and document_id=item->>'id';
  log_id='CANCEL_ORDER_'||md5(item->>'id');
  insert into public.wms_documents(branch_id,collection_name,document_id,payload)
  values(p_branch_id,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','ADJUSTMENT','qty',qty,'skuId',o->>'skuId','skuName',o->>'skuName','locationFrom','ORDER_CANCEL','locationTo',o->>'location','user',actor,'description','Pembatalan order '||(item->>'id')||': '||trim(p_reason)));
  cancelled=cancelled||jsonb_build_array(item->>'id');
 end loop;
 return cancelled;
end;$$;

CREATE OR REPLACE FUNCTION "wms_private"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text" DEFAULT ''::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  actor_role text;
  actor_name text;
  decision text=upper(btrim(coalesce(p_decision,'')));
  target_location text;
  target_status text;
  stock_status text;
  ret public.wms_documents%rowtype;
  current_stock public.wms_documents%rowtype;
  stock_id text;
  warehouse_id text;
  qty bigint;
  qty_before bigint;
  qty_after bigint;
  ctn_size bigint;
  inner_size bigint;
  result jsonb='[]'::jsonb;
  case_count integer;
  finalized_count integer;
  log_id text;
begin
  if p_request_id is null or nullif(btrim(p_branch_id),'') is null or nullif(btrim(p_case_id),'') is null then
    raise exception 'Identitas transaksi QC tidak lengkap';
  end if;
  if decision not in ('ACCEPT','QUARANTINE','REJECT') then
    raise exception 'Keputusan QC tidak valid';
  end if;
  select role,coalesce(nullif(btrim(full_name),''),email)
  into actor_role,actor_name
  from public.profiles where id=auth.uid() and is_active;
  if auth.uid() is null or actor_role not in ('Administrator','Admin') or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'QC return hanya untuk admin cabang yang berwenang';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('return-qc:'||p_branch_id||':'||p_case_id,0));
  perform 1 from public.wms_documents
   where branch_id=p_branch_id and collection_name='returns'
     and coalesce(payload->>'caseId',document_id)=p_case_id
   order by document_id for update;

  select count(*),count(*) filter(where payload->>'status' in ('RESTOCKED','KARANTINA','QC_REJECTED'))
  into case_count,finalized_count
  from public.wms_documents
  where branch_id=p_branch_id and collection_name='returns'
    and coalesce(payload->>'caseId',document_id)=p_case_id;
  if case_count=0 then raise exception 'Kasus return tidak ditemukan';end if;
  if finalized_count=case_count then
    if exists(
      select 1 from public.wms_documents
      where branch_id=p_branch_id and collection_name='returns'
        and coalesce(payload->>'caseId',document_id)=p_case_id
        and payload->>'qcDecision' is distinct from decision
    ) then raise exception 'Kasus return sudah diproses dengan keputusan lain';end if;
    return jsonb_build_object('caseId',p_case_id,'decision',decision,'idempotent',true,'items',case_count);
  end if;
  if finalized_count>0 then raise exception 'Status item dalam kasus return tidak konsisten';end if;

  target_location=case decision when 'ACCEPT' then 'TRANSIT' when 'QUARANTINE' then 'KARANTINA' else 'RETURN-REJECTED' end;
  target_status=case decision when 'ACCEPT' then 'RESTOCKED' when 'QUARANTINE' then 'KARANTINA' else 'QC_REJECTED' end;
  stock_status=case when decision='QUARANTINE' then 'Damage' else 'AMAN' end;
  perform set_config('wms.operation_id',p_request_id::text,true);
  perform set_config('wms.operation_type','RETURN_QC',true);
  perform set_config('wms.reason',coalesce(nullif(btrim(p_notes),''),'Keputusan QC return'),true);

  for ret in
    select * from public.wms_documents
    where branch_id=p_branch_id and collection_name='returns'
      and coalesce(payload->>'caseId',document_id)=p_case_id
    order by document_id
  loop
    qty=(ret.payload->>'qty')::bigint;
    if qty is null or qty<=0 then raise exception 'Qty return tidak valid';end if;
    if decision<>'REJECT' then
      warehouse_id=upper(coalesce(nullif(btrim(ret.payload->>'warehouseId'),''),'WH-CENTRAL'));
      stock_id=(case when warehouse_id='WH-CENTRAL' then '' else warehouse_id||'_' end)
        ||upper(btrim(ret.payload->>'skuId'))||'_'
        ||regexp_replace(coalesce(nullif(btrim(ret.payload->>'expiredDate'),''),'No Expired'),'[-/ .\\]','_','g')||'_'
        ||regexp_replace(target_location,'[-/ .\\]','_','g')||wms_private.production_code_id_suffix(ret.payload->>'productionCode');
      select * into current_stock from public.wms_documents
       where branch_id=p_branch_id and collection_name='stock' and document_id=stock_id for update;
      qty_before=coalesce((current_stock.payload->>'qty')::bigint,0);
      qty_after=qty_before+qty;
      ctn_size=greatest(coalesce((current_stock.payload->>'qtyCtnSize')::bigint,(ret.payload->>'qtyCtnSize')::bigint,144),1);
      inner_size=greatest(coalesce((current_stock.payload->>'qtyInnerSize')::bigint,(ret.payload->>'qtyInnerSize')::bigint,12),1);
      insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
      values(p_branch_id,'stock',stock_id,
        coalesce(current_stock.payload,'{}'::jsonb)||jsonb_build_object(
          'id',stock_id,'skuId',ret.payload->>'skuId','skuName',ret.payload->>'skuName',
          'expiredDate',ret.payload->>'expiredDate','location',target_location,'warehouseId',warehouse_id,
          'qty',qty_after,'qtyCtnSize',ctn_size,'qtyInnerSize',inner_size,
          'qtyCtn',qty_after/ctn_size,'qtyInner',(qty_after%ctn_size)/inner_size,
          'qtyLoose',(qty_after%ctn_size)%inner_size,'status',stock_status
        )||case when wms_private.production_code_key(ret.payload->>'productionCode')<>'' then jsonb_build_object('productionCode',wms_private.production_code_key(ret.payload->>'productionCode')) else '{}'::jsonb end,auth.uid())
      on conflict(branch_id,collection_name,document_id) do update
        set payload=excluded.payload,updated_by=auth.uid();
      result=result||jsonb_build_array(jsonb_build_object('returnId',ret.document_id,'stockId',stock_id,'qty',qty));
    end if;
    update public.wms_documents set
      payload=payload||jsonb_strip_nulls(jsonb_build_object(
        'status',target_status,'location',target_location,'qcDecision',decision,'qcNotes',nullif(btrim(p_notes),''),
        'qcBy',actor_name,'qcById',auth.uid(),'qcAt',clock_timestamp(),
        'stockPostedAt',case when decision='REJECT' then null else clock_timestamp() end
      )),updated_by=auth.uid()
    where branch_id=p_branch_id and collection_name='returns' and document_id=ret.document_id;
    log_id='RETURN_QC_'||md5(p_case_id||':'||ret.document_id);
    insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
    values(p_branch_id,'logs',log_id,jsonb_build_object(
      'id',log_id,'timestamp',clock_timestamp(),'type','RETURN_QC','qty',qty,
      'skuId',ret.payload->>'skuId','skuName',ret.payload->>'skuName',
      'locationFrom','RETURN-QC','locationTo',target_location,'user',actor_name,
      'description','QC return '||coalesce(ret.payload->>'returnNumber',p_case_id)||': '||decision
    ),auth.uid()) on conflict(branch_id,collection_name,document_id) do nothing;
  end loop;
  return jsonb_build_object('caseId',p_case_id,'decision',decision,'idempotent',false,'items',case_count,'posted',result);
end;$$;

CREATE OR REPLACE FUNCTION "wms_private"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare item jsonb; ups jsonb='[]'; body jsonb; req wms_private.write_requests%rowtype;
 actor text; grp record; physical numeric; reserved numeric; ed text; loc text; item_id text; result jsonb; batch_row public.wms_documents%rowtype; batch_items jsonb; batch_payload jsonb; batch_id text;
begin
 if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active and role in ('Administrator','Admin')) or not wms_private.can_access_branch(p_branch_id) then raise exception 'Impor order hanya untuk admin cabang yang berwenang';end if;
 if p_request_id is null or jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 5000 then raise exception 'Impor harus berisi 1–5000 baris alokasi';end if;
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 -- Same lock order as the normal write gateway.
 perform pg_advisory_xact_lock(hashtextextended('write:'||p_request_id::text,0));
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 for item in select value from jsonb_array_elements(p_items) loop
  if jsonb_typeof(item) is distinct from 'object' or length(trim(coalesce(item->>'orderNumber',''))) not between 1 and 128
    or length(trim(coalesce(item->>'skuId',''))) not between 1 and 128
    or length(trim(coalesce(item->>'customerName',''))) > 200
    or length(trim(coalesce(item->>'noPo',''))) > 128
    or length(trim(coalesce(item->>'batchNumber',''))) > 128
    or jsonb_typeof(item->'qty') is distinct from 'number' or coalesce(item->>'qty','') !~ '^[1-9][0-9]*$'
    or item->>'warehouseId' is distinct from p_warehouse_id
    or item->>'status' is distinct from 'Pending' or item->'stockDeducted' is distinct from 'false'::jsonb
    or item->'picked' is distinct from 'false'::jsonb or item->'scanned' is distinct from 'false'::jsonb
    or (item->>'referenceNumber' is distinct from item->>'orderNumber' and coalesce(item->>'referenceNumber','') !~ ('^REIMP_'||replace(p_request_id::text,'-','')||'_[0-9]+$'))
    or coalesce(item->>'id','') !~ ('^IMP_'||replace(p_request_id::text,'-','')||'_[0-9]+$')
  then raise exception 'Format baris impor tidak valid';end if;
  loc=upper(trim(item->>'location'));ed=item->>'expiredDate';
  if loc is null or regexp_replace(loc,'[-_[:space:]]','','g') ~ '(ZONE1|URBAN)' then raise exception 'Lokasi buffer tidak dapat dipakai untuk order';end if;
  if ed is null or (lower(ed) ~ '(damage|expired)' and ed<>'No Expired') then raise exception 'Stok rusak/kedaluwarsa tidak dapat diorder';end if;
  if ed not in ('No Expired','--','-') and lower(ed) not in ('tanpa kedaluwarsa','tanpa expired') then
   if ed !~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' or to_char(to_date(ed,'DD/MM/YYYY'),'DD/MM/YYYY')<>ed or to_date(ed,'DD/MM/YYYY') <= (now() at time zone 'Asia/Jakarta')::date then raise exception 'Tanggal kedaluwarsa order tidak valid atau sudah lewat';end if;
  end if;
  item_id=item->>'id';
  ups=ups||jsonb_build_array(jsonb_build_object('collection_name','orders','document_id',item_id,'expected_revision',null,'payload',item));
  ups=ups||jsonb_build_array(jsonb_build_object('collection_name','logs','document_id','LOG_'||item_id,'expected_revision',null,'payload',
   jsonb_build_object('id','LOG_'||item_id,'timestamp',item->>'timestamp','type','ADJUSTMENT','skuId',item->>'skuId','skuName',item->>'skuName','qty',item->'qty','locationFrom','Import Order','locationTo',loc,'warehouseId',p_warehouse_id,'user',actor,'description','Impor order '||(item->>'orderNumber')||': menunggu picking, stok fisik belum dipotong')));
 end loop;
 body=jsonb_build_object('upserts',ups,'deletes','[]'::jsonb);
 select * into req from wms_private.write_requests where id=p_request_id;
 if found then
  if req.actor_id<>auth.uid() or req.branch_id<>p_branch_id or req.body is distinct from body then raise exception 'ID impor sudah digunakan untuk permintaan lain';end if;
  return req.result;
 end if;
 if exists(select 1 from public.wms_documents d where d.branch_id=p_branch_id and d.collection_name='orders'
 and d.payload->>'status' is distinct from 'Cancelled'
 and exists(select 1 from jsonb_array_elements(p_items) j where upper(trim(j->>'orderNumber')) in (upper(trim(d.payload->>'orderNumber')),upper(trim(d.payload->>'referenceNumber')))))
 then raise exception 'Nomor order sudah ada. Periksa file dan muat ulang pratinjau.';end if;
 if exists(select 1 from jsonb_array_elements(p_items) j group by upper(trim(j->>'orderNumber')) having count(distinct j->>'referenceNumber')<>1)
 or exists(select 1 from jsonb_array_elements(p_items) j group by j->>'referenceNumber' having count(distinct upper(trim(j->>'orderNumber')))<>1)
 then raise exception 'Identitas transaksi impor tidak konsisten';end if;
 for item in select value from jsonb_array_elements(p_items) loop
  if exists(select 1 from public.wms_documents d where d.branch_id=p_branch_id and d.collection_name='orders' and d.payload->>'status'='Cancelled' and upper(trim(item->>'orderNumber')) in (upper(trim(d.payload->>'orderNumber')),upper(trim(d.payload->>'referenceNumber')))) then
   if coalesce(item->>'referenceNumber','') !~ ('^REIMP_'||replace(p_request_id::text,'-','')||'_[0-9]+$') or item->>'batchNumber' is distinct from item->>'referenceNumber' then raise exception 'Impor ulang memerlukan identitas transaksi baru. Muat ulang WMS.';end if;
  elsif item->>'referenceNumber' is distinct from item->>'orderNumber' then raise exception 'Identitas impor baru tidak valid';end if;
 end loop;
 for grp in select value->>'skuId' sku,value->>'location' loc,value->>'expiredDate' ed,wms_private.production_code_key(value->>'productionCode') pc,sum((value->>'qty')::numeric) qty from jsonb_array_elements(p_items) group by 1,2,3,4 loop
  select coalesce(sum((payload->>'qty')::numeric),0) into physical from public.wms_documents
  where branch_id=p_branch_id and collection_name='stock' and upper(trim(payload->>'skuId'))=grp.sku
    and upper(trim(payload->>'location'))=grp.loc
    and (
      payload->>'expiredDate'=grp.ed
      or (
        upper(grp.ed) in ('NO EXPIRED','--','-')
        and (
          payload->>'expiredDate' is null
          or upper(trim(payload->>'expiredDate')) in ('','-','--','---','–','—','N/A','NA','NONE','NULL','UNDEFINED','NO EXPIRED','NO ED','NO_EXPIRED','NOED','TANPA KEDALUWARSA','TANPA EXPIRED')
        )
      )
    )
    and wms_private.production_code_key(payload->>'productionCode')=grp.pc
    and coalesce(payload->>'warehouseId','WH-CENTRAL')=p_warehouse_id and wms_private.stock_pickable(payload);
  select coalesce(sum((payload->>'qty')::numeric),0) into reserved from public.wms_documents
  where branch_id=p_branch_id and collection_name='orders' and payload->>'status'='Pending' and coalesce((payload->>'stockDeducted')::boolean,false)=false
    and upper(trim(payload->>'skuId'))=grp.sku and upper(trim(payload->>'location'))=grp.loc
    and (
      payload->>'expiredDate'=grp.ed
      or (
        upper(grp.ed) in ('NO EXPIRED','--','-')
        and (
          payload->>'expiredDate' is null
          or upper(trim(payload->>'expiredDate')) in ('','-','--','---','–','—','N/A','NA','NONE','NULL','UNDEFINED','NO EXPIRED','NO ED','NO_EXPIRED','NOED','TANPA KEDALUWARSA','TANPA EXPIRED')
        )
      )
    )
    and wms_private.production_code_key(payload->>'productionCode')=grp.pc
    and coalesce(payload->>'warehouseId','WH-CENTRAL')=p_warehouse_id;
  if grp.qty > greatest(0,physical-reserved) then raise exception 'Stok bebas SKU % di % berubah/tidak cukup. Periksa ulang file.',grp.sku,grp.loc;end if;
 end loop;
 perform set_config('wms.reason','Impor order massal',true);
 result=wms_private.commit_wms_write(p_request_id,p_branch_id,ups,'[]'::jsonb);

 for grp in select coalesce(nullif(value->>'batchNumber',''),value->>'orderNumber') batch_number,jsonb_agg(value order by value->>'id') entries from jsonb_array_elements(p_items) group by 1 loop
  select * into batch_row from public.wms_documents where branch_id=p_branch_id and collection_name='batches' and payload->>'batchNumber'=grp.batch_number order by document_id limit 1 for update;
  if found and batch_row.payload->>'shippingStatus'='SUDAH_TERKIRIM' then raise exception 'Batch % sudah dikirim. Gunakan nomor batch baru.',grp.batch_number;end if;
  batch_id=coalesce(batch_row.document_id,'BATCH-IMP-'||md5(grp.batch_number));
  batch_items=coalesce(batch_row.payload->'items','[]'::jsonb)||grp.entries;
  batch_payload=coalesce(batch_row.payload,'{}'::jsonb)||jsonb_build_object('id',batch_id,'batchNumber',grp.batch_number,'createdAt',coalesce(batch_row.payload->>'createdAt',grp.entries->0->>'timestamp'),'updatedAt',now(),'shippingStatus','BELUM_TERKIRIM','centralWmsStatus','BELUM_TERPOTONG','customerName',coalesce(nullif(grp.entries->0->>'customerName',''),'Customer Outbound'),'createdBy',coalesce(batch_row.payload->>'createdBy',actor),'sourceReference',grp.batch_number,'items',batch_items,'totalPcs',(select sum((value->>'qty')::numeric) from jsonb_array_elements(batch_items)),'totalSkus',(select count(distinct value->>'skuId') from jsonb_array_elements(batch_items)));
  insert into public.wms_documents(branch_id,collection_name,document_id,payload) values(p_branch_id,'batches',batch_id,batch_payload)
  on conflict(branch_id,collection_name,document_id) do update set payload=excluded.payload;
 end loop;
 return result;
end;$_$;

CREATE OR REPLACE FUNCTION "public"."marketplace_order_webhook"("payload" "jsonb", "p_secret" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_branch_id text;
  v_warehouse_id text;
  v_branch_op text;
  v_order_number text;
  v_customer_name text;
  v_no_po text;
  v_source text;
  v_explicit_type text;
  v_order_type text;
  v_configured_secret text;
  v_items jsonb;
  v_item jsonb;
  v_sku text;
  v_need_num numeric;
  v_stock record;
  v_reserved numeric;
  v_free integer;
  v_need integer;
  v_take integer;
  v_import_items jsonb := '[]'::jsonb;
  v_req_id uuid := gen_random_uuid();
  v_idx integer := 0;
  v_now_iso text;
  v_actor text;
begin
  if auth.uid() is null or not public.wms_is_admin() then
    raise exception 'Webhook simulator hanya dapat dijalankan oleh Admin atau Administrator yang login.';
  end if;

  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Payload webhook harus berupa JSON object.';
  end if;

  v_branch_id := upper(trim(coalesce(nullif(payload->>'branchId', ''), nullif(payload->>'branch_id', ''), 'CENTER')));
  if not wms_private.can_access_branch(v_branch_id) then
    raise exception 'Akses cabang % ditolak untuk webhook.', v_branch_id;
  end if;

  select d.payload->>'secretKey' into v_configured_secret
  from public.wms_documents d
  where d.branch_id = v_branch_id
    and d.collection_name = 'settings'
    and d.document_id = 'marketplace_webhook_config'
  limit 1;

  v_configured_secret := nullif(trim(coalesce(v_configured_secret, '')), '');
  if v_configured_secret is null or upper(v_configured_secret) = 'TRUEBLUE_WEBHOOK_2026' then
    raise exception 'Secret webhook cabang % belum diatur. Simpan secret baru di menu Webhook Marketplace.', v_branch_id;
  end if;
  if trim(coalesce(p_secret, '')) is distinct from v_configured_secret then
    raise exception 'Secret key webhook tidak cocok.';
  end if;

  select coalesce(operation_type, 'HYBRID') into v_branch_op
  from public.branches where id = v_branch_id;
  if not found then
    raise exception 'Cabang % tidak ditemukan.', v_branch_id;
  end if;

  v_warehouse_id := upper(trim(coalesce(nullif(payload->>'warehouseId', ''), nullif(payload->>'warehouse_id', ''), 'WH-CENTRAL')));
  v_order_number := left(trim(coalesce(payload->>'orderNumber', payload->>'order_sn', '')), 128);
  v_customer_name := left(trim(coalesce(nullif(payload->>'customerName', ''), nullif(payload->>'buyer', ''), 'Marketplace Buyer')), 200);
  v_no_po := left(trim(coalesce(payload->>'noPo', '')), 128);

  if length(v_order_number) not between 1 and 128 then
    raise exception 'orderNumber wajib diisi (1–128 karakter).';
  end if;

  v_source := upper(regexp_replace(trim(coalesce(
    payload->>'orderSource',
    payload->>'order_source',
    payload->>'marketplace',
    payload->>'platform',
    payload->>'source',
    ''
  )), '\s+', '_', 'g'));

  v_explicit_type := upper(trim(coalesce(payload->>'orderType', payload->>'order_type', '')));
  if v_explicit_type in ('B2B', 'ONLINE') then
    v_order_type := v_explicit_type;
  elsif v_source in ('SHOPEE', 'TIKTOK', 'TIKTOK_SHOP', 'TOKOPEDIA', 'LAZADA', 'BLIBLI', 'MABANG', 'JUBELIO') then
    v_order_type := 'ONLINE';
  else
    v_order_type := 'UNASSIGNED';
  end if;

  if v_order_type in ('B2B', 'ONLINE') and v_branch_op <> 'HYBRID' and v_branch_op <> v_order_type then
    raise exception 'Order bertipe % tidak diizinkan masuk ke cabang bertipe %.', v_order_type, v_branch_op;
  end if;

  v_items := coalesce(payload->'items', '[]'::jsonb);
  if jsonb_typeof(v_items) is distinct from 'array' or jsonb_array_length(v_items) = 0 then
    raise exception 'Payload webhook wajib menyertakan minimal 1 item SKU.';
  end if;

  v_now_iso := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  select coalesce(nullif(full_name, ''), email) into v_actor from public.profiles where id = auth.uid();

  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || v_branch_id, 0));

  for v_item in select value from jsonb_array_elements(v_items) loop
    v_sku := upper(trim(coalesce(v_item->>'skuId', v_item->>'sku', '')));
    v_need_num := coalesce((v_item->>'qty')::numeric, 0);
    if v_sku = '' or v_need_num <= 0 or floor(v_need_num) <> v_need_num then
      raise exception 'Item webhook wajib memiliki skuId dan qty bilangan bulat > 0.';
    end if;
    v_need := v_need_num::integer;

    for v_stock in
      select
        d.payload->>'skuId' as sku_id,
        coalesce(nullif(d.payload->>'skuName', ''), d.payload->>'skuId') as sku_name,
        d.payload->>'location' as location,
        coalesce(nullif(d.payload->>'expiredDate', ''), 'No Expired') as expired_date,
        wms_private.production_code_key(d.payload->>'productionCode') as production_code,
        (d.payload->>'qty')::numeric as qty
      from public.wms_documents d
      where d.branch_id = v_branch_id
        and d.collection_name = 'stock'
        and left(d.document_id, 7) <> 'SYSTEM_'
        and upper(trim(d.payload->>'skuId')) = v_sku
        and coalesce(d.payload->>'warehouseId', 'WH-CENTRAL') = v_warehouse_id
        and (d.payload->>'qty')::numeric > 0
        and wms_private.stock_pickable(d.payload)
      order by
        case when coalesce(d.payload->>'expiredDate', 'No Expired') in ('No Expired', '--', '-') then 1 else 0 end,
        d.payload->>'expiredDate',
        d.document_id
    loop
      exit when v_need <= 0;

      select coalesce(sum((o.payload->>'qty')::numeric), 0) into v_reserved
      from public.wms_documents o
      where o.branch_id = v_branch_id
        and o.collection_name = 'orders'
        and coalesce(o.payload->>'status', 'Pending') = 'Pending'
        and coalesce((o.payload->>'stockDeducted')::boolean, false) = false
        and coalesce(o.payload->>'warehouseId', 'WH-CENTRAL') = v_warehouse_id
        and upper(trim(o.payload->>'skuId')) = upper(trim(v_stock.sku_id))
        and upper(trim(o.payload->>'location')) = upper(trim(v_stock.location))
        and coalesce(nullif(o.payload->>'expiredDate', ''), 'No Expired') = v_stock.expired_date
        and wms_private.production_code_key(o.payload->>'productionCode') = v_stock.production_code;

      v_free := greatest(0, floor(v_stock.qty - v_reserved))::integer;
      if v_free <= 0 then
        continue;
      end if;

      v_take := least(v_need, v_free);
      v_import_items := v_import_items || jsonb_build_array(jsonb_build_object(
        'id', 'IMP_' || replace(v_req_id::text, '-', '') || '_' || v_idx::text,
        'orderNumber', v_order_number,
        'referenceNumber', v_order_number,
        'customerName', v_customer_name,
        'noPo', v_no_po,
        'batchNumber', coalesce(nullif(trim(payload->>'batchNumber'), ''), 'WEBHOOK-' || to_char(now(), 'YYYYMMDD')),
        'skuId', v_stock.sku_id,
        'skuName', v_stock.sku_name,
        'location', v_stock.location,
        'expiredDate', v_stock.expired_date,
        'productionCode', nullif(v_stock.production_code, ''),
        'qty', v_take,
        'warehouseId', v_warehouse_id,
        'status', 'Pending',
        'stockDeducted', false,
        'picked', false,
        'scanned', false,
        'timestamp', v_now_iso,
        'orderType', v_order_type,
        'orderSource', coalesce(nullif(v_source, ''), 'WEBHOOK_UNKNOWN')
      ));
      v_idx := v_idx + 1;
      v_need := v_need - v_take;
    end loop;

    if v_need > 0 then
      raise exception 'Stok pickable SKU % di cabang % (%) tidak mencukupi (kurang % pcs).', v_sku, v_branch_id, v_warehouse_id, v_need;
    end if;
  end loop;

  perform wms_private.import_wms_orders(v_req_id, v_branch_id, v_warehouse_id, v_import_items);

  return jsonb_build_object(
    'success', true,
    'requestId', v_req_id,
    'orderNumber', v_order_number,
    'orderType', v_order_type,
    'orderSource', coalesce(nullif(v_source, ''), 'WEBHOOK_UNKNOWN'),
    'allocatedRows', v_idx,
    'actor', coalesce(v_actor, 'Admin WMS')
  );
end;
$$;

CREATE OR REPLACE FUNCTION "wms_private"."validate_operational_write"("b" "text", "ups" "jsonb", "dels" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  r text; i jsonb; p jsonb; oldp jsonb; c text; k text; source jsonb;
  expected jsonb = '{}'; actual jsonb = '{}'; q numeric; before_qty numeric;
  has_allocation boolean = false; source_count integer;
  has_inbound_putaway boolean = false;
  -- Operator Inbound putaway reconciliation, keyed by SKU|LOCATION|ED (no warehouse).
  inbound_expected jsonb = '{}'; inbound_actual jsonb = '{}'; inbound_wh text;
  acc_q numeric; dmg_q numeric; put_loc text; wh text; bc text;
begin
  perform wms_private.validate_menu_audit_write(b, ups, dels);
  select role into r from public.profiles where id = auth.uid() and is_active;
  if r is null or r not in ('Administrator', 'Admin', 'Picker', 'Packer', 'Operator Inbound') then
    raise exception 'Peran tidak boleh menulis';
  end if;

  if not exists (select 1 from jsonb_array_elements(ups) j where j->>'collection_name' = 'stock')
     and exists (select 1 from jsonb_array_elements(dels) j where j->>'collection_name' = 'stock')
     and (
       (select count(*) from jsonb_array_elements(dels) j where j->>'collection_name' = 'stock') >= 25
       or not exists (
         select 1 from public.wms_documents d
         where d.branch_id = b and d.collection_name = 'stock'
           and not exists (
             select 1 from jsonb_array_elements(dels) j
             where j->>'collection_name' = 'stock' and j->>'document_id' = d.document_id
           )
       )
     )
  then
    raise exception 'Pengosongan stok harus melalui autentikasi ulang dan rencana pengosongan';
  end if;

  select exists (
    select 1 from jsonb_array_elements(ups) j
    where j->>'collection_name' = 'inbound' and j->'payload'->>'status' = 'PUTAWAY'
  ) into has_inbound_putaway;

  for i in select value from jsonb_array_elements(ups || dels) loop
    c = i->>'collection_name';
    if r in ('Picker', 'Packer') and c not in ('orders', 'stock', 'logs', 'batches') then
      raise exception 'Peran tidak boleh mengubah koleksi %', c;
    end if;
    if r = 'Operator Inbound' and c not in ('inbound', 'stock', 'logs', 'catalog') then
      raise exception 'Operator Inbound tidak boleh mengubah koleksi %', c;
    end if;
  end loop;

  for i in select value from jsonb_array_elements(dels) loop
    if r in ('Picker', 'Packer', 'Operator Inbound') then
      raise exception 'Operator tidak boleh menghapus dokumen';
    end if;
    if i->>'collection_name' = 'stock' then
      select payload into oldp from public.wms_documents
        where branch_id = b and collection_name = 'stock' and document_id = i->>'document_id';
      k = wms_private.stock_key(oldp);
      actual = jsonb_set(actual, array[k], to_jsonb(coalesce((actual->>k)::numeric, 0) - coalesce((oldp->>'qty')::numeric, 0)), true);
    end if;
  end loop;

  for i in select value from jsonb_array_elements(ups) loop
    c = i->>'collection_name';
    select payload into oldp from public.wms_documents
      where branch_id = b and collection_name = c and document_id = i->>'document_id';
    p = case when coalesce((i->>'merge')::boolean, false) then coalesce(oldp, '{}') || (i->'payload') else i->'payload' end;

    if c = 'inbound' and r = 'Operator Inbound' then
      if oldp is null then
        if coalesce(p->>'status', '') not in ('RECEIVED', 'OUTSTANDING') then
          raise exception 'Operator Inbound hanya dapat menambah baris pecahan box untuk Surat Jalan yang ada';
        end if;
        if not exists (
          select 1 from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'inbound'
            and d.payload->>'poNumber' = p->>'poNumber'
        ) then
          raise exception 'Hanya admin yang dapat mengunggah Surat Jalan / PO baru';
        end if;
        -- Split-box / multi-part rows must reuse a SKU already listed on this DN/PO.
        if not exists (
          select 1 from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'inbound'
            and d.payload->>'poNumber' = p->>'poNumber'
            and upper(btrim(coalesce(d.payload->>'skuId', ''))) = upper(btrim(coalesce(p->>'skuId', '')))
        ) then
          raise exception 'SKU % tidak ada di Surat Jalan %. Hanya admin yang dapat menambah SKU baru.', p->>'skuId', p->>'poNumber';
        end if;
      else
        if oldp->>'status' = 'PUTAWAY' then
          raise exception 'Dokumen inbound yang sudah Putaway tidak dapat diubah oleh operator';
        end if;
        if oldp->>'poNumber' is distinct from p->>'poNumber' or oldp->>'skuId' is distinct from p->>'skuId' then
          raise exception 'Operator Inbound tidak boleh mengubah nomor DN/PO atau kode SKU';
        end if;
        if p->>'status' = 'PUTAWAY' then
          -- Putaway only from a saved GRN row, with the GRN quantities frozen.
          if oldp->>'status' is distinct from 'RECEIVED' then
            raise exception 'Putaway hanya untuk baris GRN yang sudah diterima (SKU %)', p->>'skuId';
          end if;
          if (oldp->'acceptedQty') is distinct from (p->'acceptedQty')
             or (oldp->'receivedQty') is distinct from (p->'receivedQty')
             or (oldp->'damageQty') is distinct from (p->'damageQty')
             or (oldp->'actualQty') is distinct from (p->'actualQty')
             or coalesce(oldp->>'expiredDate', '') is distinct from coalesce(p->>'expiredDate', '')
             or wms_private.production_code_key(oldp->>'productionCode') is distinct from wms_private.production_code_key(p->>'productionCode') then
            raise exception 'Qty dan ED GRN tidak boleh diubah saat Putaway (SKU %)', p->>'skuId';
          end if;
          acc_q = wms_private.inbound_accepted_qty(p);
          dmg_q = case when jsonb_typeof(p->'damageQty') = 'number' then greatest(0, floor((p->>'damageQty')::numeric)) else 0 end;
          if acc_q > 0 then
            put_loc = upper(btrim(coalesce(p->>'targetLocation', '')));
            if put_loc = '' then
              raise exception 'Rak putaway wajib diisi (SKU %)', p->>'skuId';
            end if;
            k = wms_private.stock_key_no_warehouse(jsonb_build_object('skuId', p->>'skuId', 'location', put_loc, 'expiredDate', p->>'expiredDate', 'productionCode', p->>'productionCode'));
            inbound_expected = jsonb_set(inbound_expected, array[k], to_jsonb(coalesce((inbound_expected->>k)::numeric, 0) + acc_q), true);
          end if;
          if dmg_q > 0 then
            put_loc = coalesce(nullif(upper(btrim(coalesce(p->>'damageLocation', ''))), ''), 'KARANTINA');
            k = wms_private.stock_key_no_warehouse(jsonb_build_object('skuId', p->>'skuId', 'location', put_loc, 'expiredDate', p->>'expiredDate', 'productionCode', p->>'productionCode'));
            inbound_expected = jsonb_set(inbound_expected, array[k], to_jsonb(coalesce((inbound_expected->>k)::numeric, 0) + dmg_q), true);
          end if;
        end if;
      end if;
    elsif c = 'catalog' and r = 'Operator Inbound' then
      if oldp is null then
        raise exception 'Operator Inbound tidak dapat membuat item katalog baru';
      end if;
      if oldp->>'skuId' is distinct from p->>'skuId'
         or coalesce(oldp->>'skuName', '') is distinct from coalesce(p->>'skuName', '')
         or coalesce(oldp->>'qtyCtnSize', '') is distinct from coalesce(p->>'qtyCtnSize', '')
         or coalesce(oldp->>'qtyInnerSize', '') is distinct from coalesce(p->>'qtyInnerSize', '')
         or (oldp->'sellingPrice') is distinct from (p->'sellingPrice') then
        raise exception 'Operator Inbound hanya dapat melengkapi barcode pada katalog yang sudah ada';
      end if;
      if length(coalesce(trim(p->>'barcode'), '')) not between 1 and 128 then
        raise exception 'Barcode katalog tidak valid';
      end if;
      bc = upper(btrim(p->>'barcode'));
      -- Operator may fill an empty barcode only; changing an existing one stays with Admin.
      if coalesce(nullif(btrim(coalesce(oldp->>'barcode', '')), '-'), '') <> ''
         and upper(btrim(oldp->>'barcode')) is distinct from bc then
        raise exception 'Barcode SKU % sudah terisi. Hanya admin yang dapat menggantinya.', p->>'skuId';
      end if;
      -- Never let one barcode point to two SKUs (stored catalog, or another row in this batch).
      if exists (
        select 1 from public.wms_documents d
        where d.branch_id = b and d.collection_name = 'catalog'
          and d.document_id <> i->>'document_id'
          and upper(btrim(coalesce(d.payload->>'barcode', ''))) = bc
          and upper(btrim(coalesce(d.payload->>'skuId', ''))) is distinct from upper(btrim(coalesce(p->>'skuId', '')))
      ) or exists (
        select 1 from jsonb_array_elements(ups) j
        where j->>'collection_name' = 'catalog'
          and j->>'document_id' <> i->>'document_id'
          and upper(btrim(coalesce(j->'payload'->>'barcode', ''))) = bc
      ) then
        raise exception 'Barcode % sudah dipakai SKU lain', p->>'barcode';
      end if;
    elsif c = 'logs' and r = 'Operator Inbound' then
      if coalesce(p->>'type', '') <> 'INBOUND' then
        raise exception 'Operator Inbound hanya boleh mencatat log bertipe INBOUND';
      end if;
    elsif c = 'stock' then
      if jsonb_typeof(p->'qty') is distinct from 'number' then
        raise exception 'Jumlah stok harus angka bulat';
      end if;
      q = (p->>'qty')::numeric;
      if q < 0 or q <> trunc(q) or q > 9007199254740991 then
        raise exception 'Jumlah stok tidak valid';
      end if;
      if coalesce(trim(p->>'skuId'), '') = '' or coalesce(trim(p->>'location'), '') = '' then
        raise exception 'Identitas stok wajib lengkap';
      end if;
      if r in ('Picker', 'Packer') and (oldp is null or wms_private.stock_key(oldp) <> wms_private.stock_key(p) or wms_private.stock_pickable(oldp) <> wms_private.stock_pickable(p)) then
        raise exception 'Operator tidak boleh menambah atau mengganti identitas/kondisi stok';
      end if;
      if r = 'Operator Inbound' then
        if not has_inbound_putaway then
          raise exception 'Operator Inbound hanya boleh menambah stok saat proses Putaway GRN';
        end if;
        if oldp is not null and (q < coalesce((oldp->>'qty')::numeric, 0) or wms_private.stock_pickable(oldp) <> wms_private.stock_pickable(p)) then
          raise exception 'Operator Inbound tidak boleh mengurangi atau mengubah kondisi stok lama';
        end if;
        if oldp is not null and wms_private.stock_key(oldp) <> wms_private.stock_key(p) then
          raise exception 'Operator Inbound tidak boleh memindahkan atau mengganti identitas stok lama';
        end if;
        -- One putaway lands in one warehouse (the warehouse active in the Inbound screen).
        wh = upper(btrim(coalesce(nullif(p->>'warehouseId', ''), 'WH-CENTRAL')));
        if inbound_wh is null then
          inbound_wh = wh;
        elsif inbound_wh <> wh then
          raise exception 'Putaway satu transaksi harus ke satu gudang';
        end if;
        k = wms_private.stock_key_no_warehouse(p);
        inbound_actual = jsonb_set(inbound_actual, array[k],
          to_jsonb(coalesce((inbound_actual->>k)::numeric, 0) + q - coalesce((oldp->>'qty')::numeric, 0)), true);
      end if;
      if oldp is not null then
        k = wms_private.stock_key(oldp);
        actual = jsonb_set(actual, array[k], to_jsonb(coalesce((actual->>k)::numeric, 0) - coalesce((oldp->>'qty')::numeric, 0)), true);
      end if;
      k = wms_private.stock_key(p);
      actual = jsonb_set(actual, array[k], to_jsonb(coalesce((actual->>k)::numeric, 0) + q), true);
    elsif c = 'orders' then
      if jsonb_typeof(p->'qty') is distinct from 'number' or (p->>'qty')::numeric <= 0 or (p->>'qty')::numeric <> trunc((p->>'qty')::numeric) then
        raise exception 'Jumlah order harus bilangan bulat positif';
      end if;
      if coalesce(p->>'status', '') not in ('Pending', 'Completed', 'Cancelled') then
        raise exception 'Status order tidak valid';
      end if;
      if r = 'Picker' and p->>'status' <> 'Pending' then
        raise exception 'Picker tidak boleh menyelesaikan packing atau membatalkan order';
      end if;
      if r in ('Picker', 'Packer') and oldp is not null and (oldp->>'referenceNumber' is distinct from p->>'referenceNumber' or oldp->>'skuId' is distinct from p->>'skuId' or coalesce(oldp->>'warehouseId', 'WH-CENTRAL') is distinct from coalesce(p->>'warehouseId', 'WH-CENTRAL')) then
        raise exception 'Operator tidak boleh mengubah identitas order';
      end if;
      if r = 'Packer' and (not coalesce(wms_private.order_deducted(p), false) or wms_private.stock_key(p) is distinct from wms_private.stock_key(oldp) or p->>'qty' is distinct from oldp->>'qty') then
        raise exception 'Packer tidak boleh mengubah alokasi picking';
      end if;
      if r = 'Packer' and (oldp is null or not coalesce(wms_private.order_deducted(oldp), false)) then
        raise exception 'Packer hanya memproses order yang sudah dipick';
      end if;
      if coalesce(wms_private.order_deducted(oldp), false) then
        k = wms_private.stock_key(oldp);
        expected = jsonb_set(expected, array[k], to_jsonb(coalesce((expected->>k)::numeric, 0) + (oldp->>'qty')::numeric), true);
      end if;
      if coalesce(wms_private.order_deducted(p), false) then
        k = wms_private.stock_key(p);
        select payload into source from public.wms_documents
          where branch_id = b and collection_name = 'stock' and wms_private.stock_key(payload) = k;
        select count(*) into source_count from public.wms_documents
          where branch_id = b and collection_name = 'stock' and wms_private.stock_key(payload) = k;
        if source_count <> 1 or source is null or not wms_private.stock_pickable(source) then
          raise exception 'Stok karantina/rusak/kedaluwarsa atau lokasi buffer tidak dapat dipick';
        end if;
        expected = jsonb_set(expected, array[k], to_jsonb(coalesce((expected->>k)::numeric, 0) - (p->>'qty')::numeric), true);
        has_allocation = true;
      end if;
    end if;
  end loop;

  if r = 'Operator Inbound' then
    for k in select jsonb_object_keys(inbound_expected || inbound_actual) loop
      if coalesce((inbound_expected->>k)::numeric, 0) <> coalesce((inbound_actual->>k)::numeric, 0) then
        raise exception 'Tambahan stok tidak sesuai GRN yang di-putaway (%)', k;
      end if;
    end loop;
  end if;

  if r = 'Picker' then
    for p in select value->'payload' from jsonb_array_elements(ups) where value->>'collection_name' = 'orders' loop
      if not exists (
        select 1 from public.wms_documents d
        where d.branch_id = b and d.collection_name = 'orders'
          and d.payload->>'status' = 'Pending'
          and d.payload->>'referenceNumber' = p->>'referenceNumber'
          and d.payload->>'skuId' = p->>'skuId'
          and coalesce(d.payload->>'warehouseId', 'WH-CENTRAL') = coalesce(p->>'warehouseId', 'WH-CENTRAL')
      ) then
        raise exception 'Picker tidak boleh membuat order baru';
      end if;
    end loop;
    if exists (
      with touched as (select distinct value->'payload'->>'referenceNumber' ref from jsonb_array_elements(ups) where value->>'collection_name' = 'orders'),
      old_rows as (select d.document_id, d.payload from public.wms_documents d join touched t on t.ref = d.payload->>'referenceNumber' where d.branch_id = b and d.collection_name = 'orders' and d.payload->>'status' = 'Pending'),
      final_rows as (
        select o.payload from old_rows o
        where not exists (select 1 from jsonb_array_elements(ups) j where j->>'collection_name' = 'orders' and j->>'document_id' = o.document_id)
        union all
        select case when coalesce((j->>'merge')::boolean, false) then coalesce(o.payload, '{}') || (j->'payload') else j->'payload' end
        from jsonb_array_elements(ups) j left join old_rows o on o.document_id = j->>'document_id'
        where j->>'collection_name' = 'orders'
      ),
      totals as (
        select payload->>'referenceNumber' ref, payload->>'skuId' sku, coalesce(payload->>'warehouseId', 'WH-CENTRAL') wh, (payload->>'qty')::numeric qty from old_rows
        union all
        select payload->>'referenceNumber', payload->>'skuId', coalesce(payload->>'warehouseId', 'WH-CENTRAL'), -(payload->>'qty')::numeric from final_rows
      )
      select 1 from totals group by ref, sku, wh having sum(qty) <> 0
    ) then
      raise exception 'Jumlah order asli harus dipertahankan';
    end if;
  end if;

  if has_allocation or r in ('Picker', 'Packer') then
    for k in select jsonb_object_keys(expected || actual) loop
      if coalesce((expected->>k)::numeric, 0) <> coalesce((actual->>k)::numeric, 0) then
        raise exception 'Mutasi stok tidak sesuai alokasi order';
      end if;
    end loop;
  end if;
end;
$$;

CREATE OR REPLACE FUNCTION "public"."submit_operator_stock_count"("p_branch" "text", "p_records" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  actor public.profiles%rowtype;
  record jsonb;
  count_data jsonb;
  source public.wms_documents%rowtype;
  physical_qty bigint;
  sku_id text;
  sku_name text;
begin
  select * into actor from public.profiles where id = auth.uid() and is_active;
  if not found or actor.role <> 'Operator Opname' or actor.branch_id is distinct from p_branch then
    raise exception 'Akses kirim hasil opname ditolak';
  end if;
  if jsonb_typeof(p_records) is distinct from 'array' then raise exception 'Format hasil opname tidak valid'; end if;
  if jsonb_array_length(p_records) not between 1 and 20000 then raise exception 'Jumlah baris opname tidak valid'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('write-branch:' || p_branch, 0));
  for record in select value from jsonb_array_elements(p_records) loop
    count_data := record->'stockCount';
    if (record->>'id')::uuid is null or (count_data->>'sessionId')::uuid is null
       or coalesce(count_data->>'mode', '') not in ('DCC', 'OPNAME')
       or count_data->>'state' is distinct from 'PENDING'
       or length(btrim(coalesce(record->>'location', ''))) not between 1 and 100
       or length(btrim(coalesce(count_data->>'warehouseId', ''))) not between 1 and 100
       or length(coalesce(record->>'notes', '')) > 500
       or coalesce(record->>'physicalQty', '') !~ '^[0-9]{1,16}$' then
      raise exception 'Baris opname tidak valid';
    end if;
    physical_qty := (record->>'physicalQty')::bigint;
    if physical_qty > 9007199254740991 then raise exception 'Qty fisik tidak valid'; end if;
    if coalesce(count_data->>'stockId', '') <> '' then
      select * into source from public.wms_documents
      where branch_id = p_branch and collection_name = 'stock' and document_id = count_data->>'stockId';
      if not found or source.revision is distinct from (count_data->>'revision')::bigint
         or source.payload->>'skuId' is distinct from record->>'skuId'
         or source.payload->>'location' is distinct from record->>'location'
         or source.payload->>'expiredDate' is distinct from record->>'expiredDate'
         or wms_private.production_code_key(source.payload->>'productionCode') is distinct from wms_private.production_code_key(record->>'productionCode')
         or coalesce(source.payload->>'warehouseId', 'WH-CENTRAL') is distinct from count_data->>'warehouseId'
         or (source.payload->>'qty')::bigint is distinct from (record->>'systemQty')::bigint then
        raise exception 'Stok berubah. Muat ulang dan hitung kembali.';
      end if;
    else
      sku_id := btrim(coalesce(record->>'skuId', ''));
      sku_name := btrim(coalesce(record->>'skuName', ''));
      if record->>'systemQty' is distinct from '0' then
        raise exception 'Temuan atau rak kosong tidak valid';
      end if;
      if sku_id = '' then
        if physical_qty <> 0 then
          raise exception 'Temuan atau rak kosong tidak valid';
        end if;
      else
        if length(sku_id) > 100
           or length(sku_name) not between 1 and 200
           or length(btrim(coalesce(record->>'expiredDate', ''))) not between 1 and 50 then
          raise exception 'Temuan atau rak kosong tidak valid';
        end if;
      end if;
    end if;
    record := (record - 'isAdjusted') || jsonb_build_object(
      'operator', coalesce(nullif(actor.full_name, ''), actor.email),
      'countOperatorId', actor.id,
      'timestamp', now(),
      'difference', physical_qty - (record->>'systemQty')::bigint,
      'status', case when physical_qty = (record->>'systemQty')::bigint then 'MATCH'
        when physical_qty > (record->>'systemQty')::bigint then 'PLUS' else 'MINUS' end
    );
    insert into public.wms_documents(branch_id, collection_name, document_id, payload)
    values (p_branch, 'audits', record->>'id', record);
  end loop;
end;
$_$;

CREATE OR REPLACE FUNCTION "public"."submit_item_count"("p_branch" "text", "p_entry" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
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
  pc text := wms_private.production_code_key(p_entry->>'productionCode');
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
    or length(brand)>100 or length(rack)>100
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
  )||case when pc<>'' then jsonb_build_object('productionCode',pc) else '{}'::jsonb end;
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
$_$;

CREATE OR REPLACE FUNCTION "public"."reconcile_item_count"("p_branch" "text", "p_id" "uuid", "p_sku" "text", "p_note" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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
    and (wms_private.production_code_key(entry.payload->>'productionCode') = ''
         or wms_private.production_code_key(d.payload->>'productionCode') = wms_private.production_code_key(entry.payload->>'productionCode'))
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
    'productionCode', nullif(wms_private.production_code_key(p->>'productionCode'), ''),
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
        'productionCode', nullif(wms_private.production_code_key(p->>'productionCode'), ''),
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
    'productionCode', new.production_code,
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
      'productionCode', nullif(wms_private.production_code_key(payload->>'productionCode'), ''),
      'status', payload->>'status', 'bundleSkuId', payload->>'bundleSkuId', 'bundleQty', payload->'bundleQty'
    )) order by document_id), '[]'::jsonb))
  from public.wms_documents
  where branch_id = p_branch and collection_name = 'orders' and payload->>'referenceNumber' = p_ref
$$;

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
             wms_private.production_code_key(d.payload->>'productionCode') production_code,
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
        and coalesce(nullif(o.payload->>'expiredDate', ''), 'No Expired') = v_stock.expired_date
        and wms_private.production_code_key(o.payload->>'productionCode') = v_stock.production_code;
      v_free := floor(v_stock.qty - v_reserved);
      continue when v_free <= 0;
      v_take := least(v_left, v_free)::integer;
      v_alloc := v_alloc || jsonb_build_array(jsonb_build_object(
        'skuId', v_stock.sku_id, 'skuName', v_stock.sku_name, 'location', v_stock.location,
        'expiredDate', v_stock.expired_date, 'productionCode', nullif(v_stock.production_code, ''), 'qty', v_take,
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
      'productionCode', v_line->>'productionCode',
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
