import { branchTransferReference } from './branchTransferOrders';

export interface TransferRecord {
  id: string; source_branch: string; destination_branch: string; status: string; notes?: string | null; receipt_notes?: string | null;
  items: Array<{ stock_id: string; qty: number; stock: any }>;
  receipt?: Array<{ good: number; damaged: number; location: string }> | null;
  events: Array<{ status: string; at: string; name: string; notes?: string }>;
  created_at: string; picking_reference?: string | null;
}

export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Dibuat', PICKING: 'Picking & packing', SHIPPED: 'Dikirim', IN_TRANSIT: 'Dalam perjalanan', RECEIVED: 'Diterima', CANCELLED: 'Dibatalkan',
};
export type TransferDirection = 'ALL' | 'OUT' | 'IN';
export interface TransferFilter { direction: TransferDirection; status: string; search: string }

/** "26/12/2026 09:15" in WIB, or '' when there is no time. */
export function wibTime(at?: string | null): string {
  const ms = Date.parse(at || '');
  if (!Number.isFinite(ms)) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(ms).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

export const transferNumber = (t: TransferRecord) => t.picking_reference || branchTransferReference(t.id);
const eventOf = (t: TransferRecord, status: string) => [...(t.events || [])].reverse().find(e => e.status === status);

/** Good/damaged/missing are only known once the destination has confirmed the receipt. */
export function transferTotals(t: TransferRecord) {
  const sent = t.items.reduce((n, i) => n + Number(i.qty), 0);
  if (t.status !== 'RECEIVED' || !t.receipt) return { sent, good: null, damaged: null, missing: null };
  const good = t.receipt.reduce((n, r) => n + Number(r.good || 0), 0);
  const damaged = t.receipt.reduce((n, r) => n + Number(r.damaged || 0), 0);
  return { sent, good, damaged, missing: sent - good - damaged };
}

export function filterTransfers(list: TransferRecord[], branch: string, filter: TransferFilter): TransferRecord[] {
  const words = filter.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter(t => {
    if (filter.direction === 'OUT' && t.source_branch !== branch) return false;
    if (filter.direction === 'IN' && t.destination_branch !== branch) return false;
    if (filter.status && t.status !== filter.status) return false;
    if (!words.length) return true;
    const text = [transferNumber(t), t.id, t.source_branch, t.destination_branch, t.notes, t.receipt_notes,
      ...t.items.flatMap(i => [i.stock?.skuId, i.stock?.skuName, i.stock?.productionCode])].join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  }).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || a.id.localeCompare(b.id));
}

export const TRANSFER_EXPORT_SHEETS = ['Ringkasan', 'Rincian Barang', 'Riwayat Status'] as const;

/** The three sheets of the Excel export. */
export function transferExportSheets(list: TransferRecord[], branch: string, names: Map<string, string>) {
  const place = (id: string) => (names.get(id) && names.get(id) !== id ? `${id} - ${names.get(id)}` : id);
  const base = (t: TransferRecord) => ({
    'No Transfer': transferNumber(t), 'Arah': t.source_branch === branch ? 'Keluar' : 'Masuk',
    'Cabang Asal': place(t.source_branch), 'Cabang Tujuan': place(t.destination_branch), 'Status': TRANSFER_STATUS_LABELS[t.status] || t.status,
  });
  const summary = list.map(t => {
    const total = transferTotals(t);
    const cancelled = eventOf(t, 'CANCELLED');
    return {
      ...base(t),
      'Jumlah SKU': new Set(t.items.map(i => i.stock?.skuId)).size,
      'Qty Transfer': total.sent, 'Qty Baik': total.good ?? '', 'Qty Rusak': total.damaged ?? '', 'Qty Kurang': total.missing ?? '',
      'Dibuat': wibTime(t.created_at), 'Dibuat Oleh': eventOf(t, 'DRAFT')?.name || '',
      'Dikirim': wibTime(eventOf(t, 'SHIPPED')?.at), 'Dikirim Oleh': eventOf(t, 'SHIPPED')?.name || '',
      'Dalam Perjalanan': wibTime(eventOf(t, 'IN_TRANSIT')?.at),
      'Diterima': wibTime(eventOf(t, 'RECEIVED')?.at), 'Diterima Oleh': eventOf(t, 'RECEIVED')?.name || '',
      'Dibatalkan': wibTime(cancelled?.at), 'Alasan Batal': cancelled?.notes || '',
      'Catatan': t.notes || '', 'Catatan Penerimaan': t.receipt_notes || '',
    };
  });
  const items = list.flatMap(t => t.items.map((item, i) => {
    const got = t.status === 'RECEIVED' ? t.receipt?.[i] : undefined;
    return {
      ...base(t), 'Dibuat': wibTime(t.created_at), 'Diterima': wibTime(eventOf(t, 'RECEIVED')?.at),
      'SKU': String(item.stock?.skuId || ''), 'Nama Barang': String(item.stock?.skuName || ''), 'Brand': String(item.stock?.brand || ''),
      'ED': String(item.stock?.expiredDate || ''), 'Kode Produksi': String(item.stock?.productionCode || ''), 'Lokasi Asal': String(item.stock?.location || ''),
      'Qty Transfer': Number(item.qty), 'Qty Baik': got ? Number(got.good || 0) : '', 'Qty Rusak': got ? Number(got.damaged || 0) : '',
      'Qty Kurang': got ? Number(item.qty) - Number(got.good || 0) - Number(got.damaged || 0) : '', 'Lokasi Tujuan': got?.location || '',
    };
  }));
  const events = list.flatMap(t => (t.events || []).map(e => ({
    'No Transfer': transferNumber(t), 'Cabang Asal': place(t.source_branch), 'Cabang Tujuan': place(t.destination_branch),
    'Status': TRANSFER_STATUS_LABELS[e.status] || e.status, 'Waktu (WIB)': wibTime(e.at), 'Oleh': e.name || '', 'Catatan': e.notes || '',
  })));
  return [{ name: 'Ringkasan', rows: summary }, { name: 'Rincian Barang', rows: items }, { name: 'Riwayat Status', rows: events }] as Array<{ name: string; rows: Array<Record<string, string | number>> }>;
}
