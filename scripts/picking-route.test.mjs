import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { comparePickingRoute, describeRouteConfig } from '../src/utils/warehouseRouting.ts';

// CENTER: blocks of 3 columns, level 1 to 5 then back down, zig-zag inside each level.
const code = (...parts) => parts.map(n => String(n).padStart(2, '0')).join('-');
const route = [1, 2].flatMap(aisle => [0, 1, 2, 3, 4].flatMap(block => {
  const levels = block % 2 ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5];
  return levels.flatMap(level => (level % 2 ? [1, 2, 3] : [3, 2, 1]).map(col => code(aisle, level, block * 3 + col)));
}));
const custom = aisleSequence => ({ pattern: 'CUSTOM', aisleSequence });
const order = (locations, config) => [...locations].sort((a, b) => comparePickingRoute(a, b, config));

test('picking follows a custom route of full rack codes exactly', () => {
  assert.equal(route.length, 150);
  assert.deepEqual(route.slice(0, 9), ['01-01-01', '01-01-02', '01-01-03', '01-02-03', '01-02-02', '01-02-01', '01-03-01', '01-03-02', '01-03-03']);
  assert.deepEqual(order([...route].sort(), custom(route)), route);
  assert.deepEqual(order([...route].reverse(), custom(route)), route);
});

test('racks outside the route come last', () => {
  assert.deepEqual(order(['DAMAGE', 'D11-01-02', 'TRANSIT OFFLINE', '02-05-15', '01-01-01'], custom(route)),
    ['01-01-01', '02-05-15', 'D11-01-02', 'TRANSIT OFFLINE', 'DAMAGE']);
});

test('aisle names keep working and can be mixed with rack codes', () => {
  assert.deepEqual(order(['01-01-01', 'E11-01-01', 'F1-01-01', 'E2-03-01', 'E2-01-02'], custom(['F', 'E', '01-01-01'])),
    ['F1-01-01', 'E2-01-02', 'E2-03-01', 'E11-01-01', '01-01-01']);
  assert.deepEqual(order(['D6-01-01', 'F4-01-01', 'E10-01-01', 'E9-01-01', 'D11-01-01'], undefined),
    ['E9-01-01', 'E10-01-01', 'F4-01-01', 'D11-01-01', 'D6-01-01']);
});

test('a long route is shown in short form', () => {
  assert.equal(describeRouteConfig(custom(route)), 'Kustom Manual (01-01-01 → 01-01-02 → … → 02-05-15, 150 titik)');
  assert.equal(describeRouteConfig(custom(['F', 'E'])), 'Kustom Manual (F → E)');
});

test('every picking screen sorts with the route of the warehouse', () => {
  const read = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
  assert.match(read('components/BulkOutbound.tsx'), /setPickingItems\(\[\.\.\.confirmed\]\.sort\(\(a,b\)=>comparePickingRoute\(a\.location,b\.location,activeRouteConfig\)\)\)/);
  assert.match(read('components/BatchPickingModal.tsx'), /comparePickingRoute\(a\.location, b\.location, effectiveRouteConfig\)/);
  assert.match(read('components/MabangWmsOutbound.tsx'), /comparePickingRoute\(itemA\.location, itemB\.location, pickingRouteConfig\)/);
  assert.match(read('App.tsx'), /pickingRouteConfig=\{ensureCentralWarehouse\(warehouses\)\[0\]\?\.pickingRouteConfig\}/);
});
