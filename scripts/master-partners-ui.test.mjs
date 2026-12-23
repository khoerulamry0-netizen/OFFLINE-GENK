import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Finance changes a payment status but cannot edit; Admin edits but cannot change status', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1/' });
  const saved = new Map();
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'Node']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
  }
  globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const calls = globalThis.__calls = [];
  const server = await createServer({
    root: ROOT, configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true }, logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: 'master-partners-mock', enforce: 'pre',
      resolveId(id) { if (id === '../supabase') return '\0mock-supabase'; if (id === 'virtual:entry') return '\0entry'; },
      load(id) {
        if (id === '\0entry') return `import React, { act } from 'react'; import { createRoot } from 'react-dom/client'; import DistributorMaster from '/src/components/DistributorMaster.tsx'; export { React, act, createRoot, DistributorMaster };`;
        if (id === '\0mock-supabase') return `
          const rows = {
            logistics: [{ id: 'L1', name: 'JNE', sla_days: 3, is_active: true, notes: '' }],
            distributors: [{ id: 'D1', code: 'D-1', name: 'CV Satu', address: '', phone: '', logistic_id: 'L1', payment_status: 'KIRIM', status_reason: '', status_updated_at: '2026-12-01T00:00:00Z', status_updated_by: 'Admin', notes: '' }],
            distributor_status_history: [],
          };
          const table = name => { const q = { select: () => q, order: () => q, eq: () => q, range: async () => ({ data: rows[name], error: null }), limit: async () => ({ data: rows[name], error: null }) }; return q; };
          const channel = { on: () => channel, subscribe: () => channel };
          export const getActiveBranch = () => 'CENTER';
          export const supabase = { from: table, channel: () => channel, removeChannel: async () => {}, rpc: async (name, args) => { globalThis.__calls.push([name, args]); return { data: null, error: null }; } };`;
      },
    }],
  });
  let root, close;
  try {
    const { React, act, createRoot, DistributorMaster } = await server.ssrLoadModule('virtual:entry');
    root = createRoot(document.getElementById('root'));
    close = () => act(async () => { root.unmount(); await new Promise(r => setTimeout(r, 20)); });
    const flush = fn => act(async () => { await fn?.(); await new Promise(r => setTimeout(r, 20)); });
    const order = { referenceNumber: 'R1', customerName: 'PT Satu', status: 'Pending', picked: false };
    const render = role => flush(() => root.render(React.createElement(DistributorMaster, { currentUser: { role }, orderHistory: [order, { ...order }] })));
    const button = text => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === text);

    await render('Finance');
    assert.match(document.body.textContent, /CV Satu/);
    assert.equal(document.querySelector('tbody tr').children[4].textContent, '1', 'one waiting order, not one per line');
    assert.equal(button('Edit'), undefined);
    assert.equal(button('Tambah Distributor'), undefined);
    await flush(() => button('Ubah Status').click());
    await flush(() => document.querySelectorAll('input[type=radio]')[1].click());
    const reason = document.querySelector('[role=dialog] input[maxlength="500"]');
    await flush(() => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(reason, 'Telat bayar');
      reason.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await flush(() => document.querySelector('[role=dialog] form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })));
    assert.deepEqual(calls, [['set_distributor_status', { p_id: 'D1', p_status: 'HOLD', p_reason: 'Telat bayar' }]]);
    assert.equal(document.querySelector('[role=dialog]'), null);

    await render('Admin');
    assert.ok(button('Edit') && button('Tambah Distributor') && button('Impor Excel'));
    assert.equal(button('Ubah Status'), undefined);
    await flush(() => button('Riwayat').click());
    assert.equal(document.querySelectorAll('input[type=radio]').length, 0);
  } finally {
    await close?.();
    await server.close();
    for (const [key, value] of saved) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key];
    delete globalThis.getComputedStyle; delete globalThis.__calls; delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    dom.window.close();
  }
});
