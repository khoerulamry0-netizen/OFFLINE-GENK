begin;

-- Allow Viewer role to read all operational collections (orders, inbound, audits,
-- returns, logs, transfers, stock, warehouses, catalog) across branches in read-only
-- mode. All write policies (wms_can_operate, commit_wms_write, operator RPCs) remain
-- strictly closed for Viewer.
alter policy wms_documents_read_authenticated on public.wms_documents
using (
  wms_private.can_access_branch(branch_id)
  or (select wms_private.is_inventory_viewer())
);

commit;
