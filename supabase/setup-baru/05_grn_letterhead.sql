-- OFFLINE DIVISION WMS: GRN letterhead (Kop GRN) setting.
-- The letterhead is stored in public.wms_documents as collection 'settings',
-- document 'grn_letterhead' (written by Admin from the "Kop GRN" menu).
-- Operator Inbound prints GRNs, so it may read that one settings document.
-- Run after 01-04. Safe to run again.

drop policy if exists "documents_operator_inbound_read" on public.wms_documents;

create policy "documents_operator_inbound_read" on public.wms_documents
  as restrictive for select to authenticated
  using (
    ((select public.wms_current_role()) is distinct from 'Operator Inbound')
    or collection_name = any (array['inbound', 'stock', 'warehouses', 'catalog', 'logs'])
    or (collection_name = 'settings' and document_id = 'grn_letterhead')
  );
