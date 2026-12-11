import test from 'node:test';
import assert from 'node:assert/strict';
import { findLockedStockViolations, keepOtherWarehouses, lotCanonicalId } from '../src/utils/stockImportGuard.ts';
import { getProductPackSizes } from '../src/utils/calculations.ts';

const lot = (over = {}) => ({ skuId: 'SKU1', expiredDate: '01/02/2027', location: 'RAK-A1', warehouseId: 'WH-CENTRAL', qty: 10, ...over });

test('replace import keeps every other warehouse', () => {
  const kept = keepOtherWarehouses([lot(), lot({ warehouseId: 'WH-SUB' }), lot({ warehouseId: undefined })], 'WH-CENTRAL');
  assert.deepEqual(kept.map(s => s.warehouseId), ['WH-SUB']);
});

test('import may not lower a lot below its allocated qty', () => {
  const locked = new Map([[lotCanonicalId(lot()), 6]]);
  const v = findLockedStockViolations([lot()], [lot({ qty: 4 })], locked);
  assert.equal(v.length, 1);
  assert.equal(v[0].nextQty, 4);
  assert.equal(findLockedStockViolations([lot()], [lot({ qty: 6 })], locked).length, 0);
  // lot removed entirely (replace mode) is a violation too
  assert.equal(findLockedStockViolations([lot()], [], locked).length, 1);
});

test('production code is part of the lot that is checked', () => {
  const locked = new Map([[lotCanonicalId(lot({ productionCode: 'P1' })), 5]]);
  assert.equal(findLockedStockViolations([lot({ productionCode: 'P1' })], [lot({ productionCode: 'P1', qty: 2 })], locked).length, 1);
  assert.equal(findLockedStockViolations([lot({ productionCode: 'P1' })], [lot({ productionCode: 'P1' }), lot({ qty: 2 })], locked).length, 0);
});

test('an already-short lot is only reported when the import shortens it further', () => {
  const locked = new Map([[lotCanonicalId(lot()), 20]]);
  assert.equal(findLockedStockViolations([lot()], [lot()], locked).length, 0);
  assert.equal(findLockedStockViolations([lot()], [lot({ qty: 9 })], locked).length, 1);
});

test('unknown SKUs no longer inherit built-in pack sizes from another company', () => {
  assert.deepEqual(getProductPackSizes('1014-01'), { qtyCtnSize: 720, qtyInnerSize: 12 });
  assert.deepEqual(getProductPackSizes('10'), { qtyCtnSize: 720, qtyInnerSize: 12 });
});
