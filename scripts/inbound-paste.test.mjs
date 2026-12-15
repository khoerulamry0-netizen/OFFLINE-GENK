import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInboundPaste, INBOUND_TEMPLATE_COLUMNS } from '../src/utils/inboundPaste.ts';

test('pasted rows with a header are keyed by column name (any order, Windows line ends)', () => {
  const rows = parseInboundPaste('Qty\tSKU ID\tED Barang\r\n120\tHC010\t21/06/2029\r\n\r\n24\t9981\t\r\n');
  assert.deepEqual(rows, [
    { Qty: '120', 'SKU ID': 'HC010', 'ED Barang': '21/06/2029' },
    { Qty: '24', 'SKU ID': '9981', 'ED Barang': '' },
  ]);
});

test('without a header: short form is SKU, Qty, ED, Kode Produksi, Lokasi', () => {
  assert.deepEqual(parseInboundPaste('HC010\t120\t21/06/2029\tP2406A\tE4-01-01'), [
    { 'SKU ID': 'HC010', Qty: '120', 'ED Barang': '21/06/2029', 'Kode Produksi': 'P2406A', 'Lokasi Rak': 'E4-01-01' },
  ]);
  assert.deepEqual(parseInboundPaste('HC010\t120\t21/06/2029\t\tE4-01-01'), [
    { 'SKU ID': 'HC010', Qty: '120', 'ED Barang': '21/06/2029', 'Kode Produksi': '', 'Lokasi Rak': 'E4-01-01' },
  ]);
});

test('without a header: 6+ columns follow the template order', () => {
  const [row] = parseInboundPaste('PO-1\tSup\t899\tSKU-1\tBarang\t10\tGood\t01/01/2030\tP1\t2\tRAK-A01');
  assert.deepEqual(Object.keys(row), INBOUND_TEMPLATE_COLUMNS);
  assert.equal(row['SKU ID'], 'SKU-1');
  assert.equal(row.Qty, '10');
});

test('empty paste gives no rows; semicolon/comma separated text also works', () => {
  assert.deepEqual(parseInboundPaste('  \n '), []);
  assert.deepEqual(parseInboundPaste('SKU;Qty\nA1;5'), [{ SKU: 'A1', Qty: '5' }]);
});
