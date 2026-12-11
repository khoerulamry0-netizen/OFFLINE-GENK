import type { StockItem } from '../types';
import { getCanonicalStockId } from './calculations';

type LotFields = Pick<StockItem, 'skuId' | 'expiredDate' | 'location' | 'warehouseId' | 'productionCode'>;
type LotQty = LotFields & Pick<StockItem, 'qty'>;

export const lotCanonicalId = (s: LotFields): string =>
  getCanonicalStockId(s.skuId, s.expiredDate, s.location, s.warehouseId || 'WH-CENTRAL', s.productionCode);

export const sameWarehouse = (a: string | undefined, b: string | undefined): boolean =>
  (a || 'WH-CENTRAL').trim().toUpperCase() === (b || 'WH-CENTRAL').trim().toUpperCase();

/** Replace-mode import only replaces the target warehouse; stock in every other warehouse is kept. */
export function keepOtherWarehouses<T extends Pick<StockItem, 'warehouseId'>>(current: T[], targetWarehouseId: string): T[] {
  return current.filter(s => !sameWarehouse(s.warehouseId, targetWarehouseId));
}

export interface LockedStockViolation {
  canonicalId: string;
  skuId: string;
  location: string;
  lockedQty: number;
  currentQty: number;
  nextQty: number;
}

/**
 * Lots whose quantity an import would lower below what pending, not-yet-picked orders have allocated.
 * A lot that was already short before the import is reported only when the import makes it shorter.
 */
export function findLockedStockViolations(
  currentStock: LotQty[],
  nextStock: LotQty[],
  lockedByCanonicalId: Map<string, number>
): LockedStockViolation[] {
  const sum = (rows: LotQty[]) => {
    const totals = new Map<string, { qty: number; skuId: string; location: string }>();
    for (const row of rows) {
      const id = lotCanonicalId(row);
      const prev = totals.get(id);
      totals.set(id, { qty: (prev?.qty || 0) + (Number(row.qty) || 0), skuId: row.skuId, location: row.location });
    }
    return totals;
  };
  const before = sum(currentStock);
  const after = sum(nextStock);
  const violations: LockedStockViolation[] = [];
  for (const [canonicalId, lockedQty] of lockedByCanonicalId) {
    if (!(lockedQty > 0)) continue;
    const currentQty = before.get(canonicalId)?.qty || 0;
    const nextQty = after.get(canonicalId)?.qty || 0;
    if (nextQty < lockedQty && nextQty < currentQty) {
      const info = before.get(canonicalId) || after.get(canonicalId);
      violations.push({ canonicalId, skuId: info?.skuId || canonicalId, location: info?.location || '-', lockedQty, currentQty, nextQty });
    }
  }
  return violations;
}
