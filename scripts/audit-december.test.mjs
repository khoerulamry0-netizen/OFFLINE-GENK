import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EMPTY_CELL, resolveImportExpiry, resolveImportLocation, withImportLocation } from '../src/utils/inboundImport.ts';
import { jakartaDate } from '../src/utils/jakartaDate.ts';
import { findDistributor, findPaymentDistributor, pickingBlock } from '../src/utils/masterPartners.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('an empty ED is never replaced by a made-up date', () => {
  for (const empty of ['', ' ', EMPTY_CELL]) assert.deepEqual(resolveImportExpiry(empty), { expiredDate: '' });
  assert.equal(resolveImportExpiry('', '2029-05-01').expiredDate, '01/05/2029');
  assert.equal(resolveImportExpiry('21/06/2029', '2030-01-01').expiredDate, '21/06/2029');
  for (const none of ['No Expired', '-']) assert.equal(resolveImportExpiry(none, '2030-01-01').expiredDate, 'No Expired');
  for (const bad of ['31/02/2029', 'segera', '13/13/2029']) assert.match(resolveImportExpiry(bad).error, /tidak terbaca/);
  const src = read('src/components/InboundManager.tsx');
  assert.doesNotMatch(src, /31\/12\/2028|getFullYear\(\) \+ 2|useState\('(Supplier Contoh|RAK-A01)'\)/);
});

test('import rack: row, then default, otherwise empty; changing it keeps condition, barcode and ED', () => {
  assert.equal(resolveImportLocation(EMPTY_CELL), '');
  assert.equal(resolveImportLocation('', 'e4-01'), 'E4-01');
  const line = 'TKS\t899\tHC010\t12\tDAMAGE\t21/06/2029\t2\tE4-01-01\tNama\tP24';
  assert.equal(withImportLocation(line, 'e5-02'), line.replace('E4-01-01', 'E5-02'));
  assert.equal(withImportLocation(line, '').split('\t')[7], EMPTY_CELL);
});

test('dates follow WIB, also between 00:00 and 07:00', () => {
  assert.equal(jakartaDate('2026-12-28T17:30:00Z'), '2026-12-29');
  assert.equal(jakartaDate('2026-12-28T16:59:00Z'), '2026-12-28');
  assert.equal(jakartaDate('bukan tanggal'), '');
});

test('Hold/Terminate also applies when the distributor name has extra words', () => {
  const d = (id, name, payment_status) => ({ id, name, payment_status });
  const list = [d('1', 'CV BORNEO RETAIL KOSMETIKA', 'TERMINATE'), d('2', 'PT MATAHARI', 'HOLD'), d('3', 'PT. MATAHARI SBY', 'KIRIM'), d('4', 'CV SAGA', 'HOLD')];
  assert.equal(pickingBlock({ customerName: 'PS 18+1 CV BORNEO RETAIL KOSMETIKA' }, list), 'TERMINATE');
  assert.equal(findPaymentDistributor('TESTER PT MATAHARI SBY', list).id, '3', 'the longest name wins');
  assert.equal(pickingBlock({ customerName: 'PT MATAHARI SBY' }, list), '', 'an exact name wins');
  assert.equal(pickingBlock({ customerName: 'SAGARA JAYA' }, list), '', 'whole words only');
  assert.equal(findDistributor('PS 18+1 CV BORNEO RETAIL KOSMETIKA', list), undefined, 'address is only filled for the exact name');
});

test('manual backup fallback reads every page of every collection the database allows', () => {
  const src = read('src/components/BackupRecovery.tsx');
  assert.match(src, /readAllRows/);
  const names = src.match(/BACKUP_COLLECTIONS = \[([^\]]+)\]/)[1].match(/\w+/g);
  for (const name of ['stock', 'logs', 'orders', 'audits', 'catalog', 'returns', 'batches', 'warehouses', 'warehouse_transfers', 'inbound', 'settings', 'stock_out']) assert.ok(names.includes(name), name);
});

test('SQL 15 and 16 close direct writes and keep damaged transfer goods in stock', () => {
  assert.match(read('supabase/setup-baru/15_lock_direct_writes.sql'), /revoke insert, update, delete, truncate on public\.wms_documents from authenticated, anon/);
  const sql = read('supabase/setup-baru/16_audit_fixes.sql');
  assert.match(sql, /'location','KARANTINA','qty',damaged/);
  assert.match(sql, /interval '30 days'/);
});
