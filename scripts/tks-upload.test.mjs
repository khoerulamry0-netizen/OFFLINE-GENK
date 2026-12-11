import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import * as XLSX from 'xlsx';

const require = createRequire(import.meta.url);
require('tsx/cjs');
const dbPath = require.resolve('../src/supabase.ts');
require.cache[dbPath] = { exports: { db: null, collection: () => ({}), onSnapshot: () => () => {}, getActiveBranch: () => 'CENTER' } };
const Outbound = require('../src/components/OutboundManager.tsx').default;
const Inbound = require('../src/components/InboundManager.tsx').default;

test('upload Excel respects FEFO quantities and inbound rack assignments', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' });
  const globals = new Map();
  function install(name, value) {
    globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  for (const key of ['window','document','localStorage','HTMLElement','FileReader','navigator']) install(key, dom.window[key]);
  install('IS_REACT_ACT_ENVIRONMENT', true);
  const notices = [];
  install('alert', message => notices.push(message));
  const { createRoot } = require('react-dom/client');
  const root = createRoot(document.querySelector('#root'));
  const buttons = () => [...document.querySelectorAll('button')];
  async function upload(row) {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([row]), 'Upload');
    const file = new dom.window.File([XLSX.write(book, {type:'buffer',bookType:'xlsx'})], 'uji.xlsx');
    const input = document.querySelector('input[type=file]');
    assert.ok(input);
    Object.defineProperty(input, 'files', {value:[file], configurable:true});
    await act(async () => {
      input.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
      await new Promise(resolve => setTimeout(resolve, 80));
    });
  }
  try {
    const stock = [4,6].map((qty,i) => ({id:'stock'+i, skuId:'TEST', skuName:'Uji', qty, location:'RAK-B0'+(i+1), expiredDate:'01/01/'+(2090+i), warehouseId:'WH-CENTRAL', status:'AMAN'}));
    let issued;
    const renderOutbound = rows => act(() => root.render(React.createElement(Outbound, {stock:rows,branchOperationType:'B2B',onProcessOutbound: async items => { issued=items; return true; }})));
    const send = () => act(async () => { buttons().find(b=>b.textContent.includes('Proses & Potong')).click(); });
    await renderOutbound(stock);
    await upload({'SKU ID':'TEST',Qty:10});
    await send();
    assert.deepEqual(issued.map(row=>row.qty),[4,6]);
    issued=undefined;
    await upload({'SKU ID':'TEST',Qty:10});
    await renderOutbound(stock.slice(0,1));
    await send();
    assert.equal(issued,undefined);
    assert.match(notices.at(-1),/kurang 6 pcs/);
    await act(() => root.render(React.createElement(Inbound,{stock:[],catalog:[{skuId:'TEST',skuName:'Uji'}], currentUser:{id:'test',role:'Administrator'}, onAddLog:()=>{}, onUpdateStock:()=>{}})));
    await act(() => buttons().find(b=>b.textContent.includes('Import Excel / Manual')).click());
    await upload({'Barcode':'8991234560001','SKU ID':'TEST',Qty:10,'Kondisi Barang':'Good','ED Barang':'01/01/2090','Jumlah Box':1,'Lokasi Target':'RAK-B02'});
    assert.ok([...document.querySelectorAll('tr input')].some(input=>input.value==='RAK-B02'));
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for(const [key,desc] of globals) { if(desc) Object.defineProperty(globalThis,key,desc); else delete globalThis[key]; }
  }
});
