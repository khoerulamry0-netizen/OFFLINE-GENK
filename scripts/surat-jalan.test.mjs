import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSuratJalan, suratJalanHtml } from '../src/utils/suratJalan.ts';

const row = (o) => ({ id: Math.random().toString(), referenceNumber: 'OUT-1', skuId: '1019', skuName: '1019 Eyeliner Pen', expiredDate: '02/08/2028', qty: 10, location: 'E7', timestamp: '2026-12-12T12:00:00Z', scanned: true, status: 'Completed', ...o });

test('merges same SKU + lot, keeps lots apart, skips cancelled, counts boxes', () => {
  const sj = buildSuratJalan([
    row({ productionCode: '0YH60', location: 'E7-01', packingBoxes: [{ boxNumber: 'BOX-002', qty: 10 }] }),
    row({ productionCode: '0YH60', location: 'E7-02', qty: 5, packingBoxes: [{ boxNumber: 'BOX-002', qty: 5 }] }),
    row({ productionCode: '0YK66', qty: 3, packingBoxes: [{ boxNumber: 'BOX-003', qty: 3 }] }),
    row({ skuId: '2141', skuName: 'Sticker', qty: 99, status: 'Cancelled' }),
  ], 'CENTER', 'BATCH-1');
  assert.equal(sj.number, 'SJ-OUT-1');
  assert.equal(sj.lines.length, 2);
  assert.deepEqual(sj.lines.map(l => [l.productionCode, l.qty, l.boxes.join()]), [['0YH60', 15, 'BOX-002'], ['0YK66', 3, 'BOX-003']]);
  assert.equal(sj.lines[0].skuName, 'Eyeliner Pen');
  assert.equal(sj.totalQty, 18);
  assert.equal(sj.boxCount, 2);
  const html = suratJalanHtml(sj, { brandName: '', companyName: 'PT <Uji>', addressLine1: 'Jl. A', addressLine2: '', phone: '', email: '', showLogo: false, logoDataUrl: '' }, '/logo.png');
  assert.match(html, /SURAT JALAN/);
  assert.match(html, /PT &lt;Uji&gt;/);
  assert.match(html, /0YK66/);
  assert.match(html, /2 koli/);
});

test('nothing to print when all rows are cancelled', () => {
  assert.equal(buildSuratJalan([row({ status: 'Cancelled' })], 'CENTER'), null);
});
