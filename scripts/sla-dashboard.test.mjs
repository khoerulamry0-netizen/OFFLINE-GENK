import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_SLA_SETTINGS, computeSlaDashboard, elapsedMs, formatHours, normalizeSlaSettings } from '../src/utils/slaDashboard.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const H = 3600_000;
// 21 Des 2026 = Senin; jam WIB.
const wib = (day, time) => new Date(`2026-12-${day}T${time}:00+07:00`).toISOString();
const settings = { ...DEFAULT_SLA_SETTINGS, readyHours: 4, shippedHours: 8, deliveredDays: 3 };
const row = (ref, extra = {}) => ({ id: ref + Math.random(), referenceNumber: ref, orderNumber: ref, skuId: 'A', qty: 100, status: 'Completed', customerName: 'PT A',
  pickStartAt: wib(21, '08:00'), pickedAt: wib(21, '09:00'), pickedBy: 'Pick', packStartAt: wib(21, '09:30'), completedAt: wib(21, '10:00'), packedBy: 'Pack', ...extra });
const run = (orders, extra = {}) => computeSlaDashboard(orders, { from: '2026-12-21', to: '2026-12-21', settings, now: new Date(wib(22, '08:00')), ...extra });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);

test('working hours skip nights and days off', () => {
  const s = { ...settings, workOnly: true };
  near(elapsedMs(Date.parse(wib(21, '16:00')), Date.parse(wib(22, '09:00')), s) / H, 2);
  near(elapsedMs(Date.parse(wib(19, '16:00')), Date.parse(wib(21, '09:00')), s) / H, 2); // Minggu libur
  near(elapsedMs(Date.parse(wib(21, '16:00')), Date.parse(wib(22, '09:00')), settings) / H, 17);
  assert.equal(elapsedMs(5, 1, s), 0);
});

test('each SLA counts on time, late (also when unfinished) and running', () => {
  const d = run([
    row('1', { shipped: true, shippedAt: wib(21, '15:00'), deliveredDate: '2026-12-24', logisticName: 'JNE', logisticSlaDays: 2 }),
    row('2', { completedAt: wib(21, '13:00') }),
    row('3', { status: 'Pending', completedAt: undefined, packStartAt: undefined, pickStartAt: wib(21, '23:00'), pickedAt: wib(21, '23:30') }),
  ]);
  assert.deepEqual([d.ready.onTime, d.ready.late, d.ready.percent], [1, 2, 33]);
  near(d.ready.average, 3.5);
  assert.deepEqual([d.shipped.onTime, d.shipped.late], [1, 2]);
  assert.deepEqual([d.delivered.onTime, d.delivered.late, d.delivered.running], [1, 0, 2]);
  assert.deepEqual([d.logistics[0].name, d.logistics[0].late, d.logistics[0].averageDays], ['JNE', 1, 3]);
});

test('without a target nothing is judged, only averaged', () => {
  const d = run([row('1')], { settings: DEFAULT_SLA_SETTINGS });
  assert.deepEqual([d.ready.percent, d.ready.late, d.orders[0].ready.status], [null, 0, 'NO_TARGET']);
  near(d.ready.average, 2);
});

test('productivity counts distinct SKU per order and does not double-count overlapping time', () => {
  const d = run([row('1'), row('1', { skuId: 'B' }), row('1', { qty: 50 }), row('2', { pickStartAt: wib(21, '08:30'), pickedAt: wib(21, '09:30') })]);
  assert.deepEqual([d.pick.orders, d.pick.sku, d.pick.pcs], [2, 3, 350]);
  near(d.pick.hours, 1.5);
  near(d.pick.pcsPerHour, 350 / 1.5);
  near(d.pick.skuPerHour, 2);
  near(d.pack.pcsPerHour, 700);
  assert.deepEqual([d.hourly[9].pickPcs, d.hourly[10].packPcs, d.hourly[10].packSku], [350, 350, 3]);
  assert.deepEqual(d.people.map(p => p.name).sort(), ['Pack', 'Pick']);
});

test('orders without a start time do not inflate the rate; direct, quick and cancelled orders are not work', () => {
  const none = { pickStartAt: undefined };
  const d = run([row('1'), row('2', none), row('3', { ...none, pickedAt: wib(21, '10:00') }), row('4', { isQuickOutbound: true }), row('5', { status: 'Cancelled' })]);
  assert.deepEqual([d.pick.orders, d.pick.untimed, d.withoutStart], [2, 1, 1]);
  near(d.pick.pcsPerHour, 100);
});

test('branch transfers are warehouse work but not a customer SLA', () => {
  const d = run([row('T', { branchTransferId: 'x' })]);
  assert.deepEqual([d.pick.orders, d.orders.length], [1, 0]);
});

test('settings fall back when stored values are unusable', () => {
  assert.deepEqual(normalizeSlaSettings({ readyHours: -1, workStart: '18:00', workEnd: '08:00', workDays: [9] }), DEFAULT_SLA_SETTINGS);
  assert.equal(normalizeSlaSettings({ readyHours: 2.5 }).readyHours, 2.5);
  assert.equal(formatHours(1.999), '2 jam');
});

test('menu is Admin-only and the server keeps start times', () => {
  assert.match(read('src/components/AppShell.tsx'), /id: 'sla-dashboard'.*roles: management \}/);
  assert.match(read('src/utils/stockMonitoringMode.ts'), /'sla-dashboard'/);
  assert.match(read('supabase/setup-baru/14_work_times.sql'), /create trigger stamp_work_times before insert or update on public\.wms_documents/);
});
