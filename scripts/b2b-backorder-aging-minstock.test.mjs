import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareBackorderSplit, nextBackorderRef } from '../src/utils/orderBackorder.ts';
import { getOrderAge, summarizeOrderAges } from '../src/utils/orderAging.ts';
import { computeMinStockAlerts, normalizeMinStock } from '../src/utils/minStock.ts';

const row = (id, sku, qty, extra = {}) => ({
  id, referenceNumber: 'PO-1', orderNumber: 'PO-1', skuId: sku, skuName: sku, qty, location: 'E1-01',
  expiredDate: '01/01/2030', warehouseId: 'WH-CENTRAL', timestamp: '2026-12-10T00:00:00Z', status: 'Pending',
  scanned: false, picked: false, stockDeducted: false, batchNumber: 'PO-1', __wms_revision: 3, ...extra,
});
const opts = { actor: 'Supervisor A', now: '2026-12-11T01:00:00Z', newId: (() => { let n = 0; return () => 'ord_bo_' + ++n; })() };

test('backorder: partial line splits, full-short line moves, issue resolved, nothing deleted', () => {
  const orders = [
    row('a', 'SKU1', 10, { issueReportedAt: '2026-12-11T00:00:00Z', issueType: 'Stok Kurang', pickingBy: 'Picker 1' }),
    row('b', 'SKU2', 5),
    row('c', 'SKU3', 4),
  ];
  const plan = prepareBackorderSplit(orders, 'PO-1', { a: 6, b: 5, c: 0 }, opts);
  assert.equal(plan.backorderRef, 'PO-1-BO1');
  assert.equal(plan.shipTotal, 11);
  assert.equal(plan.backorderTotal, 8);
  const a = plan.updates.find(o => o.id === 'a');
  assert.equal(a.qty, 6);
  assert.equal(a.referenceNumber, 'PO-1');
  assert.equal(a.issueResolvedBy, 'Supervisor A');
  assert.equal(a.pickingBy, undefined);
  assert.equal(a.__wms_revision, 3);
  const c = plan.updates.find(o => o.id === 'c');
  assert.equal(c.referenceNumber, 'PO-1-BO1');
  assert.equal(c.backorderOf, 'PO-1');
  assert.equal(c.__wms_revision, 3, 'moved row keeps revision for optimistic locking');
  assert.equal(plan.creates.length, 1);
  const created = plan.creates[0];
  assert.deepEqual([created.id, created.skuId, created.qty, created.referenceNumber, created.batchNumber, created.status],
    ['ord_bo_1', 'SKU1', 4, 'PO-1-BO1', 'PO-1-BO1', 'Pending']);
  assert.equal(created.__wms_revision, undefined);
  assert.equal(created.issueType, undefined);
  assert.equal(created.stockDeducted, false);
  // total qty per SKU is preserved
  const total = sku => [...plan.updates, ...plan.creates].filter(o => o.skuId === sku).reduce((n, o) => n + o.qty, 0);
  assert.deepEqual([total('SKU1'), total('SKU2'), total('SKU3')], [10, 5, 4]);
});

test('backorder: guards', () => {
  const orders = [row('a', 'SKU1', 10), row('b', 'SKU2', 5)];
  assert.throws(() => prepareBackorderSplit(orders, 'PO-1', { a: 10, b: 5 }, opts), /Tidak ada qty/);
  assert.throws(() => prepareBackorderSplit(orders, 'PO-1', { a: 0, b: 0 }, opts), /Minimal satu SKU/);
  assert.throws(() => prepareBackorderSplit(orders, 'PO-1', { a: 11 }, opts), /0–10/);
  assert.throws(() => prepareBackorderSplit(orders, 'PO-1', { a: 2.5 }, opts), /bilangan bulat/);
  assert.throws(() => prepareBackorderSplit(orders, 'PO-1', { zzz: 1 }, opts), /berubah/);
  assert.throws(() => prepareBackorderSplit([row('a', 'SKU1', 10, { picked: true })], 'PO-1', { a: 5 }, opts), /sudah dipick/);
  assert.throws(() => prepareBackorderSplit([row('a', 'SKU1', 10, { stockDeducted: true })], 'PO-1', { a: 5 }, opts), /sudah dipick/);
  assert.throws(() => prepareBackorderSplit([row('a', 'SKU1', 10, { status: 'Completed' })], 'PO-1', { a: 5 }, opts), /tidak ditemukan/);
});

test('backorder reference numbering', () => {
  assert.equal(nextBackorderRef('PO-1', ['PO-1', 'PO-1-BO1']), 'PO-1-BO2');
  assert.equal(nextBackorderRef('PO-1-BO1', ['PO-1', 'PO-1-BO1']), 'PO-1-BO2');
  assert.equal(nextBackorderRef('po-x', []), 'po-x-BO1');
});

test('order aging levels and labels', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  assert.deepEqual(getOrderAge('2026-12-11T11:30:00Z', now), { hours: 0.5, label: '30 mnt', level: 'ok' });
  assert.equal(getOrderAge('2026-12-11T02:00:00Z', now).label, '10 jam');
  assert.deepEqual(['level', 'label'].map(k => getOrderAge('2026-12-10T09:00:00Z', now)[k]), ['warn', '1 hr 3 jam']);
  assert.deepEqual(['level', 'label'].map(k => getOrderAge('2026-12-09T12:00:00Z', now)[k]), ['late', '2 hr']);
  assert.equal(getOrderAge(undefined, now), null);
  assert.equal(getOrderAge('bukan tanggal', now), null);
  assert.deepEqual(summarizeOrderAges(['2026-12-11T11:00:00Z', '2026-12-10T09:00:00Z', '2026-12-08T00:00:00Z', undefined], now), { warn: 1, late: 1 });
});

test('min stock alerts use free (unreserved, pickable) stock', () => {
  const st = (id, sku, qty, location = 'E1-01', status = 'AMAN', expiredDate = '01/01/2030') =>
    ({ id, skuId: sku, skuName: sku, qty, location, status, expiredDate, warehouseId: 'WH-CENTRAL', qtyCtnSize: 144, qtyInnerSize: 12 });
  const stock = [st('s1', 'SKU1', 30), st('s2', 'SKU1', 20, 'E2-01'), st('s3', 'SKU2', 100), st('s4', 'SKU3', 50, 'KARANTINA', 'Karantina')];
  const orders = [{ id: 'o', referenceNumber: 'R', skuId: 'SKU1', qty: 15, location: 'E1-01', expiredDate: '01/01/2030', warehouseId: 'WH-CENTRAL', status: 'Pending', stockDeducted: false, picked: false }];
  const catalog = [
    { id: 'SKU1', skuId: 'SKU1', skuName: 'A', qtyCtnSize: 144, qtyInnerSize: 12, minStock: 40 },
    { id: 'SKU2', skuId: 'SKU2', skuName: 'B', qtyCtnSize: 144, qtyInnerSize: 12, minStock: 50 },
    { id: 'SKU3', skuId: 'SKU3', skuName: 'C', qtyCtnSize: 144, qtyInnerSize: 12, minStock: 10 },
    { id: 'SKU4', skuId: 'SKU4', skuName: 'D', qtyCtnSize: 144, qtyInnerSize: 12 },
  ];
  const alerts = computeMinStockAlerts(catalog, stock, orders);
  assert.deepEqual(alerts.map(a => [a.skuId, a.freeQty, a.goodQty, a.shortBy]), [['SKU3', 0, 0, 10], ['SKU1', 35, 50, 5]]);
  assert.deepEqual([normalizeMinStock(''), normalizeMinStock(0), normalizeMinStock(-1), normalizeMinStock(2.5), normalizeMinStock('12')], [null, null, null, null, 12]);
});

test('backorder batch records: original batch corrected, backorder batch created', async () => {
  const { planBackorderBatchRecords } = await import('../src/utils/orderBackorder.ts');
  const orders = [row('a', 'SKU1', 10), row('b', 'SKU2', 5), row('c', 'SKU3', 4)];
  const plan = prepareBackorderSplit(orders, 'PO-1', { a: 6, c: 0 }, opts);
  const batches = [
    { id: 'BATCH-1', batchNumber: 'PO-1', items: orders.map(o => ({ ...o })), totalPcs: 19, totalSkus: 3, __wms_revision: 7 },
    { id: 'BATCH-X', batchNumber: 'OTHER', items: [{ id: 'z', skuId: 'S', qty: 1 }] },
  ];
  const out = planBackorderBatchRecords(batches, plan, { actor: 'Sup', now: opts.now });
  assert.equal(out.length, 2);
  const orig = out.find(b => b.id === 'BATCH-1');
  assert.deepEqual(orig.items.map(i => [i.id, i.qty]), [['a', 6], ['b', 5]]);
  assert.deepEqual([orig.totalPcs, orig.totalSkus, orig.__wms_revision], [11, 2, 7]);
  const bo = out.find(b => b.batchNumber === plan.backorderRef);
  assert.deepEqual([bo.id, bo.shippingStatus, bo.totalPcs, bo.totalSkus, bo.backorderOf], ['BATCH-PO-1-BO1', 'BELUM_TERKIRIM', 8, 2, 'PO-1']);
  assert.ok(bo.items.every(i => i.__wms_revision === undefined));
  assert.throws(() => planBackorderBatchRecords([{ id: 'B', batchNumber: 'PO-1-BO1', items: [] }], plan, { actor: 'Sup', now: opts.now }), /sudah ada/);
});
