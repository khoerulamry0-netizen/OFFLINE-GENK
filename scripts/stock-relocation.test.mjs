import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { isLocationOnlyChange, planRelocation } from '../src/utils/stockRelocation.ts';
import { prepareOrderCompletion } from '../src/utils/orderCompletion.ts';

const lot = { skuId: '9981', expiredDate: '15/10/2099', location: 'E3-01-01', warehouseId: 'WH-CENTRAL', productionCode: '0ZJ127' };
const to = { ...lot, location: 'E5-02-01' };
const order = (id, extra = {}) => ({ ...lot, id, referenceNumber: 'OUT-' + id, skuName: 'Mascara', qty: 10, status: 'Pending', picked: false, stockDeducted: false, __wms_revision: 4, ...extra });
const picked = { picked: true, isPicked: true, stockDeducted: true };
const stockRow = (id, location, qty) => ({ ...lot, id, skuName: 'Mascara', location, qty, qtyCtnSize: 0, qtyInnerSize: 0, status: 'AMAN' });

test('unpicked lines follow the stock, and can then be picked from the new rack', () => {
  const orders = [order('1'), order('2', { location: 'E9' }), order('3', { status: 'Cancelled' }), order('4', { productionCode: 'LAIN' })];
  const plan = planRelocation(orders, lot, to);
  assert.deepEqual(plan.moved.map(o => [o.id, o.location, o.__wms_revision]), [['1', 'E5-02-01', 4]]);
  assert.equal(plan.keepOldRow, false);
  const done = prepareOrderCompletion([stockRow('new', 'E5-02-01', 30)], plan.moved, [{ refNum: 'OUT-1', updatedItems: plan.moved, isPicking: true }]);
  assert.equal(done.changedStock[0].qty, 20);
});

test('picked lines stay as they are and can still be packed from the emptied old row', () => {
  const inPacking = order('1', picked);
  const plan = planRelocation([inPacking, order('2')], lot, to);
  assert.deepEqual(plan.moved.map(o => o.id), ['2']);
  assert.equal(plan.keepOldRow, true);
  const pack = stock => prepareOrderCompletion(stock, [inPacking], [{ refNum: 'OUT-1', updatedItems: [{ ...inPacking, status: 'Completed' }] }]);
  const done = pack([stockRow('old', 'E3-01-01', 0), stockRow('new', 'E5-02-01', 30)]);
  assert.deepEqual([done.orders[0].status, done.changedStock.length], ['Completed', 0]);
  assert.throws(() => pack([stockRow('new', 'E5-02-01', 30)]), /tidak ditemukan/);
});

test('only the rack may change, and waiting orders need a pickable rack', () => {
  assert.equal(isLocationOnlyChange(lot, to), true);
  assert.equal(isLocationOnlyChange(lot, lot), false);
  assert.equal(isLocationOnlyChange(lot, { ...to, productionCode: 'LAIN' }), false);
  assert.throws(() => planRelocation([order('1')], lot, { ...to, expiredDate: '01/01/2098' }), /Hanya lokasi/);
  assert.throws(() => planRelocation([order('1')], lot, { ...to, location: 'KARANTINA' }), /tidak bisa dipicking/);
  assert.equal(planRelocation([order('1', picked)], lot, { ...to, location: 'KARANTINA' }).moved.length, 0);
  assert.deepEqual(planRelocation([order('1', { pickingBy: 'Dwi' })], lot, to).beingPicked, ['OUT-1 (Dwi)']);
});

test('the edit form no longer locks the rack, and saves orders with the stock in one batch', () => {
  const form = readFileSync(new URL('../src/components/InventoryList.tsx', import.meta.url), 'utf8');
  const field = form.slice(form.indexOf('{/* Location */}', form.indexOf('Proteksi Kunci Stok')), form.indexOf('{/* Gudang Selection */}'));
  assert.doesNotMatch(field, /ActiveOrders/);
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /relocation\?\.moved \|\| \[\]\) batch\.set\(\{\.\.\.doc\(db,'orders'/);
});
