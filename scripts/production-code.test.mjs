import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeProductionCode,
  getCanonicalStockId,
  findStockIndex,
  deduplicateAndMergeStock,
} from '../src/utils/calculations.ts';

test('normalizeProductionCode trims, collapses spaces, uppercases and caps at 64', () => {
  assert.equal(normalizeProductionCode('  pc  01/a '), 'PC 01/A');
  assert.equal(normalizeProductionCode(undefined), '');
  assert.equal(normalizeProductionCode(null), '');
  assert.equal(normalizeProductionCode('x'.repeat(80)).length, 64);
});

test('stock id without production code is unchanged', () => {
  assert.equal(
    getCanonicalStockId('sku1', '01/02/2027', 'rak-a1'),
    getCanonicalStockId('sku1', '01/02/2027', 'rak-a1', undefined, ''),
  );
  assert.ok(!getCanonicalStockId('SKU1', '01/02/2027', 'RAK-A1').includes('_PC_'));
});

test('stock id with production code gets a normalized _PC_ suffix', () => {
  const id = getCanonicalStockId('SKU1', '01/02/2027', 'RAK-A1', undefined, ' pc 01/a-b.c ');
  assert.ok(id.endsWith('_PC_PC_01_A_B_C'), id);
  assert.notEqual(id, getCanonicalStockId('SKU1', '01/02/2027', 'RAK-A1'));
});

test('lots that differ only by production code stay separate', () => {
  const base = { skuId: 'SKU1', skuName: 'A', expiredDate: '01/02/2027', location: 'RAK-A1', qty: 5,
    totalQtySku: 0, qtyCtnSize: 1, qtyCtn: 0, qtyInnerSize: 1, qtyInner: 0, qtyLoose: 0, status: 'AMAN' };
  const a = { ...base, id: getCanonicalStockId('SKU1', '01/02/2027', 'RAK-A1', undefined, 'PC1'), productionCode: 'PC1' };
  const b = { ...base, id: getCanonicalStockId('SKU1', '01/02/2027', 'RAK-A1', undefined, 'PC2'), productionCode: 'PC2' };
  const merged = deduplicateAndMergeStock([a, b]);
  assert.equal(merged.length, 2);
  assert.equal(findStockIndex([a, b], 'SKU1', '01/02/2027', 'RAK-A1', undefined, undefined, 'pc2'), 1);
});
