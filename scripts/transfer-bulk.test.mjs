import test from 'node:test';
import assert from 'node:assert/strict';
import { linesForLocation, sourceLocationSummary, transferConditionProblem } from '../src/utils/transferBulk.ts';
import { getCanonicalStockId } from '../src/utils/calculations.ts';

const lot = (id, location, qty, over = {}) => ({ id, skuId: 'SKU' + id, skuName: 'Uji ' + id, expiredDate: 'No Expired', location, qty,
  totalQtySku: qty, qtyCtnSize: 1, qtyCtn: 0, qtyInnerSize: 1, qtyInner: 0, qtyLoose: qty, status: 'AMAN', warehouseId: 'WH-CENTRAL', ...over });
const stock = [lot('1', 'ZONE-1', 1), lot('2', 'ZONE-1', 3), lot('3', 'E1-01-01', 50)];

test('location summary marks held racks', () => {
  const s = sourceLocationSummary(stock);
  assert.deepEqual(s.map(l => [l.location, l.lots, l.qty, l.held]), [['E1-01-01', 1, 50, false], ['ZONE-1', 2, 4, true]]);
});

test('all lots of one rack become lines, once, at free qty', () => {
  const locked = new Map([[getCanonicalStockId('SKU2', 'No Expired', 'ZONE-1', 'WH-CENTRAL'), 1]]);
  const { lines } = linesForLocation(stock, 'zone-1', locked, [], 'DAMAGE');
  assert.deepEqual(lines.map(l => [l.skuId, l.qty, l.targetLocation, l.sourceStockId]), [['SKU1', 1, 'DAMAGE', '1'], ['SKU2', 2, 'DAMAGE', '2']]);
  assert.equal(linesForLocation(stock, 'ZONE-1', new Map(), lines, 'DAMAGE').lines.length, 0);
});

test('fully reserved lots are skipped and counted', () => {
  const locked = new Map([[getCanonicalStockId('SKU1', 'No Expired', 'ZONE-1', 'WH-CENTRAL'), 1]]);
  const r = linesForLocation(stock, 'ZONE-1', locked, [], 'DAMAGE');
  assert.equal(r.lines.length, 1);
  assert.equal(r.skippedReserved, 1);
});

test('held stock may not become pickable through a transfer', () => {
  assert.equal(transferConditionProblem(stock[0], 'RACK-INBOUND'), 'HELD_TO_PICKABLE');
  assert.equal(transferConditionProblem(stock[0], 'DAMAGE'), null);
  assert.equal(transferConditionProblem(stock[2], 'RACK-INBOUND'), null);
  assert.equal(transferConditionProblem(stock[2], 'DAMAGE'), 'PICKABLE_TO_HELD');
});
