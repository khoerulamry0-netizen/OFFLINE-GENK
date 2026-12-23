import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildShipments, parseShipmentTable, shipmentExportRows, wibDate } from '../src/utils/shipments.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const row = (ref, extra = {}) => ({ id: ref + Math.random(), referenceNumber: ref, orderNumber: 'SO-' + ref, skuId: 'A', skuName: 'A', expiredDate: '-', qty: 5, location: 'A', timestamp: '', scanned: true, status: 'Completed', completedAt: '2026-12-10T03:00:00Z', customerName: 'PT A', ...extra });
const shipped = { shipped: true, shippedAt: '2026-12-10T18:30:00.000Z', logisticName: 'JNE', logisticSlaDays: 3 };
const today = '2026-12-14';
const one = (extra, day = today) => buildShipments([row('1', extra)], day)[0];

test('only fully packed customer orders become shipments', () => {
  const list = buildShipments([
    row('1'), row('1', { qty: 7 }), row('1', { status: 'Cancelled', qty: 99 }),
    row('2'), row('2', { status: 'Pending' }),
    row('3', { branchTransferId: 't' }), row('4', { isQuickOutbound: true }), row('5', { status: 'Cancelled' }),
  ], today);
  assert.deepEqual(list.map(s => [s.ref, s.qty, s.lines, s.stage]), [['1', 12, 2, 'READY']]);
});

test('status stays Dikirim until the received date is filled, and SLA counts WIB calendar days', () => {
  assert.equal(wibDate(shipped.shippedAt), '2026-12-11');
  assert.equal(one(shipped).dueDate, '2026-12-14');
  assert.deepEqual([one(shipped).stage, one(shipped).sla], ['SHIPPED', 'RUNNING']);
  assert.equal(one(shipped, '2026-12-15').sla, 'OVERDUE');
  assert.deepEqual([one({ ...shipped, deliveredDate: '2026-12-14' }).stage, one({ ...shipped, deliveredDate: '2026-12-14' }).sla], ['DELIVERED', 'ON_TIME']);
  assert.equal(one({ ...shipped, deliveredDate: '2026-12-15' }).sla, 'LATE');
  assert.equal(one({ ...shipped, logisticSlaDays: undefined }).sla, '');
});

test('Excel import updates resi and received date, and reports what it cannot use', () => {
  const list = buildShipments([row('1', shipped), row('2'), row('3', { ...shipped, resiNumber: 'R3' })], today);
  const head = ['No Order', 'Customer', 'No Resi', 'Tanggal Diterima', 'Penerima'];
  const ok = parseShipmentTable([head, ['so-1', '', '00123', '12/12/2026', 'Budi'], ['SO-2', '', 'R2', '', ''], ['SO-3', '', 'R3', 46368, '']], list);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rows, [
    { ref: '1', action: 'resi', resi: '00123' }, { ref: '1', action: 'deliver', deliveredDate: '2026-12-12', deliveredTo: 'Budi' },
    { ref: '2', action: 'resi', resi: 'R2' }, { ref: '3', action: 'deliver', deliveredDate: '2026-12-12', deliveredTo: '' },
  ]);
  const bad = parseShipmentTable([head, ['X', '', 'R', ''], ['SO-2', '', '', '12/12/2026'], ['SO-1', '', '1.23E+12', ''], ['SO-3', '', '', '31/02/2026']], list);
  assert.equal(bad.errors.length, 4);
  assert.match(parseShipmentTable([['Resi'], ['1']], list).errors[0], /No Order/);
});

test('export shows the SLA result', () => {
  const [out] = shipmentExportRows([one({ ...shipped, deliveredDate: '2026-12-15', resiNumber: 'R' })]);
  assert.deepEqual([out['No Resi'], out['Batas SLA'], out['Tanggal Diterima'], out['Hasil SLA']], ['R', '14/12/2026', '15/12/2026', 'Terlambat']);
});

test('menu, roles and server function are wired', () => {
  assert.match(read('src/components/AppShell.tsx'), /id: 'shipment'.*roles: \[\.\.\.management, 'Shipping'\]/);
  assert.match(read('src/utils/stockMonitoringMode.ts'), /'shipment'/);
  assert.match(read('src/App.tsx'), /role === 'Shipping' && \(stockMonitoringOnly \|\| requestedTab !== 'shipping-manifest'\) \? 'shipment'/);
  const sql = read('supabase/setup-baru/13_shipments.sql');
  assert.match(sql, /not in \('Administrator', 'Admin', 'Shipping'\) or not wms_private\.can_access_branch/);
  assert.match(sql, /revoke all on function public\.update_shipments\(text, jsonb\) from public, anon/);
});
