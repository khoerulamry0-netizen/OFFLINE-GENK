import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isStockPickable } from '../src/utils/calculations.ts';
import { inventoryStatus } from '../src/utils/inventoryView.ts';

const row = (location, extra = {}) => ({ skuId: 'A', qty: 5, location, status: 'AMAN', expiredDate: '20/07/2099', ...extra });

test('stock in transit areas can be picked and is labelled Transit, not Buffer', () => {
  for (const location of ['TRANSIT', 'TRANSIT OFFLINE', 'transit-offline', 'TRANSIT URUTAN 1']) {
    assert.equal(isStockPickable(row(location)), true, location);
    assert.equal(inventoryStatus(row(location)).label, 'Transit', location);
  }
});

test('Urban, quarantine, damaged and expired transit stock stays held', () => {
  for (const location of ['TRANSIT-UR', 'TRANSIT UR', 'TRANSIT-UR-01', 'TRANSIT URBAN', 'TRANSIT DAMAGE', 'KARANTINA TRANSIT', 'STAGING-IN', 'BUFFER'])
    assert.equal(isStockPickable(row(location)), false, location);
  assert.equal(isStockPickable(row('TRANSIT OFFLINE', { expiredDate: '20/07/2020' })), false);
});

test('the server uses the same transit rule', () => {
  const sql = readFileSync(new URL('../supabase/setup-baru/17_transit_pickable.sql', import.meta.url), 'utf8');
  assert.ok(sql.includes('urban|transit[-_ ]*ur([^a-z]|$))'));
  assert.doesNotMatch(sql, /<> 'transit'/);
});
