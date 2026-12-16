import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('warehouse transfer documents carry no made-up courier/plate/driver data', () => {
  const src = read('src/components/SubWarehouseManager.tsx');
  assert.doesNotMatch(src, /Armada Truk Internal PT DCC|B 9482 KDC|Driver Ekspedisi DCC|\$\{targetWh\.name\} Staff/);
  assert.match(src, /courierName: transferCourier\.trim\(\) \|\| '-'/);
  assert.match(src, /setTransferVehiclePlate\]/);
});

test('login and file names no longer use old template branding', () => {
  for (const file of ['src/i18n/locales/id.ts', 'src/i18n/locales/en.ts']) assert.doesNotMatch(read(file), /supermarket|sembako|gerai toko/i);
  assert.doesNotMatch(read('src/components/ShippingReceiptModal.tsx'), /Resi_BLUES/);
  assert.doesNotMatch(read('src/components/OrderFileImport.tsx'), /Template_Import_Order_BLUES/);
});

test('admin dialogs close with Escape', () => {
  assert.match(read('src/components/BranchSenderSettings.tsx'), /e\.key==='Escape'/);
  assert.match(read('src/components/BranchPanel.tsx'), /e\.key === 'Escape'/);
});
