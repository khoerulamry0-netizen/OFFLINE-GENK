import type { CatalogItem, StockItem } from '../types';
import { isStockPickable } from './calculations';
import { inventoryDateLabel } from './inventoryView';

export interface BranchStock {
  id: string;
  name: string;
  stock: StockItem[];
}

const skuKey = (sku: string) => String(sku || '').trim().toUpperCase();
/** Same name cleanup as the Stok table: drop a leading copy of the SKU ("HC010 Haute ..." -> "Haute ..."). */
const cleanName = (sku: string, name: string) => {
  const trimmed = String(name || '').trim();
  const prefix = String(sku || '').trim();
  return prefix && trimmed.toUpperCase().startsWith(prefix.toUpperCase() + ' ') ? trimmed.slice(prefix.length).trim() : trimmed;
};

/**
 * Rows for the all-branch stock Excel: one detail row per stock lot (with its branch) and one
 * summary row per SKU with a qty column per branch plus the total. Physical qty only.
 */
export function buildAllBranchStockSheets(branches: BranchStock[], catalog: CatalogItem[] = []) {
  const catalogBySku = new Map(catalog.map(item => [skuKey(item.skuId), item]));
  const detail: Record<string, string | number>[] = [];
  const summary = new Map<string, { sku: string; name: string; brand: string; perBranch: Map<string, number> }>();

  for (const branch of branches) {
    for (const item of branch.stock) {
      const qty = Number(item.qty) || 0;
      const key = skuKey(item.skuId);
      const cat = catalogBySku.get(key);
      const brand = (item.brand || '').trim() || (cat?.brand || '').trim() || '-';
      const name = cleanName(item.skuId, cat?.skuName || item.skuName);
      detail.push({
        'Cabang': branch.id,
        'Nama Cabang': branch.name,
        'SKU ID': item.skuId,
        'Brand': brand,
        'Nama Barang': name,
        'Kedaluwarsa': inventoryDateLabel(item),
        'Kode Produksi': item.productionCode || '',
        'Gudang': item.warehouseId || 'WH-CENTRAL',
        'Lokasi': item.location,
        'Qty Fisik': qty,
        'Kelayakan Picking': isStockPickable(item) ? 'Layak' : 'Ditahan',
      });
      const row = summary.get(key) || { sku: item.skuId, name, brand, perBranch: new Map<string, number>() };
      row.perBranch.set(branch.id, (row.perBranch.get(branch.id) || 0) + qty);
      if (row.brand === '-' && brand !== '-') row.brand = brand;
      summary.set(key, row);
    }
  }

  detail.sort((a, b) => String(a['SKU ID']).localeCompare(String(b['SKU ID'])) || String(a['Cabang']).localeCompare(String(b['Cabang'])));
  const summaryRows = [...summary.values()]
    .sort((a, b) => a.sku.localeCompare(b.sku))
    .map(row => {
      const out: Record<string, string | number> = { 'SKU ID': row.sku, 'Brand': row.brand, 'Nama Barang': row.name };
      let total = 0;
      for (const branch of branches) {
        const qty = row.perBranch.get(branch.id) || 0;
        out[branch.id] = qty;
        total += qty;
      }
      out['Total Semua Cabang'] = total;
      return out;
    });
  return { detail, summary: summaryRows };
}
