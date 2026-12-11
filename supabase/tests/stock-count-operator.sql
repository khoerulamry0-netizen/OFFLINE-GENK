begin;
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-4000-8000-0000000000f1','count-operator@example.invalid','{}');
update public.profiles set role='Operator Opname',is_active=true where id='00000000-0000-4000-8000-0000000000f1';
insert into public.wms_documents(branch_id,collection_name,document_id,payload)
values ('CENTER','stock','qa-opname','{"skuId":"QA","location":"QA-R01","expiredDate":"No Expired","qty":6}');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000f1',true);
do $$
declare
  record jsonb := '{"id":"00000000-0000-4000-8000-0000000000f2","skuId":"QA","location":"QA-R01","expiredDate":"No Expired","systemQty":6,"physicalQty":5,"stockCount":{"stockId":"qa-opname","warehouseId":"WH-CENTRAL","sessionId":"00000000-0000-4000-8000-0000000000f3","mode":"DCC","state":"PENDING"}}';
begin
  select jsonb_set(record, '{stockCount,revision}', to_jsonb(revision)) into record
  from public.wms_documents where branch_id='CENTER' and collection_name='stock' and document_id='qa-opname';
  perform public.submit_operator_stock_count('CENTER',jsonb_build_array(record));
  if not exists(select 1 from public.wms_documents where collection_name='audits' and document_id=record->>'id' and payload->>'difference'='-1') then
    raise exception 'FAIL: catatan hitung tidak tersimpan';
  end if;
  begin
    perform public.submit_operator_stock_count('KOL',jsonb_build_array(record));
    raise exception 'FAIL: lintas cabang diizinkan';
  exception when raise_exception then
    if sqlerrm <> 'Akses kirim hasil opname ditolak' then raise; end if;
  end;
  begin
    perform public.commit_wms_write(gen_random_uuid(),'CENTER','[]','[]');
    raise exception 'FAIL: operator memperoleh jalur tulis umum';
  exception when raise_exception then
    if sqlerrm <> 'Akses tulis cabang ditolak' then raise; end if;
  end;
  if not exists(select 1 from public.wms_documents where branch_id='CENTER' and collection_name='stock' and document_id='qa-opname' and payload->>'qty'='6') then
    raise exception 'FAIL: stok berubah saat pengiriman hitungan';
  end if;
  -- Zero-stock DCC finding (catalog / new item with physical qty, location, and ED)
  perform public.submit_operator_stock_count(
    'CENTER',
    jsonb_build_array(
      '{"id":"00000000-0000-4000-8000-0000000000f4","skuId":"BRT010","skuName":"Brighty","location":"FL-06-05-01","expiredDate":"01/12/2027","systemQty":0,"physicalQty":169,"notes":"DCC per Brand (Brighty) · Stok 0","stockCount":{"stockId":"","warehouseId":"WH-CENTRAL","sessionId":"00000000-0000-4000-8000-0000000000f3","mode":"DCC","state":"PENDING","revision":null}}'::jsonb
    )
  );
  if not exists(select 1 from public.wms_documents where collection_name='audits' and document_id='00000000-0000-4000-8000-0000000000f4' and payload->>'difference'='169' and payload->>'status'='PLUS') then
    raise exception 'FAIL: temuan stok sistem 0 tidak tersimpan';
  end if;
  -- Blank-SKU finding with non-zero physical qty must still be rejected
  begin
    perform public.submit_operator_stock_count(
      'CENTER',
      jsonb_build_array(
        '{"id":"00000000-0000-4000-8000-0000000000f5","skuId":"","skuName":"Temuan fisik","location":"FL-06-05-01","expiredDate":"-","systemQty":0,"physicalQty":5,"stockCount":{"stockId":"","warehouseId":"WH-CENTRAL","sessionId":"00000000-0000-4000-8000-0000000000f3","mode":"DCC","state":"PENDING","revision":null}}'::jsonb
      )
    );
    raise exception 'FAIL: temuan tanpa SKU dengan qty non-nol seharusnya ditolak';
  exception when raise_exception then
    if sqlerrm <> 'Temuan atau rak kosong tidak valid' then raise; end if;
  end;
end;
$$;
rollback;
