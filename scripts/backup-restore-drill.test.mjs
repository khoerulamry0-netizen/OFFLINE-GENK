import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareRows, expectedRestoredRows, sha256Hex, summarizePayload, validatePayload, PROJECT_REF } from './backup-restore-drill.mjs';

const data = {
  branch: { id: 'B1', name: 'Satu' },
  documents: [
    { branch_id: 'B1', collection_name: 'stock', document_id: 's1', payload: { skuId: 'A', qty: 10, __wms_revision: 3 } },
    { branch_id: 'B1', collection_name: 'stock', document_id: 'SYSTEM_x', payload: { qty: 999 } },
    { branch_id: 'B1', collection_name: 'catalog', document_id: 'A', payload: { skuId: 'A', name: 'Sabun' } },
    { branch_id: 'B1', collection_name: 'orders', document_id: 'o1', payload: { status: 'Completed' } },
  ],
};
const raw = JSON.stringify(data);
const meta = { id: 'x', branch_id: 'B1', sha256: sha256Hex(raw), document_count: 4, stock_qty: 10 };

test('drill takes the project from WMS_PROJECT_REF and refuses TKS/TRUEBLUE', () => {
  assert.equal(PROJECT_REF, (process.env.WMS_PROJECT_REF || '').trim());
  const src = readFileSync(new URL('./backup-restore-drill.mjs', import.meta.url), 'utf8');
  assert.match(src, /--read-only/);
  assert.match(src, /FORBIDDEN_REFS\.includes\(PROJECT_REF\)/, 'refuses TKS and TRUEBLUE refs');
  assert.doesNotMatch(src, /db push|--yes/);
});

test('summary matches how the database records a backup (SYSTEM_ rows excluded from qty)', () => {
  assert.deepEqual(summarizePayload(data), { documentCount: 4, stockQty: 10, perCollection: { stock: 2, catalog: 1, orders: 1 } });
});

test('valid backup passes; tampering, wrong branch, wrong counts and duplicates fail', () => {
  assert.equal(validatePayload(meta, raw).ok, true);
  assert.match(validatePayload(meta, raw.replace('"qty":10', '"qty":11')).problems.join(), /Checksum/);
  assert.match(validatePayload({ ...meta, branch_id: 'B2', sha256: meta.sha256 }, raw).problems.join(), /cabang/i);
  assert.match(validatePayload({ ...meta, document_count: 5 }, raw).problems.join(), /Jumlah dokumen/);
  assert.match(validatePayload({ ...meta, stock_qty: 9 }, raw).problems.join(), /qty stok/);
  const dup = JSON.stringify({ ...data, documents: [...data.documents, data.documents[0]] });
  assert.match(validatePayload({ ...meta, sha256: sha256Hex(dup), document_count: 5 }, dup).problems.join(), /duplikat/);
  assert.match(validatePayload({ ...meta, sha256: sha256Hex('{bad') }, '{bad').problems.join(), /JSON/);
});

test('expected rows cover only restored collections and drop the revision marker', () => {
  const exp = expectedRestoredRows(data);
  assert.deepEqual([...exp.keys()].sort(), ['catalog|A', 'stock|SYSTEM_x', 'stock|s1']);
  assert.deepEqual(exp.get('stock|s1'), { skuId: 'A', qty: 10 });
});

test('comparison catches missing, extra and changed rows, ignoring key order', () => {
  const exp = expectedRestoredRows(data);
  const exact = [
    { collection_name: 'stock', document_id: 's1', payload: { qty: 10, skuId: 'A' } },
    { collection_name: 'stock', document_id: 'SYSTEM_x', payload: { qty: 999 } },
    { collection_name: 'catalog', document_id: 'A', payload: { name: 'Sabun', skuId: 'A' } },
  ];
  assert.equal(compareRows(exp, exact).ok, true);
  const bad = compareRows(exp, [
    { ...exact[0], payload: { skuId: 'A', qty: 17 } },
    exact[2],
    { collection_name: 'stock', document_id: 'DRILL_JUNK_0', payload: { qty: 1 } },
  ]);
  assert.equal(bad.ok, false);
  assert.deepEqual([bad.missing, bad.extra, bad.different], [['stock|SYSTEM_x'], ['stock|DRILL_JUNK_0'], ['stock|s1']]);
});
