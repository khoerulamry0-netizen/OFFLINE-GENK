begin;
create function public.delete_item_count(p_branch text, p_id uuid, p_state text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid()
      and is_active and role in ('Admin', 'Administrator'))
      or wms_private.can_access_branch(p_branch) is not true then
    raise exception 'Hanya admin cabang dapat menghapus hasil hitung';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('write-branch:' || p_branch, 0));
  delete from public.wms_documents
  where branch_id = p_branch and collection_name = 'audits' and document_id = p_id::text
    and p_state in ('PENDING', 'RECONCILED') and payload#>>'{itemCount,state}' = p_state;
  if not found then
    raise exception 'Hasil hitung telah berubah atau sudah dihapus. Muat ulang daftar.';
  end if;
end;
$$;
revoke all on function public.delete_item_count(text, uuid, text) from public, anon;
grant execute on function public.delete_item_count(text, uuid, text) to authenticated;
commit;
