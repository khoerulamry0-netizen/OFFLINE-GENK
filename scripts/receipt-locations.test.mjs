import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptLocationOptions, recommendReceiptLocations } from '../src/utils/receiptLocations.ts';

const row = (skuId, location, qty, extra = {}) => ({ payload: { skuId, location, qty, expiredDate: '15/06/2099', warehouseId: 'WH-CENTRAL', ...extra } });
const want = (skuId, extra = {}) => ({ stock: { skuId, expiredDate: '15/06/2099', location: 'E1-01-01', ...extra } });

test('a store with one location gets it for every item, new SKUs included', () => {
  const stocks = [row('A', 'SENTUL', 2), row('B', 'sentul', 9)];
  assert.deepEqual(recommendReceiptLocations([want('A'), want('NEW')], stocks), ['SENTUL', 'SENTUL']);
  assert.deepEqual(receiptLocationOptions(stocks), ['SENTUL']);
});

test('a racked warehouse: same lot first, then the rack with most of the SKU, otherwise no guess', () => {
  const stocks = [row('A', 'R1', 3), row('A', 'R2', 50, { expiredDate: '01/01/2098' }), row('B', 'R3', 5), row('C', 'R4', 5)];
  assert.deepEqual(recommendReceiptLocations([want('A'), want('A', { expiredDate: '02/02/2097' }), want('NEW')], stocks), ['R1', 'R2', '']);
});

test('hold, damaged, transit, other-warehouse and empty racks are never suggested', () => {
  const stocks = [row('A', 'KARANTINA', 9), row('A', 'TRANSIT', 9), row('A', 'RAK DAMAGE', 9), row('A', 'R9', 9, { warehouseId: 'WH-2' }), row('A', 'R8', 0), row('A', 'R7', 9, { expiredDate: '01/01/2020' })];
  assert.deepEqual(recommendReceiptLocations([want('A')], stocks), ['']);
  assert.deepEqual(receiptLocationOptions(stocks), []);
});
