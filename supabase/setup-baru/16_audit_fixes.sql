-- SQL 16: perbaikan hasil audit 29 Des 2026. Jalankan setelah 15. Aman dijalankan ulang.
-- 1) Hold/Terminate juga berlaku untuk nama customer yang diberi kata tambahan ("PS 18+1 CV X", "TESTER PT X").
-- 2) Barang rusak saat terima transfer cabang masuk stok KARANTINA cabang tujuan.
-- 3) Menghapus sub-gudang ikut membersihkan baris stok 0 pcs miliknya.
-- 4) Backup harian lebih dari 30 hari dihapus; satu per bulan per cabang disimpan.

-- 1) ---------------------------------------------------------------------------------------------
-- Nama persis didahulukan; jika tidak ada, distributor dengan nama terpanjang yang termuat utuh di nama customer.
create or replace function wms_private.payment_distributor(p_name text)
 returns public.distributors
 language sql
 stable security definer
 set search_path to ''
as $function$
  select d from public.distributors d
  where d.name_key <> ''
    and strpos(' ' || wms_private.customer_key(p_name) || ' ', ' ' || d.name_key || ' ') > 0
  order by (d.name_key = wms_private.customer_key(p_name)) desc, length(d.name_key) desc, d.id
  limit 1
$function$;
revoke all on function wms_private.payment_distributor(text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION wms_private.guard_order_distributor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p jsonb := new.payload; prev jsonb := '{}'; dist public.distributors%rowtype; payer public.distributors%rowtype; ship public.logistics%rowtype; is_new boolean := false; starts boolean;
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
     and coalesce((wms_private.payment_distributor(prev->>'customerName')).payment_status, 'KIRIM') <> 'KIRIM' then
    raise exception 'Nama customer order % tidak dapat diganti selama distributornya berstatus Hold/Terminate.', p->>'referenceNumber';
  end if;

  select * into dist from public.distributors where name_key = wms_private.customer_key(p->>'customerName');
  payer := wms_private.payment_distributor(p->>'customerName');
  if tg_op = 'INSERT' and payer.payment_status in ('HOLD', 'TERMINATE') then
    is_new := not exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = p->>'referenceNumber' and d.payload->>'status' is distinct from 'Cancelled');
    -- Pecahan baris saat packing (order sudah dipicking sebelum Hold) tetap boleh diselesaikan.
    starts := starts and not exists (select 1 from public.wms_documents d where d.branch_id = new.branch_id and d.collection_name = 'orders'
      and d.payload->>'referenceNumber' = p->>'referenceNumber' and coalesce(wms_private.order_deducted(d.payload), false));
  end if;
  if payer.payment_status = 'TERMINATE' and (is_new or starts) then
    raise exception 'Distributor % berstatus TERMINATE (kontrak berakhir). Order % ditolak.', payer.name, p->>'referenceNumber';
  end if;
  if payer.payment_status = 'HOLD' and starts then
    raise exception 'Distributor % berstatus HOLD (pembayaran). Order % belum boleh dipicking; hubungi Finance.', payer.name, p->>'referenceNumber';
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
end $function$;

-- 2) ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION wms_private.branch_transfer_action(p_id uuid, p_action text, p_source text, p_destination text, p_items jsonb, p_notes text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
   -- Barang rusak tetap barang cabang tujuan: masuk KARANTINA (tidak bisa dipicking), bukan hilang dari stok.
   if damaged>0 then
    dest_id=upper(trim(snapshot->>'skuId'))||'_'||regexp_replace(coalesce(nullif(snapshot->>'expiredDate',''),'No Expired'),'[/ .-]','_','g')||'_KARANTINA'||wms_private.production_code_id_suffix(snapshot->>'productionCode');
    s=snapshot - 'warehouseName' - 'warehouseId' - 'totalQtySku' - 'qtyCtn' - 'qtyInner' - 'qtyLoose';
    s=s||jsonb_build_object('id',dest_id,'location','KARANTINA','qty',damaged,'warehouseId','WH-CENTRAL','status','Damage');
    insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
    values(t.destination_branch,'stock',dest_id,s,auth.uid())
    on conflict(branch_id,collection_name,document_id) do update set
     payload=public.wms_documents.payload||jsonb_build_object('qty',coalesce((public.wms_documents.payload->>'qty')::numeric,0)+damaged),
     updated_at=now(),updated_by=auth.uid();
    log_id='BTR_'||t.id::text||'_'||idx;
    insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
    values(t.destination_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_IN','qty',damaged,'skuId',snapshot->>'skuId','skuName',snapshot->>'skuName','expiredDate',snapshot->>'expiredDate','productionCode',nullif(wms_private.production_code_key(snapshot->>'productionCode'),''),'locationFrom',t.source_branch,'locationTo','KARANTINA','description','Transfer '||t.id::text||'; barang rusak masuk KARANTINA; '||coalesce(p_notes,''),'user',actor_name),auth.uid());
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
$function$;

-- 3) ---------------------------------------------------------------------------------------------
create or replace function wms_private.clear_warehouse_empty_stock()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if nullif(current_setting('wms.restore_operation_id', true), '') is not null then return null; end if;
  delete from public.wms_documents s
  where s.branch_id = old.branch_id and s.collection_name = 'stock'
    and coalesce(nullif(s.payload->>'warehouseId', ''), 'WH-CENTRAL') = old.document_id and old.document_id <> 'WH-CENTRAL'
    and (s.payload->>'qty')::numeric = 0
    and not exists (select 1 from public.wms_documents o where o.branch_id = s.branch_id and o.collection_name = 'orders'
      and o.payload->>'status' = 'Pending' and wms_private.stock_key(o.payload) = wms_private.stock_key(s.payload));
  return null;
end $function$;
revoke all on function wms_private.clear_warehouse_empty_stock() from public, anon, authenticated;
drop trigger if exists clear_warehouse_empty_stock on public.wms_documents;
create trigger clear_warehouse_empty_stock after delete on public.wms_documents
  for each row when (old.collection_name = 'warehouses') execute function wms_private.clear_warehouse_empty_stock();

-- Sisa lama: baris 0 pcs milik sub-gudang yang sudah dihapus.
delete from public.wms_documents s
where s.collection_name = 'stock' and s.document_id not like 'SYSTEM\_%'
  and coalesce(nullif(s.payload->>'warehouseId', ''), 'WH-CENTRAL') <> 'WH-CENTRAL'
  and (s.payload->>'qty')::numeric = 0
  and not exists (select 1 from public.wms_documents w where w.branch_id = s.branch_id and w.collection_name = 'warehouses' and w.document_id = s.payload->>'warehouseId')
  and not exists (select 1 from public.wms_documents o where o.branch_id = s.branch_id and o.collection_name = 'orders'
    and o.payload->>'status' = 'Pending' and wms_private.stock_key(o.payload) = wms_private.stock_key(s.payload));

-- 4) ---------------------------------------------------------------------------------------------
create or replace function wms_private.prune_daily_backups()
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare ids uuid[];
begin
  select array_agg(b.id) into ids from (
    select id, created_at, row_number() over (partition by branch_id, date_trunc('month', created_at at time zone 'Asia/Jakarta') order by created_at) n
    from public.branch_backups where kind = 'DAILY'
  ) b
  where b.created_at < now() - interval '30 days' and b.n > 1
    and not exists (select 1 from wms_private.period_archives a where a.backup_id = b.id)
    and not exists (select 1 from wms_private.stock_purge_plans q where q.backup_id = b.id);
  if ids is null then return 0; end if;
  delete from wms_private.backup_payloads where id = any(ids);
  delete from public.branch_backups where id = any(ids);
  return cardinality(ids);
end $function$;
revoke all on function wms_private.prune_daily_backups() from public, anon, authenticated;

create or replace function wms_private.backup_all_branches()
 returns integer
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare b record;n integer=0;
begin
 for b in select id from public.branches order by id loop
 perform wms_private.capture_branch_backup(b.id,'DAILY');n=n+1;
 end loop;
 if n > 0 then perform wms_private.prune_daily_backups(); end if;
 return n;
end;$function$;
