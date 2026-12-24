import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import * as XLSX from 'xlsx';
import { createServer } from 'vite';
import { combineBaDocuments, parseBaXml, readBaDocx, shortageTable } from '../src/utils/baImport.ts';
import { parseOrderTable, planOrderImport } from '../src/utils/orderImport.ts';

globalThis.DOMParser = new JSDOM('').window.DOMParser;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const p = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (text, props = '') => `<w:tc><w:tcPr>${props}</w:tcPr>${p(text)}</w:tc>`;
const tr = (...cells) => `<w:tr>${cells.join('')}</w:tr>`;
const tbl = (...rows) => `<w:tbl><w:tblPr/><w:tblGrid/>${rows.join('')}</w:tbl>`;
const start = '<w:vMerge w:val="restart"/>', more = '<w:vMerge/>';
const doc = (tables, { ed = '<w:p><w:r><w:t>*ED </w:t></w:r><w:r><w:t>MIN 24 BULAN</w:t></w:r></w:p>', customer = 'PT SUBUR JAYA GEMILANG (JAKARTA)' } = {}) =>
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Pada hari ini 08 Desember 2026 betempat di PT Tirta Kumala Sari')}`
  + p(`Sales Admin menyerahkan Purchase Order atas Customer ${customer} kepada Admin WHS`)
  + tables + ed + tbl(tr(tc('Picker'), tc('Checker'))) + '</w:body></w:document>';
const CUSTOMER = 'PT SUBUR JAYA GEMILANG (JAKARTA)';
const items = [['9981', '234'], ['HC007-01', '12'], ['MV006-03', '47']];
const mergedTable = (list = items, { no = '21', customer = CUSTOMER, number = '0812202621' } = {}) => tbl(...list.map(([sku, qty, note = ''], i) =>
  tr(tc(i ? '' : no, i ? more : start), tc(i ? '' : customer, i ? more : start), tc(sku), tc(qty), tc(note), tc(i ? '' : number, i ? more : start))));
const docx = xml => {
  const zip = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(zip, '/word/document.xml', Buffer.from(xml));
  const out = Buffer.from(XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.length);
};

test('reads number, customer, SKU, qty and minimum ED from a BA with merged cells', () => {
  const { rows, warnings } = readBaDocx(docx(doc(mergedTable())));
  assert.deepEqual(warnings, []);
  assert.deepEqual(rows, items.map(([skuId, qty]) => ({ orderNumber: '0812202621', noPo: '21', customerName: CUSTOMER, skuId, qty, minEd: '24M' })));
});

test('reads the same BA when the SKU list is a table inside a cell, or has a header, or blank unmerged cells', () => {
  const want = parseBaXml(doc(mergedTable())).rows;
  const nested = tbl(tr(tc('21'), tc(CUSTOMER), `<w:tc>${tbl(...items.map(([s, q]) => tr(tc(s), tc(q), tc(''))))}<w:p/></w:tc>`, tc('0812202621')));
  assert.deepEqual(parseBaXml(doc(nested)).rows, want);
  const blank = tbl(tr(...['No', 'Customer', 'Kode SKU', 'Qty (pcs)', 'Ket', 'No BA'].map(t => tc(t))),
    ...items.map(([s, q], i) => tr(tc(i ? '' : '21'), tc(i ? '' : CUSTOMER), tc(s), tc(q), tc(''), tc(i ? '' : '0812202621'))), tr(tc(''), tc('TOTAL'), tc(''), tc('293'), tc(''), tc('')));
  assert.deepEqual(parseBaXml(doc(blank)).rows, want);
});

test('several customers in one BA stay separate and a missing order number is rejected, not guessed', () => {
  const parsed = parseBaXml(doc(mergedTable([['A-1', '1.200']]) + mergedTable([['A-1', '5 pcs']], { no: '3', customer: 'CV DUA', number: '' })));
  assert.deepEqual(parsed.rows.map(r => [r.orderNumber, r.noPo, r.customerName, r.qty]), [['0812202621', '21', CUSTOMER, '1200'], ['', '3', 'CV DUA', '5']]);
  const lines = parseOrderTable(combineBaDocuments([{ name: 'a', doc: parsed }]).table);
  assert.equal(lines[0].errors.length, 0);
  assert.match(lines[1].errors.join(), /No Order wajib/);
});

test('ignores deleted text and rows, keeps special hyphens', () => {
  const xml = doc(tbl(
    tr(tc('21'), tc(CUSTOMER), '<w:tc><w:p><w:r><w:t>SC064</w:t><w:noBreakHyphen/><w:t>M11</w:t></w:r><w:del><w:r><w:t>X</w:t></w:r></w:del></w:p></w:tc>', tc('24'), tc(''), tc('0812202621')),
    `<w:tr><w:trPr><w:del/></w:trPr>${['', '', 'OLD-1', '9', '', ''].map(t => tc(t)).join('')}</w:tr>`));
  assert.deepEqual(parseBaXml(xml).rows.map(r => r.skuId), ['SC064-M11']);
});

test('doubtful content is reported, unreadable content stops the import', () => {
  const odd = parseBaXml(doc(mergedTable([['A-1', '1', 'warna merah']], { number: '0912202621' }), { ed: '', customer: 'PT LAIN' })).warnings.join('\n');
  for (const part of [/0912202621 berbeda dari pola/, /Tidak ada syarat ED/, /berbeda dengan di surat/, /warna merah/]) assert.match(odd, part);
  assert.match(parseBaXml(doc(mergedTable(), { ed: p('*ED PANJANG') })).warnings.join(), /tidak dikenali/);
  assert.throws(() => parseBaXml(doc(mergedTable(), { ed: p('ED MIN 24 BULAN') + p('MIN ED 12 BULAN') })), /lebih dari satu syarat ED/);
  assert.throws(() => parseBaXml(doc('')), /tabel order tidak ditemukan/);
  assert.throws(() => parseBaXml(doc(tbl(tr(...['21', CUSTOMER, 'A-1', '1', '', 'N1'].map(t => tc(t))), tr(tc('B-1'), tc('7'))))), /baris tabel tidak terbaca: "B-1 \| 7"/);
  assert.throws(() => readBaDocx(new TextEncoder().encode('bukan word').buffer), /bukan file Word/);
  const one = parseBaXml(doc(mergedTable()));
  assert.throws(() => combineBaDocuments([{ name: 'a.docx', doc: one }, { name: 'b.docx', doc: one }]), /ada di dua file: a\.docx dan b\.docx/);
  const lines = parseOrderTable(combineBaDocuments([{ name: 'a', doc: parseBaXml(doc(mergedTable([['A-1', ''], ['B-1', '2'], ['B-1', '3']]))) }]).table);
  assert.match(lines[0].errors.join(), /Qty/);
  assert.match(lines[2].errors.join(), /berulang/);
});

const stockRow = (skuId, qty, expiredDate) => ({ id: skuId + expiredDate, skuId, skuName: skuId, qty, expiredDate, location: 'A1-01-01', warehouseId: 'WH-CENTRAL', status: 'Safe', brand: '' });

test('partial processing reserves only stock that meets the ED and lists the rest for re-import', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  const lines = parseOrderTable(combineBaDocuments([{ name: 'a', doc: parseBaXml(doc(mergedTable())) }]).table);
  const stock = [stockRow('9981', 200, '01/01/2030'), stockRow('9981', 500, '01/06/2027'), stockRow('HC007-01', 12, '01/01/2030')];
  const strict = planOrderImport(lines, stock, [], 'WH-CENTRAL', { now });
  assert.deepEqual(strict.map(l => l.errors.length), [1, 0, 1]);
  const plan = planOrderImport(lines, stock, [], 'WH-CENTRAL', { now, allowPartial: true });
  assert.deepEqual(plan.map(l => [l.errors.length, l.allocations.reduce((n, a) => n + a.qty, 0), l.shortQty]), [[0, 200, 34], [0, 12, 0], [0, 0, 47]]);
  const table = shortageTable(plan, ['0812202621', '0812202621-BO1']);
  assert.deepEqual(parseOrderTable(table).map(l => [l.orderNumber, l.skuId, l.qty, l.excelEdRule.minMonths, l.errors.length]),
    [['0812202621-BO2', '9981', 34, 24, 0], ['0812202621-BO2', 'MV006-03', 47, 24, 0]]);
  assert.match(planOrderImport(lines, stock, [], 'WH-CENTRAL', { now, allowPartial: true, knownSkus: new Set(['9981', 'HC007-01']) })[2].errors.join(), /tidak ada di Katalog/);
});

test('upload in the form: preview, partial choice, and the order sent to the server', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1/' });
  const saved = new Map();
  for (const key of ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Event', 'Node']) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'window' ? dom.window : dom.window[key] });
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.setItem('wms_import_require_packing', 'false');
  const calls = globalThis.__calls = [];
  const future = `01/01/${new Date().getFullYear() + 5}`;
  const stock = globalThis.__stock = [stockRow('9981', 200, future), stockRow('HC007-01', 12, future)];
  const server = await createServer({
    root: ROOT, configFile: false, appType: 'custom', esbuild: { jsx: 'automatic' }, optimizeDeps: { noDiscovery: true }, ssr: { noExternal: ['xlsx'] }, logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    plugins: [{
      name: 'ba-mock', enforce: 'pre',
      resolveId(id) { if (id === '../supabase') return '\0mock-supabase'; if (id === 'virtual:entry') return '\0entry'; if (id === 'xlsx') return '\0xlsx'; },
      load(id) {
        if (id === '\0entry') return `import React, { act } from 'react'; import { createRoot } from 'react-dom/client'; import OrderFileImport from '/src/components/OrderFileImport.tsx'; export { React, act, createRoot, OrderFileImport };`;
        if (id === '\0xlsx') return `const X = globalThis.__xlsx; export const CFB = X.CFB, utils = X.utils, read = X.read; export const writeFile = (book, name) => globalThis.__calls.push(['file', name, X.utils.sheet_to_json(book.Sheets.Order, { header: 1 })]);`;
        if (id === '\0mock-supabase') return `
          const rows = { logistics: [], distributors: [{ id: 'D1', code: 'D1', name: 'PT Subur Jaya Gemilang (Jakarta)', address: 'Jl. Satu', phone: '0811', payment_status: 'KIRIM' }] };
          const table = name => { const q = { select: () => q, order: () => q, range: async () => ({ data: rows[name], error: null }) }; return q; };
          const channel = { on: () => channel, subscribe: () => channel };
          export const getActiveBranch = () => 'CENTER';
          export const db = {}, doc = () => ({}), collection = (_, name) => name, writeBatch = () => ({ set() {}, commit: async () => {} });
          export const getDocs = async name => ({ docs: name === 'stock' ? globalThis.__stock.map(s => ({ id: s.id, data: () => s })) : [] });
          export const supabase = { from: table, channel: () => channel, removeChannel: async () => {}, rpc: async (name, args) => { globalThis.__calls.push([name, args]); return { error: null }; } };`;
      },
    }],
  });
  globalThis.__xlsx = XLSX;
  let root, close;
  try {
    const { React, act, createRoot, OrderFileImport } = await server.ssrLoadModule('virtual:entry');
    root = createRoot(document.getElementById('root'));
    close = () => act(async () => { root.unmount(); await new Promise(r => setTimeout(r, 20)); });
    const flush = fn => act(async () => { await fn?.(); await new Promise(r => setTimeout(r, 30)); });
    const props = { stock, orderHistory: [], warehouseId: 'WH-CENTRAL', defaultOrderType: 'B2B', catalog: items.map(([skuId]) => ({ skuId, skuName: skuId })), onCompleteImportedDirect: async () => { calls.push(['direct']); return true; } };
    await flush(() => root.render(React.createElement(OrderFileImport, props)));
    const input = document.querySelector('[aria-label="Pilih file Berita Acara"]');
    const bytes = docx(doc(mergedTable()));
    Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'BA 21.docx', size: 10, arrayBuffer: async () => bytes }] });
    await flush(() => input.dispatchEvent(new dom.window.Event('change', { bubbles: true })));
    const save = () => [...document.querySelectorAll('button')].find(b => /^Simpan/.test(b.textContent));
    assert.match(document.body.textContent, /1 order · 3 baris · 293 pcs · 2 baris bermasalah/);
    assert.match(document.body.textContent, /Jl\. Satu/);
    assert.match(document.body.textContent, /Dari BA: FEFO ≥ 24 Bln/);
    assert.doesNotMatch(document.body.textContent, /Belum ada di Master Distributor/);
    assert.equal(save().disabled, true, 'a shortage blocks saving until the user chooses');
    await flush(() => document.querySelector('input[type=checkbox]').click());
    assert.equal(save().disabled, false);
    await flush(() => save().click());
    assert.deepEqual(calls.map(c => c[0]), ['import_wms_orders', 'file'], 'never completed directly');
    assert.deepEqual(calls[0][1].p_items.map(i => [i.orderNumber, i.noPo, i.skuId, i.qty, i.status, i.customerAddress, i.orderType]),
      [['0812202621', '21', '9981', 200, 'Pending', 'Jl. Satu', 'B2B'], ['0812202621', '21', 'HC007-01', 12, 'Pending', 'Jl. Satu', 'B2B']]);
    assert.deepEqual(calls[1][2].slice(1).map(r => r.slice(0, 3)), [['0812202621-BO1', '9981', 34], ['0812202621-BO1', 'MV006-03', 47]]);
    assert.match(document.body.textContent, /2 SKU kurang stok/);
  } finally {
    await close?.();
    await server.close();
    for (const [key, value] of saved) value ? Object.defineProperty(globalThis, key, value) : delete globalThis[key];
    for (const key of ['__calls', '__stock', '__xlsx', 'IS_REACT_ACT_ENVIRONMENT']) delete globalThis[key];
    dom.window.close();
  }
});
