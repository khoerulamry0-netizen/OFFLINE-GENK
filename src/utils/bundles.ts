import type { CatalogItem } from '../types';

/** One component of a virtual bundle: `qty` pcs of `skuId` per 1 bundle. */
export interface BundleComponent {
  skuId: string;
  qty: number;
}

export interface ExpandedBundleLine {
  skuId: string;
  qty: number;
  /** Set when this line came from a bundle SKU. */
  bundleSkuId?: string;
  /** Number of bundles ordered (not component pcs). */
  bundleQty?: number;
}

export type BundleMap = Map<string, BundleComponent[]>;

const MAX_COMPONENTS = 50;
const MAX_QTY_PER_BUNDLE = 10000;

const normSku = (value: unknown) => String(value ?? '').trim().toUpperCase();

/** Clean whatever is stored on a catalog item; returns [] when it is not a bundle. */
export function normalizeBundleComponents(raw: unknown): BundleComponent[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, number>();
  for (const entry of raw) {
    const skuId = normSku((entry as any)?.skuId);
    const qty = Number((entry as any)?.qty);
    if (!skuId || !Number.isInteger(qty) || qty <= 0) continue;
    merged.set(skuId, (merged.get(skuId) || 0) + qty);
  }
  return Array.from(merged, ([skuId, qty]) => ({ skuId, qty }));
}

export function isBundleItem(item: Pick<CatalogItem, 'bundleComponents'> | null | undefined) {
  return normalizeBundleComponents(item?.bundleComponents).length > 0;
}

/** "SKU-A x2, SKU-B x1" — the format used in forms and Excel. */
export function formatBundleSpec(components: BundleComponent[] | null | undefined) {
  return normalizeBundleComponents(components).map(c => `${c.skuId} x${c.qty}`).join(', ');
}

/**
 * Parse "SKU-A x2, SKU-B x1" (also accepts "*", "=", ":" or a space before the qty,
 * and ";" or new lines between components). A component without qty counts as 1.
 */
export function parseBundleSpec(text: string): { components: BundleComponent[]; errors: string[] } {
  const errors: string[] = [];
  const parts = String(text ?? '')
    .split(/[,;\n]+/)
    .map(p => p.trim())
    .filter(Boolean);
  const raw: BundleComponent[] = [];
  for (const part of parts) {
    const match = part.match(/^(.+?)(?:\s*[x×*=:]\s*|\s+)(\d+)$/i);
    const skuId = normSku(match ? match[1] : part);
    const qty = match ? Number(match[2]) : 1;
    if (!skuId || /\s/.test(skuId)) {
      errors.push(`Komponen "${part}" tidak valid. Gunakan format SKU x QTY.`);
      continue;
    }
    if (!Number.isInteger(qty) || qty <= 0 || qty > MAX_QTY_PER_BUNDLE) {
      errors.push(`Qty komponen "${part}" harus 1–${MAX_QTY_PER_BUNDLE}.`);
      continue;
    }
    raw.push({ skuId, qty });
  }
  const components = normalizeBundleComponents(raw);
  if (components.length > MAX_COMPONENTS) errors.push(`Maksimal ${MAX_COMPONENTS} komponen per bundle.`);
  return { components, errors };
}

/**
 * Check a bundle definition against the catalog: components must exist, must not be the
 * bundle itself and must not be bundles (no nesting, so stock math stays one level).
 */
export function validateBundleComponents(
  bundleSkuId: string,
  components: BundleComponent[],
  catalog: Array<Pick<CatalogItem, 'skuId' | 'bundleComponents'>>
): string[] {
  const errors: string[] = [];
  const self = normSku(bundleSkuId);
  const bySku = new Map(catalog.map(item => [normSku(item.skuId), item]));
  for (const c of components) {
    if (c.skuId === self) {
      errors.push('Bundle tidak boleh berisi dirinya sendiri.');
      continue;
    }
    const item = bySku.get(c.skuId);
    if (!item) errors.push(`SKU komponen ${c.skuId} belum ada di katalog.`);
    else if (isBundleItem(item)) errors.push(`SKU komponen ${c.skuId} adalah bundle. Bundle di dalam bundle tidak didukung.`);
  }
  // A bundle cannot become a component of another bundle either.
  if (components.length) {
    const usedBy = catalog.find(item => normSku(item.skuId) !== self && normalizeBundleComponents(item.bundleComponents).some(c => c.skuId === self));
    if (usedBy) errors.push(`SKU ${self} dipakai sebagai komponen bundle ${normSku(usedBy.skuId)}, jadi tidak bisa dijadikan bundle.`);
  }
  return errors;
}

export function buildBundleMap(catalog: Array<Pick<CatalogItem, 'skuId' | 'bundleComponents'>> | null | undefined): BundleMap {
  const map: BundleMap = new Map();
  for (const item of catalog || []) {
    const components = normalizeBundleComponents(item.bundleComponents);
    if (components.length) map.set(normSku(item.skuId), components);
  }
  return map;
}

/** Expand one ordered line. Non-bundle SKUs come back unchanged. */
export function expandBundleLine(skuId: string, qty: number, bundles: BundleMap): ExpandedBundleLine[] {
  const key = normSku(skuId);
  const components = bundles.get(key);
  if (!components?.length) return [{ skuId, qty }];
  return components.map(c => ({ skuId: c.skuId, qty: c.qty * qty, bundleSkuId: key, bundleQty: qty }));
}

/**
 * Expand bundle rows of a parsed import, keeping every other field (row number, customer,
 * ED rules...) so per-row overrides still apply to each component line.
 */
export function expandBundleRows<T extends { skuId: string; qty: number }>(
  rows: T[],
  bundles: BundleMap
): Array<T & { bundleSkuId?: string; bundleQty?: number }> {
  if (!bundles.size) return rows;
  return rows.flatMap(row => {
    const lines = expandBundleLine(row.skuId, row.qty, bundles);
    if (!lines[0]?.bundleSkuId) return [row];
    return lines.map(line => ({ ...row, skuId: line.skuId, qty: line.qty, bundleSkuId: line.bundleSkuId, bundleQty: line.bundleQty }));
  });
}
