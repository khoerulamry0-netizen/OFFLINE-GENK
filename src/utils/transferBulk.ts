import type { InterWarehouseTransferItem, StockItem } from '../types';
import { calculatePackQuantities, getCanonicalStockId, getProductPackSizes, isStockPickable, normalizeProductionCode } from './calculations';

const upper = (v: string | undefined) => String(v || '').trim().toUpperCase();

/** Source locations of a warehouse that hold stock, with lot and pcs counts (for the bulk picker). */
export function sourceLocationSummary(sourceStock: StockItem[]): { location: string; lots: number; qty: number; held: boolean }[] {
  const map = new Map<string, { location: string; lots: number; qty: number; held: boolean }>();
  for (const s of sourceStock) {
    if (!(s.qty > 0)) continue;
    const key = upper(s.location);
    const row = map.get(key) || { location: s.location, lots: 0, qty: 0, held: false };
    row.lots += 1;
    row.qty += s.qty;
    row.held = row.held || !isStockPickable(s);
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => a.location.localeCompare(b.location));
}

/**
 * Every lot at one source location as transfer lines, at its free qty (physical minus qty reserved by
 * pending orders). Lots already in the list are skipped, so pressing the button twice adds nothing.
 */
export function linesForLocation(
  sourceStock: StockItem[],
  location: string,
  lockedByCanonicalId: Map<string, number>,
  existing: InterWarehouseTransferItem[],
  targetLocation: string
): { lines: InterWarehouseTransferItem[]; skippedReserved: number } {
  const taken = new Set(existing.map(i => i.sourceStockId).filter(Boolean));
  const lines: InterWarehouseTransferItem[] = [];
  let skippedReserved = 0;
  for (const s of sourceStock) {
    if (upper(s.location) !== upper(location) || !(s.qty > 0) || taken.has(s.id)) continue;
    const reserved = lockedByCanonicalId.get(getCanonicalStockId(s.skuId, s.expiredDate, s.location, s.warehouseId || 'WH-CENTRAL', s.productionCode)) || 0;
    const qty = s.qty - reserved;
    if (qty <= 0) { skippedReserved += 1; continue; }
    const { qtyCtnSize, qtyInnerSize } = getProductPackSizes(s.skuId, s);
    const splits = calculatePackQuantities(qty, qtyCtnSize, qtyInnerSize);
    lines.push({
      skuId: s.skuId,
      skuName: s.skuName,
      expiredDate: s.expiredDate,
      productionCode: normalizeProductionCode(s.productionCode) || undefined,
      sourceLocation: s.location,
      targetLocation,
      sourceStockId: s.id,
      qty,
      qtyCtn: splits.qtyCtn,
      qtyInner: splits.qtyInner,
      qtyLoose: splits.qtyLoose,
    });
  }
  return { lines, skippedReserved };
}

/**
 * Transfers must not change a lot's condition: held stock (damage, quarantine, ZONE-1 …) must land on a
 * held location, otherwise it would silently become pickable at the target warehouse.
 */
export function transferConditionProblem(source: StockItem, targetLocation: string): 'HELD_TO_PICKABLE' | 'PICKABLE_TO_HELD' | null {
  const sourceOk = isStockPickable(source);
  const targetOk = isStockPickable({ ...source, location: targetLocation });
  if (!sourceOk && targetOk) return 'HELD_TO_PICKABLE';
  if (sourceOk && !targetOk) return 'PICKABLE_TO_HELD';
  return null;
}
