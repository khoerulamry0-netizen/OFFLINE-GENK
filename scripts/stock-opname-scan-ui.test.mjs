import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromRoot = createRequire(path.join(ROOT, 'package.json'));
const { createServer: createViteServer } = await import(pathToFileURL(requireFromRoot.resolve('vite')).href);
const { JSDOM } = requireFromRoot('jsdom');

test('Stock Opname Scan: scan rack + SKU + batches, then reconcile', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:5184/' });
  const saved = new Map();
  const setGlobal = (k, v) => { saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k)); Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v }); };
  for (const k of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'Node', 'NodeFilter', 'MutationObserver']) setGlobal(k, dom.window[k]);
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  dom.window.confirm = () => true;

  process.env.DISABLE_HMR = 'true';
  const server = await createViteServer({
    root: ROOT, configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true },
    resolve: { dedupe: ['react', 'react-dom'] },
    plugins: [{
      name: 'virtual-so-entry', enforce: 'pre',
      resolveId(id, importer) {
        if (id === 'virtual:so-entry') return '\0virtual:so-entry';
        if (id === '../supabase' && importer?.includes('StockOpnameScan.tsx')) return '\0virtual:mock-supabase-so';
        if (id === './BarcodeScannerModal' && importer?.includes('StockOpnameScan.tsx')) return '\0virtual:mock-scanner';
      },
      load(id) {
        if (id === '\0virtual:mock-scanner') return 'export default function M(){ return null; }';
        if (id === '\0virtual:mock-supabase-so') return `
          export const getActiveBranch = () => 'CENTER';
          const db = globalThis.__soDb;
          const query = (table) => {
            const b = { _first: true };
            for (const m of ['select','eq','order','limit','gt','range','abortSignal']) b[m] = (...a) => { if (m === 'gt') b._first = false; if (m === 'range' && a[0] > 0) b._first = false; return b; };
            b.then = (res, rej) => Promise.resolve({ data: b._first ? db[table] : [], error: null }).then(res, rej);
            return b;
          };
          export const supabase = { from: query, rpc: async (name, args) => { db.calls.push([name, args]); if (name === 'so_submit_counts') { for (const r of args.p_rows) db.so_counts.push({ id: r.id, session_id: args.p_session, branch_id: 'CENTER', round: r.round, warehouse_id: r.warehouseId, zone: r.zone, location: r.location, sku_id: r.skuId, barcode: r.barcode, sku_name: r.skuName, unregistered: r.unregistered, batch_code: r.batchCode.toUpperCase(), expired_date: r.expiredDate, cartons: r.cartons, pcs_per_carton: r.pcsPerCarton, inners: r.inners, pcs_per_inner: r.pcsPerInner, loose: r.loose, qty: r.cartons * r.pcsPerCarton + r.inners * r.pcsPerInner + r.loose, counter_id: 'u1', counter_name: 'Admin', created_at: new Date().toISOString() }); } return { data: 1, error: null }; } };
        `;
        if (id === '\0virtual:so-entry') return `
          import React, { act } from 'react';
          import { createRoot } from 'react-dom/client';
          import StockOpnameScan from './src/components/StockOpnameScan.tsx';
          export { React, act, createRoot, StockOpnameScan };
        `;
      },
    }],
    server: { middlewareMode: true, hmr: false }, logLevel: 'silent',
  });

  globalThis.__soDb = {
    calls: [],
    so_sessions: [{ id: 's1', branch_id: 'CENTER', name: 'SO Desember', status: 'OPEN', reference_source: 'WMS', created_at: '2026-12-12T01:00:00Z', updated_at: '2026-12-12T01:00:00Z', events: [] }],
    so_counts: [],
    so_reference: [{ session_id: 's1', warehouse_id: 'WH-CENTRAL', sku_id: 'SKU-1', barcode: '899001', sku_name: 'Barang Satu', qty: 30 }, { session_id: 's1', warehouse_id: 'WH-CENTRAL', sku_id: 'SKU-2', barcode: '', sku_name: 'Barang Dua', qty: 5 }],
  };

  try {
    const mod = await server.ssrLoadModule('virtual:so-entry');
    const React = mod.React.default || mod.React;
    const act = mod.act || React.act;
    const container = dom.window.document.getElementById('root');
    const root = mod.createRoot(container);
    const flush = async (fn) => { await act(async () => { if (fn) await fn(); await new Promise(r => setTimeout(r, 30)); }); };
    const type = async (el, value) => flush(() => {
      const proto = el.tagName === 'SELECT' ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
      el.dispatchEvent(new dom.window.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    });
    const button = (text) => [...container.querySelectorAll('button')].find(b => b.textContent.trim() === text);
    const submit = async (input) => flush(() => input.closest('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));

    const catalog = [{ id: 'SKU-1', skuId: 'SKU-1', skuName: 'Barang Satu', barcode: '899001', qtyCtnSize: 12, qtyInnerSize: 6 }];
    const stock = [{ id: 'x', skuId: 'SKU-1', skuName: 'Barang Satu', qty: 30, location: 'E1-01', expiredDate: '31/12/2027', warehouseId: 'WH-CENTRAL' }];
    await flush(() => root.render(React.createElement(mod.StockOpnameScan, { currentUser: { id: 'u1', username: 'admin', fullName: 'Admin', role: 'Administrator' }, stock, catalog, warehouses: [] })));
    await flush();

    assert.ok(container.textContent.includes('Masuk Sesi Scan'));
    assert.ok(!container.textContent.includes('30 pcs'), 'blind count: reference qty hidden on scan screen');
    await flush(() => [...container.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Masuk Sesi Scan').pop().click());

    const rackInput = container.querySelector('input[aria-label="Scan atau ketik kode rak"]');
    await type(rackInput, 'e1-01');
    await submit(rackInput);
    assert.ok(container.textContent.includes('Rak Terkunci'));

    const skuInput = container.querySelector('input[aria-label="Scan barcode atau ketik kode SKU"]');
    await type(skuInput, '899001');
    await submit(skuInput);
    assert.ok(container.textContent.includes('Barang Satu'));

    // Batch 1: 2 cartons (12) + 1 loose = 25; batch 2: 5 loose
    const numberInputs = () => [...container.querySelectorAll('input[type="number"]')];
    await type(container.querySelectorAll('input[placeholder^="Scan batch"]')[0], 'pc-a');
    await type(numberInputs()[0], '2');
    await type(numberInputs()[1], '1');
    await flush(() => button('+ Tambah Batch Lain (SKU Sama)').click());
    await type(container.querySelectorAll('input[placeholder^="Scan batch"]')[1], 'pc-b');
    await type(numberInputs()[3], '5');
    assert.ok(container.textContent.includes('30 pcs'), 'running total shows 30 pcs');
    await flush(() => button('SIMPAN SEMUA BATCH').click());
    await flush();

    const call = globalThis.__soDb.calls.find(c => c[0] === 'so_submit_counts');
    assert.ok(call, 'counts submitted');
    assert.equal(call[1].p_rows.length, 2);
    assert.deepEqual(call[1].p_rows.map(r => [r.location, r.skuId, r.batchCode, r.cartons, r.pcsPerCarton, r.loose]), [['E1-01', 'SKU-1', 'pc-a', 2, 12, 1], ['E1-01', 'SKU-1', 'pc-b', 0, 12, 5]]);
    assert.match(container.textContent, /Tersimpan 2 batch \(30 pcs\) di rak E1-01/);

    await flush(() => button('Rekonsiliasi').click());
    await flush();
    const text = container.textContent;
    assert.match(text, /SKU Terhitung1 \/ 2/);
    assert.ok(text.includes('MATCH'), 'SKU-1 matches reference 30');
    assert.ok(text.includes('BELUM DIHITUNG'), 'SKU-2 not counted');

    await flush(() => root.unmount());
  } finally {
    await server.close();
    dom.window.close();
    delete globalThis.__soDb;
    for (const [k, d] of saved.entries()) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
});
