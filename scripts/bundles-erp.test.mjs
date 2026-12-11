import { componentSource } from './component-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildBundleMap,
  expandBundleLine,
  expandBundleRows,
  formatBundleSpec,
  isBundleItem,
  normalizeBundleComponents,
  parseBundleSpec,
  validateBundleComponents,
} from '../src/utils/bundles.ts';

const catalog = [
  { skuId: 'SABUN', skuName: 'Sabun' },
  { skuId: 'SAMPO', skuName: 'Sampo' },
  { skuId: 'PAKET-A', skuName: 'Paket A', bundleComponents: [{ skuId: 'SABUN', qty: 2 }, { skuId: 'SAMPO', qty: 1 }] },
];

test('parseBundleSpec accepts common separators and merges duplicates', () => {
  const { components, errors } = parseBundleSpec('sabun x2, SAMPO*1; sabun 3\nSIKAT');
  assert.deepEqual(errors, []);
  assert.deepEqual(components, [{ skuId: 'SABUN', qty: 5 }, { skuId: 'SAMPO', qty: 1 }, { skuId: 'SIKAT', qty: 1 }]);
  assert.equal(formatBundleSpec(components), 'SABUN x5, SAMPO x1, SIKAT x1');
  assert.deepEqual(parseBundleSpec('').components, []);
  assert.match(parseBundleSpec('SABUN x0').errors.join(' '), /harus 1/);
  assert.match(parseBundleSpec('SA BUN 2 x').errors.join(' '), /tidak valid/);
});

test('normalizeBundleComponents drops junk and isBundleItem follows it', () => {
  assert.deepEqual(normalizeBundleComponents([{ skuId: ' a ', qty: 1 }, { skuId: '', qty: 2 }, { skuId: 'b', qty: 1.5 }, null]), [{ skuId: 'A', qty: 1 }]);
  assert.equal(isBundleItem(catalog[2]), true);
  assert.equal(isBundleItem(catalog[0]), false);
  assert.equal(isBundleItem({ bundleComponents: [] }), false);
});

test('validateBundleComponents blocks missing, self, nested and used-as-component', () => {
  const ok = validateBundleComponents('PAKET-B', [{ skuId: 'SABUN', qty: 1 }], catalog);
  assert.deepEqual(ok, []);
  assert.match(validateBundleComponents('PAKET-B', [{ skuId: 'TIDAKADA', qty: 1 }], catalog).join(' '), /belum ada di katalog/);
  assert.match(validateBundleComponents('PAKET-B', [{ skuId: 'PAKET-B', qty: 1 }], catalog).join(' '), /dirinya sendiri/);
  assert.match(validateBundleComponents('PAKET-B', [{ skuId: 'PAKET-A', qty: 1 }], catalog).join(' '), /Bundle di dalam bundle/);
  assert.match(validateBundleComponents('SABUN', [{ skuId: 'SAMPO', qty: 1 }], catalog).join(' '), /dipakai sebagai komponen bundle PAKET-A/);
  // Clearing a bundle (no components) is always allowed.
  assert.deepEqual(validateBundleComponents('SABUN', [], catalog), []);
});

test('expandBundleLine multiplies component qty and tags the bundle', () => {
  const map = buildBundleMap(catalog);
  assert.deepEqual(expandBundleLine('paket-a', 3, map), [
    { skuId: 'SABUN', qty: 6, bundleSkuId: 'PAKET-A', bundleQty: 3 },
    { skuId: 'SAMPO', qty: 3, bundleSkuId: 'PAKET-A', bundleQty: 3 },
  ]);
  assert.deepEqual(expandBundleLine('SABUN', 4, map), [{ skuId: 'SABUN', qty: 4 }]);
});

test('expandBundleRows keeps import row fields on each component', () => {
  const map = buildBundleMap(catalog);
  const rows = [
    { row: 2, orderNumber: 'SO-1', skuId: 'PAKET-A', qty: 2, customerName: 'Toko', errors: [] },
    { row: 3, orderNumber: 'SO-1', skuId: 'SAMPO', qty: 1, customerName: 'Toko', errors: [] },
  ];
  const out = expandBundleRows(rows, map);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(r => [r.row, r.orderNumber, r.skuId, r.qty, r.bundleSkuId ?? null]), [
    [2, 'SO-1', 'SABUN', 4, 'PAKET-A'],
    [2, 'SO-1', 'SAMPO', 2, 'PAKET-A'],
    [3, 'SO-1', 'SAMPO', 1, null],
  ]);
  assert.equal(expandBundleRows(rows, new Map()), rows);
});

test('order entry and Excel import expand bundles before allocation and keep the tag', () => {
  const bulk = componentSource('BulkOutbound');
  const parseStart = bulk.indexOf('const handleParseDataDirect');
  const expandAt = bulk.indexOf('expandBundleLine(bundleSku', parseStart);
  const allocateAt = bulk.indexOf('allocateStockWithEdRule(matches', parseStart);
  assert.ok(expandAt > parseStart && expandAt < allocateAt, 'manual input expands bundles before allocation');
  assert.match(bulk, /\.\.\.\(row\.bundleSkuId \? \{ bundleSkuId: row\.bundleSkuId, bundleQty: row\.bundleQty \} : \{\}\)/);
  assert.match(bulk, /<OrderFileImport[\s\S]*?catalog=\{catalog\}/);
  const imp = readFileSync('src/components/OrderFileImport.tsx', 'utf8');
  assert.match(imp, /setLines\(expandBundleRows\(parseOrderTable\(table\), buildBundleMap\(catalog\)\)\)/);
  assert.match(imp, /bundleSkuId: l\.bundleSkuId, bundleQty: l\.bundleQty/);
});

test('catalog imports keep bundle definitions; form validates them', () => {
  const app = readFileSync('src/App.tsx', 'utf8');
  assert.match(app, /currentMap\.get\(docId\)\?\.bundleComponents\?\.length \? \{ bundleComponents:/);
  assert.match(app, /newItem\.bundleComponents\?\.length \? \{ bundleComponents: newItem\.bundleComponents \}/);
  const sheets = readFileSync('src/components/GoogleWorkspaceSync.tsx', 'utf8');
  assert.match(sheets, /keptBundle\?\.length \? \{ bundleComponents: keptBundle \}/);
  const form = readFileSync('src/components/ProductCatalog.tsx', 'utf8');
  assert.match(form, /validateBundleComponents\(trimmedSkuId, bundleParsed\.components, catalog\)/);
});

test('ERP API migration exposes only the two key-protected RPCs to anon', () => {
  const sql = readFileSync('supabase/migrations/20261211120000_erp_api.sql', 'utf8');
  const anonGrants = [...sql.matchAll(/grant execute on function ([\w.]+)\([^)]*\) to anon/g)].map(m => m[1]);
  assert.deepEqual(anonGrants.sort(), ['public.erp_events', 'public.erp_stock']);
  for (const fn of ['erp_api_key_status', 'erp_api_key_rotate', 'erp_api_key_revoke', 'erp_recent_events']) {
    assert.match(sql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon;`));
  }
  assert.match(sql, /revoke all on wms_private\.erp_api_keys, wms_private\.erp_events from public, anon, authenticated;/);
  assert.match(sql, /key_hash text not null unique/);
  assert.doesNotMatch(sql, /insert into wms_private\.erp_api_keys\([^)]*\bapi_key\b/);
  // Every security definer function pins search_path.
  const definers = sql.match(/security definer[^\n]*/g) || [];
  assert.ok(definers.length >= 9 && definers.every(l => /set search_path = ''/.test(l)), 'definer functions pin search_path');
  // Trigger failures must never block a warehouse write.
  assert.equal((sql.match(/exception when others then(?:\s*--[^\n]*)?\s+raise warning/g) || []).length, 2);
});

test('ERP order endpoint: key-protected, all-or-nothing, idempotent, bundle-aware', () => {
  const sql = readFileSync('supabase/migrations/20261211140000_erp_order_api.sql', 'utf8').replace(/\r\n/g, '\n');
  const anonGrants = [...sql.matchAll(/grant execute on function ([\w.]+)\([^)]*\) to anon/g)].map(m => m[1]);
  assert.deepEqual(anonGrants, ['public.erp_create_order']);
  assert.match(sql, /v_branch text := wms_private\.erp_branch_for_key\(p_api_key\)/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\('write-branch:' \|\| v_branch, 0\)\)/);
  // Shortage check happens before the first insert.
  assert.ok(sql.indexOf("raise exception 'Stok tersedia tidak cukup") < sql.indexOf("insert into public.wms_documents(branch_id, collection_name, document_id, payload)\n    values (v_branch, 'orders'"));
  assert.match(sql, /'status', 'Pending', 'stockDeducted', false, 'picked', false/);
  assert.match(sql, /'duplicate', true/);
  assert.match(sql, /bundleComponents/);
  assert.match(sql, /order by wms_private\.erp_ed_sort\(d\.payload->>'expiredDate'\) nulls last/);
  const definers = sql.match(/security definer[^\n]*/g) || [];
  assert.ok(definers.length >= 2 && definers.every(l => /set search_path = ''/.test(l)));
  assert.match(readFileSync('src/components/ErpIntegration.tsx', 'utf8'), /rest\/v1\/rpc\/erp_create_order/);
});

test('ERP menu is admin-only and visible in production', () => {
  const shell = readFileSync('src/components/AppShell.tsx', 'utf8');
  assert.match(shell, /id: 'erp-integration', label: t\('nav\.erpIntegration'\), icon: Link2, roles: management/);
  assert.match(readFileSync('src/utils/stockMonitoringMode.ts', 'utf8'), /'erp-integration'/);
  assert.match(readFileSync('src/App.tsx', 'utf8'), /activeTab === 'erp-integration' && \(currentUser\?\.role === 'Administrator' \|\| currentUser\?\.role === 'Admin'\)/);
});
