-- Operator Inbound hardening (audit 2026-12-10).
--
-- #1 Stock written by Operator Inbound must equal the GRN rows put away in the same
--    transaction: acceptedQty -> targetLocation, damageQty -> damageLocation
--    (default KARANTINA), per SKU + location + ED, all in one warehouse. Only rows
--    already RECEIVED may move to PUTAWAY, and their GRN quantities cannot change in
--    that step. New inbound rows must use a SKU that already exists on the DN/PO.
-- #2 Operator Inbound may only fill an empty catalog barcode, and never with a barcode
--    already owned by another SKU in the branch.
--
-- Other roles keep the rules from 20261208203000_operator_inbound_grn.sql unchanged.

begin;

-- Stock identity without the warehouse prefix: SKU|LOCATION|ED, normalized exactly like stock_key.
create or replace function wms_private.stock_key_no_warehouse(p jsonb)
returns text language sql immutable set search_path = '' as $$
  select substr(s.k, strpos(s.k, '|') + 1) from (select wms_private.stock_key(p) k) s
$$;
revoke all on function wms_private.stock_key_no_warehouse(jsonb) from public, anon, authenticated;

-- Pcs a GRN row puts into good stock; mirrors extractReceiptRowMetrics in src/utils/inboundGrn.ts.
create or replace function wms_private.inbound_accepted_qty(p jsonb)
returns numeric language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p->'acceptedQty') = 'number' then greatest(0, floor((p->>'acceptedQty')::numeric))
    when jsonb_typeof(p->'receivedQty') = 'number' then greatest(0, floor((p->>'receivedQty')::numeric))
    else 0
  end
$$;
revoke all on function wms_private.inbound_accepted_qty(jsonb) from public, anon, authenticated;

create or replace function wms_private.validate_operational_write(b text, ups jsonb, dels jsonb)
returns void
language plpgsql
set search_path to ''
as $function$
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
             or coalesce(oldp->>'expiredDate', '') is distinct from coalesce(p->>'expiredDate', '') then
            raise exception 'Qty dan ED GRN tidak boleh diubah saat Putaway (SKU %)', p->>'skuId';
          end if;
          acc_q = wms_private.inbound_accepted_qty(p);
          dmg_q = case when jsonb_typeof(p->'damageQty') = 'number' then greatest(0, floor((p->>'damageQty')::numeric)) else 0 end;
          if acc_q > 0 then
            put_loc = upper(btrim(coalesce(p->>'targetLocation', '')));
            if put_loc = '' then
              raise exception 'Rak putaway wajib diisi (SKU %)', p->>'skuId';
            end if;
            k = wms_private.stock_key_no_warehouse(jsonb_build_object('skuId', p->>'skuId', 'location', put_loc, 'expiredDate', p->>'expiredDate'));
            inbound_expected = jsonb_set(inbound_expected, array[k], to_jsonb(coalesce((inbound_expected->>k)::numeric, 0) + acc_q), true);
          end if;
          if dmg_q > 0 then
            put_loc = coalesce(nullif(upper(btrim(coalesce(p->>'damageLocation', ''))), ''), 'KARANTINA');
            k = wms_private.stock_key_no_warehouse(jsonb_build_object('skuId', p->>'skuId', 'location', put_loc, 'expiredDate', p->>'expiredDate'));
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
$function$;

revoke all on function wms_private.validate_operational_write(text, jsonb, jsonb) from public, anon, authenticated;

commit;
