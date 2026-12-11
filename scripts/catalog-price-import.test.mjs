import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCatalogSheetRows } from '../src/utils/catalogSync.ts';

const sizes = () => ({ qtyCtnSize: 720, qtyInnerSize: 12 });
const brand = (_s, _n, b) => b || '';
const barcode = (_s, b) => b || '-';
const price = value => parseCatalogSheetRows([{ 'SKU ID': 'A1', 'Nama Barang': 'Uji', 'Harga Jual (Rp)': value }], [], sizes, brand, barcode)[0];

test('Indonesian thousand separators are read as thousands', () => {
  assert.equal(price('15.000').sellingPrice, 15000);
  assert.equal(price('Rp 15.000').sellingPrice, 15000);
  assert.equal(price('Rp1.250.000').sellingPrice, 1250000);
  assert.equal(price('1,250,000').sellingPrice, 1250000);
  assert.equal(price('15.000,50').sellingPrice, 15000.5);
});

test('plain and decimal prices still work, blanks keep the old price', () => {
  assert.equal(price(15000).sellingPrice, 15000);
  assert.equal(price('15000').sellingPrice, 15000);
  assert.equal(price('12,5').sellingPrice, 12.5);
  assert.equal(price('').sellingPrice, undefined);
  assert.equal(price('-').sellingPrice, undefined);
  assert.equal(price('abc').status, 'INVALID');
});
