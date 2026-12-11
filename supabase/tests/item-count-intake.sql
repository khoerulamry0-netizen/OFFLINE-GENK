begin;
insert into auth.users(id,email,raw_user_meta_data) values
 ('00000000-0000-4000-8000-0000000000e5','intake-operator@example.invalid','{}'),
 ('00000000-0000-4000-8000-0000000000e6','intake-admin@example.invalid','{}');
update public.profiles set role='Operator Opname',is_active=true where email='intake-operator@example.invalid';
update public.profiles set role='Admin',is_active=true where email='intake-admin@example.invalid';
insert into public.wms_documents(branch_id,collection_name,document_id,payload)
values ('CENTER','stock','qa-item-count','{"skuId":"QA-CNT","location":"QA-R01","expiredDate":"01/01/2090","qty":6}'),
 ('CENTER','stock','qa-item-count-damage','{"skuId":"QA-CNT","location":"QA-R01","expiredDate":"01/01/2090","qty":3,"status":"Damage"}');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000e5',true);
do $$
declare entry jsonb := '{"id":"00000000-0000-4000-8000-0000000000e7","barcode":"89912345","brand":"QA Brand","qty":5,"reason":"GOOD","expiredDate":"01/01/2090","box":"QA-BOX","location":"QA-R01","warehouseId":"WH-CENTRAL"}';
begin
  perform public.submit_item_count('CENTER',entry);
  perform public.submit_item_count('CENTER',entry);
  begin
    perform public.reconcile_item_count('CENTER',(entry->>'id')::uuid,'QA-CNT','');
    raise exception 'FAIL: retired reconciliation is executable';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.submit_item_count('KOL',entry);
    raise exception 'FAIL: cross branch submission';
  exception when raise_exception then
    if sqlerrm <> 'Akses Count Barang ditolak' then raise; end if;
  end;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000e6',true);
do $$ begin
  if not exists(select 1 from public.wms_documents where branch_id='CENTER' and collection_name='audits'
    and document_id='00000000-0000-4000-8000-0000000000e7' and payload->>'physicalQty'='5'
    and payload#>>'{itemCount,state}'='RECORDED') then
    raise exception 'FAIL: physical count not recorded';
  end if;
  if not exists(select 1 from public.wms_documents where branch_id='CENTER' and collection_name='stock'
    and document_id='qa-item-count' and payload->>'qty'='6') then
    raise exception 'FAIL: stock changed';
  end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-0000000000e5',true);
select public.delete_item_count('CENTER','00000000-0000-4000-8000-0000000000e7','RECORDED');
do $$ begin
  if exists(select 1 from public.wms_documents where branch_id='CENTER' and collection_name='audits'
    and document_id='00000000-0000-4000-8000-0000000000e7') then raise exception 'FAIL: own count still present'; end if;
end $$;
rollback;
