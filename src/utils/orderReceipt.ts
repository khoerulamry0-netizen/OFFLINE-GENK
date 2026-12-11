import type {OutboundItem} from '../types';
import type {ShippingOrderData} from '../components/ShippingReceiptModal';
export function buildOrderReceipt(history:OutboundItem[],reference:string,branchId:string):ShippingOrderData {
 const rows=history.filter(o=>o.referenceNumber===reference&&o.status!=='Cancelled');
 if(!rows.length)throw Error('Order tidak tersedia atau sudah dibatalkan.');
 if(rows.some(o=>!Number.isSafeInteger(o.qty)||o.qty<=0))throw Error('Jumlah barang order tidak valid.');
 const value=(key:keyof OutboundItem)=>rows.map(o=>o[key]).find(v=>typeof v==='string'&&v.trim()) as string|undefined;
 const people=(key:keyof OutboundItem)=>Array.from(new Set(rows.map(o=>o[key]).filter(v=>typeof v==='string'&&v.trim()))).join(', ')||'-';
 const orderNumber=value('orderNumber');
 return {branchId,referenceNumber:reference,orderNumber,orderId:orderNumber||reference,noPo:value('noPo'),batchNumber:value('batchNumber'),customerName:value('customerName'),customerAddress:value('customerAddress'),customerPhone:value('customerPhone'),timestamp:value('completedAt')||value('timestamp'),inputByName:people('createdBy'),pickerName:people('pickedBy'),packerName:people('packedBy'),items:rows.map(o=>({id:o.id,skuId:o.skuId,skuName:o.skuName,location:o.location,expiredDate:o.expiredDate,qty:o.qty})),totalQty:rows.reduce((n,o)=>n+o.qty,0)};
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
 return Array.from(groups.values(), ({ boxNumber, rows }) => ({
  ...buildOrderReceipt(rows, rows[0].referenceNumber, branchId),
  boxNumber,
  isPackingInProgress: Boolean(activeBox),
 }));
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
