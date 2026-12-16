import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planStockOut, nextStockOutNumber, stockOutCondition, stockOutExportRows } from '../src/utils/stockOut.ts';

const lot = (over) => ({ id: 'A', skuId: 'HC010', skuName: 'Item', expiredDate: '01/01/2030', location: 'URBAN-01', qty: 10, totalQtySku: 10, qtyCtnSize: 144, qtyCtn: 0, qtyInnerSize: 12, qtyInner: 0, qtyLoose: 10, status: 'AMAN', ...over });
const ok = { reason: 'PEMUSNAHAN', recipient: 'Vendor' };

test('plans qty reduction per stock row and merges duplicate lines', () => {
  const plan = planStockOut([lot()], { ...ok, lines: [{ stockId: 'A', qty: 3 }, { stockId: 'A', qty: 2 }] }, () => 0);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.rows.map(r => [r.qty, r.remaining]), [[5, 5]]);
});

test('cannot take more than free qty (pending orders keep their allocation)', () => {
  const plan = planStockOut([lot({ location: 'E1-01-01' })], { ...ok, lines: [{ stockId: 'A', qty: 9 }] }, () => 2);
  assert.equal(plan.ok, false);
  assert.match(plan.error, /melebihi.*8 pcs.*2 pcs terikat/);
});

test('rejects missing recipient, bad reason, zero/fractional qty and unknown rows', () => {
  assert.equal(planStockOut([lot()], { reason: 'PEMUSNAHAN', recipient: ' ', lines: [{ stockId: 'A', qty: 1 }] }, () => 0).ok, false);
  assert.equal(planStockOut([lot()], { reason: 'JUAL', recipient: 'x', lines: [{ stockId: 'A', qty: 1 }] }, () => 0).ok, false);
  assert.equal(planStockOut([lot()], { ...ok, lines: [{ stockId: 'A', qty: 1.5 }] }, () => 0).ok, false);
  assert.equal(planStockOut([lot()], { ...ok, lines: [] }, () => 0).ok, false);
  assert.equal(planStockOut([lot()], { ...ok, lines: [{ stockId: 'B', qty: 1 }] }, () => 0).ok, false);
});

test('document number is per WIB day and continues after the highest number', () => {
  const now = new Date('2026-12-15T18:30:00Z'); // 16 Dec 01:30 WIB
  assert.equal(nextStockOutNumber([], now), 'SOUT/2026/12/16-0001');
  assert.equal(nextStockOutNumber([{ documentNumber: 'SOUT/2026/12/16-0007' }, { documentNumber: 'SOUT/2026/12/15-0099' }], now), 'SOUT/2026/12/16-0008');
});

test('condition label: Damage/Expired/Karantina, Urban, Baik', () => {
  assert.equal(stockOutCondition({ location: 'DAMAGE-01', expiredDate: '01/01/2030', status: '' }), 'Damage');
  assert.equal(stockOutCondition({ location: 'URBAN-01', expiredDate: '01/01/2030', status: 'AMAN' }), 'Urban');
  assert.equal(stockOutCondition({ location: 'KARANTINA', expiredDate: '01/01/2030', status: '' }), 'Karantina');
  assert.equal(stockOutCondition({ location: 'E1-01-01', expiredDate: '01/01/2030', status: 'AMAN' }), 'Baik');
});

test('export has one row per item with document fields', () => {
  const rows = stockOutExportRows([{ id: 'x', documentNumber: 'SOUT/2026/12/16-0001', timestamp: '2026-12-16T01:00:00Z', reason: 'RETUR_SUPPLIER', recipient: 'PT A', referenceNumber: 'R1', notes: '', user: 'Admin', totalQty: 3,
    items: [{ stockId: 'A', skuId: 'HC010', skuName: 'Item', location: 'DAMAGE', expiredDate: '01/01/2030', warehouseId: 'WH-CENTRAL', condition: 'Damage', qty: 3 }] }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['Alasan'], 'Retur ke Supplier / Principal');
  assert.equal(rows[0]['Qty Keluar'], 3);
});

test('menu is Admin-only and available in production', () => {
  const shell = readFileSync(new URL('../src/components/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /id: 'stock-out', label: 'Pengeluaran Stok Non-Jual', icon: PackageMinus, roles: management/);
  const mode = readFileSync(new URL('../src/utils/stockMonitoringMode.ts', import.meta.url), 'utf8');
  assert.match(mode, /'stock-out'/);
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /activeTab === 'stock-out' && \(currentUser\?\.role === 'Administrator' \|\| currentUser\?\.role === 'Admin'\)/);
});

test('SQL 10 allows the stock_out collection', () => {
  const sql = readFileSync(new URL('../supabase/setup-baru/10_stock_out_collection.sql', import.meta.url), 'utf8');
  assert.match(sql, /'settings', 'stock_out'/);
});

test('setup SQL 11 protects stock_out documents from change and delete like logs', () => {
  const sql = readFileSync(new URL('../supabase/setup-baru/11_protect_stock_out.sql', import.meta.url), 'utf8');
  assert.match(sql, /if old\.collection_name='stock_out' and \(tg_op='DELETE' or new\.payload is distinct from old\.payload\) then raise exception/);
  assert.match(sql, /if old\.collection_name='logs' and \(tg_op='DELETE'/);
  assert.match(sql, /PERIOD_ARCHIVE' and current_user='postgres' then return old/);
});
