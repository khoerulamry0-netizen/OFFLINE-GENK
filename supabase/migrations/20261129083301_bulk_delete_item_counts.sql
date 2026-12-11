begin;
create function public.delete_item_counts(p_branch text, p_items jsonb)
returns void language plpgsql security invoker set search_path = ''
as $$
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
revoke all on function public.delete_item_counts(text,jsonb) from public, anon;
grant execute on function public.delete_item_counts(text,jsonb) to authenticated;
commit;
