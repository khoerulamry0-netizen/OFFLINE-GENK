import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWmsReference, parseErpReferenceSheet, reconcileStockOpname, stockOpnameStats, stockOpnameReportSheets, lookupSoItem } from '../src/utils/stockOpnameScan.ts';

const count = (o) => ({ id: Math.random().toString(), session_id: 's', branch_id: 'CENTER', round: 1, warehouse_id: 'WH-CENTRAL', zone: 'KECIL', location: 'E1', sku_id: 'A', barcode: '', sku_name: 'A', unregistered: false, batch_code: '', expired_date: '', cartons: 0, pcs_per_carton: 0, inners: 0, pcs_per_inner: 0, loose: 0, qty: 0, created_at: '2026-12-12T01:00:00Z', ...o });
const ref = (o) => ({ session_id: 's', warehouse_id: 'WH-CENTRAL', sku_id: 'A', barcode: '899', sku_name: 'Barang A', qty: 10, ...o });

test('WMS reference sums stock per warehouse and SKU', () => {
  const r = buildWmsReference([
    { skuId: 'a', skuName: 'A', qty: 5, warehouseId: 'WH-CENTRAL' }, { skuId: 'A', skuName: 'A', qty: 7 },
    { skuId: 'A', skuName: 'A', qty: 2, warehouseId: 'DMG' }, { skuId: 'B', skuName: 'B', qty: 0 },
  ], [{ skuId: 'A', barcode: '899' }]);
  assert.deepEqual(r.map(x => [x.warehouseId, x.skuId, x.qty, x.barcode]), [['WH-CENTRAL', 'A', 12, '899'], ['DMG', 'A', 2, '899']]);
});

test('ERP sheet parse finds header and sums duplicates', () => {
  const p = parseErpReferenceSheet([['Laporan'], ['BARCODE', 'SKU ID', 'SKU NAME', 'QTY'], ['899', 'a', 'A', '1.250'], ['', 'A', '', 5], ['', 'X', '', 'abc']], 'WH-CENTRAL');
  assert.equal(p.rows.length, 1);
  assert.equal(p.rows[0].qty, 1255);
  assert.equal(p.errors.length, 1);
});

test('reconcile: match, short, uncounted, unregistered and barcode matching', () => {
  const rows = reconcileStockOpname([ref({}), ref({ sku_id: 'B', barcode: '', qty: 4 }), ref({ sku_id: 'C', barcode: '', qty: 1 })], [
    count({ sku_id: '', barcode: '899', zone: 'BESAR', qty: 6, batch_code: 'P1' }), count({ sku_id: 'A', qty: 4, batch_code: 'P1', location: 'E2' }),
    count({ sku_id: 'B', qty: 3 }), count({ sku_id: 'NEW', qty: 2, unregistered: true }),
  ], 'WH-CENTRAL');
  const by = Object.fromEntries(rows.map(r => [r.skuId, r]));
  assert.equal(by.A.status, 'MATCH'); assert.equal(by.A.big, 6); assert.equal(by.A.small, 4);
  assert.deepEqual(by.A.batches, [{ batch: 'P1', expiredDate: '', locations: ['E1', 'E2'], qty: 10 }]);
  assert.equal(by.B.status, 'SHORT'); assert.equal(by.B.variance, -1);
  assert.equal(by.C.status, 'UNCOUNTED');
  assert.equal(by.NEW.status, 'OVER'); assert.equal(by.NEW.refQty, null);
  const st = stockOpnameStats(rows, [], 'WH-CENTRAL');
  assert.equal(st.skuCounted, 3); assert.equal(st.matched, 1);
});

test('Count 2 replaces Count 1 per SKU but keeps the audit trail', () => {
  const counts = [count({ qty: 7 }), count({ qty: 2, location: 'E9' }), count({ round: 2, qty: 10 })];
  const [row] = reconcileStockOpname([ref({})], counts, 'WH-CENTRAL');
  assert.equal(row.total, 10); assert.equal(row.round, 2); assert.equal(row.status, 'MATCH');
  assert.deepEqual(row.ignoredRound1, { rows: 2, qty: 9 });
  const sheets = stockOpnameReportSheets([row], counts, 'WH-CENTRAL');
  assert.equal(sheets.audit.length, 4);
  assert.equal(sheets.summary[1][8], 'MATCH');
});

test('other warehouses are not mixed', () => {
  const rows = reconcileStockOpname([ref({}), ref({ warehouse_id: 'DMG', qty: 3 })], [count({ warehouse_id: 'DMG', qty: 3 })], 'WH-CENTRAL');
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'UNCOUNTED');
});

test('lookup by barcode, sku, else null', () => {
  const cat = [{ id: 'A', skuId: 'A', skuName: 'Barang A', barcode: '899', qtyCtnSize: 24, qtyInnerSize: 6 }];
  assert.equal(lookupSoItem('899', cat, []).pcsPerCarton, 24);
  assert.equal(lookupSoItem('a', cat, []).skuId, 'A');
  assert.equal(lookupSoItem('zzz', cat, []), null);
});
