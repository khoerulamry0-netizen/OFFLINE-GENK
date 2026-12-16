-- WMS baru: lindungi dokumen Pengeluaran Stok Non-Jual (collection 'stock_out').
-- Jalankan SETELAH 10_stock_out_collection.sql. Aman dijalankan ulang (create or replace).
-- Sama dengan TKS supabase/migrations/20261216110000_protect_stock_out.sql; fungsi dasarnya identik
-- dengan 01_schema.sql, hanya ditambah aturan stock_out.

create or replace function wms_private.protect_transaction_history()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
begin
 if tg_op='DELETE' and current_setting('wms.operation_type',true)='PERIOD_ARCHIVE' and current_user='postgres' then return old;end if;
 if old.collection_name='orders' then
  if tg_op='DELETE' then raise exception 'Riwayat order tidak boleh dihapus. Gunakan pembatalan beralasan';end if;
  if old.payload->>'status'='Cancelled' and new.payload is distinct from old.payload then raise exception 'Order yang dibatalkan tidak dapat diubah atau dibuka kembali';end if;
  if new.payload->>'status'='Cancelled' and old.payload->>'status' is distinct from 'Cancelled' and current_setting('wms.operation_type',true) is distinct from 'ORDER_CANCELLATION' then raise exception 'Gunakan pembatalan order resmi';end if;
 end if;
 if old.collection_name='logs' and (tg_op='DELETE' or new.payload is distinct from old.payload) then raise exception 'Riwayat mutasi tidak boleh diubah atau dihapus. Buat koreksi baru';end if;
 if old.collection_name='stock_out' and (tg_op='DELETE' or new.payload is distinct from old.payload) then raise exception 'Dokumen pengeluaran stok non-jual tidak boleh diubah atau dihapus. Buat koreksi stok baru';end if;
 if tg_op='DELETE' then return old;end if;return new;
end;$function$;
