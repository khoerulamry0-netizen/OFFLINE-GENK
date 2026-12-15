import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBoxReceipts, cartonNumberOf } from '../src/utils/orderReceipt.ts';

const row = (id, sku, boxes, extra = {}) => ({
  id, referenceNumber: 'OUT-1', orderNumber: 'SO-1', skuId: sku, skuName: sku, qty: boxes.reduce((n, b) => n + b.qty, 0),
  status: 'Completed', location: 'A1', expiredDate: '01/01/2030', packingBoxes: boxes, timestamp: '2026-12-14T00:00:00Z', ...extra,
});

test('carton number is the position among the order boxes (skipped numbers close up, natural sort)', () => {
  assert.equal(cartonNumberOf('BOX-003', ['BOX-001', 'BOX-003']), 2);
  assert.equal(cartonNumberOf('BOX-10', ['BOX-10', 'BOX-9']), 2);
  assert.equal(cartonNumberOf('BOX-9', ['BOX-10', 'BOX-9']), 1);
  assert.equal(cartonNumberOf('KARDUS-A', ['KARDUS-A', 'KARDUS-B']), 1);
  assert.equal(cartonNumberOf('KARDUS-B', ['KARDUS-A', 'KARDUS-B']), 2);
});

test('box receipts carry the invoice and "CTN x FROM y" totals', () => {
  const rows = [
    row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 5 }, { boxNumber: 'BOX-002', qty: 5 }], { invoiceNumber: 'INV-77', cartonTotal: 3 }),
    row('b', 'S2', [{ boxNumber: 'BOX-003', qty: 4 }], { invoiceNumber: 'INV-77', cartonTotal: 3 }),
  ];
  const receipts = buildBoxReceipts(rows, 'CENTER');
  assert.deepEqual(receipts.map(r => [r.boxNumber, r.cartonNumber, r.cartonTotal, r.invoiceNumber]), [
    ['BOX-001', 1, 3, 'INV-77'], ['BOX-002', 2, 3, 'INV-77'], ['BOX-003', 3, 3, 'INV-77'],
  ]);
});

test('without a packer total, a finished order counts its boxes; an open box shows no total', () => {
  const rows = [row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 2 }, { boxNumber: 'BOX-002', qty: 2 }])];
  assert.equal(buildBoxReceipts(rows, 'CENTER')[0].cartonTotal, 2);
  const packing = [{ ...rows[0], status: 'Pending' }];
  assert.equal(buildBoxReceipts(packing, 'CENTER', 'BOX-002')[0].cartonTotal, undefined);
});

test('No Invoice is derived from No PO: OCI SI{year}/{month}/{PO} (WIB order date), empty without PO', async () => {
  const { invoiceNumberFromPo, orderInvoiceNumber } = await import('../src/utils/orderReceipt.ts');
  assert.equal(invoiceNumberFromPo('30', '2026-12-14T02:24:05Z'), 'OCI SI2026/12/30');
  // 30 Nov 18:00 UTC is already 1 Dec in WIB.
  assert.equal(invoiceNumberFromPo('31', '2026-11-30T18:00:00Z'), 'OCI SI2026/12/31');
  assert.equal(invoiceNumberFromPo('', '2026-12-14T00:00:00Z'), '');
  assert.equal(invoiceNumberFromPo('-', '2026-12-14T00:00:00Z'), '');
  assert.equal(orderInvoiceNumber([{ noPo: '30', createdAt: '2026-12-14T02:24:05Z' }]), 'OCI SI2026/12/30');
  assert.equal(orderInvoiceNumber([{ noPo: '30', invoiceNumber: 'OCI SI2026/11/30' }]), 'OCI SI2026/11/30');
  assert.equal(orderInvoiceNumber([{ customerName: 'X' }]), '');
  const [receipt] = buildBoxReceipts([row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 1 }], { noPo: '30', createdAt: '2026-12-14T02:24:05Z' })], 'CENTER');
  assert.equal(receipt.invoiceNumber, 'OCI SI2026/12/30');
  const [noPo] = buildBoxReceipts([row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 1 }])], 'CENTER');
  assert.equal(noPo.invoiceNumber, undefined);
});

test('every receipt path fills the invoice (Riwayat Order, online packing, modal fallback)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = f => readFileSync(new URL('../src/components/' + f, import.meta.url), 'utf8');
  assert.match(src('HistoryOrder.tsx'), /invoiceNumber: orderInvoiceNumber\(sourceItems\)/);
  assert.equal((src('MabangWmsOutbound.tsx').match(/invoiceNumber: orderInvoiceNumber\(/g) || []).length, 2);
  assert.match(src('ShippingReceiptModal.tsx'), /order\?\.invoiceNumber\?\.trim\(\) \|\| invoiceNumberFromPo\(order\?\.noPo, order\?\.timestamp\)/);
});

test('skipped box number still prints CTN 1 FROM 2, CTN 2 FROM 2', () => {
  const rows = [row('a', 'S1', [{ boxNumber: 'BOX-001', qty: 3 }, { boxNumber: 'BOX-003', qty: 3 }], { cartonTotal: 2 })];
  assert.deepEqual(buildBoxReceipts(rows, 'CENTER').map(r => [r.boxNumber, r.cartonNumber, r.cartonTotal]), [['BOX-001', 1, 2], ['BOX-003', 2, 2]]);
});

test('branch sender resolver, fetcher, and cache preserve configured sender name and phone', async () => {
  const {
    resolveBranchSender,
    fetchBranchSender,
    cacheBranchSender,
    getCachedBranchSender,
    clearBranchSenderCache,
  } = await import('../src/utils/branchSender.ts');

  clearBranchSenderCache();
  assert.equal(resolveBranchSender('CENTER', null), null);
  assert.equal(resolveBranchSender('CENTER', { sender_name: '   ', sender_phone: '' }), null);

  const resolved = resolveBranchSender('CENTER', {
    sender_name: '  PT. Gudang Offline  ',
    sender_phone: '  081234567890  ',
  });
  assert.deepEqual(resolved, {
    branch: 'CENTER',
    name: 'PT. Gudang Offline',
    phone: '081234567890',
  });

  cacheBranchSender(resolved);
  assert.deepEqual(getCachedBranchSender('CENTER'), resolved);
  assert.equal(getCachedBranchSender('OTHER'), null);
  clearBranchSenderCache('CENTER');
  assert.equal(getCachedBranchSender('CENTER'), null);

  // Mock client verifies branches query, abortSignal forwarding, and cache update.
  let seenTable = '';
  let seenColumns = '';
  let seenEq = [];
  let seenSignal = false;
  const mockClient = {
    from(table) {
      seenTable = table;
      const builder = {
        select(cols) { seenColumns = cols; return builder; },
        eq(col, val) { seenEq = [col, val]; return builder; },
        abortSignal(sig) { seenSignal = Boolean(sig); return builder; },
        async maybeSingle() {
          return { data: { sender_name: 'PT. Pengirim Resmi', sender_phone: '081122334455' }, error: null };
        },
      };
      return builder;
    },
  };
  const fetched = await fetchBranchSender(mockClient, 'CENTER', new AbortController().signal);
  assert.equal(seenTable, 'branches');
  assert.equal(seenColumns, 'sender_name, sender_phone');
  assert.deepEqual(seenEq, ['id', 'CENTER']);
  assert.equal(seenSignal, true);
  assert.deepEqual(fetched, {
    branch: 'CENTER',
    name: 'PT. Pengirim Resmi',
    phone: '081122334455',
  });
  assert.deepEqual(getCachedBranchSender('CENTER'), fetched);
  clearBranchSenderCache();
});

test('ShippingReceiptModal waits for Pengaturan Pengirim before printing and enlarges Nama PO & No PO', async () => {
  const { readFileSync } = await import('node:fs');
  const modal = readFileSync(new URL('../src/components/ShippingReceiptModal.tsx', import.meta.url), 'utf8');
  const settings = readFileSync(new URL('../src/components/BranchSenderSettings.tsx', import.meta.url), 'utf8');

  // Sender state must start null (not pre-filled with fallback), so autoPrint waits for DB fetch.
  assert.match(modal, /useState<BranchSender \| null>\(null\)/);
  assert.match(modal, /senderReady && !senderFallbackUsed && autoPrint/);
  assert.doesNotMatch(modal, /TEST ORDER|085649452864/);

  // BranchSenderSettings updates the sender cache on load/save.
  assert.match(settings, /cacheBranchSender/);

  // Page 2 renders large Nama PO / Penerima and No. PO, and print stylesheet supports .block & #receipt-page-2.
  assert.match(modal, /Nama PO \/ Penerima:/);
  assert.match(modal, /fontSize: 22[\s\S]*?\{resolvedCustomer\}/);
  assert.match(modal, /No\. PO:<\/span>[\s\S]*?fontSize: 22[\s\S]*?\{resolvedNoPo\}/);
  assert.match(modal, /\.block \{ display: block !important; \}/);
  assert.match(modal, /#receipt-page-2\.print-page-wrapper/);
});
