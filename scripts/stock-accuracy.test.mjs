import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStockAccuracy, isWithinTolerance, locationZone } from '../src/utils/stockAccuracy.ts';

const FROM = Date.parse('2026-12-01T00:00:00');
const TO = Date.parse('2026-12-31T00:00:00');
let n = 0;
const audit = (over = {}) => ({
  id: `A${++n}`,
  timestamp: '2026-12-10T09:00:00',
  skuId: 'SKU1',
  skuName: 'Barang 1',
  location: 'A-01-01',
  expiredDate: '2027-01-01',
  systemQty: 10,
  physicalQty: 10,
  difference: 0,
  status: 'MATCH',
  operator: 'Budi',
  stockCount: { sessionId: 'S1', mode: 'DCC', state: 'APPROVED', warehouseId: 'WH-CENTRAL' },
  ...over,
});
const run = (audits, opts = {}) => computeStockAccuracy(audits, { fromMs: FROM, toMs: TO, ...opts });

test('line and unit accuracy, kinds and net/abs variance', () => {
  const r = run([
    audit(),
    audit({ skuId: 'SKU2', location: 'A-01-02', physicalQty: 8 }),
    audit({ skuId: 'SKU3', location: 'B-02-01', physicalQty: 12 }),
    audit({ skuId: 'SKU4', location: 'B-02-02', systemQty: 0, physicalQty: 3 }),
    audit({ skuId: 'SKU5', location: 'B-02-03', systemQty: 5, physicalQty: 0 }),
  ]);
  const t = r.totals;
  assert.equal(t.lines, 5);
  assert.equal(t.accurate, 1);
  assert.equal(t.lineAccuracyPct, 20);
  assert.equal(t.systemQty, 35);
  assert.equal(t.netVariance, -2 + 2 + 3 - 5);
  assert.equal(t.absVariance, 12);
  assert.equal(t.unitAccuracyPct, Math.round((1 - 12 / 35) * 1000) / 10);
  assert.deepEqual([t.minus, t.plus, t.found, t.missing], [1, 1, 1, 1]);
  assert.deepEqual(r.byZone.map(z => z.key).sort(), ['A', 'B']);
  assert.equal(r.bySku[0].key, 'SKU5');
  assert.equal(r.bySku.length, 4, 'matching SKUs are left out of the variance list');
});

test('recount supersedes the first count; pending and recount are excluded', () => {
  const r = run([
    audit({ physicalQty: 7, timestamp: '2026-12-10T09:00:00', stockCount: { sessionId: 'S1', mode: 'DCC', state: 'RECOUNT' } }),
    audit({ physicalQty: 10, timestamp: '2026-12-10T10:00:00' }),
    audit({ skuId: 'SKU2', stockCount: { sessionId: 'S1', mode: 'DCC', state: 'PENDING' } }),
    audit({ skuId: 'SKU3', stockCount: { sessionId: 'S1', mode: 'DCC', state: 'RECOUNT' } }),
  ]);
  assert.equal(r.totals.lines, 1);
  assert.equal(r.totals.lineAccuracyPct, 100);
  assert.deepEqual(r.pending, { awaitingApproval: 1, recount: 1 });
});

test('separate sessions of the same line both count', () => {
  const r = run([audit(), audit({ stockCount: { sessionId: 'S2', mode: 'DCC', state: 'APPROVED' }, physicalQty: 9 })]);
  assert.equal(r.totals.lines, 2);
  assert.equal(r.totals.accurate, 1);
});

test('filters: period, warehouse, mode; item counts and legacy audits', () => {
  const r = run([
    audit({ timestamp: '2026-11-30T23:59:00' }),
    audit({ timestamp: '2026-12-31T00:00:00' }),
    audit({ skuId: 'X', stockCount: { sessionId: 'S9', mode: 'OPNAME', state: 'APPROVED', warehouseId: 'WH-B' } }),
    audit({ skuId: 'IC', itemCount: { sessionId: 'I1' } }),
    audit({ skuId: 'LEGACY', stockCount: undefined }),
    audit({ skuId: 'OK' }),
  ]);
  assert.deepEqual(r.lines.map(l => l.skuId).sort(), ['LEGACY', 'OK', 'X']);
  const whB = audit({ skuId: 'X', stockCount: { sessionId: 'S9', mode: 'OPNAME', state: 'APPROVED', warehouseId: 'WH-B' } });
  assert.deepEqual(run([whB, audit()], { warehouseId: 'wh-b' }).lines.map(l => l.skuId), ['X']);
  assert.deepEqual(run([audit(), audit({ skuId: 'O', stockCount: { sessionId: 'S3', mode: 'OPNAME', state: 'APPROVED' } })], { mode: 'DCC' }).lines.map(l => l.skuId), ['SKU1']);
});

test('tolerance', () => {
  assert.equal(isWithinTolerance(100, 98, 2), true);
  assert.equal(isWithinTolerance(100, 97, 2), false);
  assert.equal(isWithinTolerance(0, 1, 5), false);
  assert.equal(isWithinTolerance(5, 5, 0), true);
  const r = run([audit({ systemQty: 100, physicalQty: 99 })], { tolerancePct: 1 });
  assert.equal(r.totals.lineAccuracyPct, 100);
  assert.equal(r.totals.absVariance, 1, 'tolerance does not hide the variance itself');
});

test('value from catalog price and coverage against stock', () => {
  const r = run(
    [audit({ physicalQty: 8 }), audit({ skuId: 'NOPRICE', location: 'C-1', physicalQty: 11 })],
    {
      catalog: [{ skuId: 'sku1', sellingPrice: 5000, brand: 'Merek' }],
      stock: [
        { skuId: 'SKU1', location: 'A-01-01', qty: 10, warehouseId: 'WH-CENTRAL' },
        { skuId: 'SKU9', location: 'Z-9', qty: 4, warehouseId: 'WH-CENTRAL' },
        { skuId: 'SKU8', location: 'Z-8', qty: 0, warehouseId: 'WH-CENTRAL' },
      ],
    }
  );
  assert.equal(r.totals.valueVariance, -10000);
  assert.equal(r.lines.find(l => l.skuId === 'SKU1').brand, 'Merek');
  assert.equal(r.lines.find(l => l.skuId === 'NOPRICE').value, null);
  assert.deepEqual(r.coverage, { skuCounted: 2, skuWithStock: 2, locationsCounted: 2, locationsWithStock: 2 });
});

test('empty input and zone helper', () => {
  const r = run([]);
  assert.equal(r.totals.lines, 0);
  assert.equal(r.totals.lineAccuracyPct, null);
  assert.equal(r.totals.unitAccuracyPct, null);
  assert.equal(locationZone('a-01-02'), 'A');
  assert.equal(locationZone('RAK1'), 'RAK1');
  assert.equal(locationZone(''), '-');
});
