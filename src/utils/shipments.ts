import type { OutboundItem } from '../types';
import { isBranchTransferOrder } from './branchTransferOrders';
import { normalizeDateToDmy } from './calculations';

export type ShipmentStage = 'READY' | 'SHIPPED' | 'DELIVERED';
export type SlaResult = 'ON_TIME' | 'LATE' | 'RUNNING' | 'OVERDUE' | '';
export interface Shipment {
  ref: string; orderNumber: string; noPo: string; customerName: string; customerAddress: string; orderType: string;
  qty: number; lines: number; cartons: number | null; completedAt: string;
  stage: ShipmentStage; shippedAt: string; shippedBy: string; resi: string;
  logisticId: string; logisticName: string; slaDays: number | null; dueDate: string;
  deliveredDate: string; deliveredTo: string; sla: SlaResult;
}
export type ShipmentRow = { ref: string; action: 'ship' | 'resi' | 'deliver' | 'undo_ship' | 'undo_deliver' } & Record<string, string>;

export const STAGE_LABEL: Record<ShipmentStage, string> = { READY: 'Siap Kirim', SHIPPED: 'Dikirim', DELIVERED: 'Diterima' };
export const SLA_LABEL: Record<Exclude<SlaResult, ''>, string> = { ON_TIME: 'Tepat waktu', LATE: 'Terlambat', RUNNING: 'Dalam SLA', OVERDUE: 'Lewat SLA' };

/** Calendar date in WIB, as YYYY-MM-DD. */
export function wibDate(value: string | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : new Date(date.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
}
export const addDays = (isoDate: string, days: number) => new Date(Date.parse(isoDate + 'T00:00:00Z') + days * 86400_000).toISOString().slice(0, 10);
export const formatIsoDate = (iso: string) => (iso ? iso.split('-').reverse().join('/') : '-');

/** One row per order that finished packing. Transfer Cabang and Outbound Cepat are not customer shipments. */
export function buildShipments(orders: OutboundItem[], today = wibDate(new Date())): Shipment[] {
  const groups = new Map<string, OutboundItem[]>();
  for (const item of orders) {
    if (item.status === 'Cancelled' || isBranchTransferOrder(item)) continue;
    if (item.isQuickOutbound || item.outboundType === 'quick' || item.referenceNumber?.startsWith('OUT-QUICK-')) continue;
    groups.set(item.referenceNumber, [...(groups.get(item.referenceNumber) || []), item]);
  }
  const result: Shipment[] = [];
  for (const [ref, rows] of groups) {
    if (rows.some(row => row.status !== 'Completed')) continue;
    const pick = (key: keyof OutboundItem) => String(rows.find(row => row[key])?.[key] ?? '');
    const shipped = rows.some(row => row.shipped), deliveredDate = shipped ? pick('deliveredDate') : '';
    const shippedAt = shipped ? pick('shippedAt') : '';
    const slaDays = Number(pick('logisticSlaDays')) || null;
    const dueDate = shippedAt && slaDays ? addDays(wibDate(shippedAt), slaDays) : '';
    result.push({
      ref, orderNumber: pick('orderNumber') || ref, noPo: pick('noPo'), customerName: pick('customerName'), customerAddress: pick('customerAddress'), orderType: pick('orderType'),
      qty: rows.reduce((sum, row) => sum + row.qty, 0), lines: rows.length, cartons: Number(pick('cartonTotal')) || null,
      completedAt: rows.map(row => row.completedAt || '').sort().pop() || '',
      stage: deliveredDate ? 'DELIVERED' : shipped ? 'SHIPPED' : 'READY', shippedAt, shippedBy: shipped ? pick('shippedBy') : '', resi: pick('resiNumber'),
      logisticId: pick('logisticId'), logisticName: pick('logisticName'), slaDays, dueDate, deliveredDate, deliveredTo: pick('deliveredTo'),
      sla: !dueDate ? '' : deliveredDate ? (deliveredDate <= dueDate ? 'ON_TIME' : 'LATE') : today <= dueDate ? 'RUNNING' : 'OVERDUE',
    });
  }
  return result.sort((a, b) => (b.shippedAt || b.completedAt).localeCompare(a.shippedAt || a.completedAt));
}

export function shipmentExportRows(shipments: Shipment[]) {
  const time = (value: string) => (value ? new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) : '');
  return shipments.map(s => ({
    'No Order': s.orderNumber, 'No PO': s.noPo, 'Customer': s.customerName, 'Alamat': s.customerAddress, 'Total Pcs': s.qty, 'Total Carton': s.cartons ?? '',
    'Selesai Packing': time(s.completedAt), 'Status': STAGE_LABEL[s.stage], 'Logistik': s.logisticName, 'No Resi': s.resi,
    'Waktu Kirim': time(s.shippedAt), 'Dikirim Oleh': s.shippedBy, 'Target SLA (hari)': s.slaDays ?? '', 'Batas SLA': s.dueDate ? formatIsoDate(s.dueDate) : '',
    'Tanggal Diterima': s.deliveredDate ? formatIsoDate(s.deliveredDate) : '', 'Penerima': s.deliveredTo, 'Hasil SLA': s.sla ? SLA_LABEL[s.sla] : '',
  }));
}

const clean = (value: unknown) => String(value ?? '').trim();
function toIsoDate(value: unknown): string {
  const text = clean(value).split(/[ T,]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const match = normalizeDateToDmy(text).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return '';
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const date = new Date(iso + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : '';
}

/** Excel update of resi and received date. Empty cells leave the stored value unchanged. */
export function parseShipmentTable(table: unknown[][], shipments: Shipment[]): { rows: ShipmentRow[]; errors: string[] } {
  const head = (table[0] || []).map(value => clean(value).toLowerCase().replace(/[^a-z]/g, ''));
  const find = (...names: string[]) => head.findIndex(name => names.includes(name));
  const col = { order: find('noorder', 'nomororder', 'order', 'ordernumber'), resi: find('noresi', 'nomorresi', 'resi', 'awb'), date: find('tanggalditerima', 'tglditerima', 'diterima'), to: find('penerima', 'diterimaoleh') };
  if (col.order < 0 || (col.resi < 0 && col.date < 0)) return { rows: [], errors: ['Baris pertama harus berisi kolom "No Order" dan "No Resi" atau "Tanggal Diterima".'] };
  const byNumber = new Map<string, Shipment[]>();
  for (const s of shipments) for (const key of new Set([s.ref.toUpperCase(), s.orderNumber.toUpperCase()])) byNumber.set(key, [...(byNumber.get(key) || []), s]);
  const rows: ShipmentRow[] = [], errors: string[] = [], seen = new Map<string, number>();
  table.slice(1).forEach((line, index) => {
    const no = index + 2, get = (i: number) => (i < 0 ? '' : clean(line[i]));
    const order = get(col.order), resi = get(col.resi), rawDate = get(col.date);
    if (!order && !resi && !rawDate) return;
    if (!order) { errors.push(`Baris ${no}: No Order kosong.`); return; }
    const matches = byNumber.get(order.toUpperCase()) || [];
    if (matches.length !== 1) { errors.push(`Baris ${no}: Order ${order} ${matches.length ? 'ada lebih dari satu; isi lewat layar' : 'tidak ditemukan atau belum selesai packing'}.`); return; }
    const target = matches[0];
    if (seen.has(target.ref)) { errors.push(`Baris ${no}: Order ${order} sama dengan baris ${seen.get(target.ref)}.`); return; }
    seen.set(target.ref, no);
    if (/^\d(\.\d+)?e\+\d+$/i.test(resi)) { errors.push(`Baris ${no}: No Resi terbaca ${resi}. Ubah format kolom resi di Excel menjadi Text.`); return; }
    if (resi && resi !== target.resi) rows.push({ ref: target.ref, action: 'resi', resi });
    if (rawDate) {
      const iso = toIsoDate(line[col.date]);
      if (!iso) errors.push(`Baris ${no}: Tanggal Diterima "${rawDate}" tidak dikenali. Gunakan DD/MM/YYYY.`);
      else if (target.stage === 'READY') errors.push(`Baris ${no}: Order ${order} belum dikirim, tanggal diterima belum bisa diisi.`);
      else if (iso !== target.deliveredDate || (get(col.to) && get(col.to) !== target.deliveredTo)) rows.push({ ref: target.ref, action: 'deliver', deliveredDate: iso, deliveredTo: get(col.to) || target.deliveredTo });
    }
  });
  if (!rows.length && !errors.length) errors.push('Tidak ada perubahan di file ini.');
  return { rows, errors };
}
