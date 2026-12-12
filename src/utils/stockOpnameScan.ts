import type { CatalogItem, StockItem } from '../types';

export type SoStatus = 'OPEN' | 'RECOUNT' | 'CLOSED';
export type SoSession = {
  id: string; branch_id: string; name: string; status: SoStatus; reference_source: 'WMS' | 'EXCEL';
  created_by_name?: string; created_at: string; updated_at: string;
  events: Array<{ status: string; at: string; name?: string; notes?: string }>;
};
export type SoReference = { session_id: string; warehouse_id: string; sku_id: string; barcode: string; sku_name: string; qty: number };
export type SoZone = 'BESAR' | 'KECIL';
export type SoCount = {
  id: string; session_id: string; branch_id: string; round: 1 | 2; warehouse_id: string; zone: SoZone; location: string;
  sku_id: string; barcode: string; sku_name: string; unregistered: boolean; batch_code: string; expired_date: string;
  cartons: number; pcs_per_carton: number; inners: number; pcs_per_inner: number; loose: number; qty: number;
  counter_id?: string | null; counter_name?: string | null; created_at: string;
};
export type SoReferenceInput = { warehouseId: string; skuId: string; barcode?: string; skuName?: string; qty: number };

export const soSkuKey = (skuId: string, barcode = '') => {
  const sku = (skuId || '').trim().toUpperCase();
  return sku || 'BARCODE:' + (barcode || '').trim();
};

/** Reference = current WMS stock per warehouse + SKU (all statuses: it is what the system says is there). */
export function buildWmsReference(stock: StockItem[], catalog: CatalogItem[]): SoReferenceInput[] {
  const barcodeOf = new Map(catalog.map(c => [String(c.skuId || c.id).trim().toUpperCase(), String(c.barcode || '').trim()]));
  const out = new Map<string, SoReferenceInput>();
  for (const s of stock) {
    const qty = Number(s.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const sku = String(s.skuId || '').trim().toUpperCase();
    if (!sku) continue;
    const wh = String(s.warehouseId || 'WH-CENTRAL');
    const key = wh + '|' + sku;
    const row = out.get(key) || { warehouseId: wh, skuId: sku, barcode: barcodeOf.get(sku) || '', skuName: s.skuName || sku, qty: 0 };
    row.qty += Math.round(qty);
    out.set(key, row);
  }
  return [...out.values()];
}

const headerKey = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

/** ERP Excel: columns BARCODE, SKU ID, SKU NAME, QTY (any order, header row anywhere in the first 10 rows). */
export function parseErpReferenceSheet(rows: unknown[][], warehouseId: string): { rows: SoReferenceInput[]; errors: string[] } {
  const errors: string[] = [];
  const headerIndex = rows.slice(0, 10).findIndex(r => r.some(c => ['SKUID', 'SKU'].includes(headerKey(c))) && r.some(c => ['QTY', 'STOK', 'STOCK', 'JUMLAH'].includes(headerKey(c))));
  if (headerIndex < 0) return { rows: [], errors: ['Kolom SKU ID dan QTY tidak ditemukan.'] };
  const header = rows[headerIndex].map(headerKey);
  const col = (...names: string[]) => header.findIndex(h => names.includes(h));
  const cSku = col('SKUID', 'SKU'), cQty = col('QTY', 'STOK', 'STOCK', 'JUMLAH'), cBc = col('BARCODE', 'EAN'), cName = col('SKUNAME', 'NAMABARANG', 'NAMA', 'NAME');
  const map = new Map<string, SoReferenceInput>();
  rows.slice(headerIndex + 1).forEach((r, i) => {
    const sku = String(r[cSku] ?? '').trim().toUpperCase();
    const rawQty = String(r[cQty] ?? '').trim().replace(/[.,](?=\d{3}\b)/g, '');
    if (!sku && !rawQty) return;
    const qty = Number(rawQty);
    if (!sku || !Number.isInteger(qty) || qty < 0) { errors.push(`Baris ${headerIndex + i + 2}: SKU/QTY tidak valid`); return; }
    const prev = map.get(sku);
    map.set(sku, { warehouseId, skuId: sku, barcode: cBc >= 0 ? String(r[cBc] ?? '').trim() : prev?.barcode || '', skuName: cName >= 0 ? String(r[cName] ?? '').trim() : prev?.skuName || '', qty: (prev?.qty || 0) + qty });
  });
  return { rows: [...map.values()], errors };
}

export type SoBatchLine = { batch: string; expiredDate: string; locations: string[]; qty: number };
export type SoRow = {
  key: string; skuId: string; barcode: string; skuName: string; refQty: number | null;
  big: number; small: number; total: number; counted: boolean; variance: number;
  status: 'MATCH' | 'SHORT' | 'OVER' | 'UNCOUNTED'; round: 0 | 1 | 2; unregistered: boolean;
  batches: SoBatchLine[]; ignoredRound1: { rows: number; qty: number };
};

/** Per SKU: if any Count 2 exists, only Count 2 rows count; Count 1 rows stay as audit trail. */
export function reconcileStockOpname(reference: SoReference[], counts: SoCount[], warehouseId: string): SoRow[] {
  const rows = new Map<string, SoRow>();
  for (const r of reference.filter(r => r.warehouse_id === warehouseId)) {
    const key = soSkuKey(r.sku_id, r.barcode);
    rows.set(key, { key, skuId: r.sku_id, barcode: r.barcode, skuName: r.sku_name, refQty: Number(r.qty), big: 0, small: 0, total: 0, counted: false, variance: 0, status: 'UNCOUNTED', round: 0, unregistered: false, batches: [], ignoredRound1: { rows: 0, qty: 0 } });
  }
  const byKey = new Map<string, SoCount[]>();
  for (const c of counts.filter(c => c.warehouse_id === warehouseId)) {
    // A counted barcode may belong to a reference SKU: match it.
    let key = soSkuKey(c.sku_id, c.barcode);
    if (!rows.has(key) && c.barcode) {
      const hit = [...rows.values()].find(r => r.barcode && r.barcode === c.barcode.trim());
      if (hit) key = hit.key;
    }
    byKey.set(key, [...(byKey.get(key) || []), c]);
  }
  for (const [key, list] of byKey) {
    const round: 1 | 2 = list.some(c => c.round === 2) ? 2 : 1;
    const active = list.filter(c => c.round === round);
    const ignored = list.filter(c => c.round !== round);
    const first = list[0];
    const row = rows.get(key) || { key, skuId: first.sku_id, barcode: first.barcode, skuName: first.sku_name || first.sku_id || first.barcode, refQty: null, big: 0, small: 0, total: 0, counted: false, variance: 0, status: 'UNCOUNTED' as const, round: 0 as const, unregistered: list.some(c => c.unregistered), batches: [], ignoredRound1: { rows: 0, qty: 0 } };
    const batchMap = new Map<string, SoBatchLine>();
    for (const c of active) {
      if (c.zone === 'BESAR') row.big += Number(c.qty); else row.small += Number(c.qty);
      const bk = (c.batch_code || '') + '|' + (c.expired_date || '');
      const b = batchMap.get(bk) || { batch: c.batch_code || '', expiredDate: c.expired_date || '', locations: [], qty: 0 };
      b.qty += Number(c.qty);
      if (!b.locations.includes(c.location)) b.locations.push(c.location);
      batchMap.set(bk, b);
    }
    row.total = row.big + row.small;
    row.counted = true;
    row.round = round;
    row.batches = [...batchMap.values()].sort((a, b) => a.batch.localeCompare(b.batch));
    row.ignoredRound1 = { rows: ignored.length, qty: ignored.reduce((s, c) => s + Number(c.qty), 0) };
    rows.set(key, row);
  }
  for (const row of rows.values()) {
    row.variance = row.total - (row.refQty ?? 0);
    row.status = !row.counted ? 'UNCOUNTED' : row.variance === 0 ? 'MATCH' : row.variance < 0 ? 'SHORT' : 'OVER';
  }
  return [...rows.values()].sort((a, b) => a.skuId.localeCompare(b.skuId));
}

export function stockOpnameStats(rows: SoRow[], counts: SoCount[], warehouseId: string) {
  const counted = rows.filter(r => r.counted).length;
  const matched = rows.filter(r => r.status === 'MATCH').length;
  const refTotal = rows.reduce((s, r) => s + (r.refQty ?? 0), 0);
  const absVar = rows.reduce((s, r) => s + Math.abs(r.variance), 0);
  return {
    skuTotal: rows.length,
    skuCounted: counted,
    racksCounted: new Set(counts.filter(c => c.warehouse_id === warehouseId).map(c => c.location)).size,
    skuAccuracy: rows.length ? matched / rows.length : 0,
    qtyAccuracy: refTotal > 0 ? Math.max(0, 1 - absVar / refTotal) : (absVar === 0 ? 1 : 0),
    matched,
    variance: rows.filter(r => r.status === 'SHORT' || r.status === 'OVER').length,
  };
}

/** Rows for the 3-sheet Excel report. */
export function stockOpnameReportSheets(rows: SoRow[], counts: SoCount[], warehouseId: string) {
  const summary = [['SKU', 'Barcode', 'Nama Barang', 'Stok Acuan', 'Gudang Besar', 'Gudang Kecil', 'Total Fisik', 'Variance (+/-)', 'Status', 'Round'],
    ...rows.map(r => [r.skuId, r.barcode, r.skuName, r.refQty ?? '', r.big, r.small, r.total, r.variance, r.status === 'UNCOUNTED' ? 'BELUM DIHITUNG' : r.status, r.round ? 'Count ' + r.round : '-'])];
  const batches = [['SKU', 'Nama Barang', 'Kode Batch', 'Exp Date', 'Lokasi Rak', 'Qty (Pcs)', 'Round'],
    ...rows.flatMap(r => r.batches.map(b => [r.skuId, r.skuName, b.batch || '[Tanpa Batch]', b.expiredDate, b.locations.join(', '), b.qty, 'Count ' + r.round]))];
  const audit = [['Waktu Input', 'Gudang', 'Zona', 'Lokasi Rak', 'SKU', 'Barcode', 'Kode Batch', 'Exp Date', 'Qty Karton', 'Pcs / Karton', 'Qty Inner', 'Pcs / Inner', 'Loose', 'Total Pcs', 'Round', 'Petugas'],
    ...counts.filter(c => c.warehouse_id === warehouseId).slice().sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map(c => [new Date(c.created_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }), c.warehouse_id, c.zone === 'BESAR' ? 'Gudang Besar' : 'Gudang Kecil', c.location, c.sku_id, c.barcode, c.batch_code || '[Tanpa Batch]', c.expired_date, c.cartons, c.pcs_per_carton, c.inners, c.pcs_per_inner, c.loose, c.qty, 'Count ' + c.round, c.counter_name || ''])];
  return { summary, batches, audit };
}

/** Find a catalog/stock item from a scanned barcode, SKU ID or name. */
export function lookupSoItem(query: string, catalog: CatalogItem[], stock: StockItem[]) {
  const q = query.trim();
  if (!q) return null;
  const up = q.toUpperCase();
  const cat = catalog.find(c => String(c.barcode || '').trim() === q) || catalog.find(c => String(c.skuId || c.id).trim().toUpperCase() === up);
  if (cat) return { skuId: String(cat.skuId || cat.id).trim().toUpperCase(), skuName: cat.skuName || cat.name || '', barcode: String(cat.barcode || ''), pcsPerCarton: Number(cat.qtyCtnSize) || 0, pcsPerInner: Number(cat.qtyInnerSize) || 0 };
  const st = stock.find(s => String(s.skuId).trim().toUpperCase() === up);
  if (st) return { skuId: up, skuName: st.skuName, barcode: '', pcsPerCarton: 0, pcsPerInner: 0 };
  return null;
}

export function searchSoItems(query: string, catalog: CatalogItem[], limit = 8) {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  return catalog.filter(c => [c.skuId, c.id, c.skuName, c.name, c.barcode].some(v => String(v || '').toLowerCase().includes(q))).slice(0, limit);
}
