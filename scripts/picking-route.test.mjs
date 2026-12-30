import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { comparePickingLines, comparePickingRoute, describeRouteConfig } from '../src/utils/warehouseRouting.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireFromRoot = createRequire(path.join(ROOT, 'package.json'));
const { createServer } = await import(pathToFileURL(requireFromRoot.resolve('vite')).href);
const { JSDOM } = requireFromRoot('jsdom');

// CENTER: blocks of 3 columns, level 1 to 5 then back down, zig-zag inside each level.
const code = (...parts) => parts.map(n => String(n).padStart(2, '0')).join('-');
const route = [1, 2].flatMap(aisle => [0, 1, 2, 3, 4].flatMap(block => {
  const levels = block % 2 ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5];
  return levels.flatMap(level => (level % 2 ? [1, 2, 3] : [3, 2, 1]).map(col => code(aisle, level, block * 3 + col)));
}));
const custom = aisleSequence => ({ pattern: 'CUSTOM', aisleSequence });
const order = (locations, config) => [...locations].sort((a, b) => comparePickingRoute(a, b, config));

test('picking follows a custom route of full rack codes exactly', () => {
  assert.equal(route.length, 150);
  assert.deepEqual(route.slice(0, 9), ['01-01-01', '01-01-02', '01-01-03', '01-02-03', '01-02-02', '01-02-01', '01-03-01', '01-03-02', '01-03-03']);
  assert.deepEqual(order([...route].sort(), custom(route)), route);
  assert.deepEqual(order([...route].reverse(), custom(route)), route);
});

test('racks outside the route come last', () => {
  assert.deepEqual(order(['DAMAGE', 'D11-01-02', 'TRANSIT OFFLINE', '02-05-15', '01-01-01'], custom(route)),
    ['01-01-01', '02-05-15', 'D11-01-02', 'TRANSIT OFFLINE', 'DAMAGE']);
});

test('aisle names keep working and can be mixed with rack codes', () => {
  assert.deepEqual(order(['01-01-01', 'E11-01-01', 'F1-01-01', 'E2-03-01', 'E2-01-02'], custom(['F', 'E', '01-01-01'])),
    ['F1-01-01', 'E2-01-02', 'E2-03-01', 'E11-01-01', '01-01-01']);
  assert.deepEqual(order(['D6-01-01', 'F4-01-01', 'E10-01-01', 'E9-01-01', 'D11-01-01'], undefined),
    ['E9-01-01', 'E10-01-01', 'F4-01-01', 'D11-01-01', 'D6-01-01']);
});

test('a long route is shown in short form', () => {
  assert.equal(describeRouteConfig(custom(route)), 'Kustom Manual (01-01-01 → 01-01-02 → … → 02-05-15, 150 titik)');
  assert.equal(describeRouteConfig(custom(['F', 'E'])), 'Kustom Manual (F → E)');
});

const main = pickingRouteConfig => ({ id: 'WH-CENTRAL', code: 'WH-CENTRAL', name: 'Gudang Pusat', isCentral: true, pickingRouteConfig });
const sub = pickingRouteConfig => ({ id: 'SUB-01', code: 'SUB-01', name: 'Sub Gudang', pickingRouteConfig });
const line = (warehouseId, location, skuId = `SKU ${warehouseId} ${location}`) => ({ warehouseId, location, skuId });
const labels = lines => lines.map(l => `${l.warehouseId || '-'} ${l.location}`);

test('lines go warehouse after warehouse, each along its own route', () => {
  const lines = [line('SUB-01', '01-01-01'), line('WH-CENTRAL', '01-01-04'), line('sub-01', '01-02-02'), line('WH-CENTRAL', '01-02-02'), line(undefined, '01-01-01'), line('GONE', '01-05-05')];
  assert.deepEqual(labels([...lines].sort(comparePickingLines([main(custom(route)), sub(custom([...route].reverse()))]))),
    ['- 01-01-01', 'WH-CENTRAL 01-02-02', 'GONE 01-05-05', 'WH-CENTRAL 01-01-04', 'sub-01 01-02-02', 'SUB-01 01-01-01']);
  assert.deepEqual(labels([...lines.slice(1, 2), ...lines.slice(3, 4)].sort(comparePickingLines([]))), ['WH-CENTRAL 01-01-04', 'WH-CENTRAL 01-02-02']);
});

test('the B2B, wave and online picking screens show the racks along the route', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' });
  for (const k of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'Node']) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: k === 'window' ? dom.window : dom.window[k] });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.scrollTo = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const server = await createServer({
    root: ROOT, configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true }, logLevel: 'silent', server: { middlewareMode: true, hmr: false },
    resolve: { dedupe: ['react', 'react-dom'] },
    plugins: [{
      name: 'route-mock', enforce: 'pre',
      resolveId(id) { if (/^\.{1,2}\/supabase$/.test(id)) return '\0mock-supabase'; if (id === 'virtual:entry') return '\0entry'; },
      load(id) {
        if (id === '\0entry') return `import React, { act } from 'react'; import { createRoot } from 'react-dom/client'; import B2B from '/src/components/BulkOutbound.tsx'; import Wave from '/src/components/BatchPickingModal.tsx'; import Online from '/src/components/MabangWmsOutbound.tsx'; export { React, act, createRoot, B2B, Wave, Online };`;
        if (id === '\0mock-supabase') return `
          const query = { select: () => query, order: () => query, eq: () => query, range: async () => ({ data: [], error: null }) };
          const channel = { on: () => channel, subscribe: () => channel };
          export const getActiveBranch = () => 'CENTER', db = {}, doc = () => ({}), collection = (_, name) => name, SERVER_SCAN_ENABLED = false, DEV_BASELINE_SORTING = false, serverScanRpc = {};
          export const onSnapshot = () => () => {}, setDoc = async () => {}, deleteDoc = async () => {}, getDocs = async () => ({ docs: [] }), writeBatch = () => ({ set() {}, delete() {}, commit: async () => {} });
          export const supabase = { from: () => query, channel: () => channel, removeChannel: async () => {}, rpc: async () => ({ data: null, error: null }) };`;
      },
    }],
  });
  const order = (type, reference, l, i) => ({ ...l, id: `${type}-${i}`, referenceNumber: reference, skuName: l.skuId, expiredDate: '01/01/2032', qty: 5, timestamp: new Date(2026, 0, 1, 0, i).toISOString(), scanned: false, status: 'Pending', picked: false, orderType: type });
  const user = { username: 'admin', role: 'Admin', fullName: 'Admin' };
  try {
    const { React, act, createRoot, B2B, Wave, Online } = await server.ssrLoadModule('virtual:entry');
    const flush = fn => act(async () => { await fn?.(); await new Promise(r => setTimeout(r, 30)); });
    const open = async (component, props) => {
      const box = document.body.appendChild(document.createElement('div'));
      const root = createRoot(box);
      const render = next => flush(() => root.render(React.createElement(component, next)));
      await render(props);
      return { box, render, click: text => flush(() => [...box.querySelectorAll('button')].find(b => b.textContent.includes(text)).click()), close: async () => { await flush(() => root.unmount()); box.remove(); } };
    };

    // B2B: one order from a sub warehouse; the main warehouse stays selected at the top of the screen.
    const racks = ['01-02-05', '01-01-01', '02-01-01', '01-05-03', '01-01-04', '01-02-02'];
    const along = config => order => [...order].sort((a, b) => comparePickingRoute(a, b, config));
    const b2bOrder = racks.map((rack, i) => order('B2B', 'ORD-1', line('SUB-01', rack), i));
    const b2bProps = config => ({ stock: [], warehouses: [main(), sub(config)], orderHistory: b2bOrder, channelMode: 'B2B', allowedModes: ['pick'], initialMode: 'pick', currentUser: user, onProcessOutbound: async () => true, onUpdateOrderSession: async () => ({ orders: b2bOrder }) });
    const b2b = await open(B2B, b2bProps(custom(route)));
    await b2b.click('Mulai Pengambilan');
    const b2bRacks = () => [...b2b.box.querySelectorAll('select')].map(s => s.value.split('||')).filter(v => v.length === 3).map(v => v[0]);
    assert.deepEqual(b2bRacks(), ['01-01-01', '01-02-02', '01-05-03', '01-02-05', '01-01-04', '02-01-01']);
    const reversed = custom([...route].reverse());
    await b2b.render(b2bProps(reversed));
    assert.deepEqual(b2bRacks(), along(reversed)(racks), 'a route changed during picking applies at once');
    await b2b.close();

    // SKU-A lies on three racks; both warehouses use the same rack codes.
    const lines = [line('WH-CENTRAL', '01-01-04', 'SKU-A'), line('SUB-01', '01-02-02', 'SKU-B'), line('WH-CENTRAL', '01-02-02', 'SKU-A'), line('WH-CENTRAL', '01-05-05', 'SKU-C'), line('WH-CENTRAL', '01-01-01', 'SKU-A'), line('SUB-01', '01-01-01', 'SKU-D')];
    const expected = ['WH-CENTRAL 01-01-01', 'WH-CENTRAL 01-02-02', 'WH-CENTRAL 01-05-05', 'WH-CENTRAL 01-01-04', 'SUB-01 01-02-02', 'SUB-01 01-01-01'];
    const warehouses = [main(custom(route)), sub(reversed)];
    const orders = type => lines.map((l, i) => order(type, `ORD-${i}`, l, i));

    const wave = await open(Wave, { isOpen: true, onClose() {}, orderHistory: orders('B2B'), allStock: [], warehouses, selectedWarehouseId: 'WH-CENTRAL' });
    assert.deepEqual([...wave.box.querySelectorAll('.wave-picking-print tbody tr')].map(r => r.children[1].textContent), expected.map(l => l.split(' ')[1]));
    await wave.close();

    const online = await open(Online, { stock: [], orderHistory: orders('ONLINE'), warehouses, currentUser: user, requireExplicitOnlineType: true, requestedScreen: 'distribution', onUpdateOrderSession: async (_, data) => ({ orders: orders('ONLINE').map(o => ({ ...o, ...data })) }), onEditMultipleOrdersBatch: async () => true });
    await online.click('Ambil tugas');
    const rows = () => [...online.box.querySelectorAll('tbody tr')];
    const shown = () => rows().map(r => r.textContent.match(/(WH-CENTRAL|SUB-01) · (\d\d-\d\d-\d\d)/).slice(1).join(' '));
    assert.deepEqual(shown(), expected);
    const basket = [...online.box.querySelectorAll('input')].find(i => /keranjang/i.test(i.placeholder));
    await flush(() => { Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(basket, 'KR-1'); basket.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
    await online.click('Ikat');
    for (const picked of ['WH-CENTRAL 01-02-02', 'WH-CENTRAL 01-01-01', 'SUB-01 01-02-02']) {
      const row = rows()[shown().indexOf(picked)];
      await flush(() => [...row.querySelectorAll('button')].find(b => b.textContent.includes('Ambil Semua')).click());
      expected.splice(expected.indexOf(picked), 1);
      assert.deepEqual(shown(), expected, `${picked} leaves the list, the rest keeps the route`);
    }
    await online.close();
  } finally {
    await server.close();
    dom.window.close();
  }
});
