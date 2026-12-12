-- OFFLINE DIVISION WMS: Viewer may read order history (orders, batches) and inbound
-- history of every branch, besides stock/warehouses/catalog. Read only.
-- Run after 01-06. Safe to run again.

drop policy if exists "wms_documents_read_authenticated" on public.wms_documents;

create policy "wms_documents_read_authenticated" on public.wms_documents
  for select to authenticated
  using (
    wms_private.can_access_branch(branch_id)
    or (
      collection_name = any (array['stock', 'warehouses', 'catalog', 'orders', 'batches', 'inbound'])
      and (select wms_private.is_inventory_viewer())
    )
  );
