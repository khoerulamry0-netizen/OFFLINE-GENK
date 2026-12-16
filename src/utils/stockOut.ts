import type { StockItem } from '../types';
import { getCanonicalStockId, getStockStatus, isStockPickable } from './calculations';

/** Pengeluaran Stok Non-Jual: stock leaving the warehouse without a sales order (Urban, Damage, Karantina, Expired...). */
export const STOCK_OUT_REASONS = [
  { id: 'PEMUSNAHAN', label: 'Pemusnahan / Dibuang' },
  { id: 'RETUR_SUPPLIER', label: 'Retur ke Supplier / Principal' },
  { id: 'SAMPEL', label: 'Sampel / Promosi / Tester' },
  { id: 'INTERNAL', label: 'Pemakaian Internal' },
  { id: 'LAINNYA', label: 'Lainnya' },
] as const;
export type StockOutReason = typeof STOCK_OUT_REASONS[number]['id'];

export interface StockOutLine {
  stockId: string;
  skuId: string;
  skuName: string;
  brand?: string;
  location: string;
  expiredDate: string;
  productionCode?: string;
  warehouseId: string;
  condition: string;
  qty: number;
}

export interface StockOutDocument {
  id: string;
  documentNumber: string;
  timestamp: string;
  reason: StockOutReason;
  recipient: string;
  referenceNumber: string;
  notes: string;
  user: string;
  items: StockOutLine[];
  totalQty: number;
}

export interface StockOutRequest {
  reason: StockOutReason;
  recipient: string;
  referenceNumber: string;
  notes: string;
  lines: { stockId: string; qty: number }[];
}

export const reasonLabel = (reason: string) => STOCK_OUT_REASONS.find(r => r.id === reason)?.label || reason;

/** Condition shown to the user: Damage / Expired / Karantina from status, otherwise Urban / Ditahan for blocked locations, else Baik. */
export function stockOutCondition(item: Pick<StockItem, 'expiredDate' | 'status' | 'location'>): string {
  const status = getStockStatus(item);
  if (['Damage', 'Expired', 'Karantina'].includes(status)) return status;
  if (/urban/i.test(item.location || '')) return 'Urban';
  return isStockPickable(item) ? 'Baik' : 'Ditahan';
}

/** "SOUT/2026/12/16-0007": per-day running number based on documents already issued that day. */
export function nextStockOutNumber(existing: Pick<StockOutDocument, 'documentNumber'>[], now: Date): string {
  const wib = new Date(now.getTime() + 7 * 3600 * 1000);
  const prefix = `SOUT/${wib.getUTCFullYear()}/${String(wib.getUTCMonth() + 1).padStart(2, '0')}/${String(wib.getUTCDate()).padStart(2, '0')}-`;
  const used = existing
    .map(d => d.documentNumber || '')
    .filter(n => n.startsWith(prefix))
    .map(n => Number(n.slice(prefix.length)) || 0);
  return prefix + String((used.length ? Math.max(...used) : 0) + 1).padStart(4, '0');
}

export const canonicalStockId = (item: StockItem) =>
  getCanonicalStockId(item.skuId, item.expiredDate, item.location, item.warehouseId || 'WH-CENTRAL', item.productionCode);

/**
 * Validates a stock-out request against current stock. Qty reserved by pending orders on the same lot
 * cannot leave. Returns the new qty per stock row, or an error message.
 */
export function planStockOut(
  stock: StockItem[],
  request: Pick<StockOutRequest, 'lines' | 'recipient' | 'reason'>,
  lockedQtyOf: (canonicalId: string) => number,
): { ok: true; rows: { item: StockItem; qty: number; remaining: number }[] } | { ok: false; error: string } {
  if (!STOCK_OUT_REASONS.some(r => r.id === request.reason)) return { ok: false, error: 'Pilih alasan pengeluaran.' };
  if (!request.recipient.trim()) return { ok: false, error: 'Isi penerima / pihak yang menerima barang (contoh: Supplier, Vendor Pemusnahan, Tim Marketing).' };
  const totals = new Map<string, number>();
  for (const line of request.lines) {
    if (!Number.isSafeInteger(line.qty) || line.qty <= 0) return { ok: false, error: 'Qty keluar harus bilangan bulat lebih dari 0.' };
    totals.set(line.stockId, (totals.get(line.stockId) || 0) + line.qty);
  }
  if (!totals.size) return { ok: false, error: 'Pilih minimal 1 baris stok yang akan dikeluarkan.' };
  const rows: { item: StockItem; qty: number; remaining: number }[] = [];
  for (const [stockId, qty] of totals) {
    const item = stock.find(s => s.id === stockId);
    if (!item) return { ok: false, error: 'Stok yang dipilih sudah berubah atau tidak ditemukan. Muat ulang lalu pilih lagi.' };
    const free = item.qty - Math.max(0, lockedQtyOf(canonicalStockId(item)));
    if (qty > free) {
      return { ok: false, error: `${item.skuId} di ${item.location}: qty keluar ${qty} melebihi stok yang bisa dikeluarkan (${Math.max(0, free)} pcs${free < item.qty ? `, ${item.qty - free} pcs terikat order berjalan` : ''}).` };
    }
    rows.push({ item, qty, remaining: item.qty - qty });
  }
  return { ok: true, rows };
}

/** Excel rows: one row per item line. */
export function stockOutExportRows(documents: StockOutDocument[]) {
  return documents.flatMap(d => d.items.map(item => ({
    'No Dokumen': d.documentNumber,
    'Tanggal': new Date(d.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }),
    'Alasan': reasonLabel(d.reason),
    'Penerima': d.recipient,
    'No Referensi': d.referenceNumber,
    'SKU': item.skuId,
    'Nama Barang': item.skuName,
    'Brand': item.brand || '',
    'Lokasi Asal': item.location,
    'Kondisi': item.condition,
    'ED': item.expiredDate,
    'Kode Produksi': item.productionCode || '',
    'Qty Keluar': item.qty,
    'Catatan': d.notes,
    'Dibuat Oleh': d.user,
  })));
}
