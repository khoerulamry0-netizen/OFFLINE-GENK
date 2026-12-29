-- SQL 15: tutup jalur tulis langsung ke wms_documents.
-- Semua simpan data harus lewat fungsi server (commit_wms_write dkk.) yang memeriksa peran, versi data, dan mutasi stok.
-- Aman dijalankan berulang.
revoke insert, update, delete, truncate on public.wms_documents from authenticated, anon;
