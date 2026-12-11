import test from 'node:test';
import assert from 'node:assert/strict';
import { parseInboundPdfLines } from '../src/utils/inboundPdfParser.ts';

const SAMPLE_TKS_PDF_LINES = [
  'PT. TIRTA KUMALA SARI',
  'Date : 02 Mei 2026 GRN No : GRN/TKS/WH-TGR-BASKIT-02-05-2026/011',
  'Customer Name : BASKIT',
  'DN Number : PO-GTSO-0201',
  'No BRAND SKU / Item Name UOM List Quantity Actual Qty. Discrepancy Damage Qty. Accepted Qty. Box Remarks',
  '1 PERFECT WHITE PERFECT WHITE AHA Body Serum 20ml PCS 264 264 0 0 264 1',
  '2 PERFECT WHITE PERFECT WHITE AHA Body Serum 100ml PCS 40 40 0 0 40 2',
  '3 PERFECT WHITE PERFECT WHITE AHA Body Serum 100ml PCS 176 176 0 1 175 3',
  '4 PERFECT WHITE PERFECT WHITE AHA Body Serum 100ml PCS 176 176 0 2 174 4',
  '13 PERFECT WHITE PERFECT WHITE RED Peeling serum 50ml PCS 312 312 0 0 312 13',
  '14 PERFECT WHITE PERFECT WHITE RED Peeling serum 50ml PCS 312 312 0 4 308 14',
  '15 PERFECT WHITE Perfect White Advanced Aha Body Serum (50Ml) PCS 2256 0 -2256 0 0',
  '16 PERFECT WHITE Perfect White Collamoist Body Lotion (200Ml) PCS 1248 0 -1248 0 0',
  '21 PERFECT WHITE Perfect White Snow White Body Lotion PCS 384 0 -384 0 0',
  'TOTAL 9192 2688 -6504 9 2679',
];

const SAMPLE_CATALOG = [
  { id: 'PW-001', skuId: 'PW-001', skuName: 'PERFECT WHITE AHA Body Serum 100ml', brand: 'PERFECT WHITE', barcode: '8990001', qtyCtnSize: 24, qtyInnerSize: 1 },
  { id: 'PW-015', skuId: 'PW-015', skuName: 'Perfect White Advanced Aha Body Serum (50Ml)', brand: 'PERFECT WHITE', barcode: '8990015', qtyCtnSize: 24, qtyInnerSize: 1 },
];

test('parses header metadata and remaining outstanding rows from TKS GRN PDF', () => {
  const result = parseInboundPdfLines(SAMPLE_TKS_PDF_LINES, SAMPLE_CATALOG, 'OUTSTANDING_REMAINING');
  assert.equal(result.grnNo, 'GRN/TKS/WH-TGR-BASKIT-02-05-2026/011');
  assert.equal(result.poNumber, 'PO-GTSO-0201');
  assert.equal(result.supplierName, 'BASKIT');
  assert.equal(result.rawRows.length, 9);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].skuId, 'PW-015');
  assert.equal(result.items[0].barcode, '8990015');
  assert.equal(result.items[0].qty, 2256);
  assert.equal(result.items[0].condition, 'GOOD');
  assert.equal(result.items[0].matchedCatalog, true);
});

test('parses GRN actual mode splitting Accepted Good and Damage quantities', () => {
  const result = parseInboundPdfLines(SAMPLE_TKS_PDF_LINES, SAMPLE_CATALOG, 'GRN_ACTUAL');
  const aha100Good = result.items.find(i => i.skuId === 'PW-001' && i.condition === 'GOOD');
  const aha100Damage = result.items.find(i => i.skuId === 'PW-001' && i.condition === 'DAMAGE');
  assert.ok(aha100Good);
  assert.ok(aha100Damage);
  assert.equal(aha100Good.qty, 40 + 175 + 174);
  assert.equal(aha100Good.boxCount, 3);
  assert.equal(aha100Damage.qty, 3);
});

test('parses full List Quantity mode aggregating across boxes', () => {
  const result = parseInboundPdfLines(SAMPLE_TKS_PDF_LINES, SAMPLE_CATALOG, 'OUTSTANDING_LIST');
  const aha100 = result.items.find(i => i.skuId === 'PW-001');
  assert.ok(aha100);
  assert.equal(aha100.qty, 40 + 176 + 176);
});

const SAMPLE_BASKIT_DN_LINES = [
  'Delivery Note',
  'BPC-Batch264',
  'Informasi Penjual Informasi Pembeli',
  'Penjual PT Pillar Brite Care Pembeli PT. Baskit Technology Aplikasi',
  'Purchase ID PO-GTSO-0355 Tanggal Pembelian 26/11/2026',
  'DELIVERY NOTE',
  'Informasi Produk Qty',
  'Buttered Lanosalve Bubble Gum 10gr 10',
  'Buttered Lanosalve Grape 10gr 10',
  'Buttered Lip Mask Watermelon 10',
  'Buttered Lip Scrub Cherry 60',
  'Buttered Lip Scrub Watermelon 41',
  'Buttered Soap Bar Moisturizing 10',
  'Buttered To-Go Lip Balm Togo Bubble Gum Spf50 Pa++++ 11',
  'Buttered To-Go Lip Balm Togo Cherry Spf50 Pa++++ 90',
  'Buttered To-Go Lip Balm Togo Lychee Spf50 Pa++++ 29',
  'Buttered To-Go Lip Balm Togo Peach Spf50 Pa++++ 55',
  'Buttered To-Go Lip Balm Togo Watermelon Spf50 Pa++++ 69',
  'Fss Cotton Toning Pads Ultra Thin 240S 35',
  'Fss Milky Toner with Prebiotics 2% and Squalane 10',
  'Fss Premium Round Cotton Pads 100S 1,379',
  '1,819',
  'Metode Pengiriman: Metode Pembayaran:',
];

test('parses Baskit 2-column Delivery Note PDF (PO-GTSO-0355, 14 items, 1,819 pcs)', () => {
  const result = parseInboundPdfLines(SAMPLE_BASKIT_DN_LINES, [], 'OUTSTANDING_REMAINING');
  assert.equal(result.poNumber, 'PO-GTSO-0355');
  assert.equal(result.grnNo, 'BPC-Batch264');
  assert.equal(result.supplierName, 'PT Pillar Brite Care');
  assert.equal(result.docDate, '26/11/2026');
  assert.equal(result.rawRows.length, 14);
  assert.equal(result.items.length, 14);
  const totalQty = result.items.reduce((sum, i) => sum + i.qty, 0);
  assert.equal(totalQty, 1819);
  const pads = result.items.find(i => i.itemName.includes('Fss Premium Round Cotton Pads 100S'));
  assert.ok(pads);
  assert.equal(pads.qty, 1379);
});
