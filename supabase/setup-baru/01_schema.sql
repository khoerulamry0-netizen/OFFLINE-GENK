


SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;


CREATE EXTENSION IF NOT EXISTS "pg_cron" WITH SCHEMA "pg_catalog";






COMMENT ON SCHEMA "public" IS 'standard public schema';



CREATE SCHEMA IF NOT EXISTS "wms_private";


ALTER SCHEMA "wms_private" OWNER TO "postgres";


CREATE EXTENSION IF NOT EXISTS "pg_stat_statements" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA "extensions";






CREATE EXTENSION IF NOT EXISTS "supabase_vault" WITH SCHEMA "vault";






CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA "extensions";






CREATE OR REPLACE FUNCTION "public"."admin_manage_user"("body" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_actor record;
  v_action text;
  v_target_id uuid;
  v_target record;
  v_branch_id text;
  v_full_name text;
  v_role text;
  v_admin_count integer;
begin
  if auth.uid() is null then
    return jsonb_build_object('error', 'Sesi masuk tidak valid.');
  end if;

  select role, is_active, branch_id, full_name, email
  into v_actor
  from public.profiles
  where id = auth.uid();

  if not found or not v_actor.is_active or v_actor.role not in ('Admin', 'Administrator') then
    return jsonb_build_object('error', 'Hanya admin WMS yang dapat mengelola akun.');
  end if;

  v_action := lower(trim(coalesce(body->>'action', '')));
  v_branch_id := coalesce(nullif(trim(coalesce(body->>'branchId', '')), ''), v_actor.branch_id, 'CENTER');
  v_full_name := trim(coalesce(body->>'fullName', ''));
  v_role := trim(coalesce(body->>'role', ''));

  if v_actor.role <> 'Administrator' and v_branch_id <> v_actor.branch_id then
    return jsonb_build_object('error', 'Akses cabang ditolak.');
  end if;
  if v_actor.role <> 'Administrator' and v_role = 'Administrator' then
    return jsonb_build_object('error', 'Hanya kantor pusat dapat memberikan akses Administrator.');
  end if;

  if v_action = 'update' then
    if coalesce(trim(body->>'userId'), '') = '' or length(v_full_name) not between 1 and 120
       or v_role not in ('Administrator', 'Admin', 'Picker', 'Packer', 'Shipping', 'Viewer', 'Operator Opname', 'Operator Inbound') then
      return jsonb_build_object('error', 'Profil atau peran tidak valid.');
    end if;

    v_target_id := (body->>'userId')::uuid;
    select id, role, is_active, branch_id into v_target
    from public.profiles where id = v_target_id for update;

    if not found then
      return jsonb_build_object('error', 'Akun tidak ditemukan.');
    end if;
    if v_actor.role <> 'Administrator' and (v_target.branch_id <> v_actor.branch_id or v_target.role = 'Administrator') then
      return jsonb_build_object('error', 'Akses akun ditolak.');
    end if;

    if v_target.is_active and v_target.role = 'Administrator' and v_role <> 'Administrator' then
      select count(*) into v_admin_count from public.profiles where role = 'Administrator' and is_active;
      if v_admin_count <= 1 then
        return jsonb_build_object('error', 'Admin terakhir tidak dapat diturunkan perannya.');
      end if;
    end if;

    update public.profiles
    set full_name = v_full_name,
        role = v_role,
        branch_id = v_branch_id
    where id = v_target_id;

    insert into public.activity_events (
      branch_id, entity_type, entity_id, action, actor_id, actor_name, after_data, reason
    ) values (
      v_branch_id, 'accounts', v_target_id::text, 'ACCOUNT_UPDATE',
      auth.uid(), coalesce(nullif(v_actor.full_name, ''), v_actor.email),
      jsonb_build_object('fullName', v_full_name, 'role', v_role, 'branch_id', v_branch_id),
      'Pengelolaan akun oleh admin'
    );

    return jsonb_build_object('success', true);
  elsif v_action = 'delete' then
    if coalesce(trim(body->>'userId'), '') = '' then
      return jsonb_build_object('error', 'ID akun tidak valid.');
    end if;

    v_target_id := (body->>'userId')::uuid;
    if v_target_id = auth.uid() then
      return jsonb_build_object('error', 'Akun aktif tidak dapat menonaktifkan dirinya sendiri.');
    end if;

    select id, role, is_active, branch_id into v_target
    from public.profiles where id = v_target_id for update;
    if not found then
      return jsonb_build_object('error', 'Akun tidak ditemukan.');
    end if;
    if v_actor.role <> 'Administrator' and (v_target.branch_id <> v_actor.branch_id or v_target.role = 'Administrator') then
      return jsonb_build_object('error', 'Akses akun ditolak.');
    end if;

    if v_target.is_active and v_target.role = 'Administrator' then
      select count(*) into v_admin_count from public.profiles where role = 'Administrator' and is_active;
      if v_admin_count <= 1 then
        return jsonb_build_object('error', 'Admin terakhir tidak dapat dihapus atau dinonaktifkan.');
      end if;
    end if;

    update public.profiles set is_active = false where id = v_target_id;

    insert into public.activity_events (
      branch_id, entity_type, entity_id, action, actor_id, actor_name, after_data, reason
    ) values (
      v_branch_id, 'accounts', v_target_id::text, 'ACCOUNT_DEACTIVATE',
      auth.uid(), coalesce(nullif(v_actor.full_name, ''), v_actor.email),
      jsonb_build_object('userId', v_target_id::text),
      'Penonaktifan akun oleh admin'
    );

    return jsonb_build_object('success', true);
  end if;

  return jsonb_build_object('error', 'Edge Function admin-users diperlukan untuk membuat akun login baru.');
end;
$$;


ALTER FUNCTION "public"."admin_manage_user"("body" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."apply_wms_batch"("p_upserts" "jsonb", "p_deletes" "jsonb", "p_branch_id" "text" DEFAULT 'CENTER'::"text") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare item jsonb;
begin
 if not public.wms_can_operate() or not wms_private.can_access_branch(p_branch_id) then raise exception 'Akses cabang ditolak'; end if;
 if jsonb_typeof(coalesce(p_upserts,'[]'::jsonb))<>'array' or jsonb_typeof(coalesce(p_deletes,'[]'::jsonb))<>'array' then raise exception 'Invalid batch'; end if;
 for item in select value from jsonb_array_elements(coalesce(p_upserts,'[]'::jsonb)) loop
 insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
 values(p_branch_id,item->>'collection_name',item->>'document_id',item->'payload',auth.uid())
 on conflict(branch_id,collection_name,document_id) do update set
 payload=case when coalesce((item->>'merge')::boolean,false) then public.wms_documents.payload||excluded.payload else excluded.payload end,
 updated_at=now(),updated_by=auth.uid();
 end loop;
 for item in select value from jsonb_array_elements(coalesce(p_deletes,'[]'::jsonb)) loop
 delete from public.wms_documents where branch_id=p_branch_id and collection_name=item->>'collection_name' and document_id=item->>'document_id';
 end loop;
end;
$$;


ALTER FUNCTION "public"."apply_wms_batch"("p_upserts" "jsonb", "p_deletes" "jsonb", "p_branch_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."assign_order_types"("p_request_id" "uuid", "p_branch_id" "text", "p_assignments" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_role text;
  v_actor text;
  v_req wms_private.write_requests%rowtype;
  v_item jsonb;
  v_doc_id text;
  v_ref text;
  v_type text;
  v_updated_count integer := 0;
  v_now_iso text;
  v_result jsonb;
begin
  v_role := public.wms_current_role();
  if auth.uid() is null or v_role not in ('Administrator', 'Admin') or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat mengklasifikasikan order.';
  end if;

  if p_request_id is null or jsonb_typeof(p_assignments) is distinct from 'array' or jsonb_array_length(p_assignments) not between 1 and 2000 then
    raise exception 'Daftar klasifikasi order harus berisi 1â€“2000 entri.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('write:' || p_request_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || p_branch_id, 0));

  select * into v_req from wms_private.write_requests where id = p_request_id;
  if found then
    if v_req.actor_id <> auth.uid() or v_req.branch_id <> p_branch_id or v_req.body is distinct from p_assignments then
      raise exception 'ID permintaan klasifikasi sudah digunakan.';
    end if;
    return v_req.result;
  end if;

  select coalesce(nullif(full_name, ''), email) into v_actor
  from public.profiles where id = auth.uid();
  v_actor := coalesce(v_actor, 'Admin WMS');
  v_now_iso := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  perform set_config('wms.operation_id', p_request_id::text, true);
  perform set_config('wms.operation_type', 'ORDER_TYPE_ASSIGNMENT', true);
  perform set_config('wms.reason', 'Klasifikasi jenis order (B2B/ONLINE) oleh Admin', true);

  for v_item in select value from jsonb_array_elements(p_assignments) loop
    v_doc_id := trim(coalesce(v_item->>'document_id', v_item->>'id', ''));
    v_ref := upper(trim(coalesce(v_item->>'referenceNumber', v_item->>'reference_number', '')));
    v_type := upper(trim(coalesce(v_item->>'order_type', v_item->>'orderType', '')));

    if v_type not in ('B2B', 'ONLINE') then
      raise exception 'Nilai klasifikasi order harus B2B atau ONLINE.';
    end if;
    if v_doc_id = '' and v_ref = '' then
      raise exception 'Setiap baris klasifikasi wajib menyertakan document_id atau referenceNumber.';
    end if;

    with target_rows as (
      select d.document_id, d.payload
      from public.wms_documents d
      where d.branch_id = p_branch_id
        and d.collection_name = 'orders'
        and coalesce(d.payload->>'status', 'Pending') <> 'Cancelled'
        and (
          (v_doc_id <> '' and d.document_id = v_doc_id)
          or (v_ref <> '' and upper(trim(coalesce(d.payload->>'referenceNumber', d.payload->>'orderNumber', ''))) = v_ref)
        )
      order by d.document_id
      for update
    ),
    updated as (
      update public.wms_documents d
      set payload = d.payload || jsonb_build_object(
        'orderType', v_type,
        'orderTypeAssignedAt', v_now_iso,
        'orderTypeAssignedBy', v_actor
      )
      from target_rows t
      where d.branch_id = p_branch_id
        and d.collection_name = 'orders'
        and d.document_id = t.document_id
      returning 1
    )
    select v_updated_count + count(*) into v_updated_count from updated;
  end loop;

  v_result := jsonb_build_object('success', true, 'updatedCount', v_updated_count);

  insert into wms_private.write_requests (id, actor_id, branch_id, body, result)
  values (p_request_id, auth.uid(), p_branch_id, p_assignments, v_result);

  return v_result;
end;
$$;


ALTER FUNCTION "public"."assign_order_types"("p_request_id" "uuid", "p_branch_id" "text", "p_assignments" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid" DEFAULT NULL::"uuid", "p_token" "text" DEFAULT NULL::"text", "p_reason" "text" DEFAULT ''::"text", "p_file" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$select wms_private.branch_backup_action(p_action,p_branch_id,p_backup_id,p_token,p_reason,p_file)$$;


ALTER FUNCTION "public"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text" DEFAULT ''::"text", "p_reason" "text" DEFAULT ''::"text", "p_file" "jsonb" DEFAULT NULL::"jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '180s'
    AS $$
begin return wms_private.branch_deletion_action_v2(p_action,p_branch_id,p_plan_id,p_confirmation,p_reason,p_file);end;
$$;


ALTER FUNCTION "public"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text" DEFAULT NULL::"text", "p_destination" "text" DEFAULT NULL::"text", "p_items" "jsonb" DEFAULT NULL::"jsonb", "p_notes" "text" DEFAULT ''::"text") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
 select wms_private.branch_transfer_action(p_id,p_action,p_source,p_destination,p_items,p_notes)
$$;


ALTER FUNCTION "public"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."branch_transfer_directory"() RETURNS TABLE("id" "text", "name" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$select * from wms_private.branch_directory()$$;


ALTER FUNCTION "public"."branch_transfer_directory"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$select wms_private.cancel_wms_orders(p_branch_id,p_items,p_reason)$$;


ALTER FUNCTION "public"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."commit_shipping_manifest"("p_request_id" "uuid", "p_branch_id" "text", "p_order_refs" "text"[], "p_manifest" "jsonb" DEFAULT '{}'::"jsonb", "p_action" "text" DEFAULT 'create'::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_role text;
  v_actor text;
  v_action text;
  v_branch_op text;
  v_req wms_private.write_requests%rowtype;
  v_body jsonb;
  v_refs text[];
  v_manifest_id text;
  v_order_types text[];
  v_order_type text;
  v_handed_over_at timestamptz;
  v_now_iso text;
  v_matched_count integer := 0;
  v_updated_count integer := 0;
  v_total_qty numeric := 0;
  v_existing_manifest public.shipping_manifests%rowtype;
  v_ref text;
  v_result jsonb;
begin
  v_role := public.wms_current_role();
  if auth.uid() is null or v_role not in ('Administrator', 'Admin', 'Shipping') or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'Akses Shipping & Manifest ditolak untuk pengguna atau cabang ini.';
  end if;

  if p_request_id is null then
    raise exception 'Request ID transaksi wajib diisi.';
  end if;

  v_action := lower(trim(coalesce(nullif(p_action, ''), 'create')));
  if v_action not in ('create', 'cancel') then
    raise exception 'Aksi manifest harus create atau cancel.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('write:' || p_request_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('write-branch:' || p_branch_id, 0));

  v_body := jsonb_build_object(
    'action', v_action,
    'refs', coalesce(to_jsonb(p_order_refs), '[]'::jsonb),
    'manifest', coalesce(p_manifest, '{}'::jsonb)
  );

  select * into v_req from wms_private.write_requests where id = p_request_id;
  if found then
    if v_req.actor_id <> auth.uid() or v_req.branch_id <> p_branch_id or v_req.body is distinct from v_body then
      raise exception 'ID transaksi manifest sudah digunakan untuk permintaan lain.';
    end if;
    return v_req.result;
  end if;

  select coalesce(nullif(full_name, ''), email) into v_actor
  from public.profiles where id = auth.uid();
  v_actor := coalesce(nullif(trim(coalesce(p_manifest->>'handedOverBy', '')), ''), v_actor, 'Petugas Shipping');

  select coalesce(operation_type, 'HYBRID') into v_branch_op
  from public.branches where id = p_branch_id;
  v_branch_op := coalesce(v_branch_op, 'HYBRID');

  v_manifest_id := trim(coalesce(p_manifest->>'manifestId', p_manifest->>'manifest_id', ''));

  select coalesce(array_agg(distinct upper(trim(r))), array[]::text[])
  into v_refs
  from unnest(coalesce(p_order_refs, array[]::text[])) as r
  where trim(coalesce(r, '')) <> '';

  if v_action = 'cancel' then
    if v_manifest_id = '' and coalesce(array_length(v_refs, 1), 0) = 0 then
      raise exception 'Referensi manifest atau order untuk pembatalan tidak ditemukan.';
    end if;

    if v_manifest_id <> '' then
      select * into v_existing_manifest
      from public.shipping_manifests
      where manifest_id = v_manifest_id and branch_id = p_branch_id
      for update;

      if found then
        update public.shipping_manifests
        set status = 'CANCELLED',
            cancelled_at = now(),
            cancelled_by = auth.uid()
        where manifest_id = v_manifest_id and branch_id = p_branch_id;

        if coalesce(array_length(v_refs, 1), 0) = 0 then
          select coalesce(array_agg(distinct upper(trim(val))), array[]::text[])
          into v_refs
          from jsonb_array_elements_text(coalesce(v_existing_manifest.order_references, '[]'::jsonb)) as val
          where trim(coalesce(val, '')) <> '';
        end if;
      end if;
    end if;

    perform set_config('wms.operation_id', p_request_id::text, true);
    perform set_config('wms.operation_type', 'SHIPPING_MANIFEST_CANCEL', true);
    perform set_config('wms.reason', 'Pembatalan manifest ekspedisi ' || coalesce(nullif(v_manifest_id, ''), '-'), true);

    with locked as (
      select d.document_id, d.payload
      from public.wms_documents d
      where d.branch_id = p_branch_id
        and d.collection_name = 'orders'
        and (
          (v_manifest_id <> '' and d.payload->>'manifestId' = v_manifest_id)
          or (
            coalesce(array_length(v_refs, 1), 0) > 0
            and (
              upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
              or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
              or upper(trim(d.document_id)) = any(v_refs)
            )
          )
        )
      order by d.document_id
      for update
    ),
    updated as (
      update public.wms_documents d
      set payload = (d.payload - 'shippedAt' - 'shippedBy' - 'manifestId') || jsonb_build_object('shipped', false)
      from locked l
      where d.branch_id = p_branch_id
        and d.collection_name = 'orders'
        and d.document_id = l.document_id
      returning 1
    )
    select count(*) into v_updated_count from updated;

    v_result := jsonb_build_object(
      'success', true,
      'action', 'cancel',
      'manifestId', nullif(v_manifest_id, ''),
      'updatedCount', v_updated_count
    );

    insert into wms_private.write_requests (id, actor_id, branch_id, body, result)
    values (p_request_id, auth.uid(), p_branch_id, v_body, v_result);

    return v_result;
  end if;

  -- Action: create
  if coalesce(array_length(v_refs, 1), 0) = 0 then
    raise exception 'Pilih minimal 1 order untuk dibuatkan manifest pengiriman.';
  end if;
  if v_manifest_id = '' then
    raise exception 'Nomor Manifest (manifestId) wajib diisi.';
  end if;

  -- Lock candidate order rows consistently before validating
  perform 1
  from public.wms_documents d
  where d.branch_id = p_branch_id
    and d.collection_name = 'orders'
    and (
      upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
      or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
      or upper(trim(d.document_id)) = any(v_refs)
    )
  order by d.document_id
  for update;

  -- Ensure every submitted reference actually exists in branch orders
  foreach v_ref in array v_refs loop
    if not exists (
      select 1
      from public.wms_documents d
      where d.branch_id = p_branch_id
        and d.collection_name = 'orders'
        and (
          upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = v_ref
          or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = v_ref
          or upper(trim(d.document_id)) = v_ref
        )
    ) then
      raise exception 'Referensi order % tidak ditemukan di cabang %.', v_ref, p_branch_id;
    end if;
  end loop;

  if exists (
    select 1
    from public.wms_documents d
    where d.branch_id = p_branch_id
      and d.collection_name = 'orders'
      and (
        upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
        or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
        or upper(trim(d.document_id)) = any(v_refs)
      )
      and coalesce(d.payload->>'status', 'Pending') <> 'Completed'
  ) then
    raise exception 'Semua order pada manifest harus berstatus Completed (selesai packing).';
  end if;

  if exists (
    select 1
    from public.wms_documents d
    where d.branch_id = p_branch_id
      and d.collection_name = 'orders'
      and (
        upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
        or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
        or upper(trim(d.document_id)) = any(v_refs)
      )
      and coalesce((d.payload->>'shipped')::boolean, false) = true
  ) then
    raise exception 'Ada order yang sudah tercatat terkirim pada manifest lain (double shipping diblokir).';
  end if;

  if exists (
    select 1
    from public.wms_documents d
    where d.branch_id = p_branch_id
      and d.collection_name = 'orders'
      and (
        upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
        or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
        or upper(trim(d.document_id)) = any(v_refs)
      )
      and upper(trim(coalesce(d.payload->>'orderType', d.payload->>'order_type', 'UNASSIGNED'))) not in ('B2B', 'ONLINE')
  ) then
    raise exception 'Order UNASSIGNED tidak boleh masuk manifest. Minta Admin mengklasifikasikan order terlebih dahulu.';
  end if;

  select array_agg(distinct upper(trim(coalesce(d.payload->>'orderType', d.payload->>'order_type', '')))),
         count(*),
         coalesce(sum((d.payload->>'qty')::numeric), 0)
  into v_order_types, v_matched_count, v_total_qty
  from public.wms_documents d
  where d.branch_id = p_branch_id
    and d.collection_name = 'orders'
    and (
      upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
      or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
      or upper(trim(d.document_id)) = any(v_refs)
    );

  if coalesce(array_length(v_order_types, 1), 0) > 1 then
    raise exception 'Manifest B2B dan Manifest Online harus dibuat terpisah dan tidak boleh digabung dalam satu dokumen.';
  end if;

  v_order_type := v_order_types[1];
  if v_order_type not in ('B2B', 'ONLINE') then
    raise exception 'Jenis order manifest tidak valid.';
  end if;

  if v_branch_op <> 'HYBRID' and v_branch_op <> v_order_type then
    raise exception 'Cabang bertipe % tidak mengizinkan manifest order %.', v_branch_op, v_order_type;
  end if;

  v_handed_over_at := coalesce(
    nullif(p_manifest->>'handedOverAt', '')::timestamptz,
    now()
  );
  v_now_iso := to_char(v_handed_over_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

  insert into public.shipping_manifests (
    manifest_id,
    branch_id,
    warehouse_id,
    warehouse_name,
    order_type,
    courier_name,
    sender_name,
    driver_name,
    driver_phone,
    vehicle_plate,
    handed_over_by,
    handed_over_by_id,
    handed_over_at,
    total_orders,
    total_qty_pcs,
    order_references,
    notes,
    status
  ) values (
    v_manifest_id,
    p_branch_id,
    coalesce(nullif(trim(p_manifest->>'warehouseId'), ''), 'WH-CENTRAL'),
    coalesce(trim(p_manifest->>'warehouseName'), ''),
    v_order_type,
    coalesce(nullif(trim(p_manifest->>'courierName'), ''), 'EKSPEDISI'),
    coalesce(trim(p_manifest->>'senderName'), ''),
    nullif(trim(coalesce(p_manifest->>'driverName', '')), ''),
    nullif(trim(coalesce(p_manifest->>'driverPhone', '')), ''),
    nullif(upper(trim(coalesce(p_manifest->>'vehiclePlate', ''))), ''),
    v_actor,
    auth.uid(),
    v_handed_over_at,
    coalesce((p_manifest->>'totalOrders')::integer, array_length(v_refs, 1), 0),
    coalesce((p_manifest->>'totalQtyPcs')::numeric, v_total_qty, 0),
    to_jsonb(v_refs),
    nullif(trim(coalesce(p_manifest->>'notes', '')), ''),
    'ACTIVE'
  )
  on conflict (manifest_id) do nothing;

  perform set_config('wms.operation_id', p_request_id::text, true);
  perform set_config('wms.operation_type', 'SHIPPING_MANIFEST', true);
  perform set_config('wms.reason', 'Serah terima ekspedisi ' || v_manifest_id || ' (' || v_order_type || ')', true);

  with updated as (
    update public.wms_documents d
    set payload = d.payload || jsonb_build_object(
      'shipped', true,
      'shippedAt', v_now_iso,
      'shippedBy', v_actor,
      'manifestId', v_manifest_id
    )
    where d.branch_id = p_branch_id
      and d.collection_name = 'orders'
      and (
        upper(trim(coalesce(d.payload->>'referenceNumber', ''))) = any(v_refs)
        or upper(trim(coalesce(d.payload->>'orderNumber', ''))) = any(v_refs)
        or upper(trim(d.document_id)) = any(v_refs)
      )
    returning 1
  )
  select count(*) into v_updated_count from updated;

  v_result := jsonb_build_object(
    'success', true,
    'action', 'create',
    'manifestId', v_manifest_id,
    'orderType', v_order_type,
    'updatedCount', v_updated_count
  );

  insert into wms_private.write_requests (id, actor_id, branch_id, body, result)
  values (p_request_id, auth.uid(), p_branch_id, v_body, v_result);

  return v_result;
end;
$$;


ALTER FUNCTION "public"."commit_shipping_manifest"("p_request_id" "uuid", "p_branch_id" "text", "p_order_refs" "text"[], "p_manifest" "jsonb", "p_action" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$
select wms_private.commit_wms_write(p_request_id,p_branch_id,p_upserts,p_deletes)
$$;


ALTER FUNCTION "public"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_item_count"("p_branch" "text", "p_id" "uuid", "p_state" "text") RETURNS "void"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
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


ALTER FUNCTION "public"."delete_item_count"("p_branch" "text", "p_id" "uuid", "p_state" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_item_counts"("p_branch" "text", "p_items" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  item record;
begin
  if jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Daftar hasil hitung tidak valid';
  end if;
  if jsonb_array_length(p_items) = 0 then
    raise exception 'Pilih hasil hitung yang ingin dihapus';
  end if;
  for item in select id, state from jsonb_to_recordset(p_items) as selected(id uuid, state text)
  loop
    perform public.delete_item_count(p_branch, item.id, item.state);
  end loop;
end;
$$;


ALTER FUNCTION "public"."delete_item_counts"("p_branch" "text", "p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."delete_wms_branch"("p_branch_id" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_count integer;
  v_branch_id text;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles
    where id = auth.uid()
      and is_active
      and role = 'Administrator'
  ) then
    raise exception 'Hanya Administrator aktif yang dapat menghapus cabang.';
  end if;

  if p_branch_id is null or p_branch_id !~ '^[A-Z0-9][A-Z0-9_-]{1,31}$' then
    raise exception 'Kode cabang tidak valid.';
  end if;

  -- Serialize deletions so concurrent requests cannot remove the final branch.
  perform pg_advisory_xact_lock(hashtextextended('wms-branch-delete-global', 0));
  select id into v_branch_id
  from public.branches
  where id = p_branch_id
  for update;

  if v_branch_id is null then
    raise exception 'Cabang % tidak ditemukan.', p_branch_id;
  end if;

  select count(*) into v_count from public.branches;
  if v_count <= 1 then
    raise exception 'Tidak dapat menghapus cabang terakhir.';
  end if;

  -- Never reassign users implicitly: that would grant them access to another
  -- branch under the branch-scoped RLS policies.
  if exists (select 1 from public.profiles where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki profil akun. Pindahkan atau hapus akun secara terpisah terlebih dahulu.';
  end if;

  -- Keep operational documents, transfers, audit history and backups intact.
  -- Until an archive-and-restore workflow exists, used branches are not deletable.
  if exists (select 1 from public.wms_documents where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki dokumen WMS. Arsipkan dan tinjau data sebelum menghapus cabang.';
  end if;
  if exists (
    select 1 from public.branch_transfers
    where source_branch = p_branch_id or destination_branch = p_branch_id
  ) then
    raise exception 'Cabang masih memiliki riwayat transfer.';
  end if;
  if exists (select 1 from public.stock_movements where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki riwayat mutasi stok.';
  end if;
  if exists (select 1 from public.activity_events where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki catatan audit.';
  end if;
  if exists (select 1 from public.branch_backups where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki backup yang tersimpan.';
  end if;
  if exists (select 1 from wms_private.period_archives where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki arsip periode.';
  end if;
  if exists (select 1 from wms_private.stock_purge_plans where branch_id = p_branch_id) then
    raise exception 'Cabang masih memiliki rencana pengosongan stok.';
  end if;

  delete from wms_private.write_requests where branch_id = p_branch_id;
  delete from public.branches where id = p_branch_id;

  return jsonb_build_object('success', true, 'message', 'Cabang kosong berhasil dihapus.');
end;
$_$;


ALTER FUNCTION "public"."delete_wms_branch"("p_branch_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."hq_dashboard"("p_low_stock" integer DEFAULT 10, "p_near_days" integer DEFAULT 90, "p_branch_id" "text" DEFAULT NULL::"text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$select wms_private.hq_dashboard(p_low_stock,p_near_days,p_branch_id)$$;


ALTER FUNCTION "public"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select wms_private.import_wms_orders(p_request_id,p_branch_id,p_warehouse_id,p_items) $$;


ALTER FUNCTION "public"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") OWNER TO "postgres";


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
        and coalesce(nullif(o.payload->>'expiredDate', ''), 'No Expired') = v_stock.expired_date;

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


ALTER FUNCTION "public"."marketplace_order_webhook"("payload" "jsonb", "p_secret" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone DEFAULT NULL::timestamp with time zone, "p_id" "uuid" DEFAULT NULL::"uuid", "p_sha" "text" DEFAULT NULL::"text", "p_confirmation" "text" DEFAULT ''::"text", "p_reason" "text" DEFAULT ''::"text") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$select wms_private.period_archive_action(p_action,p_branch,p_cutoff,p_id,p_sha,p_confirmation,p_reason)$$;


ALTER FUNCTION "public"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text" DEFAULT ''::"text") RETURNS "jsonb"
    LANGUAGE "sql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select wms_private.process_return_qc(p_request_id,p_branch_id,p_case_id,p_decision,p_notes)
$$;


ALTER FUNCTION "public"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text") OWNER TO "postgres";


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


ALTER FUNCTION "public"."reconcile_item_count"("p_branch" "text", "p_id" "uuid", "p_sku" "text", "p_note" "text") OWNER TO "postgres";

SET default_tablespace = '';

SET default_table_access_method = "heap";


CREATE TABLE IF NOT EXISTS "public"."delivery_proofs" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "branch_id" "text" NOT NULL,
    "order_reference" "text" NOT NULL,
    "manifest_id" "text",
    "received_by" "text" NOT NULL,
    "received_at" timestamp with time zone NOT NULL,
    "notes" "text",
    "photo_path" "text",
    "signature_path" "text",
    "recorded_by" "uuid" NOT NULL,
    "recorded_by_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "delivery_proofs_has_evidence" CHECK ((("photo_path" IS NOT NULL) OR ("signature_path" IS NOT NULL))),
    CONSTRAINT "delivery_proofs_notes_check" CHECK ((("notes" IS NULL) OR ("length"("notes") <= 500))),
    CONSTRAINT "delivery_proofs_order_reference_check" CHECK ((("length"("order_reference") >= 1) AND ("length"("order_reference") <= 160))),
    CONSTRAINT "delivery_proofs_received_by_check" CHECK ((("length"("btrim"("received_by")) >= 2) AND ("length"("btrim"("received_by")) <= 120)))
);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "id" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "branch_id" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "order_reference" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "manifest_id" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "received_by" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "received_at" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "notes" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "photo_path" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "signature_path" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "recorded_by" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "recorded_by_name" SET (pg_attver=20753437840);
ALTER TABLE ONLY "public"."delivery_proofs" ALTER COLUMN "created_at" SET (pg_attver=20753437840);


ALTER TABLE "public"."delivery_proofs" OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."record_delivery_proof"("p_branch_id" "text", "p_order_reference" "text", "p_received_by" "text", "p_received_at" timestamp with time zone, "p_notes" "text", "p_photo_path" "text", "p_signature_path" "text") RETURNS "public"."delivery_proofs"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare
  v_role text := public.wms_current_role();
  v_actor text;
  v_ref text := btrim(coalesce(p_order_reference, ''));
  v_prefix text;
  v_manifest text;
  v_canonical text;
  v_rows integer;
  v_shipped integer;
  v_completed integer;
  v_row public.delivery_proofs;
  v_path text;
begin
  if auth.uid() is null or v_role is null or v_role not in ('Administrator', 'Admin', 'Shipping')
     or not wms_private.can_access_branch(p_branch_id) then
    raise exception 'Akses bukti terima ditolak untuk pengguna atau cabang ini.';
  end if;
  if v_ref = '' or length(v_ref) > 160 then
    raise exception 'Nomor order tidak valid.';
  end if;
  if length(btrim(coalesce(p_received_by, ''))) not between 2 and 120 then
    raise exception 'Nama penerima wajib diisi (2-120 karakter).';
  end if;
  if p_received_at is null or p_received_at > now() + interval '10 minutes' or p_received_at < now() - interval '60 days' then
    raise exception 'Waktu diterima tidak valid (tidak boleh di masa depan atau lebih dari 60 hari lalu).';
  end if;
  if p_notes is not null and length(p_notes) > 500 then
    raise exception 'Catatan maksimal 500 karakter.';
  end if;
  if nullif(btrim(coalesce(p_photo_path, '')), '') is null and nullif(btrim(coalesce(p_signature_path, '')), '') is null then
    raise exception 'Lampirkan foto atau tanda tangan penerima.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('pod:' || p_branch_id || ':' || upper(v_ref), 0));

  select count(*),
         count(*) filter (where d.payload->>'shipped' = 'true' or nullif(d.payload->>'shippedAt', '') is not null),
         count(*) filter (where d.payload->>'status' = 'Completed'),
         max(d.payload->>'manifestId'),
         min(btrim(d.payload->>'referenceNumber'))
    into v_rows, v_shipped, v_completed, v_manifest, v_canonical
    from public.wms_documents d
   where d.branch_id = p_branch_id
     and d.collection_name = 'orders'
     and d.payload->>'status' is distinct from 'Cancelled'
     and upper(btrim(d.payload->>'referenceNumber')) = upper(v_ref);
  if v_rows = 0 then
    raise exception 'Order % tidak ditemukan di cabang ini.', v_ref;
  end if;
  if v_completed <> v_rows then
    raise exception 'Order % belum selesai dikemas (Completed).', v_ref;
  end if;
  v_ref := v_canonical; -- use the order's own spelling for the folder and the record

  -- Files must already be uploaded to this branch/order folder of the private bucket.
  v_prefix := p_branch_id || '/' || regexp_replace(v_ref, '[^A-Za-z0-9._-]', '_', 'g') || '/';
  foreach v_path in array array[nullif(btrim(coalesce(p_photo_path, '')), ''), nullif(btrim(coalesce(p_signature_path, '')), '')] loop
    continue when v_path is null;
    if left(v_path, length(v_prefix)) <> v_prefix or v_path ~ '\.\.' then
      raise exception 'Lokasi file bukti tidak sesuai order.';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'delivery-proofs' and o.name = v_path) then
      raise exception 'File bukti belum terunggah. Coba simpan lagi.';
    end if;
  end loop;

  select coalesce(nullif(btrim(full_name), ''), email) into v_actor from public.profiles where id = auth.uid();

  begin
    insert into public.delivery_proofs (branch_id, order_reference, manifest_id, received_by, received_at, notes,
                                        photo_path, signature_path, recorded_by, recorded_by_name)
    values (p_branch_id, v_ref, v_manifest, btrim(p_received_by), p_received_at, nullif(btrim(coalesce(p_notes, '')), ''),
            nullif(btrim(coalesce(p_photo_path, '')), ''), nullif(btrim(coalesce(p_signature_path, '')), ''), auth.uid(), v_actor)
    returning * into v_row;
  exception when unique_violation then
    raise exception 'Bukti terima order % sudah tercatat.', v_ref;
  end;
  return v_row;
end;
$$;


ALTER FUNCTION "public"."record_delivery_proof"("p_branch_id" "text", "p_order_reference" "text", "p_received_by" "text", "p_received_at" timestamp with time zone, "p_notes" "text", "p_photo_path" "text", "p_signature_path" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '180s'
    AS $$
begin return wms_private.restore_deleted_branch_v2(p_branch_id,p_plan_id,p_confirmation,p_reason,p_file);end;
$$;


ALTER FUNCTION "public"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_branch"("p_id" "text", "p_name" "text", "p_operation_type" "text" DEFAULT 'HYBRID'::"text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_id text;
  v_name text;
  v_op text;
  v_actor text;
  v_exists boolean;
  v_row public.branches%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sesi pengguna tidak valid.';
  end if;

  v_id := upper(trim(coalesce(p_id, '')));
  v_name := trim(coalesce(p_name, ''));
  v_op := upper(trim(coalesce(nullif(p_operation_type, ''), 'HYBRID')));

  if v_id !~ '^[A-Z0-9][A-Z0-9_-]{1,31}$' then
    raise exception 'Kode cabang harus 2â€“32 karakter (A-Z, 0-9, -, _).';
  end if;
  if length(v_name) not between 1 and 100 then
    raise exception 'Nama cabang harus 1â€“100 karakter.';
  end if;
  if v_op not in ('B2B', 'ONLINE', 'HYBRID') then
    raise exception 'Tipe operasional cabang harus B2B, ONLINE, atau HYBRID.';
  end if;

  select exists(select 1 from public.branches where id = v_id) into v_exists;

  if not v_exists then
    if not wms_private.is_hq() then
      raise exception 'Hanya Administrator kantor pusat yang dapat membuat cabang baru.';
    end if;
    insert into public.branches (id, name, operation_type)
    values (v_id, v_name, v_op)
    returning * into v_row;
  else
    if not wms_private.is_hq() and not (public.wms_is_admin() and wms_private.can_access_branch(v_id)) then
      raise exception 'Hanya admin cabang yang berwenang dapat mengubah konfigurasi cabang.';
    end if;

    if not wms_private.is_hq() then
      -- Branch Admin may update operation_type of their own branch; name remains locked unless HQ
      update public.branches
      set operation_type = v_op
      where id = v_id
      returning * into v_row;
    else
      update public.branches
      set name = v_name,
          operation_type = v_op
      where id = v_id
      returning * into v_row;
    end if;
  end if;

  select coalesce(nullif(full_name, ''), email) into v_actor
  from public.profiles where id = auth.uid();

  insert into public.activity_events (
    branch_id, entity_type, entity_id, action, actor_id, actor_name, after_data, reason
  ) values (
    v_id,
    'branches',
    v_id,
    case when v_exists then 'BRANCH_UPDATE' else 'BRANCH_CREATE' end,
    auth.uid(),
    coalesce(v_actor, 'Admin WMS'),
    jsonb_build_object('id', v_row.id, 'name', v_row.name, 'operation_type', v_row.operation_type),
    'Konfigurasi tipe operasional cabang: ' || v_row.operation_type
  );

  return jsonb_build_object(
    'id', v_row.id,
    'name', v_row.name,
    'operation_type', v_row.operation_type
  );
end;
$_$;


ALTER FUNCTION "public"."save_branch"("p_id" "text", "p_name" "text", "p_operation_type" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."save_marketplace_webhook_secret"("p_branch_id" "text", "p_secret" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $_$
declare
  v_branch text := upper(btrim(coalesce(p_branch_id, '')));
  v_secret text := btrim(coalesce(p_secret, ''));
  v_actor text;
begin
  if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(v_branch) then
    raise exception 'Hanya Admin atau Administrator cabang yang dapat mengatur secret webhook.';
  end if;
  if length(v_secret) not between 16 and 128 or v_secret !~ '^[A-Za-z0-9._~-]+$' then
    raise exception 'Secret webhook harus 16–128 karakter (huruf, angka, . _ ~ -).';
  end if;
  if upper(v_secret) = 'TRUEBLUE_WEBHOOK_2026' then
    raise exception 'Secret bawaan lama tidak boleh dipakai. Buat secret baru.';
  end if;

  select coalesce(nullif(btrim(full_name), ''), email) into v_actor
  from public.profiles where id = auth.uid();

  perform set_config('wms.reason', 'Atur secret webhook marketplace', true);
  insert into public.wms_documents(branch_id, collection_name, document_id, payload)
  values (v_branch, 'settings', 'marketplace_webhook_config',
    jsonb_build_object('secretKey', v_secret, 'updatedAt', now(), 'updatedBy', v_actor))
  on conflict (branch_id, collection_name, document_id) do update
    set payload = public.wms_documents.payload || excluded.payload;

  return jsonb_build_object('saved', true, 'branchId', v_branch);
end;
$_$;


ALTER FUNCTION "public"."save_marketplace_webhook_secret"("p_branch_id" "text", "p_secret" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") RETURNS "jsonb"
    LANGUAGE "sql"
    SET "search_path" TO ''
    AS $$ select wms_private.stock_purge_action(p_action,p_branch_id,p_plan_id,p_confirmation,p_reason) $$;


ALTER FUNCTION "public"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") OWNER TO "postgres";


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
$_$;


ALTER FUNCTION "public"."submit_item_count"("p_branch" "text", "p_entry" "jsonb") OWNER TO "postgres";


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


ALTER FUNCTION "public"."submit_operator_stock_count"("p_branch" "text", "p_records" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wms_can_operate"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(public.wms_current_role() in ('Administrator', 'Admin', 'Picker', 'Packer', 'Operator Inbound'), false)
$$;


ALTER FUNCTION "public"."wms_can_operate"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wms_create_profile_for_auth_user"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
  insert into public.profiles (id, email, full_name, role)
  values (
    new.id,
    lower(new.email),
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    'Viewer'
  )
  on conflict (id) do update
    set email = excluded.email;
  return new;
end;
$$;


ALTER FUNCTION "public"."wms_create_profile_for_auth_user"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wms_current_role"() RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select role from public.profiles where id = auth.uid() and is_active
$$;


ALTER FUNCTION "public"."wms_current_role"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wms_is_admin"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
  select coalesce(public.wms_current_role() in ('Administrator', 'Admin'), false)
$$;


ALTER FUNCTION "public"."wms_is_admin"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "public"."wms_set_updated_at"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
  new.updated_at = now();
  return new;
end;
$$;


ALTER FUNCTION "public"."wms_set_updated_at"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."archive_document_keys"("b" "text", "c" timestamp with time zone) RETURNS TABLE("collection_name" "text", "document_id" "text")
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
 select d.collection_name,d.document_id from public.wms_documents d where d.branch_id=b and d.updated_at<c and (d.collection_name='logs' or (d.collection_name='orders' and d.payload->>'status' in ('Completed','Cancelled') and not exists(select 1 from public.wms_documents x where x.branch_id=b and x.collection_name='orders' and coalesce(nullif(x.payload->>'referenceNumber',''),x.document_id)=coalesce(nullif(d.payload->>'referenceNumber',''),d.document_id) and (x.updated_at>=c or coalesce(x.payload->>'status','Pending') not in ('Completed','Cancelled')))))
$$;


ALTER FUNCTION "wms_private"."archive_document_keys"("b" "text", "c" timestamp with time zone) OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."archive_state"("b" "text") RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select encode(extensions.digest(jsonb_build_array(
 (select coalesce(jsonb_agg(to_jsonb(d) order by collection_name,document_id),'[]') from public.wms_documents d where branch_id=b),
 (select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]') from public.stock_movements m where branch_id=b),
 (select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from public.activity_events e where branch_id=b),
 (select coalesce(jsonb_agg(to_jsonb(t) order by id),'[]') from public.branch_transfers t where source_branch=b or destination_branch=b)
 )::text,'sha256'),'hex')
$$;


ALTER FUNCTION "wms_private"."archive_state"("b" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."audit_wms_change"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare old_data jsonb;new_data jsonb;row_data jsonb;b text;entity text;name text;
begin
 if tg_op='DELETE' and current_setting('wms.operation_type',true)='PERIOD_ARCHIVE' and current_user='postgres' then return old;end if;
 if tg_op<>'INSERT' then old_data=to_jsonb(old);end if;
 if tg_op<>'DELETE' then new_data=to_jsonb(new);end if;
 row_data=coalesce(new_data,old_data);
 if tg_table_name='profiles' and not coalesce((row_data->>'is_active')::boolean,false) and not coalesce((old_data->>'is_active')::boolean,false) then return null;end if;
 b=case when tg_table_name='branches' then row_data->>'id' when tg_table_name='branch_transfers' then row_data->>'source_branch' else row_data->>'branch_id' end;
 entity=case when tg_table_name='wms_documents' then row_data->>'collection_name' else tg_table_name end;
 if tg_table_name='wms_documents' then
  if (old_data->'payload') is not distinct from (new_data->'payload') then return null;end if;
  old_data=old_data->'payload';new_data=new_data->'payload';
 end if;
 select coalesce(nullif(full_name,''),email) into name from public.profiles where id=auth.uid();
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,before_data,after_data,reason,operation_id)
 values(b,entity,coalesce(row_data->>'document_id',row_data->>'id'),tg_op,auth.uid(),coalesce(name,'Layanan sistem'),old_data,new_data,
 nullif(current_setting('wms.reason',true),''),nullif(current_setting('wms.operation_id',true),''));
 -- A cross-branch transfer is visible to admins at either participant.
 if tg_table_name='branch_transfers' then
  insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,before_data,after_data,reason,operation_id)
  values(row_data->>'destination_branch',entity,row_data->>'id',tg_op,auth.uid(),coalesce(name,'Layanan sistem'),old_data,new_data,
  nullif(current_setting('wms.reason',true),''),nullif(current_setting('wms.operation_id',true),''));
 end if;
 return null;
end;$$;


ALTER FUNCTION "wms_private"."audit_wms_change"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."backup_all_branches"() RETURNS integer
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare b record;n integer=0;
begin
 for b in select id from public.branches order by id loop
 perform wms_private.capture_branch_backup(b.id,'DAILY');n=n+1;
 end loop;
 return n;
end;$$;


ALTER FUNCTION "wms_private"."backup_all_branches"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare b public.branch_backups%rowtype;raw text;data jsonb;new_id uuid;token text;stats jsonb;blocked integer;row jsonb;actor text;before_id uuid;document_count integer;stock_qty numeric;
begin
 if auth.uid() is null or not public.wms_is_admin() or not wms_private.can_access_branch(p_branch_id) then raise exception 'Akses backup cabang ditolak';end if;
 if p_action='create' then
  new_id=wms_private.capture_branch_backup(p_branch_id,'MANUAL');return jsonb_build_object('backup_id',new_id);
 elsif p_action='import' then
  raw=p_file->>'payload_text';
  if p_file->>'format' is distinct from 'BLUES_WMS_BACKUP' or p_file->>'version' is distinct from '1' or p_file->>'created_at' is null or raw is null or octet_length(raw)>52428800 then raise exception 'Format/ukuran file backup tidak valid (maksimal 50 MB)';end if;
  if encode(extensions.digest(raw,'sha256'),'hex') is distinct from p_file->>'sha256' then raise exception 'Checksum backup tidak cocok. File rusak atau berubah';end if;
  data=raw::jsonb;
  if data->'branch'->>'id' is distinct from p_branch_id or p_file->>'branch_id' is distinct from p_branch_id then raise exception 'File berasal dari cabang lain';end if;
  if jsonb_typeof(data->'documents') is distinct from 'array' or jsonb_array_length(data->'documents')>50000 then raise exception 'Daftar dokumen backup tidak valid';end if;
  if exists(select 1 from jsonb_array_elements(data->'documents') j where j->>'branch_id' is distinct from p_branch_id or jsonb_typeof(j->'payload') is distinct from 'object' or length(coalesce(j->>'document_id','')) not between 1 and 160) then raise exception 'Dokumen backup tidak valid';end if;
  if (select count(*) from (select value->>'collection_name',value->>'document_id' from jsonb_array_elements(data->'documents') group by 1,2)s)<>jsonb_array_length(data->'documents') then raise exception 'Dokumen backup duplikat';end if;
  new_id=gen_random_uuid();
  select count(*),coalesce(sum(case when value->>'collection_name'='stock' and left(value->>'document_id',7)<>'SYSTEM_' then (value->'payload'->>'qty')::numeric else 0 end),0) into document_count,stock_qty from jsonb_array_elements(data->'documents');
  insert into public.branch_backups(id,branch_id,kind,document_count,stock_qty,sha256,created_by,captured_at) values(new_id,p_branch_id,'IMPORTED',document_count,stock_qty,p_file->>'sha256',auth.uid(),(p_file->>'created_at')::timestamptz);
  insert into wms_private.backup_payloads values(new_id,raw);
  select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
  insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,reason) values(p_branch_id,'backups',new_id::text,'BACKUP_IMPORT',auth.uid(),actor,'Impor file backup tervalidasi');
  return jsonb_build_object('backup_id',new_id);
 end if;
 select * into b from public.branch_backups backup_row where backup_row.id=p_backup_id and backup_row.branch_id=p_branch_id;
 if b.id is null then raise exception 'Backup tidak ditemukan';end if;
 select payload_text into raw from wms_private.backup_payloads where backup_payloads.id=b.id;
 if encode(extensions.digest(raw,'sha256'),'hex') is distinct from b.sha256 then raise exception 'Integritas backup tidak cocok';end if;
 data=raw::jsonb;
 if p_action='export' then return jsonb_build_object('format','BLUES_WMS_BACKUP','version',1,'backup_id',b.id,'branch_id',b.branch_id,'created_at',b.captured_at,'sha256',b.sha256,'payload_text',raw);end if;
 if p_action not in ('preview','restore') then raise exception 'Aksi backup tidak valid';end if;
 if p_action='restore' and not wms_private.is_hq() then raise exception 'Pemulihan hanya untuk Administrator kantor pusat';end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 token=wms_private.operational_state_hash(p_branch_id);
 select count(*) into blocked from public.branch_transfers where (source_branch=p_branch_id or destination_branch=p_branch_id) and status in ('SHIPPED','IN_TRANSIT');
 blocked=blocked+(select count(*) from public.wms_documents where branch_id=p_branch_id and collection_name='orders' and coalesce(payload->>'status','Pending')='Pending');
 with saved as(select value->>'collection_name' c,value->>'document_id' d,value->'payload' p from jsonb_array_elements(data->'documents') where value->>'collection_name' in ('stock','catalog','warehouses','settings')),
 current_rows as(select collection_name c,document_id d,payload p from public.wms_documents where branch_id=p_branch_id and collection_name in ('stock','catalog','warehouses','settings'))
 select jsonb_build_object('add',count(*) filter(where current_rows.d is null),'remove',count(*) filter(where saved.d is null),'update',count(*) filter(where saved.d is not null and current_rows.d is not null and saved.p is distinct from current_rows.p))
 into stats from saved full join current_rows using(c,d);
 if p_action='preview' then return stats||jsonb_build_object('token',token,'backup_id',b.id,'backup_at',b.captured_at,'stock_qty',b.stock_qty,'blocked_operations',blocked,'can_restore',wms_private.is_hq());end if;
 if p_token is distinct from token then raise exception using errcode='40001',message='Data berubah sejak pratinjau. Periksa ulang backup sebelum pemulihan';end if;
 if blocked>0 then raise exception 'Selesaikan order pending dan transfer dalam perjalanan sebelum pemulihan';end if;
 if length(trim(coalesce(p_reason,''))) not between 5 and 1000 then raise exception 'Isi alasan pemulihan minimal 5 karakter';end if;
 before_id=wms_private.capture_branch_backup(p_branch_id,'BEFORE_RESTORE');
 perform set_config('wms.operation_id','RESTORE:'||b.id::text||':'||before_id::text,true);
 perform set_config('wms.operation_type','BACKUP_RESTORE',true);
 perform set_config('wms.reason',p_reason,true);
 delete from public.wms_documents d where branch_id=p_branch_id and collection_name in ('stock','catalog','warehouses','settings')
 and not exists(select 1 from jsonb_array_elements(data->'documents') j where j->>'collection_name'=d.collection_name and j->>'document_id'=d.document_id);
 for row in select value from jsonb_array_elements(data->'documents') where value->>'collection_name' in ('stock','catalog','warehouses','settings') order by value->>'collection_name',value->>'document_id' loop
  insert into public.wms_documents(branch_id,collection_name,document_id,payload)
  values(p_branch_id,row->>'collection_name',row->>'document_id',(row->'payload')-'__wms_revision')
  on conflict(branch_id,collection_name,document_id) do update set payload=excluded.payload where public.wms_documents.payload is distinct from excluded.payload;
 end loop;
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason,operation_id)
 values(p_branch_id,'backups',b.id::text,'BACKUP_RESTORE',auth.uid(),actor,stats||jsonb_build_object('safety_backup_id',before_id),p_reason,current_setting('wms.operation_id',true));
 return stats||jsonb_build_object('safety_backup_id',before_id,'restored',true);
end;$$;


ALTER FUNCTION "wms_private"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '120s'
    AS $_$
declare
 plan wms_private.branch_deletion_plans%rowtype;
 actor_branch text; actor_name text; snapshot jsonb; raw text; digest text; summary jsonb;
 branch_row public.branches%rowtype; remaining integer; local_backups integer;
 is_multi boolean; parts jsonb;
 count_docs bigint; count_orders bigint; count_stock bigint; stock_qty numeric;
 count_movements bigint; count_audit bigint; count_backups bigint; count_req bigint;
 raw_op text; raw_audit text; raw_backups text; raw_req text;
 sha_op text; sha_audit text; sha_backups text; sha_req text;
begin
 select p.branch_id,coalesce(nullif(p.full_name,''),p.email) into actor_branch,actor_name
 from public.profiles p where p.id=auth.uid() and p.is_active and p.role='Administrator';
 if auth.uid() is null or actor_branch is null then raise exception 'Hanya Administrator aktif yang dapat menghapus cabang';end if;
 if p_plan_id is null or p_branch_id is null or p_branch_id !~ '^[A-Z0-9][A-Z0-9_-]{1,31}$' then raise exception 'Identitas rencana atau kode cabang tidak valid';end if;

 -- Lock in consistent order
 perform pg_advisory_xact_lock(hashtextextended('wms-branch-delete-global',0));
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));

 if p_action in ('export','export:manifest','export:operational','export:audit','export:backups','export:requests','finish','cancel') then
  select * into plan from wms_private.branch_deletion_plans where id=p_plan_id and branch_id=p_branch_id and actor_id=auth.uid() for update;
  if plan.id is null then raise exception 'Rencana penghapusan tidak ditemukan';end if;
  if p_action='finish' and plan.status='COMPLETED' then return jsonb_build_object('completed',true,'summary',plan.summary);end if;
  if plan.status<>'PREPARED' or plan.expires_at<=now() then raise exception 'Rencana penghapusan sudah kedaluwarsa atau dibatalkan';end if;
  
  if p_action in ('export','export:manifest','export:operational','export:audit','export:backups','export:requests') then
   if plan.summary->>'is_multi_part'='true' then
    if p_action='export:operational' then
     raw_op := wms_private.branch_part_operational(p_branch_id)::text;
     sha_op := encode(extensions.digest(raw_op,'sha256'),'hex');
     -- Update recorded hash in summary
     update wms_private.branch_deletion_plans
     set summary = jsonb_set(summary, '{parts,0,sha256}', to_jsonb(sha_op))
     where id = plan.id;
     return jsonb_build_object(
      'format','BLUES_WMS_PART',
      'version',1,
      'backup_id',plan.id,
      'branch_id',plan.branch_id,
      'part','operational',
      'sha256',sha_op,
      'payload_text',raw_op
     );
    elsif p_action='export:audit' then
     raw_audit := wms_private.branch_part_audit(p_branch_id)::text;
     sha_audit := encode(extensions.digest(raw_audit,'sha256'),'hex');
     update wms_private.branch_deletion_plans
     set summary = jsonb_set(summary, '{parts,1,sha256}', to_jsonb(sha_audit))
     where id = plan.id;
     return jsonb_build_object(
      'format','BLUES_WMS_PART',
      'version',1,
      'backup_id',plan.id,
      'branch_id',plan.branch_id,
      'part','audit',
      'sha256',sha_audit,
      'payload_text',raw_audit
     );
    elsif p_action='export:backups' then
     raw_backups := wms_private.branch_part_backups(p_branch_id)::text;
     sha_backups := encode(extensions.digest(raw_backups,'sha256'),'hex');
     update wms_private.branch_deletion_plans
     set summary = jsonb_set(summary, '{parts,2,sha256}', to_jsonb(sha_backups))
     where id = plan.id;
     return jsonb_build_object(
      'format','BLUES_WMS_PART',
      'version',1,
      'backup_id',plan.id,
      'branch_id',plan.branch_id,
      'part','backups',
      'sha256',sha_backups,
      'payload_text',raw_backups
     );
    elsif p_action='export:requests' then
     raw_req := wms_private.branch_part_requests(p_branch_id)::text;
     sha_req := encode(extensions.digest(raw_req,'sha256'),'hex');
     update wms_private.branch_deletion_plans
     set summary = jsonb_set(summary, '{parts,3,sha256}', to_jsonb(sha_req))
     where id = plan.id;
     return jsonb_build_object(
      'format','BLUES_WMS_PART',
      'version',1,
      'backup_id',plan.id,
      'branch_id',plan.branch_id,
      'part','requests',
      'sha256',sha_req,
      'payload_text',raw_req
     );
    else
     -- export:manifest
     select * into plan from wms_private.branch_deletion_plans where id=p_plan_id;
     sha_op := coalesce(plan.summary->'parts'->0->>'sha256','');
     sha_audit := coalesce(plan.summary->'parts'->1->>'sha256','');
     sha_backups := coalesce(plan.summary->'parts'->2->>'sha256','');
     sha_req := coalesce(plan.summary->'parts'->3->>'sha256','');
     digest := encode(extensions.digest(plan.id::text||sha_op||sha_audit||sha_backups||sha_req,'sha256'),'hex');
     update wms_private.branch_deletion_plans set sha256 = digest where id = plan.id;
     return jsonb_build_object(
      'format','BLUES_WMS_MULTI_BACKUP',
      'version',1,
      'backup_id',plan.id,
      'branch_id',plan.branch_id,
      'created_at',plan.created_at,
      'sha256',digest,
      'parts',plan.summary->'parts',
      'summary',plan.summary
     );
    end if;
   else
    return jsonb_build_object('format','BLUES_WMS_BACKUP','version',1,'backup_id',plan.id,'branch_id',plan.branch_id,'created_at',plan.created_at,'sha256',plan.sha256,'payload_text',plan.payload_text);
   end if;
  elsif p_action='cancel' then
   update wms_private.branch_deletion_plans set status='CANCELLED',payload_text=null where id=plan.id;
   return jsonb_build_object('cancelled',true);
  end if;
 elsif p_action<>'prepare' then raise exception 'Aksi penghapusan tidak dikenal';end if;

 -- Validasi kelayakan cabang
 select * into branch_row from public.branches where id=p_branch_id for update;
 if branch_row.id is null then raise exception 'Cabang tidak ditemukan';end if;
 select count(*) into remaining from public.branches;
 if remaining<=1 then raise exception 'Cabang terakhir tidak dapat dihapus';end if;
 if actor_branch=p_branch_id or exists(select 1 from public.profiles where branch_id=p_branch_id) then raise exception 'Pindahkan seluruh akun cabang terlebih dahulu';end if;
 if exists(select 1 from public.wms_documents where branch_id=p_branch_id and collection_name='orders' and coalesce(payload->>'status','Pending') not in ('Completed','Cancelled')) then raise exception 'Selesaikan atau batalkan seluruh order aktif terlebih dahulu';end if;
 if exists(select 1 from public.branch_transfers where source_branch=p_branch_id or destination_branch=p_branch_id) then raise exception 'Cabang memiliki riwayat transfer lintas cabang yang perlu ditangani sebelum penghapusan';end if;
 if exists(select 1 from public.branch_backups where branch_id=p_branch_id and storage_status='LOCAL') then
  raise exception 'Backup lokal lama harus diverifikasi sebelum penghapusan dapat diproses';
 end if;

 if p_action='prepare' then
  delete from wms_private.branch_deletion_plans where branch_id=p_branch_id and status='PREPARED';
  delete from wms_private.branch_deletion_plans where status='PREPARED' and expires_at<=now();
  
  -- Fast row counts using indexes (instant, no timeout)
  select count(*) into count_docs from public.wms_documents where branch_id=p_branch_id;
  select count(*) into count_orders from public.wms_documents where branch_id=p_branch_id and collection_name='orders';
  select count(*) into count_stock from public.wms_documents where branch_id=p_branch_id and collection_name='stock' and left(document_id,7)<>'SYSTEM_';
  select coalesce(sum((payload->>'qty')::numeric),0) into stock_qty from public.wms_documents where branch_id=p_branch_id and collection_name='stock' and left(document_id,7)<>'SYSTEM_';
  select count(*) into count_movements from public.stock_movements where branch_id=p_branch_id;
  select count(*) into count_audit from public.activity_events where branch_id=p_branch_id;
  select count(*) into count_backups from public.branch_backups where branch_id=p_branch_id;
  select count(*) into local_backups from public.branch_backups where branch_id=p_branch_id and storage_status='LOCAL';
  select count(*) into count_req from wms_private.write_requests where branch_id=p_branch_id;

  snapshot := wms_private.branch_deletion_snapshot(p_branch_id);
  raw := snapshot::text;
  digest := encode(extensions.digest(raw,'sha256'),'hex');

  summary := jsonb_build_object(
   'is_multi_part', false,
   'documents', count_docs,
   'orders', count_orders,
   'stock_rows', count_stock,
   'stock_qty', stock_qty,
   'movements', count_movements,
   'audit_events', count_audit,
   'cloud_and_local_backups', count_backups,
   'previously_local_backups', local_backups
  );

  insert into wms_private.branch_deletion_plans(id,branch_id,actor_id,sha256,payload_text,summary,expires_at)
  values(p_plan_id,p_branch_id,auth.uid(),digest,raw,summary,now()+interval '30 minutes') returning * into plan;

  return jsonb_build_object('plan_id',plan.id,'sha256',plan.sha256,'is_multi_part',false,'summary',plan.summary,'expires_at',plan.expires_at);
 end if;

 -- Aksi Finish
 if not wms_private.recent_password_auth() then raise exception 'Masuk ulang dengan password sebelum konfirmasi';end if;
 if p_confirmation is distinct from 'HAPUS '||p_branch_id or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Ketik konfirmasi cabang dan alasan 10–1000 karakter';end if;

 if plan.summary->>'is_multi_part'='true' then
  if jsonb_typeof(p_file) is distinct from 'object'
     or p_file->>'format' is distinct from 'BLUES_WMS_MULTI_BACKUP'
     or p_file->>'version' is distinct from '1'
     or p_file->>'backup_id' is distinct from plan.id::text
     or p_file->>'branch_id' is distinct from p_branch_id
     or p_file->>'sha256' is distinct from plan.sha256 then
   raise exception 'File manifest backup tidak cocok dengan rencana';
  end if;

  raw_op := wms_private.branch_part_operational(p_branch_id)::text;
  raw_audit := wms_private.branch_part_audit(p_branch_id)::text;
  raw_backups := wms_private.branch_part_backups(p_branch_id)::text;
  raw_req := wms_private.branch_part_requests(p_branch_id)::text;

  sha_op := encode(extensions.digest(raw_op,'sha256'),'hex');
  sha_audit := encode(extensions.digest(raw_audit,'sha256'),'hex');
  sha_backups := encode(extensions.digest(raw_backups,'sha256'),'hex');
  sha_req := encode(extensions.digest(raw_req,'sha256'),'hex');

  digest := encode(extensions.digest(plan.id::text||sha_op||sha_audit||sha_backups||sha_req,'sha256'),'hex');
  if digest is distinct from plan.sha256 then
   raise exception 'Data cabang berubah setelah backup disiapkan. Siapkan dan unduh ulang backup';
  end if;
 else
  if jsonb_typeof(p_file) is distinct from 'object'
     or p_file->>'format' is distinct from 'BLUES_WMS_BACKUP'
     or p_file->>'version' is distinct from '1'
     or p_file->>'backup_id' is distinct from plan.id::text
     or p_file->>'branch_id' is distinct from p_branch_id
     or p_file->>'sha256' is distinct from plan.sha256
     or p_file->>'payload_text' is distinct from plan.payload_text then
   raise exception 'File backup tidak cocok dengan rencana';
  end if;
  if encode(extensions.digest(p_file->>'payload_text','sha256'),'hex') is distinct from plan.sha256 then
   raise exception 'Checksum file backup tidak cocok';
  end if;
  snapshot := wms_private.branch_deletion_snapshot(p_branch_id);
  if encode(extensions.digest(snapshot::text,'sha256'),'hex') is distinct from plan.sha256 then
   raise exception 'Data cabang berubah setelah backup. Siapkan dan unduh ulang backup';
  end if;
 end if;

 -- Eksekusi Penghapusan
 perform set_config('wms.operation_type','PERIOD_ARCHIVE',true);
 perform set_config('wms.operation_id',plan.id::text,true);
 perform set_config('wms.reason',trim(p_reason),true);

 delete from public.wms_documents where branch_id=p_branch_id;
 delete from wms_private.period_archives where branch_id=p_branch_id;
 delete from wms_private.stock_purge_plans where branch_id=p_branch_id;
 delete from wms_private.backup_payloads p using public.branch_backups b where p.id=b.id and b.branch_id=p_branch_id;
 delete from public.branch_backups where branch_id=p_branch_id;
 delete from wms_private.write_requests where branch_id=p_branch_id;
 delete from public.stock_movements where branch_id=p_branch_id;
 delete from public.activity_events where branch_id=p_branch_id;
 delete from public.branches where id=p_branch_id;

 update wms_private.branch_deletion_plans set status=case when id=plan.id then 'COMPLETED' else 'CANCELLED' end,payload_text=null,completed_at=case when id=plan.id then now() else completed_at end where branch_id=p_branch_id and status='PREPARED';
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,before_data,reason,operation_id)
 values(actor_branch,'branches',p_branch_id,'BRANCH_DELETED',auth.uid(),actor_name,plan.summary||jsonb_build_object('backup_sha256',plan.sha256),trim(p_reason),plan.id::text);
 
 return jsonb_build_object('completed',true,'summary',plan.summary);
end;
$_$;


ALTER FUNCTION "wms_private"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_deletion_action_v2"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '180s'
    AS $_$
declare
 plan wms_private.branch_deletion_plans%rowtype;
 actor_branch text; actor_name text; branch_row public.branches%rowtype;
 raw text; digest text; part text; ord smallint; plan_summary jsonb; parts jsonb;
 remaining integer; local_backups integer; expected_count integer;
 count_docs bigint; count_orders bigint; count_stock bigint; stock_qty numeric;
 count_movements bigint; count_audit bigint; count_backups bigint; count_req bigint;
 stored_sha text; current_sha text; all_hashes text;
begin
 select p.branch_id,coalesce(nullif(p.full_name,''),p.email) into actor_branch,actor_name
 from public.profiles p where p.id=auth.uid() and p.is_active and p.role='Administrator';
 if auth.uid() is null or actor_branch is null or not wms_private.is_hq() then raise exception 'Hanya Administrator aktif kantor pusat yang dapat menghapus cabang';end if;
 if p_plan_id is null or p_branch_id is null or p_branch_id !~ '^[A-Z0-9][A-Z0-9_-]{1,31}$' then raise exception 'Identitas rencana atau kode cabang tidak valid';end if;

 perform pg_advisory_xact_lock(hashtextextended('wms-branch-delete-global',0));
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));

 if p_action='prepare' then
  select * into branch_row from public.branches where id=p_branch_id for update;
  if branch_row.id is null then raise exception 'Cabang tidak ditemukan';end if;
  select count(*) into remaining from public.branches;
  if remaining<=1 then raise exception 'Cabang terakhir tidak dapat dihapus';end if;
  if actor_branch=p_branch_id or exists(select 1 from public.profiles where branch_id=p_branch_id) then raise exception 'Pindahkan seluruh akun cabang terlebih dahulu';end if;
  if exists(select 1 from public.wms_documents where branch_id=p_branch_id and collection_name='orders' and coalesce(payload->>'status','Pending') not in ('Completed','Cancelled')) then raise exception 'Selesaikan atau batalkan seluruh order aktif terlebih dahulu';end if;
  if exists(select 1 from public.branch_transfers where source_branch=p_branch_id or destination_branch=p_branch_id) then raise exception 'Cabang memiliki riwayat transfer lintas cabang yang perlu ditangani sebelum penghapusan';end if;
  if exists(select 1 from public.branch_backups where branch_id=p_branch_id and storage_status='LOCAL') then raise exception 'Backup lokal lama harus diverifikasi sebelum penghapusan dapat diproses';end if;

  update wms_private.branch_deletion_plans set status='CANCELLED',payload_text=null
  where branch_id=p_branch_id and status='PREPARED';
  delete from wms_private.branch_deletion_plans where status='PREPARED' and expires_at<=now();

  select count(*) into count_docs from public.wms_documents where branch_id=p_branch_id;
  select count(*) into count_orders from public.wms_documents where branch_id=p_branch_id and collection_name='orders';
  select count(*) into count_stock from public.wms_documents where branch_id=p_branch_id and collection_name='stock' and left(document_id,7)<>'SYSTEM_';
  select coalesce(sum((payload->>'qty')::numeric),0) into stock_qty from public.wms_documents where branch_id=p_branch_id and collection_name='stock' and left(document_id,7)<>'SYSTEM_';
  select count(*) into count_movements from public.stock_movements where branch_id=p_branch_id;
  select count(*) into count_audit from public.activity_events where branch_id=p_branch_id;
  select count(*) into count_backups from public.branch_backups where branch_id=p_branch_id;
  select count(*) into local_backups from public.branch_backups where branch_id=p_branch_id and storage_status='LOCAL';
  select count(*) into count_req from wms_private.write_requests where branch_id=p_branch_id;

  parts=jsonb_build_array(
   jsonb_build_object('part','operational','label','Data operasional','filename','operational.json','sha256','','bytes',0),
   jsonb_build_object('part','audit','label','Riwayat audit','filename','audit.json','sha256','','bytes',0),
   jsonb_build_object('part','backups','label','Backup historis','filename','backups.json','sha256','','bytes',0),
   jsonb_build_object('part','requests','label','Request dan arsip','filename','requests.json','sha256','','bytes',0)
  );
  plan_summary=jsonb_build_object('is_multi_part',true,'format_version',2,'documents',count_docs,'orders',count_orders,
   'stock_rows',count_stock,'stock_qty',stock_qty,'movements',count_movements,'audit_events',count_audit,
   'cloud_and_local_backups',count_backups,'previously_local_backups',local_backups,'write_requests',count_req,'parts',parts);
  insert into wms_private.branch_deletion_plans(id,branch_id,actor_id,sha256,payload_text,summary,expires_at)
  values(p_plan_id,p_branch_id,auth.uid(),repeat('0',64),null,plan_summary,now()+interval '60 minutes') returning * into plan;
  return jsonb_build_object('plan_id',plan.id,'sha256',plan.sha256,'is_multi_part',true,'parts',parts,'summary',plan_summary,'expires_at',plan.expires_at);
 end if;

 select * into plan from wms_private.branch_deletion_plans
 where id=p_plan_id and branch_id=p_branch_id and actor_id=auth.uid() for update;
 if plan.id is null then raise exception 'Rencana penghapusan tidak ditemukan';end if;
 if p_action='finish' and plan.status='COMPLETED' then return jsonb_build_object('completed',true,'summary',plan.summary);end if;
 if p_action='cancel' then
  if plan.status='PREPARED' then update wms_private.branch_deletion_plans set status='CANCELLED',payload_text=null where id=plan.id;end if;
  return jsonb_build_object('cancelled',true);
 end if;
 if plan.status<>'PREPARED' or plan.expires_at<=now() then raise exception 'Rencana penghapusan sudah kedaluwarsa atau dibatalkan';end if;

 if p_action like 'export:%' and p_action<>'export:manifest' then
  part=substr(p_action,8);
  if part='operational' then raw=wms_private.branch_part_operational(p_branch_id)::text;ord=1;
  elsif part='audit' then raw=wms_private.branch_part_audit(p_branch_id)::text;ord=2;
  elsif part='backups' then raw=wms_private.branch_part_backups(p_branch_id)::text;ord=3;
  elsif part='requests' then raw=wms_private.branch_part_requests(p_branch_id)::text;ord=4;
  else raise exception 'Bagian backup tidak dikenal';end if;
  digest=encode(extensions.digest(raw,'sha256'),'hex');
  insert into wms_private.branch_deletion_parts(plan_id,part_name,ordinal,sha256,payload_text)
  values(plan.id,part,ord,digest,raw)
  on conflict(plan_id,part_name) do update set ordinal=excluded.ordinal,sha256=excluded.sha256,payload_text=excluded.payload_text,exported_at=now();
  return jsonb_build_object('format','BLUES_WMS_PART','version',2,'backup_id',plan.id,'branch_id',plan.branch_id,
   'part',part,'sha256',digest,'bytes',octet_length(raw),'payload_text',raw);
 end if;

 if p_action in ('export','export:manifest') then
  select count(*),string_agg(sha256,'' order by ordinal) into expected_count,all_hashes
  from wms_private.branch_deletion_parts where plan_id=plan.id;
  if expected_count<>4 then raise exception 'Unduh keempat bagian backup sebelum membuat manifest';end if;
  digest=encode(extensions.digest(plan.id::text||all_hashes,'sha256'),'hex');
  select jsonb_agg(jsonb_build_object('part',d.part_name,'label',case d.part_name when 'operational' then 'Data operasional' when 'audit' then 'Riwayat audit' when 'backups' then 'Backup historis' else 'Request dan arsip' end,
    'filename',d.part_name||'.json','sha256',d.sha256,'bytes',octet_length(d.payload_text)) order by d.ordinal)
  into parts from wms_private.branch_deletion_parts d where d.plan_id=plan.id;
  plan_summary=jsonb_set(plan.summary,'{parts}',parts);
  update wms_private.branch_deletion_plans d set sha256=digest,summary=plan_summary where d.id=plan.id returning * into plan;
  return jsonb_build_object('format','BLUES_WMS_MULTI_BACKUP','version',2,'backup_id',plan.id,'branch_id',plan.branch_id,
   'created_at',plan.created_at,'sha256',digest,'parts',parts,'summary',plan_summary);
 end if;

 if p_action<>'finish' then raise exception 'Aksi penghapusan tidak dikenal';end if;
 if not wms_private.recent_password_auth() then raise exception 'Masuk ulang dengan password sebelum konfirmasi';end if;
 if p_confirmation is distinct from 'HAPUS '||p_branch_id or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Ketik konfirmasi cabang dan alasan 10-1000 karakter';end if;
 if jsonb_typeof(p_file) is distinct from 'object' or p_file->>'format' is distinct from 'BLUES_WMS_MULTI_BACKUP'
   or p_file->>'version' is distinct from '2' or p_file->>'backup_id' is distinct from plan.id::text
   or p_file->>'branch_id' is distinct from p_branch_id or p_file->>'sha256' is distinct from plan.sha256 then
  raise exception 'Manifest backup tidak cocok dengan rencana';
 end if;

 for part,ord in select v.part_name,v.part_ordinal from (values ('operational',1::smallint),('audit',2::smallint),('backups',3::smallint),('requests',4::smallint)) v(part_name,part_ordinal) loop
  select sha256 into stored_sha from wms_private.branch_deletion_parts where plan_id=plan.id and part_name=part;
  if part='operational' then raw=wms_private.branch_part_operational(p_branch_id)::text;
  elsif part='audit' then raw=wms_private.branch_part_audit(p_branch_id)::text;
  elsif part='backups' then raw=wms_private.branch_part_backups(p_branch_id)::text;
  else raw=wms_private.branch_part_requests(p_branch_id)::text;end if;
  current_sha=encode(extensions.digest(raw,'sha256'),'hex');
  if stored_sha is null or current_sha is distinct from stored_sha then raise exception 'Data cabang berubah setelah backup. Unduh ulang seluruh bagian';end if;
 end loop;
 select string_agg(sha256,'' order by ordinal) into all_hashes from wms_private.branch_deletion_parts where plan_id=plan.id;
 if encode(extensions.digest(plan.id::text||all_hashes,'sha256'),'hex') is distinct from plan.sha256 then raise exception 'Checksum manifest tidak cocok';end if;

 perform set_config('wms.operation_type','PERIOD_ARCHIVE',true);
 perform set_config('wms.operation_id',plan.id::text,true);
 perform set_config('wms.reason',trim(p_reason),true);
 delete from public.wms_documents where branch_id=p_branch_id;
 delete from wms_private.period_archives where branch_id=p_branch_id;
 delete from wms_private.stock_purge_plans where branch_id=p_branch_id;
 delete from wms_private.backup_payloads p using public.branch_backups b where p.id=b.id and b.branch_id=p_branch_id;
 delete from public.branch_backups where branch_id=p_branch_id;
 delete from wms_private.write_requests where branch_id=p_branch_id;
 delete from public.stock_movements where branch_id=p_branch_id;
 delete from public.activity_events where branch_id=p_branch_id;
 delete from public.branches where id=p_branch_id;
 update wms_private.branch_deletion_plans set status='COMPLETED',payload_text=null,completed_at=now() where id=plan.id;
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,before_data,reason,operation_id)
 values(actor_branch,'branches',p_branch_id,'BRANCH_DELETED',auth.uid(),actor_name,plan.summary||jsonb_build_object('backup_sha256',plan.sha256),trim(p_reason),plan.id::text);
 return jsonb_build_object('completed',true,'summary',plan.summary);
end;
$_$;


ALTER FUNCTION "wms_private"."branch_deletion_action_v2"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_deletion_snapshot"("p_branch" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select jsonb_build_object(
   'branch',(select to_jsonb(b) from public.branches b where b.id=p_branch),
   'documents',(select coalesce(jsonb_agg(to_jsonb(d) order by d.collection_name,d.document_id),'[]'::jsonb) from public.wms_documents d where d.branch_id=p_branch),
   'transfers',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.branch_transfers t where t.source_branch=p_branch or t.destination_branch=p_branch),
   'operators',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from public.profiles p where p.branch_id=p_branch),
   'stock_movements',(select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]'::jsonb) from public.stock_movements m where m.branch_id=p_branch),
   'activity_events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from public.activity_events e where e.branch_id=p_branch),
   'backups',(select coalesce(jsonb_agg(jsonb_build_object('metadata',to_jsonb(b)) order by b.id),'[]'::jsonb) from public.branch_backups b where b.branch_id=p_branch)
 );
$$;


ALTER FUNCTION "wms_private"."branch_deletion_snapshot"("p_branch" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_directory"() RETURNS TABLE("id" "text", "name" "text")
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select b.id,b.name from public.branches b
 where exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active) order by b.id
$$;


ALTER FUNCTION "wms_private"."branch_directory"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_part_audit"("p_branch" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select jsonb_build_object(
   'activity_events',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from public.activity_events e where e.branch_id=p_branch)
 );
$$;


ALTER FUNCTION "wms_private"."branch_part_audit"("p_branch" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_part_backups"("p_branch" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select jsonb_build_object(
   'backups',(
     select coalesce(jsonb_agg(
       jsonb_build_object('metadata',to_jsonb(b),'payload_text',p.payload_text)
       order by b.id
     ),'[]'::jsonb)
     from public.branch_backups b
     left join wms_private.backup_payloads p on p.id=b.id
     where b.branch_id=p_branch
   )
 );
$$;


ALTER FUNCTION "wms_private"."branch_part_backups"("p_branch" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_part_operational"("p_branch" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select jsonb_build_object(
   'branch',(select to_jsonb(b) from public.branches b where b.id=p_branch),
   'documents',(select coalesce(jsonb_agg(to_jsonb(d) order by d.collection_name,d.document_id),'[]'::jsonb) from public.wms_documents d where d.branch_id=p_branch),
   'transfers',(select coalesce(jsonb_agg(to_jsonb(t) order by t.id),'[]'::jsonb) from public.branch_transfers t where t.source_branch=p_branch or t.destination_branch=p_branch),
   'operators',(select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]'::jsonb) from public.profiles p where p.branch_id=p_branch),
   'stock_movements',(select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]'::jsonb) from public.stock_movements m where m.branch_id=p_branch)
 );
$$;


ALTER FUNCTION "wms_private"."branch_part_operational"("p_branch" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."branch_part_requests"("p_branch" "text") RETURNS "jsonb"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select jsonb_build_object(
   'write_requests',(select coalesce(jsonb_agg(to_jsonb(r) order by r.id),'[]'::jsonb) from wms_private.write_requests r where r.branch_id=p_branch),
   'period_archives',(select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]'::jsonb) from wms_private.period_archives a where a.branch_id=p_branch),
   'stock_purge_plans',(select coalesce(jsonb_agg(to_jsonb(s) order by s.id),'[]'::jsonb) from wms_private.stock_purge_plans s where s.branch_id=p_branch)
 );
$$;


ALTER FUNCTION "wms_private"."branch_part_requests"("p_branch" "text") OWNER TO "postgres";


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
   if (s->>'skuId') is distinct from (item->'stock'->>'skuId') or (s->>'expiredDate') is distinct from (item->'stock'->>'expiredDate') then raise exception 'Identitas stok berubah';end if;
   update public.wms_documents set payload=jsonb_set(payload,'{qty}',to_jsonb((s->>'qty')::numeric-qty)),updated_at=now(),updated_by=auth.uid()
    where branch_id=t.source_branch and collection_name='stock' and document_id=item->>'stock_id';
   log_id='BTO_'||t.id::text||'_'||idx;
   insert into public.wms_documents(branch_id,collection_name,document_id,payload,updated_by)
   values(t.source_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_OUT','qty',qty,'skuId',s->>'skuId','skuName',s->>'skuName','expiredDate',s->>'expiredDate','locationFrom',s->>'location','locationTo',t.destination_branch,'description','Transfer cabang '||t.id::text,'user',actor_name),auth.uid());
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
   dest_id=upper(trim(snapshot->>'skuId'))||'_'||regexp_replace(coalesce(nullif(snapshot->>'expiredDate',''),'No Expired'),'[/ .-]','_','g')||'_'||regexp_replace(loc,'[/ .-]','_','g');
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
   values(t.destination_branch,'logs',log_id,jsonb_build_object('id',log_id,'timestamp',now(),'type','TRANSFER_IN','qty',good,'skuId',snapshot->>'skuId','skuName',snapshot->>'skuName','expiredDate',snapshot->>'expiredDate','locationFrom',t.source_branch,'locationTo',loc,'description','Transfer '||t.id::text||'; rusak='||damaged||'; kurang='||(qty-good-damaged)||'; '||coalesce(p_notes,''),'user',actor_name),auth.uid());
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


ALTER FUNCTION "wms_private"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."can_access_branch"("target" "text") RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select exists(select 1 from public.profiles p where p.id=auth.uid() and p.is_active
 and (p.role='Administrator' or p.branch_id=target))
$$;


ALTER FUNCTION "wms_private"."can_access_branch"("target" "text") OWNER TO "postgres";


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
   stock_id=case when wh in ('','WH-CENTRAL') then '' else wh||'_' end||upper(trim(o->>'skuId'))||'_'||regexp_replace(ed,'[/ .-]','_','g')||'_'||regexp_replace(loc,'[/ .-]','_','g');
   s=jsonb_build_object('id',stock_id,'skuId',upper(trim(o->>'skuId')),'skuName',o->>'skuName','expiredDate',ed,'location',loc,'warehouseId',wh,'qty',qty);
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


ALTER FUNCTION "wms_private"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."capture_branch_backup"("p_branch" "text", "p_kind" "text") RETURNS "uuid"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare data jsonb;raw text;backup_id uuid=gen_random_uuid();hash text;actor text;
begin
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch,0));
 select jsonb_build_object(
 'branch',(select to_jsonb(b) from public.branches b where id=p_branch),
 'documents',(select coalesce(jsonb_agg(to_jsonb(d) order by collection_name,document_id),'[]') from public.wms_documents d where branch_id=p_branch),
 'transfers',(select coalesce(jsonb_agg(to_jsonb(t) order by id),'[]') from public.branch_transfers t where source_branch=p_branch or destination_branch=p_branch),
 'operators',(select coalesce(jsonb_agg(to_jsonb(p) order by id),'[]') from public.profiles p where branch_id=p_branch),
 'stock_movements',(select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]') from public.stock_movements m where branch_id=p_branch),
 'activity_events',(select coalesce(jsonb_agg(to_jsonb(e) order by id),'[]') from public.activity_events e where branch_id=p_branch)
 ) into data;
 if data->'branch'='null'::jsonb then raise exception 'Cabang tidak ditemukan';end if;
 raw=data::text;hash=encode(extensions.digest(raw,'sha256'),'hex');
 insert into public.branch_backups(id,branch_id,kind,document_count,stock_qty,sha256,created_by)
 values(backup_id,p_branch,p_kind,jsonb_array_length(data->'documents'),coalesce((select sum((value->'payload'->>'qty')::numeric) from jsonb_array_elements(data->'documents') where value->>'collection_name'='stock' and left(value->>'document_id',7)<>'SYSTEM_'),0),hash,auth.uid());
 insert into wms_private.backup_payloads values(backup_id,raw);
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason)
 values(p_branch,'backups',backup_id::text,'BACKUP_CREATE',auth.uid(),coalesce(actor,'Backup otomatis'),jsonb_build_object('kind',p_kind,'sha256',hash),'Pembuatan backup cabang');
 return backup_id;
end;$$;


ALTER FUNCTION "wms_private"."capture_branch_backup"("p_branch" "text", "p_kind" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare req wms_private.write_requests%rowtype; item jsonb; current_revision bigint; expected bigint; target_collection text;target_id text;result jsonb='[]'; body jsonb;new_revision bigint;count_items integer;
begin
 if auth.uid() is null or not public.wms_can_operate() or not wms_private.can_access_branch(p_branch_id) then raise exception 'Akses tulis cabang ditolak';end if;
 if p_request_id is null or jsonb_typeof(p_upserts) is distinct from 'array' or jsonb_typeof(p_deletes) is distinct from 'array' then raise exception 'Format transaksi tidak valid';end if;
 count_items=jsonb_array_length(p_upserts)+jsonb_array_length(p_deletes);
 if count_items not between 1 and 20000 then raise exception 'Jumlah baris transaksi harus 1–20000';end if;
 body=jsonb_build_object('upserts',p_upserts,'deletes',p_deletes);
 perform pg_advisory_xact_lock(hashtextextended('write:'||p_request_id::text,0));
 select * into req from wms_private.write_requests where id=p_request_id;
 if req.id is not null then
  if req.actor_id<>auth.uid() or req.branch_id<>p_branch_id or req.body is distinct from body then raise exception 'ID transaksi sudah dipakai untuk permintaan lain';end if;
  return req.result;
 end if;
 -- One branch lock also serializes missing-row inserts and competing batches.
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 if (select count(*) from (select value->>'collection_name' c,value->>'document_id' d from jsonb_array_elements(p_upserts||p_deletes) group by 1,2) s)<>count_items then raise exception 'Baris transaksi duplikat';end if;
 -- Lock all existing rows in a consistent order, then validate every version before mutating.
 perform 1 from public.wms_documents d where d.branch_id=p_branch_id and exists(
  select 1 from jsonb_array_elements(p_upserts||p_deletes) j where j->>'collection_name'=d.collection_name and j->>'document_id'=d.document_id
 ) order by collection_name,document_id for update;
 for item in select value from jsonb_array_elements(p_upserts||p_deletes) loop
  target_collection=item->>'collection_name';target_id=item->>'document_id';
  if target_collection is null or target_id is null or not(item?'expected_revision') then raise exception 'Versi data wajib dikirim';end if;
  expected=(item->>'expected_revision')::bigint;
  select revision into current_revision from public.wms_documents where branch_id=p_branch_id and collection_name=target_collection and document_id=target_id;
  if current_revision is distinct from expected then raise exception using errcode='PT409',message='Data telah berubah di perangkat lain. Muat data terbaru sebelum mengulangi transaksi.';end if;
 end loop;
 perform wms_private.validate_operational_write(p_branch_id,p_upserts,p_deletes);
 perform set_config('wms.operation_id',p_request_id::text,true);
 perform set_config('wms.operation_type','WMS_TRANSACTION',true);
 for item in select value from jsonb_array_elements(p_upserts) loop
  target_collection=item->>'collection_name';target_id=item->>'document_id';
  insert into public.wms_documents(branch_id,collection_name,document_id,payload)
  values(p_branch_id,target_collection,target_id,(item->'payload')-'__wms_revision')
  on conflict(branch_id,collection_name,document_id) do update set payload=case when coalesce((item->>'merge')::boolean,false) then public.wms_documents.payload||excluded.payload else excluded.payload end
  returning revision into new_revision;
  result=result||jsonb_build_array(jsonb_build_object('collection_name',target_collection,'document_id',target_id,'revision',new_revision));
 end loop;
 for item in select value from jsonb_array_elements(p_deletes) loop
  target_collection=item->>'collection_name';target_id=item->>'document_id';
  delete from public.wms_documents where branch_id=p_branch_id and collection_name=target_collection and document_id=target_id;
  result=result||jsonb_build_array(jsonb_build_object('collection_name',target_collection,'document_id',target_id,'revision',null));
 end loop;
 insert into wms_private.write_requests(id,actor_id,branch_id,body,result) values(p_request_id,auth.uid(),p_branch_id,body,result);
 return result;
end;$$;


ALTER FUNCTION "wms_private"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."dashboard_expiry_date"("raw" "text") RETURNS "date"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
declare normalized text;
begin
 normalized=wms_private.transfer_expired_date(raw);
 if normalized='No Expired' then return null;end if;
 return make_date(split_part(normalized,'/',3)::integer,split_part(normalized,'/',2)::integer,split_part(normalized,'/',1)::integer);
exception when others then return null;
end;$$;


ALTER FUNCTION "wms_private"."dashboard_expiry_date"("raw" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."document_revision"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
begin
 new.revision=nextval('wms_private.document_revision_seq');
 new.updated_at=clock_timestamp();
 new.updated_by=auth.uid();
 return new;
end;$$;


ALTER FUNCTION "wms_private"."document_revision"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare result jsonb;today date=(now() at time zone 'Asia/Jakarta')::date;
begin
 if auth.uid() is null or not wms_private.is_hq() then raise exception 'Dashboard jaringan hanya untuk Administrator kantor pusat';end if;
 if p_low_stock is null or p_low_stock not between 0 and 1000000 or p_near_days is null or p_near_days not between 1 and 730 then raise exception 'Batas stok atau periode kedaluwarsa tidak valid';end if;
 if p_branch_id is not null and not exists(select 1 from public.branches where id=p_branch_id) then raise exception 'Cabang tidak ditemukan';end if;
 with
 selected_branches as(select id,name from public.branches where p_branch_id is null or id=p_branch_id),
 stock as materialized(
 select d.branch_id,d.document_id,upper(trim(d.payload->>'skuId')) sku_id,coalesce(d.payload->>'skuName',d.payload->>'skuId') sku_name,
 d.payload->>'location' location,d.payload->>'expiredDate' expired_text,
 coalesce((d.payload->>'qty')::numeric,0) qty,
 wms_private.dashboard_expiry_date(d.payload->>'expiredDate') expiry_date,
 lower(coalesce(d.payload->>'status','')) raw_status
 from public.wms_documents d join selected_branches b on b.id=d.branch_id
 where d.collection_name='stock' and left(d.document_id,7)<>'SYSTEM_'
 ),
 classified as materialized(
 select *,case
 when raw_status~'(damage|rusak)' then 'DAMAGE'
 when raw_status~'(expired|kedaluwarsa)' or expiry_date<=today or (lower(trim(coalesce(expired_text,''))) not in ('','-','--','no expired','no ed','no_expired','noed') and lower(coalesce(expired_text,'')) like '%expired%') then 'EXPIRED'
 when lower(coalesce(expired_text,'')) like '%damage%' then 'DAMAGE'
 when raw_status~'(hold|karantina|quarantine)' or lower(coalesce(location,''))~'(hold|karantina|quarantine)' then 'HOLD'
 when expiry_date>today and expiry_date<=today+p_near_days then 'NEAR'
 when expiry_date is null and lower(trim(coalesce(expired_text,''))) not in ('','-','--','no expired','no ed','no_expired','noed') then 'INVALID_DATE'
 else 'SAFE' end category from stock
 ),
 sku_sources as(
 select branch_id,sku_id,sku_name,qty from stock
 union all
 select d.branch_id,upper(trim(coalesce(d.payload->>'skuId',d.document_id))),coalesce(d.payload->>'skuName',d.payload->>'skuId',d.document_id),0::numeric
 from public.wms_documents d join selected_branches b on b.id=d.branch_id where collection_name='catalog'
 ),
 sku_totals as(select branch_id,sku_id,max(sku_name) sku_name,sum(qty) qty from sku_sources where coalesce(sku_id,'')<>'' group by branch_id,sku_id),
 stock_summary as(
 select branch_id,sum(qty) total_qty,coalesce(sum(qty) filter(where category='EXPIRED'),0) expired_qty,
 coalesce(sum(qty) filter(where category='NEAR'),0) near_qty,coalesce(sum(qty) filter(where category='DAMAGE'),0) damage_qty,
 count(*) filter(where category='INVALID_DATE' and qty>0) invalid_date_rows
 from classified group by branch_id
 ),
 sku_summary as(select branch_id,count(*) filter(where qty>0) active_skus,count(*) filter(where qty<=p_low_stock) low_skus,count(*) filter(where qty=0) empty_skus from sku_totals group by branch_id),
 order_summary as(select d.branch_id,count(*) pending_orders from public.wms_documents d join selected_branches b on b.id=d.branch_id where collection_name='orders' and coalesce(payload->>'status','Pending')='Pending' group by d.branch_id),
 pending as materialized(
 select t.id,t.source_branch,t.destination_branch,t.status,t.created_at,t.updated_at,
 (select coalesce(sum((value->>'qty')::numeric),0) from jsonb_array_elements(t.items)) qty,
 t.created_at<now()-interval '24 hours' overdue
 from public.branch_transfers t where status in ('DRAFT','SHIPPED','IN_TRANSIT')
 and (p_branch_id is null or source_branch=p_branch_id or destination_branch=p_branch_id)
 ),
 branch_rows as(
 select b.id,b.name,coalesce(s.total_qty,0) total_qty,coalesce(k.active_skus,0) active_skus,
 coalesce(k.low_skus,0) low_skus,coalesce(k.empty_skus,0) empty_skus,coalesce(s.near_qty,0) near_qty,
 coalesce(s.expired_qty,0) expired_qty,coalesce(s.damage_qty,0) damage_qty,coalesce(s.invalid_date_rows,0) invalid_date_rows,
 coalesce(o.pending_orders,0) pending_orders,
 (select count(*) from pending where source_branch=b.id) outgoing_transfers,
 (select count(*) from pending where destination_branch=b.id) incoming_transfers,
 (select max(created_at) from public.branch_backups where branch_id=b.id and kind='DAILY') last_daily_backup
 from selected_branches b left join stock_summary s on s.branch_id=b.id left join sku_summary k on k.branch_id=b.id left join order_summary o on o.branch_id=b.id
 )
 select jsonb_build_object(
 'as_of',now(),'today_wib',today,'low_stock_threshold',p_low_stock,'near_expiry_days',p_near_days,
 'totals',jsonb_build_object(
 'branches',(select count(*) from selected_branches),'qty',(select coalesce(sum(qty),0) from stock),
 'active_skus',(select count(distinct sku_id) from sku_totals where qty>0),
 'low_sku_positions',(select count(*) from sku_totals where qty<=p_low_stock),
 'empty_sku_positions',(select count(*) from sku_totals where qty=0),
 'near_qty',(select coalesce(sum(qty),0) from classified where category='NEAR'),
 'expired_qty',(select coalesce(sum(qty),0) from classified where category='EXPIRED'),
 'hold_qty',(select coalesce(sum(qty),0) from classified where category='HOLD'),
 'damage_qty',(select coalesce(sum(qty),0) from classified where category='DAMAGE'),
 'invalid_date_rows',(select count(*) from classified where category='INVALID_DATE' and qty>0),
 'pending_orders',(select coalesce(sum(pending_orders),0) from order_summary),
 'pending_transfers',(select count(*) from pending),'overdue_transfers',(select count(*) from pending where overdue)
 ),
 'branches',(select coalesce(jsonb_agg(to_jsonb(br) order by br.id),'[]') from branch_rows br),
 'low_stock',(select coalesce(jsonb_agg(to_jsonb(l) order by l.qty,l.branch_id,l.sku_id),'[]') from (select * from sku_totals where qty<=p_low_stock order by qty,branch_id,sku_id limit 100)l),
 'expiry_alerts',(select coalesce(jsonb_agg(to_jsonb(e) order by e.expiry_date nulls last,e.branch_id,e.sku_id),'[]') from (select branch_id,sku_id,sku_name,location,expired_text,expiry_date,qty,category from classified where qty>0 and category<>'SAFE' order by expiry_date nulls last,branch_id,sku_id limit 100)e),
 'pending_transfers',(select coalesce(jsonb_agg(to_jsonb(t) order by t.created_at),'[]') from (select * from pending order by created_at limit 100)t),
 'list_limit',100
 ) into result;
 return result;
end;$$;


ALTER FUNCTION "wms_private"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") OWNER TO "postgres";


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
 for grp in select value->>'skuId' sku,value->>'location' loc,value->>'expiredDate' ed,sum((value->>'qty')::numeric) qty from jsonb_array_elements(p_items) group by 1,2,3 loop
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


ALTER FUNCTION "wms_private"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."inbound_accepted_qty"("p" "jsonb") RETURNS numeric
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select case
    when jsonb_typeof(p->'acceptedQty') = 'number' then greatest(0, floor((p->>'acceptedQty')::numeric))
    when jsonb_typeof(p->'receivedQty') = 'number' then greatest(0, floor((p->>'receivedQty')::numeric))
    else 0
  end
$$;


ALTER FUNCTION "wms_private"."inbound_accepted_qty"("p" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."is_hq"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select exists(select 1 from public.profiles where id=auth.uid() and is_active and role='Administrator')
$$;


ALTER FUNCTION "wms_private"."is_hq"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."is_inventory_viewer"() RETURNS boolean
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$ select exists(select 1 from public.profiles where id=auth.uid() and is_active and role='Viewer') $$;


ALTER FUNCTION "wms_private"."is_inventory_viewer"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."operational_state_hash"("p_branch" "text") RETURNS "text"
    LANGUAGE "sql" STABLE SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
 select encode(extensions.digest(coalesce(jsonb_agg(jsonb_build_array(collection_name,document_id,revision) order by collection_name,document_id),'[]')::text,'sha256'),'hex')
 from public.wms_documents where branch_id=p_branch and collection_name in ('stock','catalog','warehouses','settings')
$$;


ALTER FUNCTION "wms_private"."operational_state_hash"("p_branch" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."order_deducted"("p" "jsonb") RETURNS boolean
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$ select coalesce(p->>'status','')<>'Cancelled' and (p->>'stockDeducted'='true' or (not(p?'stockDeducted') and (p->>'picked'='true' or p->>'isPicked'='true' or p->>'status'='Completed'))) $$;


ALTER FUNCTION "wms_private"."order_deducted"("p" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare a wms_private.period_archives%rowtype;bid uuid;stats jsonb;before_stock text;before_ledger jsonb;after_ledger jsonb;actor text;
begin
 if auth.uid() is null or not public.wms_is_admin() or not wms_private.is_hq() or not wms_private.can_access_branch(p_branch) then raise exception 'Hanya Administrator kantor pusat dapat mengarsipkan cabang';end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch,0));
 if p_action='release_backup' then
  if not wms_private.recent_password_auth() then raise exception 'Login ulang dengan password lalu konfirmasi dalam 2 menit';end if;
  if p_confirmation is distinct from 'ARSIP '||p_branch or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Konfirmasi cabang dan alasan 10–1000 karakter wajib diisi';end if;
  if not exists(select 1 from public.branch_backups where id=p_id and branch_id=p_branch and sha256=p_sha and storage_status='CLOUD') then raise exception 'File tidak cocok atau backup sudah dipindahkan';end if;
  if exists(select 1 from wms_private.period_archives where backup_id=p_id and status='PREPARED') then raise exception 'Selesaikan rencana arsip ini terlebih dahulu';end if;
  if p_id in (select id from public.branch_backups where branch_id=p_branch and storage_status='CLOUD' order by created_at desc,id limit 2) then raise exception 'Dua backup cloud terbaru tetap disimpan untuk pengaman';end if;
  delete from wms_private.backup_payloads where id=p_id;
  update public.branch_backups set storage_status='LOCAL' where id=p_id;
  insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,after_data,reason) values(p_branch,'backups',p_id::text,'BACKUP_MOVED_LOCAL',auth.uid(),jsonb_build_object('sha256',p_sha),p_reason);
  return jsonb_build_object('completed',true);
 end if;
 if p_action='prepare' then
  if p_cutoff is null or p_cutoff>now()-interval '90 days' or p_cutoff<'2000-01-01'::timestamptz then raise exception 'Arsip hanya untuk riwayat berumur minimal 90 hari';end if;
  if exists(select 1 from public.wms_documents where branch_id=p_branch and collection_name='orders' and coalesce(payload->>'status','Pending') not in ('Completed','Cancelled')) or exists(select 1 from public.branch_transfers where (source_branch=p_branch or destination_branch=p_branch) and status in ('DRAFT','SHIPPED','IN_TRANSIT')) then raise exception 'Selesaikan atau batalkan seluruh order dan transfer berjalan sebelum membuat arsip cabang';end if;
  stats=jsonb_build_object('orders',(select count(*) from wms_private.archive_document_keys(p_branch,p_cutoff) where collection_name='orders'),'logs',(select count(*) from wms_private.archive_document_keys(p_branch,p_cutoff) where collection_name='logs'),'movements',(select count(*) from public.stock_movements where branch_id=p_branch and created_at<p_cutoff),'events',(select count(*) from public.activity_events where branch_id=p_branch and created_at<p_cutoff),'stock_qty',(select coalesce(sum((payload->>'qty')::numeric),0) from public.wms_documents where branch_id=p_branch and collection_name='stock'));
  if (stats->>'orders')::bigint+(stats->>'logs')::bigint+(stats->>'events')::bigint+(stats->>'movements')::bigint=0 then raise exception 'Belum ada riwayat yang memenuhi batas umur arsip';end if;
  bid=wms_private.capture_branch_backup(p_branch,'PERIOD_ARCHIVE');
  if (select octet_length(jsonb_build_object('format','BLUES_WMS_BACKUP','version',1,'backup_id',bid,'branch_id',p_branch,'created_at',now(),'sha256',repeat('0',64),'payload_text',payload_text)::text) from wms_private.backup_payloads where id=bid)>50000000 then raise exception 'Arsip terlalu besar untuk unduhan ini. Hubungi pengelola untuk ekspor bertahap';end if;
  update wms_private.period_archives set status='CANCELLED' where branch_id=p_branch and actor_id=auth.uid() and status='PREPARED';
  insert into wms_private.period_archives(branch_id,actor_id,cutoff,backup_id,state_hash,summary) values(p_branch,auth.uid(),p_cutoff,bid,wms_private.archive_state(p_branch),stats) returning * into a;
  return jsonb_build_object('id',a.id,'backup_id',bid,'summary',stats,'cutoff',p_cutoff);
 end if;
 select * into a from wms_private.period_archives where id=p_id and branch_id=p_branch and actor_id=auth.uid() for update;
 if a.id is null then raise exception 'Rencana arsip tidak ditemukan';end if;
 if p_action='finish' and a.status='COMPLETED' then return jsonb_build_object('completed',true,'summary',a.summary);end if;
 if p_action<>'finish' or a.status<>'PREPARED' then raise exception 'Aksi arsip tidak valid';end if;
 if not wms_private.recent_password_auth() then raise exception 'Login ulang dengan password, lalu konfirmasi dalam 2 menit';end if;
 if p_confirmation is distinct from 'ARSIP '||p_branch or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Ketik konfirmasi cabang dan alasan minimal 10 karakter';end if;
 if p_sha is distinct from (select sha256 from public.branch_backups where id=a.backup_id) then raise exception 'File lokal belum cocok dengan arsip server';end if;
 if a.state_hash is distinct from wms_private.archive_state(p_branch) then raise exception 'Data cabang berubah. Buat dan unduh arsip baru saat operasional berhenti';end if;
 before_stock=wms_private.operational_state_hash(p_branch);
 select coalesce(jsonb_object_agg(document_id,qty),'{}') into before_ledger from (select document_id,sum(delta) qty from public.stock_movements where branch_id=p_branch group by document_id having sum(delta)<>0) s;
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid();
 perform set_config('wms.operation_type','PERIOD_ARCHIVE',true);perform set_config('wms.operation_id',a.id::text,true);perform set_config('wms.reason',p_reason,true);
 delete from public.wms_documents d using wms_private.archive_document_keys(p_branch,a.cutoff) k where d.branch_id=p_branch and d.collection_name=k.collection_name and d.document_id=k.document_id;
 -- Carry the sum of archived ledger deltas forward, without touching stock rows.
 insert into public.stock_movements(branch_id,document_id,sku_id,sku_name,location,expired_date,qty_before,qty_after,delta,operation_id,operation_type,actor_id,actor_name,created_at)
 select p_branch,document_id,max(sku_id),max(sku_name),max(location),max(expired_date),0,sum(delta),sum(delta),a.id::text,'ARCHIVE_OPENING',auth.uid(),actor,a.cutoff from public.stock_movements where branch_id=p_branch and created_at<a.cutoff group by document_id having sum(delta)<>0;
 delete from public.stock_movements where branch_id=p_branch and created_at<a.cutoff;
 delete from public.activity_events where branch_id=p_branch and created_at<a.cutoff;
 select coalesce(jsonb_object_agg(document_id,qty),'{}') into after_ledger from (select document_id,sum(delta) qty from public.stock_movements where branch_id=p_branch group by document_id having sum(delta)<>0) s;
 if before_ledger is distinct from after_ledger then raise exception 'Saldo buku mutasi berubah. Seluruh proses dibatalkan';end if;
 if before_stock is distinct from wms_private.operational_state_hash(p_branch) then raise exception 'Pemeriksaan saldo gagal. Seluruh proses dibatalkan';end if;
 delete from wms_private.backup_payloads where id=a.backup_id;
 update public.branch_backups set storage_status='LOCAL' where id=a.backup_id;
 update wms_private.period_archives set status='COMPLETED' where id=a.id;
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason,operation_id) values(p_branch,'period_archive',a.id::text,'PERIOD_ARCHIVE_COMPLETED',auth.uid(),actor,a.summary||jsonb_build_object('cutoff',a.cutoff,'sha256',p_sha,'stock_hash',before_stock),p_reason,a.id::text);
 return jsonb_build_object('completed',true,'summary',a.summary);
end;$$;


ALTER FUNCTION "wms_private"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") OWNER TO "postgres";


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
        ||regexp_replace(target_location,'[-/ .\\]','_','g');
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
        ),auth.uid())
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


ALTER FUNCTION "wms_private"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."protect_last_administrator"() RETURNS "trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare was_admin boolean:=false; is_admin boolean:=false;
begin
 if tg_op<>'INSERT' then was_admin:=old.role='Administrator' and old.is_active;end if;
 if tg_op<>'DELETE' then is_admin:=new.role='Administrator' and new.is_active;end if;
 if was_admin and not is_admin then
  update wms_private.admin_guard set active_count=active_count-1 where singleton and active_count>1;
  if not found then raise exception 'Administrator aktif terakhir tidak dapat dihapus, dinonaktifkan, atau diturunkan perannya';end if;
 elsif is_admin and not was_admin then
  update wms_private.admin_guard set active_count=active_count+1 where singleton;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;


ALTER FUNCTION "wms_private"."protect_last_administrator"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."protect_transaction_history"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
begin
 if tg_op='DELETE' and current_setting('wms.operation_type',true)='PERIOD_ARCHIVE' and current_user='postgres' then return old;end if;
 if old.collection_name='orders' then
  if tg_op='DELETE' then raise exception 'Riwayat order tidak boleh dihapus. Gunakan pembatalan beralasan';end if;
  if old.payload->>'status'='Cancelled' and new.payload is distinct from old.payload then raise exception 'Order yang dibatalkan tidak dapat diubah atau dibuka kembali';end if;
  if new.payload->>'status'='Cancelled' and old.payload->>'status' is distinct from 'Cancelled' and current_setting('wms.operation_type',true) is distinct from 'ORDER_CANCELLATION' then raise exception 'Gunakan pembatalan order resmi';end if;
 end if;
 if old.collection_name='logs' and (tg_op='DELETE' or new.payload is distinct from old.payload) then raise exception 'Riwayat mutasi tidak boleh diubah atau dihapus. Buat koreksi baru';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$$;


ALTER FUNCTION "wms_private"."protect_transaction_history"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."recent_password_auth"() RETURNS boolean
    LANGUAGE "sql" STABLE
    SET "search_path" TO ''
    AS $$
 select auth.uid() is not null and exists(select 1 from jsonb_array_elements(coalesce(auth.jwt()->'amr','[]')) a where a->>'method'='password' and (a->>'timestamp')::numeric between extract(epoch from now())-120 and extract(epoch from now())+5)
$$;


ALTER FUNCTION "wms_private"."recent_password_auth"() OWNER TO "postgres";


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
 insert into public.stock_movements(branch_id,document_id,sku_id,sku_name,location,expired_date,qty_before,qty_after,delta,operation_id,operation_type,actor_id,actor_name)
 values(b,d,p->>'skuId',p->>'skuName',p->>'location',p->>'expiredDate',previous,following,following-previous,
 coalesce(nullif(current_setting('wms.operation_id',true),''),'tx:'||txid_current()::text),
 coalesce(nullif(current_setting('wms.operation_type',true),''),tg_op),auth.uid(),actor);
 return null;
end;$$;


ALTER FUNCTION "wms_private"."record_stock_movement"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '120s'
    AS $$
declare plan wms_private.branch_deletion_plans%rowtype; data jsonb; raw text;
 actor_branch text; actor_name text;
begin
 select branch_id,coalesce(nullif(full_name,''),email) into actor_branch,actor_name
 from public.profiles where id=auth.uid() and is_active and role='Administrator';
 if auth.uid() is null or actor_branch is null then raise exception 'Hanya Administrator aktif yang dapat memulihkan cabang';end if;
 if not wms_private.recent_password_auth() then raise exception 'Masuk ulang dengan password sebelum pemulihan';end if;
 if p_confirmation is distinct from 'PULIHKAN '||p_branch_id or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Konfirmasi dan alasan pemulihan tidak valid';end if;
 perform pg_advisory_xact_lock(hashtextextended('wms-branch-delete-global',0));
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 select * into plan from wms_private.branch_deletion_plans where id=p_plan_id and branch_id=p_branch_id and actor_id=auth.uid() for update;
 if plan.id is null or plan.status not in ('COMPLETED','RESTORED') then raise exception 'Bukti penghapusan tidak ditemukan';end if;
 raw=p_file->>'payload_text';
 if jsonb_typeof(p_file) is distinct from 'object' or p_file->>'format' not in ('BLUES_WMS_BACKUP','BLUES_WMS_MULTI_BACKUP')
  or p_file->>'version' is distinct from '1' or p_file->>'backup_id' is distinct from plan.id::text
  or p_file->>'branch_id' is distinct from p_branch_id or p_file->>'sha256' is distinct from plan.sha256 then
  raise exception 'File backup tidak cocok atau rusak';
 end if;
 if plan.status='RESTORED' then return jsonb_build_object('restored',true,'summary',plan.summary);end if;
 if raw is null then
  raise exception 'Pemulihan dari arsip multi-part memerlukan payload data operasional';
 end if;
 data=raw::jsonb;
 if data->'branch'->>'id' is distinct from p_branch_id or jsonb_array_length(data->'operators')<>0 or jsonb_array_length(data->'transfers')<>0 then raise exception 'Isi backup tidak dapat dipulihkan otomatis';end if;
 if exists(select 1 from public.branches where id=p_branch_id) then raise exception 'Kode cabang sudah digunakan';end if;

 insert into wms_private.branch_restore_documents(plan_id,branch_id,collection_name,document_id,payload)
 select plan.id,p_branch_id,j.value->>'collection_name',j.value->>'document_id',j.value->'payload'
 from jsonb_array_elements(data->'documents') j;
 perform set_config('wms.restore_operation_id',plan.id::text,true);
 insert into public.branches select (jsonb_populate_record(null::public.branches,data->'branch')).*;
 insert into public.wms_documents select (jsonb_populate_record(null::public.wms_documents,j.value)).* from jsonb_array_elements(data->'documents') j;
 perform set_config('wms.restore_operation_id','',true);
 delete from wms_private.branch_restore_documents where plan_id=plan.id;
 if exists(select 1 from jsonb_array_elements(data->'documents') j
   left join public.wms_documents d on d.branch_id=p_branch_id
    and d.collection_name=j.value->>'collection_name' and d.document_id=j.value->>'document_id'
   where d.payload is distinct from j.value->'payload') then
  raise exception 'Pemulihan dibatalkan karena trigger mengubah isi dokumen backup';
 end if;
 delete from public.stock_movements where branch_id=p_branch_id;
 delete from public.activity_events where branch_id=p_branch_id;
 insert into public.stock_movements overriding system value select (jsonb_populate_record(null::public.stock_movements,j.value)).* from jsonb_array_elements(data->'stock_movements') j;
 insert into public.activity_events overriding system value select (jsonb_populate_record(null::public.activity_events,j.value)).* from jsonb_array_elements(data->'activity_events') j;
 insert into public.branch_backups select (jsonb_populate_record(null::public.branch_backups,j.value->'metadata')).* from jsonb_array_elements(data->'backups') j;
 insert into wms_private.backup_payloads(id,payload_text) select (j.value->'metadata'->>'id')::uuid,j.value->>'payload_text' from jsonb_array_elements(data->'backups') j where j.value->>'payload_text' is not null;
 insert into wms_private.period_archives select (jsonb_populate_record(null::wms_private.period_archives,case when j.value->>'status'='PREPARED' then jsonb_set(j.value,'{status}','"CANCELLED"') else j.value end)).* from jsonb_array_elements(data->'period_archives') j;
 insert into wms_private.stock_purge_plans select (jsonb_populate_record(null::wms_private.stock_purge_plans,case when j.value->>'status'='PREPARED' then jsonb_set(j.value,'{status}','"CANCELLED"') else j.value end)).* from jsonb_array_elements(data->'stock_purge_plans') j;
 update wms_private.branch_deletion_plans set status='RESTORED' where id=plan.id;
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason,operation_id)
 values(actor_branch,'branches',p_branch_id,'BRANCH_RESTORED',auth.uid(),actor_name,plan.summary||jsonb_build_object('backup_sha256',plan.sha256),trim(p_reason),plan.id::text);
 return jsonb_build_object('restored',true,'summary',plan.summary);
end;$$;


ALTER FUNCTION "wms_private"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."restore_deleted_branch_v2"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    SET "statement_timeout" TO '180s'
    AS $$
declare
 plan wms_private.branch_deletion_plans%rowtype; actor_branch text; actor_name text;
 op jsonb;audit_data jsonb;backups_data jsonb;requests_data jsonb;
 raw text;stored_sha text;all_hashes text;digest text;part text;
begin
 select branch_id,coalesce(nullif(full_name,''),email) into actor_branch,actor_name
 from public.profiles where id=auth.uid() and is_active and role='Administrator';
 if auth.uid() is null or actor_branch is null or not wms_private.is_hq() then raise exception 'Hanya Administrator aktif kantor pusat yang dapat memulihkan cabang';end if;
 if not wms_private.recent_password_auth() then raise exception 'Masuk ulang dengan password sebelum pemulihan';end if;
 if p_confirmation is distinct from 'PULIHKAN '||p_branch_id or length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Konfirmasi dan alasan pemulihan tidak valid';end if;
 perform pg_advisory_xact_lock(hashtextextended('wms-branch-delete-global',0));
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 select * into plan from wms_private.branch_deletion_plans where id=p_plan_id and branch_id=p_branch_id for update;
 if plan.id is null or plan.status not in ('COMPLETED','RESTORED') then raise exception 'Bukti penghapusan tidak ditemukan';end if;
 if plan.status='RESTORED' then return jsonb_build_object('restored',true,'summary',plan.summary);end if;
 if jsonb_typeof(p_file) is distinct from 'object' or p_file->>'format' is distinct from 'BLUES_WMS_MULTI_BACKUP'
   or p_file->>'version' is distinct from '2' or p_file->>'backup_id' is distinct from plan.id::text
   or p_file->>'branch_id' is distinct from p_branch_id or p_file->>'sha256' is distinct from plan.sha256 then raise exception 'Manifest backup tidak cocok atau rusak';end if;
 select string_agg(sha256,'' order by ordinal) into all_hashes from wms_private.branch_deletion_parts where plan_id=plan.id;
 if all_hashes is null or (select count(*) from wms_private.branch_deletion_parts where plan_id=plan.id)<>4
   or encode(extensions.digest(plan.id::text||all_hashes,'sha256'),'hex') is distinct from plan.sha256 then raise exception 'Arsip recovery server tidak lengkap';end if;
 select payload_text::jsonb into op from wms_private.branch_deletion_parts where plan_id=plan.id and part_name='operational';
 select payload_text::jsonb into audit_data from wms_private.branch_deletion_parts where plan_id=plan.id and part_name='audit';
 select payload_text::jsonb into backups_data from wms_private.branch_deletion_parts where plan_id=plan.id and part_name='backups';
 select payload_text::jsonb into requests_data from wms_private.branch_deletion_parts where plan_id=plan.id and part_name='requests';
 if op->'branch'->>'id' is distinct from p_branch_id or jsonb_array_length(op->'operators')<>0 or jsonb_array_length(op->'transfers')<>0 then raise exception 'Isi backup tidak dapat dipulihkan otomatis';end if;
 if exists(select 1 from public.branches where id=p_branch_id) then raise exception 'Kode cabang sudah digunakan';end if;

 insert into wms_private.branch_restore_documents(plan_id,branch_id,collection_name,document_id,payload,row_data)
 select plan.id,p_branch_id,j.value->>'collection_name',j.value->>'document_id',j.value->'payload',j.value from jsonb_array_elements(op->'documents') j;
 perform set_config('wms.restore_operation_id',plan.id::text,true);
 insert into public.branches select (jsonb_populate_record(null::public.branches,op->'branch')).*;
 insert into public.wms_documents select (jsonb_populate_record(null::public.wms_documents,j.value)).* from jsonb_array_elements(op->'documents') j;
 perform set_config('wms.restore_operation_id','',true);
 delete from wms_private.branch_restore_documents where plan_id=plan.id;
 if exists(select 1 from jsonb_array_elements(op->'documents') j left join public.wms_documents d on d.branch_id=p_branch_id and d.collection_name=j.value->>'collection_name' and d.document_id=j.value->>'document_id' where d.payload is distinct from j.value->'payload') then raise exception 'Pemulihan dibatalkan karena trigger mengubah isi dokumen backup';end if;
 delete from public.stock_movements where branch_id=p_branch_id;
 delete from public.activity_events where branch_id=p_branch_id;
 insert into public.stock_movements overriding system value select (jsonb_populate_record(null::public.stock_movements,j.value)).* from jsonb_array_elements(op->'stock_movements') j;
 insert into public.activity_events overriding system value select (jsonb_populate_record(null::public.activity_events,j.value)).* from jsonb_array_elements(audit_data->'activity_events') j;
 insert into public.branch_backups select (jsonb_populate_record(null::public.branch_backups,j.value->'metadata')).* from jsonb_array_elements(backups_data->'backups') j;
 insert into wms_private.backup_payloads(id,payload_text) select (j.value->'metadata'->>'id')::uuid,j.value->>'payload_text' from jsonb_array_elements(backups_data->'backups') j where j.value->>'payload_text' is not null;
 insert into wms_private.write_requests select (jsonb_populate_record(null::wms_private.write_requests,j.value)).* from jsonb_array_elements(requests_data->'write_requests') j;
 insert into wms_private.period_archives select (jsonb_populate_record(null::wms_private.period_archives,j.value)).* from jsonb_array_elements(requests_data->'period_archives') j;
 insert into wms_private.stock_purge_plans select (jsonb_populate_record(null::wms_private.stock_purge_plans,j.value)).* from jsonb_array_elements(requests_data->'stock_purge_plans') j;

 for part in select unnest(array['operational','audit','backups','requests']) loop
  select sha256 into stored_sha from wms_private.branch_deletion_parts where plan_id=plan.id and part_name=part;
  if part='operational' then raw=wms_private.branch_part_operational(p_branch_id)::text;
  elsif part='audit' then raw=wms_private.branch_part_audit(p_branch_id)::text;
  elsif part='backups' then raw=wms_private.branch_part_backups(p_branch_id)::text;
  else raw=wms_private.branch_part_requests(p_branch_id)::text;end if;
  if encode(extensions.digest(raw,'sha256'),'hex') is distinct from stored_sha then raise exception 'Pemulihan tidak identik untuk bagian %',part;end if;
 end loop;
 update wms_private.branch_deletion_plans set status='RESTORED' where id=plan.id;
 insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason,operation_id)
 values(actor_branch,'branches',p_branch_id,'BRANCH_RESTORED',auth.uid(),actor_name,plan.summary||jsonb_build_object('backup_sha256',plan.sha256),trim(p_reason),plan.id::text);
 return jsonb_build_object('restored',true,'summary',plan.summary);
end;
$$;


ALTER FUNCTION "wms_private"."restore_deleted_branch_v2"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."restore_document_payload"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare restored jsonb; restore_id text=current_setting('wms.restore_operation_id',true);
begin
 if current_user='postgres' and nullif(restore_id,'') is not null then
  select coalesce(row_data,jsonb_build_object('payload',payload)) into restored
  from wms_private.branch_restore_documents
  where plan_id::text=restore_id and branch_id=new.branch_id
   and collection_name=new.collection_name and document_id=new.document_id;
  if found then new=jsonb_populate_record(new,restored);end if;
 end if;
 return new;
end;$$;


ALTER FUNCTION "wms_private"."restore_document_payload"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stamp_order_completion"() RETURNS "trigger"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare actor text; previous jsonb='{}'; origin jsonb; stage_time timestamptz=clock_timestamp();
begin
 if new.collection_name<>'orders' then return new;end if;
 -- An UPSERT runs BEFORE INSERT before its conflict UPDATE. Preserve the incoming request for the UPDATE trigger to validate.
 if tg_op='INSERT' and exists(select 1 from public.wms_documents d where d.branch_id=new.branch_id and d.collection_name=new.collection_name and d.document_id=new.document_id) then return new;end if;
 if tg_op='UPDATE' then previous=old.payload;end if;
 select coalesce(nullif(btrim(full_name),''),email) into actor from public.profiles where id=auth.uid() and is_active;
 if tg_op='INSERT' then
  select d.payload into origin from public.wms_documents d where d.collection_name='orders' and d.branch_id=new.branch_id and d.payload->>'referenceNumber'=new.payload->>'referenceNumber' order by d.updated_at limit 1;
  new.payload=new.payload - array['createdBy','createdById','createdAt','sortedBy','sortedById','sortedAt'];
  if origin is not null then
   new.payload=new.payload||jsonb_strip_nulls(jsonb_build_object('createdBy',origin->'createdBy','createdById',origin->'createdById','createdAt',origin->'createdAt','sortedBy',origin->'sortedBy','sortedById',origin->'sortedById','sortedAt',origin->'sortedAt'));
  elsif actor is not null then new.payload=new.payload||jsonb_build_object('createdBy',actor,'createdById',auth.uid(),'createdAt',stage_time);end if;
 else
  new.payload=(new.payload-array['createdBy','createdById','createdAt'])||jsonb_strip_nulls(jsonb_build_object('createdBy',previous->'createdBy','createdById',previous->'createdById','createdAt',previous->'createdAt'));
  if nullif(new.payload->>'sortedAt','') is not null and new.payload->>'sortedAt' is distinct from previous->>'sortedAt' then
   if new.payload->>'status' is distinct from 'Pending' or not wms_private.order_deducted(new.payload) then raise exception 'Sortir hanya untuk order yang sudah dipick dan belum selesai';end if;
   new.payload=(new.payload-array['sortedBy','sortedById','sortedAt'])||jsonb_strip_nulls(jsonb_build_object('sortedBy',actor,'sortedById',auth.uid(),'sortedAt',stage_time));
  else new.payload=(new.payload-array['sortedBy','sortedById','sortedAt'])||jsonb_strip_nulls(jsonb_build_object('sortedBy',previous->'sortedBy','sortedById',previous->'sortedById','sortedAt',previous->'sortedAt'));end if;
 end if;
 if wms_private.order_deducted(new.payload) and (tg_op='INSERT' or not wms_private.order_deducted(previous)) then
  new.payload=(new.payload-array['pickedBy','pickedById','pickedAt'])||jsonb_strip_nulls(jsonb_build_object('pickedBy',actor,'pickedById',auth.uid(),'pickedAt',stage_time));
 elsif tg_op='UPDATE' then new.payload=(new.payload-array['pickedBy','pickedById','pickedAt'])||jsonb_strip_nulls(jsonb_build_object('pickedBy',previous->'pickedBy','pickedById',previous->'pickedById','pickedAt',previous->'pickedAt'));end if;
 if new.payload->>'status'='Completed' and (tg_op='INSERT' or previous->>'status' is distinct from 'Completed') then
  new.payload=(new.payload-array['packedBy','packedById','packedAt','completedAt'])||jsonb_strip_nulls(jsonb_build_object('packedBy',actor,'packedById',auth.uid(),'packedAt',stage_time,'completedAt',stage_time));
 elsif tg_op='UPDATE' then new.payload=(new.payload-array['packedBy','packedById','packedAt','completedAt'])||jsonb_strip_nulls(jsonb_build_object('packedBy',previous->'packedBy','packedById',previous->'packedById','packedAt',previous->'packedAt','completedAt',previous->'completedAt'));end if;
 return new;
end;$$;


ALTER FUNCTION "wms_private"."stamp_order_completion"() OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_expired_date_key"("value" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
declare v text=trim(coalesce(value,'')); p text[]; y integer; m integer; d integer;
begin
 if lower(v) in ('','-','--','no expired','no ed','no_expired','noed') then return 'No Expired';end if;
 if v~'^[0-9]+([.][0-9]+)?$' and v::numeric between 30000 and 70000 then
  return to_char(date '1899-12-30'+floor(v::numeric)::integer,'DD/MM/YYYY');
 end if;
 p=regexp_match(v,'^([0-9]{4})[-/. ]([0-9]{1,2})[-/. ]([0-9]{1,2})([T ].*)?$');
 if p is not null then return to_char(make_date(p[1]::integer,p[2]::integer,p[3]::integer),'DD/MM/YYYY');end if;
 p=regexp_match(v,'^([0-9]{1,2})[-/. ]([0-9]{1,2})[-/. ]([0-9]{2,4})$');
 if p is not null then
  y=p[3]::integer;if length(p[3])=2 then y=2000+y;end if;
  return to_char(make_date(y,p[2]::integer,p[1]::integer),'DD/MM/YYYY');
 end if;
 p=regexp_match(v,'^([0-9]{1,2})[-/. ]([A-Za-z]{3,12})[-/. ]([0-9]{2,4})$');
 if p is not null then
  m=wms_private.stock_month_number(p[2]);y=p[3]::integer;if length(p[3])=2 then y=2000+y;end if;
  if m is not null then return to_char(make_date(y,m,p[1]::integer),'DD/MM/YYYY');end if;
 end if;
 p=regexp_match(v,'^([A-Za-z]{3,12})[-/. ]([0-9]{1,2})[-/. ]([0-9]{2,4})$');
 if p is not null then
  m=wms_private.stock_month_number(p[1]);y=p[3]::integer;if length(p[3])=2 then y=2000+y;end if;
  if m is not null then return to_char(make_date(y,m,p[2]::integer),'DD/MM/YYYY');end if;
 end if;
 p=regexp_match(v,'^([A-Za-z]{3,12})[-/. ]([0-9]{2,4})$');
 if p is not null then
  m=wms_private.stock_month_number(p[1]);y=p[2]::integer;if length(p[2])=2 then y=2000+y;end if;
  if m is not null then return to_char(make_date(y,m,1),'DD/MM/YYYY');end if;
 end if;
 p=regexp_match(v,'^([0-9]{1,2})[-/. ]([0-9]{2,4})$');
 if p is not null and p[1]::integer between 1 and 12 then
  y=p[2]::integer;if length(p[2])=2 then y=2000+y;end if;
  return to_char(make_date(y,p[1]::integer,1),'DD/MM/YYYY');
 end if;
 return upper(v);
exception when others then return upper(v);
end;$_$;


ALTER FUNCTION "wms_private"."stock_expired_date_key"("value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_key"("p" "jsonb") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$ select upper(trim(coalesce(nullif(p->>'warehouseId',''),'WH-CENTRAL')))||'|'||upper(trim(p->>'skuId'))||'|'||upper(trim(p->>'location'))||'|'||upper(wms_private.stock_expired_date_key(coalesce(p->>'expiredDate','No Expired'))) $$;


ALTER FUNCTION "wms_private"."stock_key"("p" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_key_no_warehouse"("p" "jsonb") RETURNS "text"
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
  select substr(s.k, strpos(s.k, '|') + 1) from (select wms_private.stock_key(p) k) s
$$;


ALTER FUNCTION "wms_private"."stock_key_no_warehouse"("p" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_month_number"("value" "text") RETURNS integer
    LANGUAGE "sql" IMMUTABLE
    SET "search_path" TO ''
    AS $$
 select case lower(trim(coalesce(value,'')))
  when 'jan' then 1 when 'january' then 1 when 'januari' then 1
  when 'feb' then 2 when 'february' then 2 when 'febuari' then 2 when 'pebruari' then 2
  when 'mar' then 3 when 'march' then 3 when 'maret' then 3
  when 'apr' then 4 when 'april' then 4
  when 'may' then 5 when 'mei' then 5
  when 'jun' then 6 when 'june' then 6 when 'juni' then 6
  when 'jul' then 7 when 'july' then 7 when 'juli' then 7
  when 'aug' then 8 when 'agt' then 8 when 'august' then 8 when 'agustus' then 8
  when 'sep' then 9 when 'sept' then 9 when 'september' then 9
  when 'oct' then 10 when 'okt' then 10 when 'october' then 10 when 'oktober' then 10
  when 'nov' then 11 when 'november' then 11 when 'nopember' then 11
  when 'dec' then 12 when 'des' then 12 when 'december' then 12 when 'desember' then 12
  else null end
$$;


ALTER FUNCTION "wms_private"."stock_month_number"("value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_pickable"("p" "jsonb") RETURNS boolean
    LANGUAGE "plpgsql" STABLE
    SET "search_path" TO ''
    AS $_$
declare ed text=lower(trim(coalesce(p->>'expiredDate',''))); d date;parts text[];
begin
 if lower(coalesce(p->>'status',''))~'(damage|rusak|expired|kedaluwarsa|hold|karantina|quarantine)' or lower(coalesce(p->>'location',''))~'(karantina|quarantine|hold|damage|rusak|expired|staging|buffer|urban)' or (lower(coalesce(p->>'location','')) like '%transit%' and lower(trim(coalesce(p->>'location',''))) <> 'transit') or regexp_replace(upper(coalesce(p->>'location','')),'[-_[:space:]]','','g') like '%ZONE1%' then return false;end if;
 if ed in ('','-','--','no expired','no ed','no_expired','noed') then return true;end if;
 if ed~'^\d{1,2}/\d{1,2}/\d{4}$' then parts=string_to_array(ed,'/');d=make_date(parts[3]::int,parts[2]::int,parts[1]::int);
 elsif ed~'^\d{4}-\d{2}-\d{2}$' then d=ed::date;else return false;end if;
 return d>(now() at time zone 'Asia/Jakarta')::date;
 exception when others then return false;
end;$_$;


ALTER FUNCTION "wms_private"."stock_pickable"("p" "jsonb") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") RETURNS "jsonb"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO ''
    AS $$
declare plan wms_private.stock_purge_plans%rowtype;backup uuid;n integer;q numeric;actor text;session text=coalesce(auth.jwt()->>'session_id','');
begin
 if auth.uid() is null or not wms_private.is_hq() or not wms_private.can_access_branch(p_branch_id) then raise exception 'Hanya Administrator yang dapat mengosongkan stok';end if;
 if p_plan_id is null or session='' then raise exception 'Sesi atau ID permintaan tidak valid';end if;
 perform pg_advisory_xact_lock(hashtextextended('purge:'||p_plan_id::text,0));
 select * into plan from wms_private.stock_purge_plans where id=p_plan_id for update;
 if plan.id is not null and (plan.actor_id<>auth.uid() or plan.branch_id<>p_branch_id or plan.session_id<>session) then raise exception 'Rencana milik akun/sesi/cabang lain';end if;
 select coalesce(nullif(full_name,''),email) into actor from public.profiles where id=auth.uid() and is_active;
 if p_action='cancel' then
  if plan.id is not null and plan.status='PREPARED' then update wms_private.stock_purge_plans set status='CANCELLED' where id=p_plan_id;insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,reason,operation_id) values(p_branch_id,'stock_purge',p_plan_id::text,'STOCK_PURGE_CANCELLED',auth.uid(),actor,plan.reason,p_plan_id::text);end if;return jsonb_build_object('cancelled',true);
 end if;
 if not wms_private.recent_password_auth() then raise exception 'Verifikasi ulang password diperlukan (maksimal 2 menit)';end if;
 if p_confirmation is distinct from 'HAPUS '||p_branch_id then raise exception 'Konfirmasi kode cabang tidak cocok';end if;
 if length(trim(coalesce(p_reason,''))) not between 10 and 1000 then raise exception 'Alasan pengosongan harus 10–1000 karakter';end if;
 if p_action='execute' and plan.id is not null and plan.status='COMPLETED' then return jsonb_build_object('completed',true,'rows',plan.rows_count,'backup_id',plan.backup_id);end if;
 perform pg_advisory_xact_lock(hashtextextended('write-branch:'||p_branch_id,0));
 if exists(select 1 from public.wms_documents where branch_id=p_branch_id and collection_name='orders' and payload->>'status'='Pending') or exists(select 1 from public.branch_transfers where (source_branch=p_branch_id or destination_branch=p_branch_id) and status in ('DRAFT','SHIPPED','IN_TRANSIT')) then raise exception 'Selesaikan atau batalkan order dan transfer aktif sebelum mengosongkan stok';end if;
 if p_action='prepare' then
  if plan.id is null then
   select count(*),coalesce(sum((payload->>'qty')::numeric),0) into n,q from public.wms_documents where branch_id=p_branch_id and collection_name='stock';
   if n=0 then raise exception 'Stok cabang sudah kosong';end if;
   backup=wms_private.capture_branch_backup(p_branch_id,'PRE_STOCK_PURGE');
   insert into wms_private.stock_purge_plans(id,branch_id,actor_id,session_id,state_hash,backup_id,rows_count,qty,reason,expires_at) values(p_plan_id,p_branch_id,auth.uid(),session,wms_private.operational_state_hash(p_branch_id),backup,n,q,trim(p_reason),now()+interval '2 minutes') returning * into plan;
   insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,before_data,after_data,reason,operation_id) values(p_branch_id,'stock_purge',p_plan_id::text,'STOCK_PURGE_REQUESTED',auth.uid(),actor,jsonb_build_object('rows',n,'qty',q),jsonb_build_object('backup_id',backup),trim(p_reason),p_plan_id::text);
  end if;
  if plan.status<>'PREPARED' or plan.expires_at<now() or plan.reason<>trim(p_reason) then raise exception 'Rencana tidak berlaku; buat rencana baru';end if;
  return jsonb_build_object('plan_id',plan.id,'rows',plan.rows_count,'qty',plan.qty,'backup_id',plan.backup_id,'expires_at',plan.expires_at);
 elsif p_action='execute' then
  if plan.id is null or plan.status<>'PREPARED' or plan.expires_at<now() or plan.reason<>trim(p_reason) then raise exception 'Rencana tidak berlaku; buat rencana baru';end if;
  if plan.state_hash is distinct from wms_private.operational_state_hash(p_branch_id) then raise exception 'Data berubah setelah persiapan. Tidak ada stok dihapus';end if;
  perform set_config('wms.reason',plan.reason,true);perform set_config('wms.operation_id',p_plan_id::text,true);perform set_config('wms.operation_type','STOCK_PURGE',true);
  delete from public.wms_documents where branch_id=p_branch_id and collection_name='stock';
  update wms_private.stock_purge_plans set status='COMPLETED' where id=p_plan_id;
  insert into public.activity_events(branch_id,entity_type,entity_id,action,actor_id,actor_name,after_data,reason,operation_id) values(p_branch_id,'stock_purge',p_plan_id::text,'STOCK_PURGE_COMPLETED',auth.uid(),actor,jsonb_build_object('rows',plan.rows_count,'qty',plan.qty,'backup_id',plan.backup_id),plan.reason,p_plan_id::text);
  return jsonb_build_object('completed',true,'rows',plan.rows_count,'backup_id',plan.backup_id);
 else raise exception 'Aksi tidak valid';end if;
end;$$;


ALTER FUNCTION "wms_private"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."transfer_expired_date"("value" "text") RETURNS "text"
    LANGUAGE "plpgsql" IMMUTABLE
    SET "search_path" TO ''
    AS $_$
declare v text=trim(coalesce(value,'')); parts text[]; y text; m text; d text;
begin
 if lower(v) in ('','-','--','no expired','no ed','no_expired','noed') then return 'No Expired';end if;
 parts=regexp_match(v,'^([0-9]{4})[-/. ]([0-9]{1,2})[-/. ]([0-9]{1,2})([T ].*)?$');
 if parts is not null then y=parts[1];m=parts[2];d=parts[3];else
 parts=regexp_match(v,'^([0-9]{1,2})[-/. ]([0-9]{1,2})[-/. ]([0-9]{2,4})$');
 if parts is null then raise exception 'Format ED harus DD/MM/YYYY, YYYY-MM-DD, atau No Expired';end if;
 d=parts[1];m=parts[2];y=parts[3];if length(y)=2 then y='20'||y;end if;
 end if;
 perform make_date(y::integer,m::integer,d::integer);
 return lpad(d,2,'0')||'/'||lpad(m,2,'0')||'/'||y;
end;
$_$;


ALTER FUNCTION "wms_private"."transfer_expired_date"("value" "text") OWNER TO "postgres";


CREATE OR REPLACE FUNCTION "wms_private"."validate_menu_audit_write"("b" "text", "ups" "jsonb", "dels" "jsonb") RETURNS "void"
    LANGUAGE "plpgsql"
    SET "search_path" TO ''
    AS $$
declare
  i jsonb; p jsonb; oldp jsonb; item jsonb; source jsonb; target jsonb;
  k text; target_key text; expected jsonb = '{}'; actual jsonb = '{}';
  q numeric; exp_q numeric; dmg_q numeric;
  source_count integer; has_transfer boolean = false;
begin
  for i in select value from jsonb_array_elements(ups) loop
    if i->>'collection_name' not in ('inbound', 'warehouse_transfers') then continue; end if;
    select payload into oldp from public.wms_documents
      where branch_id = b and collection_name = i->>'collection_name' and document_id = i->>'document_id';
    p = case when coalesce((i->>'merge')::boolean, false) then coalesce(oldp, '{}') || (i->'payload') else i->'payload' end;

    if i->>'collection_name' = 'inbound' then
      if jsonb_typeof(p->'receivedQty') is distinct from 'number' then
        raise exception 'Qty inbound harus berupa angka bulat non-negatif';
      end if;
      q = (p->>'receivedQty')::numeric;
      if q < 0 or q <> trunc(q) or q > 9007199254740991 then
        raise exception 'Qty inbound harus berupa angka bulat non-negatif';
      end if;

      exp_q = case when jsonb_typeof(p->'expectedQty') = 'number' then (p->>'expectedQty')::numeric else 0 end;
      if exp_q < 0 or exp_q <> trunc(exp_q) or exp_q > 9007199254740991 then
        raise exception 'List Qty inbound tidak valid';
      end if;

      dmg_q = case when jsonb_typeof(p->'damageQty') = 'number' then (p->>'damageQty')::numeric else 0 end;
      if dmg_q < 0 or dmg_q <> trunc(dmg_q) or dmg_q > 9007199254740991 then
        raise exception 'Damage Qty inbound tidak valid';
      end if;

      if p->>'status' = 'OUTSTANDING' then
        if exp_q <= 0 and q <= 0 then
          raise exception 'List Qty Surat Jalan harus bilangan bulat positif';
        end if;
      else
        if q <= 0 and dmg_q <= 0 and exp_q <= 0 then
          raise exception 'Qty inbound harus bilangan bulat positif';
        end if;
      end if;

      if oldp->>'status' = 'QC_HOLD' and p->>'status' = 'PUTAWAY' then
        raise exception 'Selesaikan pemeriksaan QC sebelum putaway';
      end if;

      if p->>'status' = 'PUTAWAY' and (oldp is null or oldp->>'status' is distinct from 'PUTAWAY') and q > 0 then
        target_key = wms_private.stock_key(p || jsonb_build_object('location', p->>'targetLocation'));
        select d.payload into target from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'stock' and wms_private.stock_key(d.payload) = target_key;
        if target is not null and not wms_private.stock_pickable(target) then
          raise exception 'Inbound tidak boleh bercampur stok rusak atau ditahan';
        end if;
      end if;

    elsif p->>'status' = 'RECEIVED' and (oldp is null or oldp->>'status' is distinct from 'RECEIVED') then
      has_transfer = true;
      if jsonb_typeof(p->'items') is distinct from 'array' or jsonb_array_length(p->'items') = 0 then
        raise exception 'Item transfer wajib diisi';
      end if;
      if upper(coalesce(p->>'sourceWarehouseId', 'WH-CENTRAL')) = upper(coalesce(p->>'targetWarehouseId', 'WH-CENTRAL')) then
        raise exception 'Gudang asal dan tujuan harus berbeda';
      end if;
      for item in select value from jsonb_array_elements(p->'items') loop
        if jsonb_typeof(item->'qty') is distinct from 'number' then
          raise exception 'Qty transfer harus bilangan bulat positif';
        end if;
        q = (item->>'qty')::numeric;
        if q <= 0 or q <> trunc(q) or q > 9007199254740991 then
          raise exception 'Qty transfer tidak valid';
        end if;
        k = wms_private.stock_key(item || jsonb_build_object('warehouseId', p->>'sourceWarehouseId', 'location', item->>'sourceLocation'));
        select count(*) into source_count from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'stock' and wms_private.stock_key(d.payload) = k;
        select d.payload into source from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'stock' and wms_private.stock_key(d.payload) = k;
        if source_count <> 1 or not coalesce(wms_private.stock_pickable(source), false) then
          raise exception 'Stok transfer asal tidak tersedia atau ditahan/rusak/kedaluwarsa';
        end if;
        expected = jsonb_set(expected, array[k], to_jsonb(coalesce((expected->>k)::numeric, 0) - q), true);
        if -((expected->>k)::numeric) > (source->>'qty')::numeric then
          raise exception 'Jumlah transfer melebihi stok asal';
        end if;
        target_key = wms_private.stock_key(item || jsonb_build_object('warehouseId', p->>'targetWarehouseId', 'location', coalesce(nullif(item->>'targetLocation', ''), 'RACK-INBOUND')));
        select d.payload into target from public.wms_documents d
          where d.branch_id = b and d.collection_name = 'stock' and wms_private.stock_key(d.payload) = target_key;
        if target is not null and not wms_private.stock_pickable(target) then
          raise exception 'Kondisi stok tujuan tidak boleh tercampur dengan stok tersedia';
        end if;
        select case when coalesce((j->>'merge')::boolean, false) then coalesce(target, '{}') || (j->'payload') else j->'payload' end into target
          from jsonb_array_elements(ups) j
          where j->>'collection_name' = 'stock' and wms_private.stock_key(j->'payload') = target_key;
        if target is null or not wms_private.stock_pickable(target) then
          raise exception 'Stok transfer tujuan wajib valid dan tersedia';
        end if;
        expected = jsonb_set(expected, array[target_key], to_jsonb(coalesce((expected->>target_key)::numeric, 0) + q), true);
      end loop;
    end if;
  end loop;

  if has_transfer then
    for i in select value from jsonb_array_elements(ups || dels) where value->>'collection_name' = 'stock' loop
      select payload into oldp from public.wms_documents
        where branch_id = b and collection_name = 'stock' and document_id = i->>'document_id';
      if oldp is not null then
        k = wms_private.stock_key(oldp);
        actual = jsonb_set(actual, array[k], to_jsonb(coalesce((actual->>k)::numeric, 0) - (oldp->>'qty')::numeric), true);
      end if;
      if i ? 'payload' then
        p = case when coalesce((i->>'merge')::boolean, false) then coalesce(oldp, '{}') || (i->'payload') else i->'payload' end;
        k = wms_private.stock_key(p);
        actual = jsonb_set(actual, array[k], to_jsonb(coalesce((actual->>k)::numeric, 0) + (p->>'qty')::numeric), true);
      end if;
    end loop;
    for k in select jsonb_object_keys(expected || actual) loop
      if coalesce((expected->>k)::numeric, 0) <> coalesce((actual->>k)::numeric, 0) then
        raise exception 'Mutasi stok tidak sesuai dokumen transfer';
      end if;
    end loop;
  end if;
end;
$$;


ALTER FUNCTION "wms_private"."validate_menu_audit_write"("b" "text", "ups" "jsonb", "dels" "jsonb") OWNER TO "postgres";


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
$$;


ALTER FUNCTION "wms_private"."validate_operational_write"("b" "text", "ups" "jsonb", "dels" "jsonb") OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."activity_events" (
    "id" bigint NOT NULL,
    "branch_id" "text" NOT NULL,
    "entity_type" "text" NOT NULL,
    "entity_id" "text" NOT NULL,
    "action" "text" NOT NULL,
    "actor_id" "uuid",
    "actor_name" "text",
    "before_data" "jsonb",
    "after_data" "jsonb",
    "reason" "text",
    "operation_id" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "id" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "branch_id" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "entity_type" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "entity_id" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "action" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "actor_id" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "actor_name" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "before_data" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "after_data" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "reason" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "operation_id" SET (pg_attver=705193160);
ALTER TABLE ONLY "public"."activity_events" ALTER COLUMN "created_at" SET (pg_attver=705193160);


ALTER TABLE "public"."activity_events" OWNER TO "postgres";


ALTER TABLE "public"."activity_events" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."activity_events_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE TABLE IF NOT EXISTS "public"."branch_backups" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "branch_id" "text" NOT NULL,
    "kind" "text" NOT NULL,
    "document_count" integer NOT NULL,
    "stock_qty" numeric NOT NULL,
    "sha256" "text" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "captured_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "storage_status" "text" DEFAULT 'CLOUD'::"text" NOT NULL
);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "id" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "branch_id" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "kind" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "document_count" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "stock_qty" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "sha256" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "created_by" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "created_at" SET (pg_attver=705330096);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "captured_at" SET (pg_attver=705601624);
ALTER TABLE ONLY "public"."branch_backups" ALTER COLUMN "storage_status" SET (pg_attver=705691424);


ALTER TABLE "public"."branch_backups" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."branch_transfers" (
    "id" "uuid" NOT NULL,
    "source_branch" "text" NOT NULL,
    "destination_branch" "text" NOT NULL,
    "status" "text" DEFAULT 'DRAFT'::"text" NOT NULL,
    "request_items" "jsonb" NOT NULL,
    "items" "jsonb" NOT NULL,
    "receipt" "jsonb",
    "notes" "text" DEFAULT ''::"text" NOT NULL,
    "receipt_notes" "text",
    "events" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "created_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "branch_transfers_check" CHECK (("source_branch" <> "destination_branch")),
    CONSTRAINT "branch_transfers_items_check" CHECK ((("jsonb_typeof"("items") = 'array'::"text") AND (("jsonb_array_length"("items") >= 1) AND ("jsonb_array_length"("items") <= 100)))),
    CONSTRAINT "branch_transfers_status_check" CHECK (("status" = ANY (ARRAY['DRAFT'::"text", 'SHIPPED'::"text", 'IN_TRANSIT'::"text", 'RECEIVED'::"text", 'CANCELLED'::"text"])))
);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "id" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "source_branch" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "destination_branch" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "status" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "request_items" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "items" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "receipt" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "notes" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "receipt_notes" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "events" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "created_by" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "created_at" SET (pg_attver=704900488);
ALTER TABLE ONLY "public"."branch_transfers" ALTER COLUMN "updated_at" SET (pg_attver=704900488);


ALTER TABLE "public"."branch_transfers" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."branches" (
    "id" "text" NOT NULL,
    "name" "text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "operation_type" "text" DEFAULT 'HYBRID'::"text" NOT NULL,
    "sender_name" "text" DEFAULT 'Development Sender'::"text" NOT NULL,
    "sender_phone" "text" DEFAULT '00000000'::"text" NOT NULL,
    CONSTRAINT "branches_id_check" CHECK (("id" ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'::"text")),
    CONSTRAINT "branches_name_check" CHECK ((("length"(TRIM(BOTH FROM "name")) >= 1) AND ("length"(TRIM(BOTH FROM "name")) <= 100))),
    CONSTRAINT "branches_operation_type_check" CHECK (("operation_type" = ANY (ARRAY['B2B'::"text", 'ONLINE'::"text", 'HYBRID'::"text"]))),
    CONSTRAINT "branches_sender_name_valid" CHECK ((("sender_name" = "btrim"("sender_name")) AND (("length"("sender_name") >= 1) AND ("length"("sender_name") <= 100)) AND ("sender_name" !~ '[[:cntrl:]]'::"text"))),
    CONSTRAINT "branches_sender_phone_valid" CHECK (("sender_phone" ~ '^[+]?[0-9]{8,20}$'::"text"))
);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "id" SET (pg_attver=184580440);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "name" SET (pg_attver=184580440);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "created_at" SET (pg_attver=184580440);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "operation_type" SET (pg_attver=184580440);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "sender_name" SET (pg_attver=704872552);
ALTER TABLE ONLY "public"."branches" ALTER COLUMN "sender_phone" SET (pg_attver=704880120);


ALTER TABLE "public"."branches" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."profiles" (
    "id" "uuid" NOT NULL,
    "email" "text" NOT NULL,
    "full_name" "text" DEFAULT ''::"text" NOT NULL,
    "role" "text" DEFAULT 'Viewer'::"text" NOT NULL,
    "is_active" boolean DEFAULT false NOT NULL,
    "branch_id" "text" DEFAULT 'CENTER'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "profiles_role_check" CHECK (("role" = ANY (ARRAY['Administrator'::"text", 'Admin'::"text", 'Picker'::"text", 'Packer'::"text", 'Shipping'::"text", 'Viewer'::"text", 'Operator Opname'::"text", 'Operator Inbound'::"text"])))
);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "id" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "email" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "full_name" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "role" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "is_active" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "branch_id" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "created_at" SET (pg_attver=184637752);
ALTER TABLE ONLY "public"."profiles" ALTER COLUMN "updated_at" SET (pg_attver=184637752);


ALTER TABLE "public"."profiles" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."shipping_manifests" (
    "manifest_id" "text" NOT NULL,
    "branch_id" "text" NOT NULL,
    "warehouse_id" "text" DEFAULT 'WH-CENTRAL'::"text" NOT NULL,
    "warehouse_name" "text" DEFAULT ''::"text" NOT NULL,
    "order_type" "text" NOT NULL,
    "courier_name" "text" NOT NULL,
    "sender_name" "text" DEFAULT ''::"text" NOT NULL,
    "driver_name" "text",
    "driver_phone" "text",
    "vehicle_plate" "text",
    "handed_over_by" "text" NOT NULL,
    "handed_over_by_id" "uuid",
    "handed_over_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "total_orders" integer DEFAULT 0 NOT NULL,
    "total_qty_pcs" numeric DEFAULT 0 NOT NULL,
    "order_references" "jsonb" DEFAULT '[]'::"jsonb" NOT NULL,
    "notes" "text",
    "status" "text" DEFAULT 'ACTIVE'::"text" NOT NULL,
    "cancelled_at" timestamp with time zone,
    "cancelled_by" "uuid",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "shipping_manifests_order_type_check" CHECK (("order_type" = ANY (ARRAY['B2B'::"text", 'ONLINE'::"text"]))),
    CONSTRAINT "shipping_manifests_status_check" CHECK (("status" = ANY (ARRAY['ACTIVE'::"text", 'CANCELLED'::"text"]))),
    CONSTRAINT "shipping_manifests_total_orders_check" CHECK (("total_orders" >= 0)),
    CONSTRAINT "shipping_manifests_total_qty_pcs_check" CHECK (("total_qty_pcs" >= (0)::numeric))
);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "manifest_id" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "branch_id" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "warehouse_id" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "warehouse_name" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "order_type" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "courier_name" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "sender_name" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "driver_name" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "driver_phone" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "vehicle_plate" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "handed_over_by" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "handed_over_by_id" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "handed_over_at" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "total_orders" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "total_qty_pcs" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "order_references" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "notes" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "status" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "cancelled_at" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "cancelled_by" SET (pg_attver=706122136);
ALTER TABLE ONLY "public"."shipping_manifests" ALTER COLUMN "created_at" SET (pg_attver=706122136);


ALTER TABLE "public"."shipping_manifests" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."stock_movements" (
    "id" bigint NOT NULL,
    "branch_id" "text" NOT NULL,
    "document_id" "text" NOT NULL,
    "sku_id" "text",
    "sku_name" "text",
    "location" "text",
    "expired_date" "text",
    "qty_before" numeric NOT NULL,
    "qty_after" numeric NOT NULL,
    "delta" numeric NOT NULL,
    "operation_id" "text" NOT NULL,
    "operation_type" "text" NOT NULL,
    "actor_id" "uuid",
    "actor_name" "text",
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "branch_id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "document_id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "sku_id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "sku_name" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "location" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "expired_date" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "qty_before" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "qty_after" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "delta" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "operation_id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "operation_type" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "actor_id" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "actor_name" SET (pg_attver=705052168);
ALTER TABLE ONLY "public"."stock_movements" ALTER COLUMN "created_at" SET (pg_attver=705052168);


ALTER TABLE "public"."stock_movements" OWNER TO "postgres";


ALTER TABLE "public"."stock_movements" ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME "public"."stock_movements_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);



CREATE SEQUENCE IF NOT EXISTS "wms_private"."document_revision_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


ALTER SEQUENCE "wms_private"."document_revision_seq" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "public"."wms_documents" (
    "collection_name" "text" NOT NULL,
    "document_id" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "updated_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "updated_by" "uuid" DEFAULT "auth"."uid"(),
    "branch_id" "text" DEFAULT 'CENTER'::"text" NOT NULL,
    "revision" bigint DEFAULT "nextval"('"wms_private"."document_revision_seq"'::"regclass") NOT NULL,
    CONSTRAINT "wms_documents_check" CHECK (((NOT ("payload" ? 'id'::"text")) OR (("payload" ->> 'id'::"text") = "document_id"))),
    CONSTRAINT "wms_documents_check1" CHECK ((("collection_name" <> 'stock'::"text") OR ("document_id" ~~ "like_escape"('SYSTEM\_%'::"text", '\'::"text")) OR (("jsonb_typeof"(("payload" -> 'skuId'::"text")) = 'string'::"text") AND (("length"(("payload" ->> 'skuId'::"text")) >= 1) AND ("length"(("payload" ->> 'skuId'::"text")) <= 128)) AND ("jsonb_typeof"(("payload" -> 'location'::"text")) = 'string'::"text") AND (("length"(("payload" ->> 'location'::"text")) >= 1) AND ("length"(("payload" ->> 'location'::"text")) <= 128)) AND ("jsonb_typeof"(("payload" -> 'qty'::"text")) = 'number'::"text") AND ((("payload" ->> 'qty'::"text"))::numeric >= (0)::numeric)))),
    CONSTRAINT "wms_documents_check2" CHECK ((("collection_name" <> 'orders'::"text") OR (("jsonb_typeof"(("payload" -> 'qty'::"text")) = 'number'::"text") AND ((("payload" ->> 'qty'::"text"))::numeric > (0)::numeric) AND (COALESCE(("payload" ->> 'status'::"text"), 'Pending'::"text") = ANY (ARRAY['Pending'::"text", 'Completed'::"text", 'Cancelled'::"text"]))))),
    CONSTRAINT "wms_documents_check3" CHECK ((("collection_name" <> 'logs'::"text") OR (("jsonb_typeof"(("payload" -> 'type'::"text")) = 'string'::"text") AND (("length"(("payload" ->> 'type'::"text")) >= 1) AND ("length"(("payload" ->> 'type'::"text")) <= 64)) AND ("jsonb_typeof"(("payload" -> 'qty'::"text")) = 'number'::"text") AND ((("payload" ->> 'qty'::"text"))::numeric >= (0)::numeric)))),
    CONSTRAINT "wms_documents_collection_name_check" CHECK (("collection_name" = ANY (ARRAY['stock'::"text", 'logs'::"text", 'orders'::"text", 'audits'::"text", 'catalog'::"text", 'returns'::"text", 'batches'::"text", 'warehouses'::"text", 'warehouse_transfers'::"text", 'inbound'::"text", 'settings'::"text"]))),
    CONSTRAINT "wms_documents_document_id_check" CHECK ((("length"("document_id") >= 1) AND ("length"("document_id") <= 160))),
    CONSTRAINT "wms_documents_payload_check" CHECK (("jsonb_typeof"("payload") = 'object'::"text"))
);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "collection_name" SET (pg_attver=704705544);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "document_id" SET (pg_attver=704705544);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "payload" SET (pg_attver=704705544);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "updated_at" SET (pg_attver=704705544);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "updated_by" SET (pg_attver=704705544);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "branch_id" SET (pg_attver=704810728);
ALTER TABLE ONLY "public"."wms_documents" ALTER COLUMN "revision" SET (pg_attver=705010480);


ALTER TABLE "public"."wms_documents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."admin_guard" (
    "singleton" boolean DEFAULT true NOT NULL,
    "active_count" integer NOT NULL,
    CONSTRAINT "admin_guard_active_count_check" CHECK (("active_count" >= 0)),
    CONSTRAINT "admin_guard_singleton_check" CHECK ("singleton")
);
ALTER TABLE ONLY "wms_private"."admin_guard" ALTER COLUMN "singleton" SET (pg_attver=705812952);
ALTER TABLE ONLY "wms_private"."admin_guard" ALTER COLUMN "active_count" SET (pg_attver=705812952);


ALTER TABLE "wms_private"."admin_guard" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."backup_payloads" (
    "id" "uuid" NOT NULL,
    "payload_text" "text" NOT NULL
);
ALTER TABLE ONLY "wms_private"."backup_payloads" ALTER COLUMN "id" SET (pg_attver=705369560);
ALTER TABLE ONLY "wms_private"."backup_payloads" ALTER COLUMN "payload_text" SET (pg_attver=705369560);


ALTER TABLE "wms_private"."backup_payloads" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."branch_deletion_parts" (
    "plan_id" "uuid" NOT NULL,
    "part_name" "text" NOT NULL,
    "ordinal" smallint NOT NULL,
    "sha256" "text" NOT NULL,
    "payload_text" "text" NOT NULL,
    "exported_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "branch_deletion_parts_ordinal_check" CHECK ((("ordinal" >= 1) AND ("ordinal" <= 4))),
    CONSTRAINT "branch_deletion_parts_part_name_check" CHECK (("part_name" = ANY (ARRAY['operational'::"text", 'audit'::"text", 'backups'::"text", 'requests'::"text"]))),
    CONSTRAINT "branch_deletion_parts_sha256_check" CHECK (("sha256" ~ '^[0-9a-f]{64}$'::"text"))
);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "plan_id" SET (pg_attver=706007312);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "part_name" SET (pg_attver=706007312);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "ordinal" SET (pg_attver=706007312);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "sha256" SET (pg_attver=706007312);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "payload_text" SET (pg_attver=706007312);
ALTER TABLE ONLY "wms_private"."branch_deletion_parts" ALTER COLUMN "exported_at" SET (pg_attver=706007312);


ALTER TABLE "wms_private"."branch_deletion_parts" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."branch_deletion_plans" (
    "id" "uuid" NOT NULL,
    "branch_id" "text" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "sha256" "text" NOT NULL,
    "payload_text" "text",
    "summary" "jsonb" NOT NULL,
    "status" "text" DEFAULT 'PREPARED'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "completed_at" timestamp with time zone,
    CONSTRAINT "branch_deletion_plans_status_check" CHECK (("status" = ANY (ARRAY['PREPARED'::"text", 'COMPLETED'::"text", 'CANCELLED'::"text", 'RESTORED'::"text"])))
);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "id" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "branch_id" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "actor_id" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "sha256" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "payload_text" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "summary" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "status" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "created_at" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "expires_at" SET (pg_attver=705837472);
ALTER TABLE ONLY "wms_private"."branch_deletion_plans" ALTER COLUMN "completed_at" SET (pg_attver=705837472);


ALTER TABLE "wms_private"."branch_deletion_plans" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."branch_restore_documents" (
    "plan_id" "uuid" NOT NULL,
    "branch_id" "text" NOT NULL,
    "collection_name" "text" NOT NULL,
    "document_id" "text" NOT NULL,
    "payload" "jsonb" NOT NULL,
    "row_data" "jsonb"
);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "plan_id" SET (pg_attver=705863192);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "branch_id" SET (pg_attver=705863192);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "collection_name" SET (pg_attver=705863192);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "document_id" SET (pg_attver=705863192);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "payload" SET (pg_attver=705863192);
ALTER TABLE ONLY "wms_private"."branch_restore_documents" ALTER COLUMN "row_data" SET (pg_attver=706042304);


ALTER TABLE "wms_private"."branch_restore_documents" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."period_archives" (
    "id" "uuid" DEFAULT "gen_random_uuid"() NOT NULL,
    "branch_id" "text" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "cutoff" timestamp with time zone NOT NULL,
    "backup_id" "uuid" NOT NULL,
    "state_hash" "text" NOT NULL,
    "status" "text" DEFAULT 'PREPARED'::"text" NOT NULL,
    "summary" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "period_archives_status_check" CHECK (("status" = ANY (ARRAY['PREPARED'::"text", 'COMPLETED'::"text", 'CANCELLED'::"text"])))
);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "id" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "branch_id" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "actor_id" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "cutoff" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "backup_id" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "state_hash" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "status" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "summary" SET (pg_attver=705699352);
ALTER TABLE ONLY "wms_private"."period_archives" ALTER COLUMN "created_at" SET (pg_attver=705699352);


ALTER TABLE "wms_private"."period_archives" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."stock_purge_plans" (
    "id" "uuid" NOT NULL,
    "branch_id" "text" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "session_id" "text" NOT NULL,
    "state_hash" "text" NOT NULL,
    "backup_id" "uuid" NOT NULL,
    "rows_count" integer NOT NULL,
    "qty" numeric NOT NULL,
    "reason" "text" NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "status" "text" DEFAULT 'PREPARED'::"text" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL,
    CONSTRAINT "stock_purge_plans_status_check" CHECK (("status" = ANY (ARRAY['PREPARED'::"text", 'COMPLETED'::"text", 'CANCELLED'::"text"])))
);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "id" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "branch_id" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "actor_id" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "session_id" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "state_hash" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "backup_id" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "rows_count" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "qty" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "reason" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "expires_at" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "status" SET (pg_attver=705611512);
ALTER TABLE ONLY "wms_private"."stock_purge_plans" ALTER COLUMN "created_at" SET (pg_attver=705611512);


ALTER TABLE "wms_private"."stock_purge_plans" OWNER TO "postgres";


CREATE TABLE IF NOT EXISTS "wms_private"."write_requests" (
    "id" "uuid" NOT NULL,
    "actor_id" "uuid" NOT NULL,
    "branch_id" "text" NOT NULL,
    "body" "jsonb" NOT NULL,
    "result" "jsonb" NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "id" SET (pg_attver=705097752);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "actor_id" SET (pg_attver=705097752);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "branch_id" SET (pg_attver=705097752);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "body" SET (pg_attver=705097752);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "result" SET (pg_attver=705097752);
ALTER TABLE ONLY "wms_private"."write_requests" ALTER COLUMN "created_at" SET (pg_attver=705097752);


ALTER TABLE "wms_private"."write_requests" OWNER TO "postgres";


ALTER TABLE ONLY "public"."activity_events"
    ADD CONSTRAINT "activity_events_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."branch_backups"
    ADD CONSTRAINT "branch_backups_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."branch_transfers"
    ADD CONSTRAINT "branch_transfers_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."branches"
    ADD CONSTRAINT "branches_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."delivery_proofs"
    ADD CONSTRAINT "delivery_proofs_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_email_key" UNIQUE ("email");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."shipping_manifests"
    ADD CONSTRAINT "shipping_manifests_pkey" PRIMARY KEY ("manifest_id");



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "public"."wms_documents"
    ADD CONSTRAINT "wms_documents_pkey" PRIMARY KEY ("branch_id", "collection_name", "document_id");



ALTER TABLE ONLY "wms_private"."admin_guard"
    ADD CONSTRAINT "admin_guard_pkey" PRIMARY KEY ("singleton");



ALTER TABLE ONLY "wms_private"."backup_payloads"
    ADD CONSTRAINT "backup_payloads_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "wms_private"."branch_deletion_parts"
    ADD CONSTRAINT "branch_deletion_parts_pkey" PRIMARY KEY ("plan_id", "part_name");



ALTER TABLE ONLY "wms_private"."branch_deletion_parts"
    ADD CONSTRAINT "branch_deletion_parts_plan_id_ordinal_key" UNIQUE ("plan_id", "ordinal");



ALTER TABLE ONLY "wms_private"."branch_deletion_plans"
    ADD CONSTRAINT "branch_deletion_plans_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "wms_private"."branch_restore_documents"
    ADD CONSTRAINT "branch_restore_documents_pkey" PRIMARY KEY ("plan_id", "branch_id", "collection_name", "document_id");



ALTER TABLE ONLY "wms_private"."period_archives"
    ADD CONSTRAINT "period_archives_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "wms_private"."stock_purge_plans"
    ADD CONSTRAINT "stock_purge_plans_pkey" PRIMARY KEY ("id");



ALTER TABLE ONLY "wms_private"."write_requests"
    ADD CONSTRAINT "write_requests_pkey" PRIMARY KEY ("id");



CREATE INDEX "activity_branch_time_idx" ON "public"."activity_events" USING "btree" ("branch_id", "created_at" DESC);



CREATE INDEX "activity_entity_idx" ON "public"."activity_events" USING "btree" ("entity_type", "entity_id");



CREATE INDEX "activity_events_actor_id_idx" ON "public"."activity_events" USING "btree" ("actor_id");



CREATE INDEX "activity_events_branch_id_idx" ON "public"."activity_events" USING "btree" ("branch_id");



CREATE INDEX "branch_backups_branch_time_idx" ON "public"."branch_backups" USING "btree" ("branch_id", "created_at" DESC);



CREATE INDEX "branch_backups_created_by_idx" ON "public"."branch_backups" USING "btree" ("created_by");



CREATE INDEX "branch_transfers_created_by_idx" ON "public"."branch_transfers" USING "btree" ("created_by");



CREATE INDEX "branch_transfers_destination_idx" ON "public"."branch_transfers" USING "btree" ("destination_branch", "created_at" DESC);



CREATE INDEX "branch_transfers_source_idx" ON "public"."branch_transfers" USING "btree" ("source_branch", "created_at" DESC);



CREATE UNIQUE INDEX "delivery_proofs_branch_ref_uidx" ON "public"."delivery_proofs" USING "btree" ("branch_id", "upper"("order_reference"));



CREATE INDEX "profiles_branch_idx" ON "public"."profiles" USING "btree" ("branch_id");



CREATE INDEX "shipping_manifests_branch_created_idx" ON "public"."shipping_manifests" USING "btree" ("branch_id", "created_at" DESC);



CREATE INDEX "shipping_manifests_cancelled_by_id_idx" ON "public"."shipping_manifests" USING "btree" ("cancelled_by");



CREATE INDEX "shipping_manifests_handed_over_by_id_idx" ON "public"."shipping_manifests" USING "btree" ("handed_over_by_id");



CREATE INDEX "stock_movements_actor_id_idx" ON "public"."stock_movements" USING "btree" ("actor_id");



CREATE INDEX "stock_movements_branch_id_idx" ON "public"."stock_movements" USING "btree" ("branch_id");



CREATE INDEX "stock_movements_branch_time_idx" ON "public"."stock_movements" USING "btree" ("branch_id", "created_at" DESC);



CREATE INDEX "stock_movements_operation_idx" ON "public"."stock_movements" USING "btree" ("operation_id");



CREATE INDEX "wms_documents_branch_id_idx" ON "public"."wms_documents" USING "btree" ("branch_id");



CREATE INDEX "wms_documents_branch_updated_idx" ON "public"."wms_documents" USING "btree" ("branch_id", "updated_at" DESC);



CREATE INDEX "wms_documents_collection_updated_idx" ON "public"."wms_documents" USING "btree" ("collection_name", "updated_at" DESC);



CREATE INDEX "wms_documents_updated_by_idx" ON "public"."wms_documents" USING "btree" ("updated_by");



CREATE INDEX "period_archives_actor_id_idx" ON "wms_private"."period_archives" USING "btree" ("actor_id");



CREATE INDEX "period_archives_backup_id_idx" ON "wms_private"."period_archives" USING "btree" ("backup_id");



CREATE INDEX "period_archives_branch_id_idx" ON "wms_private"."period_archives" USING "btree" ("branch_id");



CREATE INDEX "stock_purge_plans_actor_id_idx" ON "wms_private"."stock_purge_plans" USING "btree" ("actor_id");



CREATE INDEX "stock_purge_plans_backup_id_idx" ON "wms_private"."stock_purge_plans" USING "btree" ("backup_id");



CREATE INDEX "stock_purge_plans_branch_id_idx" ON "wms_private"."stock_purge_plans" USING "btree" ("branch_id");



CREATE INDEX "write_requests_branch_id_idx" ON "wms_private"."write_requests" USING "btree" ("branch_id");



CREATE OR REPLACE TRIGGER "audit_branch_transfers" AFTER INSERT OR UPDATE ON "public"."branch_transfers" FOR EACH ROW EXECUTE FUNCTION "wms_private"."audit_wms_change"();



CREATE OR REPLACE TRIGGER "audit_wms_branches" AFTER INSERT OR UPDATE ON "public"."branches" FOR EACH ROW EXECUTE FUNCTION "wms_private"."audit_wms_change"();



CREATE OR REPLACE TRIGGER "audit_wms_documents" AFTER INSERT OR DELETE OR UPDATE ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."audit_wms_change"();



CREATE OR REPLACE TRIGGER "audit_wms_profiles" AFTER INSERT OR DELETE OR UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "wms_private"."audit_wms_change"();



CREATE OR REPLACE TRIGGER "profiles_set_updated_at" BEFORE UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "public"."wms_set_updated_at"();



CREATE OR REPLACE TRIGGER "protect_last_administrator" BEFORE INSERT OR DELETE OR UPDATE ON "public"."profiles" FOR EACH ROW EXECUTE FUNCTION "wms_private"."protect_last_administrator"();



CREATE OR REPLACE TRIGGER "protect_transaction_history" BEFORE DELETE OR UPDATE ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."protect_transaction_history"();



CREATE OR REPLACE TRIGGER "stamp_order_completion" BEFORE INSERT OR UPDATE ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."stamp_order_completion"();



CREATE OR REPLACE TRIGGER "stock_movement_ledger" AFTER INSERT OR DELETE OR UPDATE ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."record_stock_movement"();



CREATE OR REPLACE TRIGGER "wms_document_revision" BEFORE INSERT OR UPDATE ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."document_revision"();



CREATE OR REPLACE TRIGGER "zz_restore_document_payload" BEFORE INSERT ON "public"."wms_documents" FOR EACH ROW EXECUTE FUNCTION "wms_private"."restore_document_payload"();



ALTER TABLE ONLY "public"."activity_events"
    ADD CONSTRAINT "activity_events_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."activity_events"
    ADD CONSTRAINT "activity_events_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."branch_backups"
    ADD CONSTRAINT "branch_backups_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."branch_backups"
    ADD CONSTRAINT "branch_backups_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."branch_transfers"
    ADD CONSTRAINT "branch_transfers_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."branch_transfers"
    ADD CONSTRAINT "branch_transfers_destination_branch_fkey" FOREIGN KEY ("destination_branch") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."branch_transfers"
    ADD CONSTRAINT "branch_transfers_source_branch_fkey" FOREIGN KEY ("source_branch") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."profiles"
    ADD CONSTRAINT "profiles_id_fkey" FOREIGN KEY ("id") REFERENCES "auth"."users"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."shipping_manifests"
    ADD CONSTRAINT "shipping_manifests_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "public"."shipping_manifests"
    ADD CONSTRAINT "shipping_manifests_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."shipping_manifests"
    ADD CONSTRAINT "shipping_manifests_handed_over_by_id_fkey" FOREIGN KEY ("handed_over_by_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "public"."stock_movements"
    ADD CONSTRAINT "stock_movements_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."wms_documents"
    ADD CONSTRAINT "wms_documents_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "public"."wms_documents"
    ADD CONSTRAINT "wms_documents_updated_by_fkey" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE SET NULL;



ALTER TABLE ONLY "wms_private"."backup_payloads"
    ADD CONSTRAINT "backup_payloads_id_fkey" FOREIGN KEY ("id") REFERENCES "public"."branch_backups"("id");



ALTER TABLE ONLY "wms_private"."branch_deletion_parts"
    ADD CONSTRAINT "branch_deletion_parts_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "wms_private"."branch_deletion_plans"("id") ON DELETE CASCADE;



ALTER TABLE ONLY "wms_private"."period_archives"
    ADD CONSTRAINT "period_archives_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "wms_private"."period_archives"
    ADD CONSTRAINT "period_archives_backup_id_fkey" FOREIGN KEY ("backup_id") REFERENCES "public"."branch_backups"("id");



ALTER TABLE ONLY "wms_private"."period_archives"
    ADD CONSTRAINT "period_archives_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



ALTER TABLE ONLY "wms_private"."stock_purge_plans"
    ADD CONSTRAINT "stock_purge_plans_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "auth"."users"("id");



ALTER TABLE ONLY "wms_private"."stock_purge_plans"
    ADD CONSTRAINT "stock_purge_plans_backup_id_fkey" FOREIGN KEY ("backup_id") REFERENCES "public"."branch_backups"("id");



ALTER TABLE ONLY "wms_private"."stock_purge_plans"
    ADD CONSTRAINT "stock_purge_plans_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id");



CREATE POLICY "activity_admin_read" ON "public"."activity_events" FOR SELECT TO "authenticated" USING (("public"."wms_is_admin"() AND "wms_private"."can_access_branch"("branch_id")));



ALTER TABLE "public"."activity_events" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "public"."branch_backups" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "branch_backups_admin_read" ON "public"."branch_backups" FOR SELECT TO "authenticated" USING (("public"."wms_is_admin"() AND "wms_private"."can_access_branch"("branch_id")));



ALTER TABLE "public"."branch_transfers" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "branch_transfers_read" ON "public"."branch_transfers" FOR SELECT TO "authenticated" USING (("wms_private"."can_access_branch"("source_branch") OR "wms_private"."can_access_branch"("destination_branch")));



ALTER TABLE "public"."branches" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "branches_create" ON "public"."branches" FOR INSERT TO "authenticated" WITH CHECK ("wms_private"."is_hq"());



CREATE POLICY "branches_read" ON "public"."branches" FOR SELECT TO "authenticated" USING (("wms_private"."can_access_branch"("id") OR ( SELECT "wms_private"."is_inventory_viewer"() AS "is_inventory_viewer")));



CREATE POLICY "branches_update" ON "public"."branches" FOR UPDATE TO "authenticated" USING ("wms_private"."is_hq"()) WITH CHECK ("wms_private"."is_hq"());



ALTER TABLE "public"."delivery_proofs" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "delivery_proofs_read" ON "public"."delivery_proofs" FOR SELECT TO "authenticated" USING ("wms_private"."can_access_branch"("branch_id"));



CREATE POLICY "documents_operator_inbound_read" ON "public"."wms_documents" AS RESTRICTIVE FOR SELECT TO "authenticated" USING (((( SELECT "public"."wms_current_role"() AS "wms_current_role") IS DISTINCT FROM 'Operator Inbound'::"text") OR ("collection_name" = ANY (ARRAY['inbound'::"text", 'stock'::"text", 'warehouses'::"text", 'catalog'::"text", 'logs'::"text"]))));



CREATE POLICY "documents_shipping_read" ON "public"."wms_documents" AS RESTRICTIVE FOR SELECT TO "authenticated" USING (((( SELECT "public"."wms_current_role"() AS "wms_current_role") IS DISTINCT FROM 'Shipping'::"text") OR ("collection_name" = ANY (ARRAY['orders'::"text", 'warehouses'::"text", 'settings'::"text"]))));



CREATE POLICY "documents_stock_count_operator_read" ON "public"."wms_documents" AS RESTRICTIVE FOR SELECT TO "authenticated" USING (((( SELECT "public"."wms_current_role"() AS "wms_current_role") IS DISTINCT FROM 'Operator Opname'::"text") OR ("collection_name" = ANY (ARRAY['stock'::"text", 'warehouses'::"text", 'catalog'::"text"])) OR (("collection_name" = 'audits'::"text") AND (("payload" ->> 'countOperatorId'::"text") = (( SELECT "auth"."uid"() AS "uid"))::"text"))));



CREATE POLICY "documents_webhook_secret_admin_read" ON "public"."wms_documents" AS RESTRICTIVE FOR SELECT TO "authenticated" USING (((NOT (("collection_name" = 'settings'::"text") AND ("document_id" = 'marketplace_webhook_config'::"text"))) OR ( SELECT "public"."wms_is_admin"() AS "wms_is_admin")));



ALTER TABLE "public"."profiles" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "profiles_read_own_or_admin" ON "public"."profiles" FOR SELECT TO "authenticated" USING ((("id" = ( SELECT "auth"."uid"() AS "uid")) OR ( SELECT "wms_private"."is_hq"() AS "is_hq") OR (( SELECT "public"."wms_is_admin"() AS "wms_is_admin") AND "wms_private"."can_access_branch"("branch_id"))));



ALTER TABLE "public"."shipping_manifests" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "shipping_manifests_read" ON "public"."shipping_manifests" FOR SELECT TO "authenticated" USING ((( SELECT "wms_private"."can_access_branch"("shipping_manifests"."branch_id") AS "can_access_branch") AND (( SELECT "public"."wms_current_role"() AS "wms_current_role") = ANY (ARRAY['Administrator'::"text", 'Admin'::"text", 'Shipping'::"text", 'Viewer'::"text"]))));



ALTER TABLE "public"."stock_movements" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "stock_movements_read" ON "public"."stock_movements" FOR SELECT TO "authenticated" USING ("wms_private"."can_access_branch"("branch_id"));



ALTER TABLE "public"."wms_documents" ENABLE ROW LEVEL SECURITY;


CREATE POLICY "wms_documents_delete_operator" ON "public"."wms_documents" FOR DELETE TO "authenticated" USING ((( SELECT "public"."wms_can_operate"() AS "wms_can_operate") AND "wms_private"."can_access_branch"("branch_id")));



CREATE POLICY "wms_documents_insert_operator" ON "public"."wms_documents" FOR INSERT TO "authenticated" WITH CHECK ((( SELECT "public"."wms_can_operate"() AS "wms_can_operate") AND "wms_private"."can_access_branch"("branch_id")));



CREATE POLICY "wms_documents_read_authenticated" ON "public"."wms_documents" FOR SELECT TO "authenticated" USING (("wms_private"."can_access_branch"("branch_id") OR (("collection_name" = ANY (ARRAY['stock'::"text", 'warehouses'::"text", 'catalog'::"text"])) AND ( SELECT "wms_private"."is_inventory_viewer"() AS "is_inventory_viewer"))));



CREATE POLICY "wms_documents_update_operator" ON "public"."wms_documents" FOR UPDATE TO "authenticated" USING ((( SELECT "public"."wms_can_operate"() AS "wms_can_operate") AND "wms_private"."can_access_branch"("branch_id"))) WITH CHECK ((( SELECT "public"."wms_can_operate"() AS "wms_can_operate") AND "wms_private"."can_access_branch"("branch_id")));



ALTER TABLE "wms_private"."admin_guard" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."backup_payloads" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."branch_deletion_parts" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."branch_deletion_plans" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."branch_restore_documents" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."period_archives" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."stock_purge_plans" ENABLE ROW LEVEL SECURITY;


ALTER TABLE "wms_private"."write_requests" ENABLE ROW LEVEL SECURITY;




ALTER PUBLICATION "supabase_realtime" OWNER TO "postgres";






ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."profiles";



ALTER PUBLICATION "supabase_realtime" ADD TABLE ONLY "public"."wms_documents";






GRANT USAGE ON SCHEMA "public" TO "postgres";
GRANT USAGE ON SCHEMA "public" TO "anon";
GRANT USAGE ON SCHEMA "public" TO "authenticated";
GRANT USAGE ON SCHEMA "public" TO "service_role";



GRANT USAGE ON SCHEMA "wms_private" TO "authenticated";











































































































































































REVOKE ALL ON FUNCTION "public"."admin_manage_user"("body" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."admin_manage_user"("body" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."apply_wms_batch"("p_upserts" "jsonb", "p_deletes" "jsonb", "p_branch_id" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."assign_order_types"("p_request_id" "uuid", "p_branch_id" "text", "p_assignments" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."assign_order_types"("p_request_id" "uuid", "p_branch_id" "text", "p_assignments" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."branch_transfer_directory"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."branch_transfer_directory"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."commit_shipping_manifest"("p_request_id" "uuid", "p_branch_id" "text", "p_order_refs" "text"[], "p_manifest" "jsonb", "p_action" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."commit_shipping_manifest"("p_request_id" "uuid", "p_branch_id" "text", "p_order_refs" "text"[], "p_manifest" "jsonb", "p_action" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."delete_item_count"("p_branch" "text", "p_id" "uuid", "p_state" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_item_count"("p_branch" "text", "p_id" "uuid", "p_state" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."delete_item_counts"("p_branch" "text", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."delete_item_counts"("p_branch" "text", "p_items" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."delete_wms_branch"("p_branch_id" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."marketplace_order_webhook"("payload" "jsonb", "p_secret" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."marketplace_order_webhook"("payload" "jsonb", "p_secret" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."reconcile_item_count"("p_branch" "text", "p_id" "uuid", "p_sku" "text", "p_note" "text") FROM PUBLIC;



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."delivery_proofs" TO "service_role";
GRANT SELECT ON TABLE "public"."delivery_proofs" TO "authenticated";



REVOKE ALL ON FUNCTION "public"."record_delivery_proof"("p_branch_id" "text", "p_order_reference" "text", "p_received_by" "text", "p_received_at" timestamp with time zone, "p_notes" "text", "p_photo_path" "text", "p_signature_path" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."record_delivery_proof"("p_branch_id" "text", "p_order_reference" "text", "p_received_by" "text", "p_received_at" timestamp with time zone, "p_notes" "text", "p_photo_path" "text", "p_signature_path" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."save_branch"("p_id" "text", "p_name" "text", "p_operation_type" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_branch"("p_id" "text", "p_name" "text", "p_operation_type" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."save_marketplace_webhook_secret"("p_branch_id" "text", "p_secret" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."save_marketplace_webhook_secret"("p_branch_id" "text", "p_secret" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."submit_item_count"("p_branch" "text", "p_entry" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."submit_item_count"("p_branch" "text", "p_entry" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."submit_operator_stock_count"("p_branch" "text", "p_records" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."submit_operator_stock_count"("p_branch" "text", "p_records" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "public"."wms_can_operate"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."wms_can_operate"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."wms_create_profile_for_auth_user"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "public"."wms_current_role"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."wms_current_role"() TO "authenticated";



REVOKE ALL ON FUNCTION "public"."wms_is_admin"() FROM PUBLIC;
GRANT ALL ON FUNCTION "public"."wms_is_admin"() TO "authenticated";












REVOKE ALL ON FUNCTION "wms_private"."archive_document_keys"("b" "text", "c" timestamp with time zone) FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."archive_state"("b" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."audit_wms_change"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."backup_all_branches"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."branch_backup_action"("p_action" "text", "p_branch_id" "text", "p_backup_id" "uuid", "p_token" "text", "p_reason" "text", "p_file" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."branch_deletion_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_deletion_action_v2"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_deletion_snapshot"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_directory"() FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."branch_directory"() TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."branch_part_audit"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_part_backups"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_part_operational"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_part_requests"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."branch_transfer_action"("p_id" "uuid", "p_action" "text", "p_source" "text", "p_destination" "text", "p_items" "jsonb", "p_notes" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."can_access_branch"("target" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."can_access_branch"("target" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."cancel_wms_orders"("p_branch_id" "text", "p_items" "jsonb", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."capture_branch_backup"("p_branch" "text", "p_kind" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."commit_wms_write"("p_request_id" "uuid", "p_branch_id" "text", "p_upserts" "jsonb", "p_deletes" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."dashboard_expiry_date"("raw" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."document_revision"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."hq_dashboard"("p_low_stock" integer, "p_near_days" integer, "p_branch_id" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."import_wms_orders"("p_request_id" "uuid", "p_branch_id" "text", "p_warehouse_id" "text", "p_items" "jsonb") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."inbound_accepted_qty"("p" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."is_hq"() FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."is_hq"() TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."is_inventory_viewer"() FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."is_inventory_viewer"() TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."operational_state_hash"("p_branch" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."order_deducted"("p" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."period_archive_action"("p_action" "text", "p_branch" "text", "p_cutoff" timestamp with time zone, "p_id" "uuid", "p_sha" "text", "p_confirmation" "text", "p_reason" "text") TO "authenticated";



GRANT ALL ON FUNCTION "wms_private"."process_return_qc"("p_request_id" "uuid", "p_branch_id" "text", "p_case_id" "text", "p_decision" "text", "p_notes" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."protect_last_administrator"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."protect_transaction_history"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."recent_password_auth"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."record_stock_movement"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."restore_deleted_branch"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."restore_deleted_branch_v2"("p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text", "p_file" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."restore_document_payload"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."stamp_order_completion"() FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."stock_key"("p" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."stock_key_no_warehouse"("p" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."stock_pickable"("p" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") FROM PUBLIC;
GRANT ALL ON FUNCTION "wms_private"."stock_purge_action"("p_action" "text", "p_branch_id" "text", "p_plan_id" "uuid", "p_confirmation" "text", "p_reason" "text") TO "authenticated";



REVOKE ALL ON FUNCTION "wms_private"."transfer_expired_date"("value" "text") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."validate_menu_audit_write"("b" "text", "ups" "jsonb", "dels" "jsonb") FROM PUBLIC;



REVOKE ALL ON FUNCTION "wms_private"."validate_operational_write"("b" "text", "ups" "jsonb", "dels" "jsonb") FROM PUBLIC;















GRANT ALL ON TABLE "public"."activity_events" TO "service_role";
GRANT SELECT ON TABLE "public"."activity_events" TO "authenticated";



GRANT SELECT,USAGE ON SEQUENCE "public"."activity_events_id_seq" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."branch_backups" TO "service_role";
GRANT SELECT ON TABLE "public"."branch_backups" TO "authenticated";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."branch_transfers" TO "service_role";
GRANT SELECT ON TABLE "public"."branch_transfers" TO "authenticated";



GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE "public"."branches" TO "service_role";
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."branches" TO "authenticated";



GRANT SELECT,INSERT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE "public"."profiles" TO "service_role";
GRANT SELECT ON TABLE "public"."profiles" TO "authenticated";



GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."shipping_manifests" TO "authenticated";
GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."shipping_manifests" TO "service_role";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."stock_movements" TO "service_role";
GRANT SELECT ON TABLE "public"."stock_movements" TO "authenticated";



GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE "public"."wms_documents" TO "service_role";
GRANT SELECT ON TABLE "public"."wms_documents" TO "authenticated";









ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON SEQUENCES TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON FUNCTIONS TO "postgres";






ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT ALL ON TABLES TO "postgres";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "anon";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "authenticated";
ALTER DEFAULT PRIVILEGES FOR ROLE "postgres" IN SCHEMA "public" GRANT REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLES TO "service_role";































