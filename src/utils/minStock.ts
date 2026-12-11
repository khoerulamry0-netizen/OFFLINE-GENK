import type { CatalogItem, OutboundItem, StockItem } from '../types';
import { getAvailableStockPool, isStockPickable } from './calculations';

export interface MinStockAlert {
  skuId: string;
  skuName: string;
  brand?: string;
  minStock: number;
  /** Pickable stock not reserved by Pending orders (same rule as order allocation). */
  freeQty: number;
  /** Pickable stock on hand, including qty reserved by Pending orders. */
  goodQty: number;
  shortBy: number;
}

const key = (sku: string) => String(sku || '').trim().toUpperCase();

export function normalizeMinStock(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** SKUs whose free stock (all warehouses in the branch) is below their catalog minStock. */
export function computeMinStockAlerts(
  catalog: Array<CatalogItem & { minStock?: number | null }>,
  stock: StockItem[],
  orders: OutboundItem[] | undefined
): MinStockAlert[] {
  const free = new Map<string, number>();
  for (const s of getAvailableStockPool(stock, orders)) free.set(key(s.skuId), (free.get(key(s.skuId)) || 0) + s.qty);
  const good = new Map<string, number>();
  for (const s of stock) {
    if (s.qty > 0 && isStockPickable(s)) good.set(key(s.skuId), (good.get(key(s.skuId)) || 0) + s.qty);
  }

  const alerts: MinStockAlert[] = [];
  for (const item of catalog) {
    const min = normalizeMinStock(item.minStock);
    if (!min) continue;
    const k = key(item.skuId);
    const freeQty = free.get(k) || 0;
    if (freeQty >= min) continue;
    alerts.push({
      skuId: item.skuId,
      skuName: item.skuName,
      brand: item.brand,
      minStock: min,
      freeQty,
      goodQty: good.get(k) || 0,
      shortBy: min - freeQty,
    });
  }
  return alerts.sort((a, b) => a.freeQty / a.minStock - b.freeQty / b.minStock || b.shortBy - a.shortBy);
}
