import type {OutboundItem} from '../types';
import type {ShippingOrderData} from '../components/ShippingReceiptModal';
/**
 * No Invoice otomatis dari No PO: "OCI SI{tahun}/{bulan}/{No PO}" memakai tanggal input order (WIB),
 * contoh OCI SI2026/12/30. Order tanpa No PO -> kosong ('').
 */
export function invoiceNumberFromPo(noPo: string | undefined | null, orderDate?: string | null): string {
 const po = String(noPo ?? '').trim();
 if (!po || po === '-') return '';
 const parsed = orderDate ? new Date(orderDate) : new Date();
 const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
 const wib = new Date(date.getTime() + 7 * 3600_000);
 return `OCI SI${wib.getUTCFullYear()}/${String(wib.getUTCMonth() + 1).padStart(2, '0')}/${po}`;
}

/** Invoice of an order: the one saved at packing, else derived from its No PO and input date. */
export function orderInvoiceNumber(rows: OutboundItem[]): string {
 const saved = rows.map(o => o.invoiceNumber?.trim()).find(Boolean);
 if (saved) return saved;
 const po = rows.map(o => o.noPo?.trim()).find(Boolean);
 const date = rows.map(o => o.createdAt || o.timestamp).find(Boolean);
 return invoiceNumberFromPo(po, date);
}

export function buildOrderReceipt(history:OutboundItem[],reference:string,branchId:string):ShippingOrderData {
 const rows=history.filter(o=>o.referenceNumber===reference&&o.status!=='Cancelled');
 if(!rows.length)throw Error('Order tidak tersedia atau sudah dibatalkan.');
 if(rows.some(o=>!Number.isSafeInteger(o.qty)||o.qty<=0))throw Error('Jumlah barang order tidak valid.');
 const value=(key:keyof OutboundItem)=>rows.map(o=>o[key]).find(v=>typeof v==='string'&&v.trim()) as string|undefined;
 const people=(key:keyof OutboundItem)=>Array.from(new Set(rows.map(o=>o[key]).filter(v=>typeof v==='string'&&v.trim()))).join(', ')||'-';
 const orderNumber=value('orderNumber');
 const cartonTotal=Math.max(0,...rows.map(o=>Number(o.cartonTotal)).filter(n=>Number.isSafeInteger(n)&&n>0));
 return {branchId,referenceNumber:reference,orderNumber,orderId:orderNumber||reference,invoiceNumber:orderInvoiceNumber(rows)||undefined,cartonTotal:cartonTotal||undefined,noPo:value('noPo'),batchNumber:value('batchNumber'),customerName:value('customerName'),customerAddress:value('customerAddress'),customerPhone:value('customerPhone'),timestamp:value('completedAt')||value('timestamp'),inputByName:people('createdBy'),pickerName:people('pickedBy'),packerName:people('packedBy'),items:rows.map(o=>({id:o.id,skuId:o.skuId,skuName:o.skuName,location:o.location,expiredDate:o.expiredDate,qty:o.qty})),totalQty:rows.reduce((n,o)=>n+o.qty,0)};
}

export function buildBoxReceipts(history: OutboundItem[], branchId: string, activeBox?: string): ShippingOrderData[] {
 const groups = new Map<string, { boxNumber: string; rows: OutboundItem[] }>();
 for (const row of history) {
  if (row.status !== 'Completed' && !(activeBox && row.status === 'Pending')) continue;
  for (const box of row.packingBoxes || []) {
   if ((activeBox && box.boxNumber !== activeBox) || !box.boxNumber?.trim() || !Number.isSafeInteger(box.qty) || box.qty <= 0) continue;
   const key = JSON.stringify([row.referenceNumber, box.boxNumber]);
   const packed = { ...row, qty: box.qty };
   const group = groups.get(key);
   if (group) group.rows.push(packed);
   else groups.set(key, { boxNumber: box.boxNumber, rows: [packed] });
  }
 }
 // Every box name per order (all rows, not only this box), to number the cartons.
 const boxesByRef = new Map<string, Set<string>>();
 for (const row of history) {
  if (row.status === 'Cancelled') continue;
  for (const box of row.packingBoxes || []) {
   if (!box.boxNumber?.trim() || !(box.qty > 0)) continue;
   const set = boxesByRef.get(row.referenceNumber) || new Set<string>();
   set.add(box.boxNumber);
   boxesByRef.set(row.referenceNumber, set);
  }
 }
 return Array.from(groups.values(), ({ boxNumber, rows }) => {
  const receipt = buildOrderReceipt(rows, rows[0].referenceNumber, branchId);
  const allBoxes = [...(boxesByRef.get(rows[0].referenceNumber) || [boxNumber])].sort();
  const fromRows = Math.max(0, ...history.filter(o => o.referenceNumber === rows[0].referenceNumber).map(o => Number(o.cartonTotal)).filter(n => Number.isSafeInteger(n) && n > 0));
  return {
   ...receipt,
   boxNumber,
   cartonNumber: cartonNumberOf(boxNumber, allBoxes),
   // While packing the total comes from the packer; afterwards fall back to the boxes actually used.
   cartonTotal: fromRows || (activeBox ? undefined : allBoxes.length),
   isPackingInProgress: Boolean(activeBox),
  };
 });
}

/** Carton number of a box: its trailing number (BOX-003 -> 3), else its position among the order's boxes. */
export function cartonNumberOf(boxNumber: string, allBoxes: string[]): number {
 const digits = boxNumber.match(/(\d+)$/)?.[1];
 const n = digits ? Number(digits) : NaN;
 if (Number.isSafeInteger(n) && n > 0) return n;
 const index = allBoxes.indexOf(boxNumber);
 return index >= 0 ? index + 1 : 1;
}

export function nextPackingBoxNumber(boxNumber: string, usedBoxes: ReadonlySet<string>): string {
 const number = boxNumber.match(/\d+$/)?.[0];
 const prefix = number ? boxNumber.slice(0, -number.length) : 'BOX-';
 let value = number ? BigInt(number) + 1n : 1n;
 const width = number?.length ?? 3;
 let next = prefix + String(value).padStart(width, '0');
 while (usedBoxes.has(next)) {
  value += 1n;
  next = prefix + String(value).padStart(width, '0');
 }
 if (next.length > 40) return nextPackingBoxNumber('BOX', usedBoxes);
 return next;
}
