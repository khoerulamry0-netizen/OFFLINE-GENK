import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { distributorExportRows, findDistributor, parseDistributorTable, pickingBlock } from '../src/utils/masterPartners.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const base = { address: 'Jl. A', phone: '08', logistic_id: 'L1', status_reason: '', status_updated_at: '', status_updated_by: '', notes: 'n', updated_at: '', updated_by: '' };
const distributors = [
  { ...base, id: '1', code: 'D1', name: 'CV Karya Mega Abadi (Bandung)', payment_status: 'KIRIM' },
  { ...base, id: '2', code: 'D2', name: 'Miss Glam', payment_status: 'HOLD' },
  { ...base, id: '3', code: 'D3', name: 'PT Stop Jaya', payment_status: 'TERMINATE' },
];
const logistics = [{ id: 'L1', name: 'JNE', sla_days: 3, is_active: true, notes: '', updated_at: '', updated_by: '' }];

test('customer names match the master without PT/CV, case or punctuation', () => {
  assert.equal(findDistributor('karya mega abadi - bandung', distributors)?.id, '1');
  assert.equal(findDistributor('Karya Mega Abadi', distributors), undefined);
  assert.equal(findDistributor('', distributors), undefined);
});

test('Hold and Terminate lock picking; transfers and unknown customers do not', () => {
  assert.equal(pickingBlock({ customerName: 'MISS GLAM' }, distributors), 'HOLD');
  assert.equal(pickingBlock({ customerName: 'Stop Jaya' }, distributors), 'TERMINATE');
  assert.equal(pickingBlock({ customerName: 'CV Karya Mega Abadi Bandung' }, distributors), '');
  assert.equal(pickingBlock({ customerName: 'Orang Lain' }, distributors), '');
  assert.equal(pickingBlock({ customerName: 'MISS GLAM', branchTransferId: 't' }, distributors), '');
});

test('Excel import reports bad rows and keeps values of columns that are missing', () => {
  const ok = parseDistributorTable([['Kode', 'Nama Distributor', 'Logistik'], ['d1', 'CV Baru', 'jne'], ['', '', '']], logistics, distributors);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.rows, [{ code: 'D1', name: 'CV Baru', address: 'Jl. A', phone: '08', logisticId: 'L1', notes: 'n' }]);
  const bad = parseDistributorTable([['Kode', 'Nama'], ['A', 'X'], ['a', 'PT X'], ['', 'Y']], logistics, []);
  assert.equal(bad.errors.length, 3);
  assert.match(parseDistributorTable([['Kode', 'Nama', 'Logistik'], ['A', 'X', 'TIKI']], logistics, []).errors[0], /Baris 2.*TIKI/);
  assert.match(parseDistributorTable([['Nama'], ['X']], logistics, []).errors[0], /wajib ada/);
});

test('export can be read back by the import', () => {
  const rows = distributorExportRows(distributors, logistics);
  const table = [Object.keys(rows[0]), ...rows.map(Object.values)];
  const back = parseDistributorTable(table, logistics, distributors);
  assert.deepEqual(back.errors, []);
  assert.equal(back.rows[1].logisticId, 'L1');
});

test('Finance reaches only Master Distributor and cannot write orders', () => {
  assert.match(read('src/components/AppShell.tsx'), /id: 'distributors'.*roles: \[\.\.\.management, 'Finance'\]/);
  assert.match(read('src/components/AppShell.tsx'), /id: 'logistics'.*roles: management \}/);
  assert.match(read('src/App.tsx'), /currentUser\?\.role === 'Finance' \? 'distributors'/);
  assert.match(read('src/utils/stockMonitoringMode.ts'), /'distributors', 'logistics'/);
  assert.match(read('supabase/functions/admin-users/index.ts'), /'Operator Inbound', 'Finance'\]\)/);
  assert.doesNotMatch(read('supabase/setup-baru/12_master_distributor_logistic.sql'), /function public\.wms_can_operate/);
});

test('every picking screen applies the payment lock, and the server does too', () => {
  for (const file of ['BulkPickingView', 'BatchPickingModal', 'MabangWmsOutbound']) assert.match(read(`src/components/${file}.tsx`), /pickingBlock\(/);
  const sql = read('supabase/setup-baru/12_master_distributor_logistic.sql');
  assert.match(sql, /create trigger guard_order_distributor before insert or update on public\.wms_documents/);
  assert.match(sql, /payment_status = 'HOLD' and starts/);
  assert.match(sql, /payment_status = 'TERMINATE' and \(is_new or starts\)/);
});
