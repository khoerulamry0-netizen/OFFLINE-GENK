import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as XLSX from 'xlsx';
import { normalizeDateToDmy } from '../src/utils/calculations.ts';

const csv = 'SKU ID,Qty,ED Barang,Barcode\nA1,5,05/06/2028,0089912345678\nA2,7,25/06/2028,8991234567890123\n';

test('CSV import keeps day/month order (05/06/2028 stays 5 June)', () => {
  const book = XLSX.read(new TextEncoder().encode(csv), { type: 'array', raw: true });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.deepEqual(rows.map(r => normalizeDateToDmy(String(r['ED Barang']))), ['05/06/2028', '25/06/2028']);
  assert.equal(rows[0].Barcode, '0089912345678', 'leading zeros kept');
  assert.equal(rows[1].Barcode, '8991234567890123', 'long barcode not rounded');
});

test('without raw, SheetJS reads 05/06/2028 as US month/day (the old bug)', () => {
  const book = XLSX.read(new TextEncoder().encode(csv), { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(normalizeDateToDmy(String(rows[0]['ED Barang'])), '06/05/2028');
});

test('real Excel date cells still read as day/month', () => {
  const ws = XLSX.utils.aoa_to_sheet([['SKU ID', 'Qty', 'ED Barang'], ['A1', 5, 46909]]);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'S');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const rows = XLSX.utils.sheet_to_json(XLSX.read(new Uint8Array(buf), { type: 'array', raw: true }).Sheets.S);
  assert.equal(rows[0].Qty, 5);
  assert.equal(normalizeDateToDmy(String(rows[0]['ED Barang'])), '05/06/2028');
});

test('inbound, outbound, return and sub-warehouse imports read files raw', () => {
  for (const file of ['InboundManager', 'OutboundManager', 'ReturnManager', 'SubWarehouseManager']) {
    const src = readFileSync(`src/components/${file}.tsx`, 'utf8');
    assert.match(src, /XLSX\.read\(data, \{ type: 'array', raw: true \}\)/, file);
  }
});
