import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { readWorkbookMatrices } from '../src/utils/excelSheets.ts';
import { extractCatalogRowsFromAoA } from '../src/utils/catalogSync.ts';

const roundTrip = wb => XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer' });

test('data on a later sheet is found', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[]]), 'Kosong');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{ 'SKU ID': 'A1', 'Nama Barang': 'Uji' }]), 'Data');
  const sheets = readWorkbookMatrices(roundTrip(wb));
  assert.equal(sheets[0].rows.length, 0);
  assert.equal(extractCatalogRowsFromAoA(sheets[1].rows)[0]['SKU ID'], 'A1');
});

test('a sheet whose stored size is wrong (A1 only) is still read completely', () => {
  const ws = XLSX.utils.json_to_sheet([{ 'SKU ID': 'A1', 'Nama Barang': 'Uji' }, { 'SKU ID': 'B2', 'Nama Barang': 'Dua' }]);
  ws['!ref'] = 'A1';
  assert.equal(XLSX.utils.sheet_to_json(ws, { header: 1 }).length, 1); // the bug: reader sees only A1
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Export');
  const [sheet] = readWorkbookMatrices({ SheetNames: wb.SheetNames, Sheets: wb.Sheets });
  assert.equal(sheet.rows.length, 3);
  assert.deepEqual(extractCatalogRowsFromAoA(sheet.rows).map(r => r['SKU ID']), ['A1', 'B2']);
});
