import type { OutboundItem } from '../types';
import { isStockPickable } from './calculations';

/** Orders created for a Transfer Cabang (Picking B2B flow). They are stock movements, not sales. */
export const BRANCH_TRANSFER_ORDER_SOURCE = 'BRANCH_TRANSFER';

export function isBranchTransferOrder(o: Pick<OutboundItem, 'orderSource'> & { branchTransferId?: string }): boolean {
  return o.orderSource === BRANCH_TRANSFER_ORDER_SOURCE || !!o.branchTransferId;
}

export function branchTransferReference(transferId: string): string {
  return 'TC-' + transferId.replace(/-/g, '').slice(0, 8).toUpperCase();
}

type TransferItem = { stock_id: string; qty: number; stock: any };
type TransferLike = { id: string; destination_branch: string; notes?: string; items: TransferItem[] };

/** Lines a transfer cannot send through picking (held/damaged/expired stock is not pickable). */
export function unpickableTransferLines(t: TransferLike): string[] {
  return t.items
    .filter(i => !isStockPickable({ expiredDate: i.stock?.expiredDate || '', status: i.stock?.status, location: i.stock?.location || '' }))
    .map(i => `${i.stock?.skuId} · ${i.stock?.location}`);
}

export function buildBranchTransferOrders(t: TransferLike, destinationName?: string): Omit<OutboundItem, 'id' | 'timestamp'>[] {
  const ref = branchTransferReference(t.id);
  const dest = destinationName ? `${t.destination_branch} — ${destinationName}` : t.destination_branch;
  return t.items.map(i => ({
    referenceNumber: ref,
    batchNumber: ref,
    skuId: String(i.stock.skuId),
    skuName: String(i.stock.skuName || i.stock.skuId),
    ...(i.stock.brand ? { brand: String(i.stock.brand) } : {}),
    expiredDate: String(i.stock.expiredDate || ''),
    ...(i.stock.productionCode ? { productionCode: String(i.stock.productionCode) } : {}),
    qty: Number(i.qty),
    location: String(i.stock.location || ''),
    warehouseId: String(i.stock.warehouseId || 'WH-CENTRAL'),
    scanned: false,
    picked: false,
    status: 'Pending' as const,
    orderType: 'B2B' as OutboundItem['orderType'],
    orderSource: BRANCH_TRANSFER_ORDER_SOURCE,
    customerName: `TRANSFER CABANG → ${dest}`,
    notes: `Transfer cabang ${t.id}. Bukan penjualan.${t.notes ? ' ' + t.notes : ''}`.slice(0, 500),
    branchTransferId: t.id,
    branchTransferDestination: t.destination_branch,
  }));
}

export type TransferPickingProgress = { total: number; picked: number; packed: number; cancelled: number; done: boolean };

export function transferPickingProgress(orders: OutboundItem[], transferId: string): TransferPickingProgress {
  const linked = orders.filter(o => o.branchTransferId === transferId);
  const active = linked.filter(o => o.status !== 'Cancelled');
  const packed = active.filter(o => o.status === 'Completed').length;
  return {
    total: active.length,
    picked: active.filter(o => o.stockDeducted === true).length,
    packed,
    cancelled: linked.length - active.length,
    done: active.length > 0 && packed === active.length,
  };
}
