begin;

create or replace function public.submit_operator_stock_count(p_branch text, p_records jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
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
$$;

revoke all on function public.submit_operator_stock_count(text, jsonb) from public, anon;
grant execute on function public.submit_operator_stock_count(text, jsonb) to authenticated;

commit;
