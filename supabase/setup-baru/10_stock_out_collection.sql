-- Pengeluaran Stok Non-Jual: documents are stored in wms_documents collection 'stock_out'.
-- Adds 'stock_out' to the allowed collection names. Idempotent.
alter table public.wms_documents drop constraint if exists wms_documents_collection_name_check;
alter table public.wms_documents add constraint wms_documents_collection_name_check check (collection_name = any (array[
  'stock', 'logs', 'orders', 'audits', 'catalog', 'returns', 'batches', 'warehouses', 'warehouse_transfers', 'inbound', 'settings', 'stock_out'
]::text[]));
