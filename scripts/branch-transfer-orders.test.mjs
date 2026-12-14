import test from 'node:test';
import assert from 'node:assert/strict';
import { branchTransferReference, buildBranchTransferOrders, transferPickingProgress, unpickableTransferLines, isBranchTransferOrder } from '../src/utils/branchTransferOrders.ts';
import { getMonthlyTurnover } from '../src/utils/dashboardView.ts';

const transfer = {
  id: '3f2a9c1e-7b44-4d2e-9a10-aa00bb11cc22', destination_branch: 'BDG', notes: 'Truk B 1234',
  items: [
    { stock_id: 'A', qty: 4, stock: { skuId: 'SKU-1', skuName: 'Satu', expiredDate: '31/12/2027', location: 'E1-01-01', warehouseId: 'WH-CENTRAL', productionCode: 'PC9' } },
    { stock_id: 'B', qty: 2, stock: { skuId: 'SKU-2', skuName: 'Dua', expiredDate: '31/12/2027', location: 'E1-02-01' } },
  ],
};

test('reference is TC- plus first 8 hex chars', () => {
  assert.equal(branchTransferReference(transfer.id), 'TC-3F2A9C1E');
});

test('builds pending B2B orders marked as branch transfer', () => {
  const orders = buildBranchTransferOrders(transfer, 'Bandung');
  assert.equal(orders.length, 2);
  for (const o of orders) {
    assert.equal(o.status, 'Pending');
    assert.equal(o.orderType, 'B2B');
    assert.equal(o.orderSource, 'BRANCH_TRANSFER');
    assert.equal(o.branchTransferId, transfer.id);
    assert.equal(o.referenceNumber, 'TC-3F2A9C1E');
    assert.match(o.customerName, /TRANSFER CABANG → BDG — Bandung/);
    assert.ok(isBranchTransferOrder(o));
  }
  assert.equal(orders[0].productionCode, 'PC9');
  assert.equal(orders[1].warehouseId, 'WH-CENTRAL');
  assert.equal(orders[1].productionCode, undefined);
});

test('held stock cannot go through picking', () => {
  assert.deepEqual(unpickableTransferLines(transfer), []);
  const held = { ...transfer, items: [{ stock_id: 'Z', qty: 1, stock: { skuId: 'SKU-3', expiredDate: '31/12/2027', location: 'ZONE-1' } }] };
  assert.equal(unpickableTransferLines(held).length, 1);
});

test('progress counts picked/packed and ignores cancelled', () => {
  const rows = [
    { branchTransferId: transfer.id, status: 'Completed', stockDeducted: true },
    { branchTransferId: transfer.id, status: 'Pending', stockDeducted: true },
    { branchTransferId: transfer.id, status: 'Cancelled' },
    { branchTransferId: 'other', status: 'Completed', stockDeducted: true },
  ];
  assert.deepEqual(transferPickingProgress(rows, transfer.id), { total: 2, picked: 2, packed: 1, cancelled: 1, done: false });
  rows[1].status = 'Completed';
  assert.equal(transferPickingProgress(rows, transfer.id).done, true);
});

test('branch transfer orders are not counted as turnover', () => {
  const now = new Date('2026-12-10T05:00:00Z');
  const base = { status: 'Completed', qty: 10, skuId: 'SKU-1', completedAt: '2026-12-09T05:00:00Z', timestamp: '2026-12-09T05:00:00Z' };
  const rows = getMonthlyTurnover([base, { ...base, orderSource: 'BRANCH_TRANSFER', branchTransferId: transfer.id }], [{ skuId: 'SKU-1', sellingPrice: 1000 }], now);
  assert.equal(rows[0].amount, 10000);
});

test('Riwayat Order hides branch-transfer orders (they live in the Transfer Cabang menu)', async () => {
  const { readFileSync } = await import('node:fs');
  const history = readFileSync(new URL('../src/components/HistoryOrder.tsx', import.meta.url), 'utf8');
  const bulk = readFileSync(new URL('../src/components/BulkOutbound.tsx', import.meta.url), 'utf8');
  assert.match(history, /const orderHistory = useMemo\(\(\) => allOrderHistory\.filter\(order => !isBranchTransferOrder\(order\)\)/);
  assert.match(bulk, /const regularOrderHistory = useMemo[\s\S]{0,400}!isBranchTransferOrder\(item\)/);
});
