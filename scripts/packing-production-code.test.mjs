import assert from 'node:assert/strict';
import test from 'node:test';
import { needsProductionCode, rowsForProductionCode, checkTypedProductionCodes, productionCodeGroups } from '../src/utils/packingProductionCode.ts';

const rows = [
  { id: 'a', productionCode: '0ZF15' },
  { id: 'b', productionCode: ' 0zf16 ' },
  { id: 'c', productionCode: '' },
];

test('a SKU needs code verification only when one of its rows has a production code', () => {
  assert.equal(needsProductionCode(rows), true);
  assert.equal(needsProductionCode([{ productionCode: '' }, {}]), false);
});

test('scanned code selects only the rows with that code (case/spacing ignored); "-" selects rows without code', () => {
  assert.deepEqual(rowsForProductionCode(rows, '0zf15').map(r => r.id), ['a']);
  assert.deepEqual(rowsForProductionCode(rows, '0ZF16').map(r => r.id), ['b']);
  assert.deepEqual(rowsForProductionCode(rows, '-').map(r => r.id), ['c']);
  assert.deepEqual(rowsForProductionCode(rows, 'WRONG'), []);
  assert.deepEqual(rowsForProductionCode(rows, '  '), []);
});

test('typed codes for the manual shortcut must match the order codes exactly', () => {
  assert.equal(checkTypedProductionCodes(rows, '0zf16, 0ZF15').ok, true);
  assert.deepEqual(checkTypedProductionCodes(rows, '0ZF15'), { ok: false, missing: 1, extra: [] });
  assert.deepEqual(checkTypedProductionCodes(rows, '0ZF15,0ZF16,XX9'), { ok: false, missing: 0, extra: ['XX9'] });
  assert.equal(checkTypedProductionCodes([{ productionCode: '' }], '').ok, false);
});

test('groups rows by production code', () => {
  assert.deepEqual(productionCodeGroups(rows).map(g => [g.code, g.items.length]), [['0ZF15', 1], ['0ZF16', 1], ['', 1]]);
});
