import assert from 'node:assert/strict';
import test from 'node:test';
import { computeOutboundProductivity } from '../src/utils/productivity.ts';
import { deliveryProofFolder, deliveryProofPath, toLocalInputValue } from '../src/utils/deliveryProof.ts';

const line = (ref, qty, extra) => ({ id: ref + Math.random(), referenceNumber: ref, skuId: 'S', skuName: 'S', qty, location: 'L', expiredDate: '-', timestamp: '2026-12-10T00:00:00Z', scanned: true, status: 'Completed', ...extra });
const day = { fromMs: Date.parse('2026-12-10T00:00:00Z'), toMs: Date.parse('2026-12-11T00:00:00Z') };

test('productivity: picking and packing credited per person, direct outbound separate', () => {
  const orders = [
    line('A', 10, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-10T02:00:00Z', packedById: 'k1', packedBy: 'Packer Satu', packedAt: '2026-12-10T03:00:00Z' }),
    line('A', 5, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-10T02:05:00Z', packedById: 'k1', packedBy: 'Packer Satu', packedAt: '2026-12-10T03:00:00Z' }),
    line('B', 20, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-10T04:00:00Z', status: 'Pending' }),
    line('C', 7, { pickedById: 'a1', pickedBy: 'Admin', pickedAt: '2026-12-10T05:00:00.000Z', packedById: 'a1', packedBy: 'Admin', packedAt: '2026-12-10T05:00:01.000Z' }),
    line('D', 3, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-09T23:00:00Z' }), // outside range
    line('E', 9, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-10T06:00:00Z', status: 'Cancelled' }),
    line('OUT-QUICK-1', 9, { pickedById: 'p1', pickedBy: 'Picker Satu', pickedAt: '2026-12-10T06:00:00Z' }),
  ];
  const r = computeOutboundProductivity(orders, day);
  const p1 = r.rows.find(x => x.key === 'p1');
  assert.deepEqual([p1.pickOrders, p1.pickLines, p1.pickPcs, p1.packOrders], [2, 3, 35, 0]);
  assert.equal(p1.activeMinutes, 120);
  assert.equal(p1.pcsPerHour, 18);
  const k1 = r.rows.find(x => x.key === 'k1');
  assert.deepEqual([k1.packOrders, k1.packLines, k1.packPcs, k1.pcsPerHour], [1, 2, 15, null]);
  const a1 = r.rows.find(x => x.key === 'a1');
  assert.deepEqual([a1.directOrders, a1.pickPcs, a1.packPcs], [1, 0, 0]);
  assert.deepEqual(r.totals, { pickOrders: 2, pickPcs: 35, packOrders: 1, packPcs: 15, directOrders: 1 });
  assert.equal(r.rows[0].key, 'p1');
});

test('productivity: include filter and name-only people', () => {
  const orders = [
    line('A', 4, { orderType: 'B2B', pickedBy: 'Budi', pickedAt: '2026-12-10T02:00:00Z' }),
    line('B', 6, { orderType: 'ONLINE', pickedBy: 'budi', pickedAt: '2026-12-10T02:00:00Z' }),
  ];
  const r = computeOutboundProductivity(orders, { ...day, include: o => o.orderType === 'B2B' });
  assert.deepEqual(r.rows.map(x => [x.name, x.pickPcs]), [['Budi', 4]]);
});

test('delivery proof paths match the database folder rule', () => {
  assert.equal(deliveryProofFolder('OCI', 'PO 3/A'), 'OCI/PO_3_A/');
  assert.equal(deliveryProofPath('OCI', ' PO-1 ', 'photo', 'u1', 'jpg'), 'OCI/PO-1/photo-u1.jpg');
  assert.equal(toLocalInputValue(new Date(2026, 0, 5, 7, 3)), '2026-01-05T07:03');
});
