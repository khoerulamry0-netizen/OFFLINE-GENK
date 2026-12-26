import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { filterTransfers, TRANSFER_EXPORT_SHEETS, transferExportSheets, transferTotals, wibTime } from '../src/utils/branchTransferHistory.ts';

const item = (skuId, qty) => ({ stock_id: skuId, qty, stock: { skuId, skuName: 'Nama ' + skuId, expiredDate: '15/06/2029', location: 'E9-01-01', productionCode: '0ZF19', brand: 'O.TWO.O' } });
const event = (status, at, notes = '') => ({ status, at, name: 'Dwi', notes });
const received = {
  id: '1d73b70f-dd8c-41f9-a0c0-e3c2d00f1eac', source_branch: 'CENTER', destination_branch: 'ONL', status: 'RECEIVED', notes: 'PO 7', receipt_notes: 'Satu pecah',
  items: [item('HC004-01', 20), item('HC004-01', 5), item('SC076', 10)],
  receipt: [{ good: 18, damaged: 1, location: 'TRANSIT' }, { good: 5, damaged: 0, location: 'TRANSIT' }, { good: 10, damaged: 0, location: 'TRANSIT' }],
  events: [event('DRAFT', '2026-12-14T06:23:00Z'), event('SHIPPED', '2026-12-14T06:26:00Z'), event('IN_TRANSIT', '2026-12-14T06:28:00Z'), event('RECEIVED', '2026-12-14T18:30:00Z')],
  created_at: '2026-12-14T06:23:00Z', picking_reference: null,
};
const incoming = { ...received, id: 'aaaaaaaa-0000-4000-8000-000000000001', source_branch: 'BD', destination_branch: 'CENTER', status: 'IN_TRANSIT', notes: '', receipt_notes: null, items: [item('MV006-01', 7)], receipt: null, events: [event('DRAFT', '2026-12-20T01:00:00Z')], created_at: '2026-12-20T01:00:00Z' };
const cancelled = { ...incoming, id: 'bbbbbbbb-0000-4000-8000-000000000002', source_branch: 'CENTER', destination_branch: 'BD', status: 'CANCELLED', events: [event('DRAFT', '2026-12-21T01:00:00Z'), event('CANCELLED', '2026-12-21T02:00:00Z', 'Salah cabang')], created_at: '2026-12-21T01:00:00Z' };
const all = [received, incoming, cancelled];
const ids = (filter) => filterTransfers(all, 'CENTER', { direction: 'ALL', status: '', search: '', ...filter }).map(t => t.id.slice(0, 2));

test('times are in WIB and filters combine; newest first', () => {
  assert.equal(wibTime('2026-12-14T18:30:00Z'), '15/12/2026 01:30');
  assert.equal(wibTime(null), '');
  assert.deepEqual(ids({}), ['bb', 'aa', '1d']);
  assert.deepEqual(ids({ direction: 'IN' }), ['aa']);
  assert.deepEqual(ids({ direction: 'OUT', status: 'RECEIVED' }), ['1d']);
  assert.deepEqual(ids({ search: 'tc-1d73b70f sc076' }), ['1d']);
});

test('good, damaged and missing are blank until the receipt is confirmed', () => {
  assert.deepEqual(transferTotals(received), { sent: 35, good: 33, damaged: 1, missing: 1 });
  assert.deepEqual(transferTotals(incoming), { sent: 7, good: null, damaged: null, missing: null });
});

test('the Excel export has summary, item and status sheets with matching totals', () => {
  const sheets = transferExportSheets(filterTransfers(all, 'CENTER', { direction: 'ALL', status: '', search: '' }), 'CENTER', new Map([['CENTER', 'OFFLINE GENK'], ['ONL', 'ONL']]));
  assert.deepEqual(sheets.map(s => [s.name, s.rows.length]), [['Ringkasan', 3], ['Rincian Barang', 5], ['Riwayat Status', 7]]);
  assert.deepEqual(sheets.map(s => s.name), [...TRANSFER_EXPORT_SHEETS]);
  const [bb, aa, first] = sheets[0].rows;
  assert.deepEqual([first['No Transfer'], first['Arah'], first['Cabang Asal'], first['Cabang Tujuan'], first['Jumlah SKU'], first['Qty Transfer'], first['Qty Kurang'], first['Diterima']],
    ['TC-1D73B70F', 'Keluar', 'CENTER - OFFLINE GENK', 'ONL', 2, 35, 1, '15/12/2026 01:30']);
  assert.deepEqual([aa['Arah'], aa['Qty Baik'], bb['Alasan Batal']], ['Masuk', '', 'Salah cabang']);
  assert.equal(sheets[1].rows.reduce((n, r) => n + Number(r['Qty Transfer']), 0), sheets[0].rows.reduce((n, r) => n + r['Qty Transfer'], 0));
  const sheet = XLSX.utils.json_to_sheet(sheets[1].rows);
  assert.equal(XLSX.utils.sheet_to_json(sheet).find(r => r.SKU === 'HC004-01' && r['Qty Transfer'] === 20)['Qty Kurang'], 1);
});

test('the transfer menu opens the history without discarding the transfer form', () => {
  const source = readFileSync(new URL('../src/components/BranchTransfers.tsx', import.meta.url), 'utf8');
  assert.match(source, /'History Transfer'/);
  assert.match(source, /view==='history'&&<BranchTransferHistory/);
  assert.match(source, /<div hidden=\{view==='history'\}/);
});
