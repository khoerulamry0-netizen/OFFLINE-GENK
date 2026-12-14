import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAllBranchStockSheets } from '../src/utils/allBranchStockExport.ts';

const lot = (skuId, qty, location, extra = {}) => ({ id: `${skuId}-${location}`, skuId, skuName: `${skuId} Nama ${skuId}`, qty, location, expiredDate: '01/01/2030', ...extra });

test('all-branch export: summary has one qty column per branch plus total; detail keeps the branch', () => {
  const { detail, summary } = buildAllBranchStockSheets([
    { id: 'CENTER', name: 'Central', stock: [lot('A1', 10, 'E1'), lot('A1', 5, 'E2'), lot('B2', 3, 'E3')] },
    { id: 'BS', name: 'Bandung', stock: [lot('A1', 7, 'R1')] },
    { id: 'TB', name: 'Kosong', stock: [] },
  ], [{ skuId: 'A1', skuName: 'Lipstik Merah', brand: 'O.TWO.O' }]);
  assert.deepEqual(summary, [
    { 'SKU ID': 'A1', Brand: 'O.TWO.O', 'Nama Barang': 'Lipstik Merah', CENTER: 15, BS: 7, TB: 0, 'Total Semua Cabang': 22 },
    { 'SKU ID': 'B2', Brand: '-', 'Nama Barang': 'Nama B2', CENTER: 3, BS: 0, TB: 0, 'Total Semua Cabang': 3 },
  ]);
  assert.equal(detail.length, 4);
  assert.deepEqual(detail.filter(r => r['SKU ID'] === 'A1').map(r => [r.Cabang, r['Qty Fisik']]), [['BS', 7], ['CENTER', 10], ['CENTER', 5]]);
  assert.equal(detail[0]['Nama Barang'], 'Lipstik Merah');
});
