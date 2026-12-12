import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { parseBranchTransferSheet, planBranchTransferLines } from '../src/utils/branchTransferImport.ts';
import { readWorkbookMatrices } from '../src/utils/excelSheets.ts';

const st = (id, sku, location, qty, expiredDate = 'No Expired', productionCode) => ({ document_id: id, payload: { skuId: sku, location, qty, expiredDate, productionCode } });
const stocks = [st('a', 'SKU1', 'E1', 5, '01/01/2028'), st('b', 'SKU1', 'E2', 10, '01/06/2027'), st('c', 'SKU2', 'E3', 3, 'No Expired', 'P1')];

test('template headers are recognised, optional columns included', () => {
  const { rows, error } = parseBranchTransferSheet([['SKU ID', 'Qty', 'Lokasi Asal (Opsional)', 'ED (Opsional)', 'Kode Produksi (Opsional)'], ['sku1', '1.500', 'e1', '', 'p 1']]);
  assert.equal(error, undefined);
  assert.deepEqual(rows[0], { rowNo: 2, sku: 'SKU1', location: 'E1', ed: '', pc: 'P 1', qty: 1500 });
  assert.match(parseBranchTransferSheet([['Nama', 'Jumlah']]).error, /SKU ID/);
});

test('without location the earliest expiry is used first (FEFO), split across lots', () => {
  const plan = planBranchTransferLines([{ rowNo: 2, sku: 'SKU1', location: '', ed: '', pc: '', qty: 12 }], stocks, []);
  assert.deepEqual(plan.errors, []);
  assert.deepEqual(plan.lines, [{ stock_id: 'b', qty: 10 }, { stock_id: 'a', qty: 2 }]);
});

test('location / production code filters and shortages', () => {
  assert.deepEqual(planBranchTransferLines([{ rowNo: 2, sku: 'SKU1', location: 'E1', ed: '', pc: '', qty: 5 }], stocks, []).lines, [{ stock_id: 'a', qty: 5 }]);
  const short = planBranchTransferLines([{ rowNo: 3, sku: 'SKU1', location: 'E1', ed: '', pc: '', qty: 6 }], stocks, []);
  assert.equal(short.lines.length, 0);
  assert.match(short.errors[0], /tersedia 5 pcs/);
  assert.match(planBranchTransferLines([{ rowNo: 4, sku: 'SKU2', location: '', ed: '', pc: 'P2', qty: 1 }], stocks, []).errors[0], /tidak ditemukan/);
  assert.match(planBranchTransferLines([{ rowNo: 5, sku: 'SKU2', location: '', ed: '', pc: '', qty: null }], stocks, []).errors[0], /Qty/);
});

test('lines already in the form count against the stock and are kept', () => {
  const plan = planBranchTransferLines([{ rowNo: 2, sku: 'SKU1', location: '', ed: '', pc: '', qty: 6 }], stocks, [{ stock_id: 'b', qty: 9 }]);
  assert.deepEqual(plan.lines, [{ stock_id: 'b', qty: 10 }, { stock_id: 'a', qty: 5 }]);
});

test('ED typed as a real Excel date still matches', () => {
  const ws = XLSX.utils.aoa_to_sheet([['SKU ID', 'Qty', 'ED'], ['SKU1', 3, new Date(Date.UTC(2027, 5, 1))]], { cellDates: true });
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'T');
  const back = XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });
  const { rows } = parseBranchTransferSheet(readWorkbookMatrices(back)[0].rows);
  assert.deepEqual(planBranchTransferLines(rows, stocks, []).lines, [{ stock_id: 'b', qty: 3 }]);
});

import { parseBranchTransferPaste } from '../src/utils/branchTransferImport.ts';

test('bulk copy: pasted cells with a header row', () => {
  const { rows } = parseBranchTransferPaste('SKU ID\tQty\tLokasi Asal\nsku1\t4\tE2\nSKU2\t1\t');
  assert.deepEqual(rows.map(r => [r.rowNo, r.sku, r.qty, r.location]), [[2, 'SKU1', 4, 'E2'], [3, 'SKU2', 1, '']]);
});

test('bulk copy: pasted cells without a header use SKU | Qty | Lokasi | ED | Kode Produksi', () => {
  const { rows, error } = parseBranchTransferPaste('SKU1\t12\r\nSKU2\t1\t\t\tP1\n\n');
  assert.equal(error, undefined);
  assert.deepEqual(rows.map(r => [r.rowNo, r.sku, r.qty, r.pc]), [[1, 'SKU1', 12, ''], [2, 'SKU2', 1, 'P1']]);
  assert.deepEqual(planBranchTransferLines(rows, stocks, []).lines, [{ stock_id: 'b', qty: 10 }, { stock_id: 'a', qty: 2 }, { stock_id: 'c', qty: 1 }]);
  assert.match(parseBranchTransferPaste('  \n').error, /Belum ada/);
});
