-- Supplement after schema.sql: pieces that live outside the public/wms_private dump.
-- Mirrors TKS production as read on 2026-12-11. Run ONLY against the NEW project.

-- 1. Extensions used by the schema / daily backup
create extension if not exists pg_cron;

-- 2. Auto-create a profile (role Viewer) for every new auth user
drop trigger if exists on_auth_user_created_wms on auth.users;
create trigger on_auth_user_created_wms
  after insert on auth.users
  for each row execute function public.wms_create_profile_for_auth_user();

-- 3. Last-administrator guard singleton (starts at 0; first promoted admin makes it 1)
insert into wms_private.admin_guard (singleton, active_count)
values (true, 0)
on conflict (singleton) do nothing;

-- 4. Default branch (the app falls back to 'CENTER')
insert into public.branches (id, name)
values ('CENTER', 'OFFLINE DIVISION')
on conflict (id) do nothing;

-- 5. Private bucket for proof-of-delivery photos/signatures
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('delivery-proofs', 'delivery-proofs', false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists delivery_proofs_object_insert on storage.objects;
create policy delivery_proofs_object_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and coalesce(public.wms_current_role() = any (array['Administrator','Admin','Shipping']), false)
    and wms_private.can_access_branch((storage.foldername(name))[1])
  );

drop policy if exists delivery_proofs_object_read on storage.objects;
create policy delivery_proofs_object_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'delivery-proofs'
    and wms_private.can_access_branch((storage.foldername(name))[1])
  );

-- 6. Daily backup job (12:00 UTC = 19:00 WIB), same as TKS
select cron.schedule('wms-daily-backup', '0 12 * * *', 'select wms_private.backup_all_branches();');
