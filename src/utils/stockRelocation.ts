import type { OutboundItem, StockItem } from '../types';
import { getCanonicalStockId, isStockPickable, normalizeProductionCode } from './calculations';

type StockIdentity = Pick<StockItem, 'skuId' | 'expiredDate' | 'location'> & { warehouseId?: string; productionCode?: string };
const keyOf = (s: StockIdentity) => getCanonicalStockId(s.skuId, s.expiredDate, s.location, s.warehouseId || 'WH-CENTRAL', normalizeProductionCode(s.productionCode));
/** Same rule as the server: stock has already left the rack for this line. */
const deducted = (o: OutboundItem) => o.stockDeducted === true || (o.stockDeducted === undefined && (!!o.picked || !!o.isPicked));

/** True when the two rows differ in location only: SKU, ED, production code and warehouse are the same. */
export const isLocationOnlyChange = (from: StockIdentity, to: StockIdentity) =>
  keyOf(from) !== keyOf(to) && keyOf({ ...from, location: to.location }) === keyOf(to);

/**
 * What must happen to running orders when a whole stock row moves to another rack.
 * - Lines not yet picked follow the stock to the new rack.
 * - Lines already picked are left alone: packing and cancellation still look up the old rack, so the
 *   old row has to stay (with 0 pcs) instead of being deleted. The server would also refuse a stock
 *   move that rewrites picked lines in the same transaction.
 */
export function planRelocation(orders: OutboundItem[], from: StockIdentity, to: StockIdentity & { status?: string }) {
  const active = orders.filter(o => o.status === 'Pending' && o.qty > 0 && keyOf(o) === keyOf(from));
  if (active.length && !isLocationOnlyChange(from, to)) throw new Error('Hanya lokasi yang dapat diubah selama masih ada order berjalan.');
  const waiting = active.filter(o => !deducted(o));
  if (waiting.length && !isStockPickable({ expiredDate: to.expiredDate, status: to.status, location: to.location } as StockItem)) {
    throw new Error(`Lokasi ${to.location} tidak bisa dipicking (tahan/rusak/buffer/transit), sedangkan stok ini masih ditunggu ${new Set(waiting.map(o => o.referenceNumber)).size} order. Pilih lokasi lain.`);
  }
  return {
    /** Order lines to save with the new rack, in the same transaction as the stock. */
    moved: waiting.map(o => ({ ...o, location: to.location })),
    keepOldRow: active.length > waiting.length,
    /** "OUT-1 (Dwi)" for every order someone is picking right now. */
    beingPicked: [...new Set(waiting.filter(o => o.pickingBy).map(o => `${o.referenceNumber} (${o.pickingBy})`))],
  };
}
