import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBoxReceipts, cartonNumberOf } from '../src/utils/orderReceipt.ts';

const row = (id, sku, boxes, extra = {}) => ({
  id, referenceNumber: 'OUT-1', orderNumber: 'SO-1', skuId: sku, skuName: sku, qty: boxes.reduce((n, b) => n + b.qty, 0),
  status: 'Completed', location: 'A1', expiredDate: '01/01/2030', packingBoxes: boxes, timestamp: '2026-12-14T00:00:00Z', ...extra,
});

test('carton number comes from the box number suffix, else its position', () => {
  assert.equal(cartonNumberOf('BOX-003', ['BOX-001', 'BOX-003']), 3);
  assert.equal(cartonNumberOf('KARDUS-A', ['KARDUS-A', 'KARDUS-B']), 1);
  assert.equal(cartonNumberOf('KARDUS-B', ['KARDUS-A', 'KARDUS-B']), 2);
});

test('box receipts carry the invoice and "CTN x FROM y" totals', () => {
  const rows = [
    row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 5 }, { boxNumber: 'BOX-002', qty: 5 }], { invoiceNumber: 'INV-77', cartonTotal: 3 }),
    row('b', 'S2', [{ boxNumber: 'BOX-003', qty: 4 }], { invoiceNumber: 'INV-77', cartonTotal: 3 }),
  ];
  const receipts = buildBoxReceipts(rows, 'CENTER');
  assert.deepEqual(receipts.map(r => [r.boxNumber, r.cartonNumber, r.cartonTotal, r.invoiceNumber]), [
    ['BOX-001', 1, 3, 'INV-77'], ['BOX-002', 2, 3, 'INV-77'], ['BOX-003', 3, 3, 'INV-77'],
  ]);
});

test('without a packer total, a finished order counts its boxes; an open box shows no total', () => {
  const rows = [row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 2 }, { boxNumber: 'BOX-002', qty: 2 }])];
  assert.equal(buildBoxReceipts(rows, 'CENTER')[0].cartonTotal, 2);
  const packing = [{ ...rows[0], status: 'Pending' }];
  assert.equal(buildBoxReceipts(packing, 'CENTER', 'BOX-002')[0].cartonTotal, undefined);
});
