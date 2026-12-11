import test from 'node:test';
import assert from 'node:assert/strict';
import { useStockTransferHandlers } from '../src/hooks/useStockTransferHandlers.ts';

const lot = (over = {}) => ({
  id: 'SKU1_01_02_2027_RAK_A1', skuId: 'SKU1', skuName: 'Uji', expiredDate: '01/02/2027', location: 'RAK-A1',
  qty: 10, totalQtySku: 10, qtyCtnSize: 1, qtyCtn: 0, qtyInnerSize: 1, qtyInner: 0, qtyLoose: 10, status: 'AMAN', ...over,
});

function setup(saveResult) {
  const calls = { stock: 0, logs: 0 };
  globalThis.alert = () => {};
  const h = useStockTransferHandlers({
    currentUser: { fullName: 'Tester' },
    logs: [],
    orderHistoryRef: { current: [] },
    saveLogsState: () => { calls.logs++; },
    saveStockState: async () => { calls.stock++; return saveResult; },
    stock: [lot()],
  });
  return { h, calls };
}

const move = { skuId: 'SKU1', qty: 4, expiredDate: '01/02/2027', fromLocation: 'RAK-A1', toLocation: 'RAK-B1' };

test('rack transfer writes the log only after the stock save succeeds', async () => {
  const ok = setup(true);
  assert.equal(await ok.h.handleBulkInternalTransfer([move]), true);
  assert.deepEqual(ok.calls, { stock: 1, logs: 1 });

  const failed = setup(false);
  assert.equal(await failed.h.handleBulkInternalTransfer([move]), false);
  assert.deepEqual(failed.calls, { stock: 1, logs: 0 });
});

test('rack transfer refuses a lot with a different production code', async () => {
  const { h, calls } = setup(true);
  assert.equal(await h.handleBulkInternalTransfer([{ ...move, productionCode: 'PC-X' }]), false);
  assert.deepEqual(calls, { stock: 0, logs: 0 });
});
