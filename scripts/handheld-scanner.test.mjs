import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  attachHandheldScanner,
  createBurstTracker,
  DEFAULT_HANDHELD_SETTINGS,
  findScanTarget,
  loadHandheldSettings,
  normalizeScannedCode,
} from '../src/utils/handheldScanner.ts';

const ON = { ...DEFAULT_HANDHELD_SETTINGS, enabled: true, vibrate: false };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function setup(html) {
  const dom = new JSDOM(`<body>${html}</body>`);
  const { window } = dom;
  for (const key of ['window', 'document', 'HTMLInputElement', 'Event', 'KeyboardEvent', 'CustomEvent']) {
    globalThis[key] = window[key];
  }
  return { window, doc: window.document };
}

function keys(doc, text, terminator = 'Enter') {
  const target = doc.activeElement || doc.body;
  const results = [];
  for (const ch of text) {
    const e = new doc.defaultView.KeyboardEvent('keydown', { key: ch, bubbles: true, cancelable: true });
    target.dispatchEvent(e);
    if (target.tagName === 'INPUT') target.value += ch; // what the browser would type
  }
  const t = new doc.defaultView.KeyboardEvent('keydown', { key: terminator, bubbles: true, cancelable: true });
  const notCancelled = target.dispatchEvent(t);
  results.push(notCancelled);
  return { enterReachedPage: notCancelled };
}

test('normalize strips AIM prefix, control chars and spaces', () => {
  assert.equal(normalizeScannedCode(']C1ABC-123'), 'ABC-123');
  assert.equal(normalizeScannedCode(']E08991234567890'), '8991234567890');
  assert.equal(normalizeScannedCode('  SKU1\r\n'), 'SKU1');
  assert.equal(normalizeScannedCode('A\u001dB'), 'AB');
  assert.equal(normalizeScannedCode('NORMAL]C1'), 'NORMAL]C1');
});

test('burst tracker tells scanner from typing', () => {
  const t = createBurstTracker({ maxGapMs: 50, minLength: 3 });
  'SKU123'.split('').forEach((c, i) => t.feed(c, 1000 + i * 8));
  const fast = t.finish(1000 + 6 * 8);
  assert.equal(fast.isScanner, true);
  assert.equal(fast.code, 'SKU123');
  assert.equal(fast.avgGapMs, 8);

  'SKU123'.split('').forEach((c, i) => t.feed(c, 5000 + i * 130));
  assert.equal(t.finish(5000 + 6 * 130).isScanner, false, 'human typing');

  'AB'.split('').forEach((c, i) => t.feed(c, 9000 + i * 5));
  assert.equal(t.finish(9010).isScanner, false, 'too short');

  // Hand-typed prefix, then a pause, then a scan: only the scan counts.
  t.feed('x', 10000);
  'B-01'.split('').forEach((c, i) => t.feed(c, 11000 + i * 5));
  const r = t.finish(11020);
  assert.equal(r.isScanner, true);
  assert.equal(r.code, 'B-01');
});

test('settings load with defaults and clamp bad values', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  assert.equal(loadHandheldSettings(storage).enabled, false);
  store.set('wms_handheld_scanner_v1', JSON.stringify({ enabled: true, maxGapMs: 9999, minLength: 0 }));
  const s = loadHandheldSettings(storage);
  assert.equal(s.enabled, true);
  assert.equal(s.maxGapMs, 200);
  assert.equal(s.minLength, 1);
  store.set('wms_handheld_scanner_v1', '{bad json');
  assert.equal(loadHandheldSettings(storage).enabled, false);
});

test('stray scan with nothing focused goes to the scan field and submits its form; Enter does not press the focused button', async () => {
  const { doc } = setup(`
    <form id="f"><input id="scan" data-wms-scan="submit"></form>
    <button id="done">Selesai</button>`);
  const submitted = [];
  doc.getElementById('f').addEventListener('submit', e => { e.preventDefault(); submitted.push(doc.getElementById('scan').value); });
  let clicked = 0;
  doc.getElementById('done').addEventListener('click', () => clicked++);
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  doc.getElementById('done').focus();
  const r = keys(doc, ']C1BRG-001');
  assert.equal(r.enterReachedPage, false, 'scanner Enter is swallowed');
  assert.deepEqual(submitted, ['BRG-001']);
  assert.equal(doc.activeElement.id, 'scan');
  assert.equal(clicked, 0);
  detach();
});

test('slow typing with nothing focused is left alone', async () => {
  const { doc } = setup(`<form id="f"><input id="scan" data-wms-scan></form>`);
  let submitted = 0;
  doc.getElementById('f').addEventListener('submit', e => { e.preventDefault(); submitted++; });
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  for (const ch of 'ABC') {
    doc.body.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: ch, bubbles: true }));
    await sleep(70);
  }
  const ok = doc.body.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(ok, true);
  assert.equal(submitted, 0);
  detach();
});

test('Tab suffix in a focused scan field submits like Enter', () => {
  const { doc } = setup(`<form id="f"><input id="scan" data-wms-scan></form><input id="next">`);
  const submitted = [];
  doc.getElementById('f').addEventListener('submit', e => { e.preventDefault(); submitted.push(doc.getElementById('scan').value); });
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  doc.getElementById('scan').focus();
  const r = keys(doc, 'SKU-9', 'Tab');
  assert.equal(r.enterReachedPage, false, 'Tab does not move focus away');
  assert.deepEqual(submitted, ['SKU-9']);
  detach();
});

test('scan field without a form gets an Enter keydown; field mode only fills and blurs', () => {
  const { doc } = setup(`<input id="packer" data-wms-scan="submit"><input id="bc" data-wms-scan="field">`);
  const enters = [];
  doc.getElementById('packer').addEventListener('keydown', e => { if (e.key === 'Enter') enters.push(e.target.value); });
  let blurred = 0;
  doc.getElementById('bc').addEventListener('blur', () => blurred++);
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  keys(doc, 'PK-07');
  assert.deepEqual(enters, ['PK-07']);

  doc.getElementById('bc').focus();
  doc.activeElement.blur();
  blurred = 0;
  doc.getElementById('packer').remove();
  keys(doc, '8991234567890');
  assert.equal(doc.getElementById('bc').value, '8991234567890');
  assert.equal(blurred, 1);
  detach();
});

test('a scan into a field the operator chose (qty) is not redirected', () => {
  const { doc } = setup(`<form id="f"><input id="scan" data-wms-scan></form><input id="qty" type="number">`);
  let submitted = 0;
  doc.getElementById('f').addEventListener('submit', e => { e.preventDefault(); submitted++; });
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  doc.getElementById('qty').focus();
  keys(doc, '123456');
  assert.equal(submitted, 0);
  assert.equal(doc.getElementById('scan').value, '');
  detach();
});

test('keyboard is hidden in scan fields and restored on detach; dialogs take priority', () => {
  const { doc } = setup(`
    <input id="page" data-wms-scan>
    <div role="dialog"><input id="modal" data-wms-scan></div>`);
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true, schedule: fn => fn() });
  const page = doc.getElementById('page');
  page.focus();
  assert.equal(page.getAttribute('inputmode'), 'none');
  page.blur();
  assert.equal(findScanTarget(doc, page, () => true).id, 'modal');
  detach();
  assert.equal(page.hasAttribute('inputmode'), false);
});

test('mode off: nothing is installed by the app (attach is only called when enabled)', () => {
  const { doc } = setup(`<form id="f"><input id="scan" data-wms-scan></form>`);
  let submitted = 0;
  doc.getElementById('f').addEventListener('submit', e => { e.preventDefault(); submitted++; });
  keys(doc, 'ABCDEF');
  assert.equal(submitted, 0);
  assert.equal(doc.getElementById('scan').hasAttribute('inputmode'), false);
});

test('real React controlled input: submit handler sees the injected scan', async () => {
  const { doc, window } = setup(`<div id="root"></div><button id="other">x</button>`);
  globalThis.navigator ??= window.navigator;
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  const React = await import('react');
  const { createRoot } = await import('react-dom/client');
  const submitted = [];
  function ScanForm() {
    const [value, setValue] = React.useState('');
    return React.createElement('form', { onSubmit: e => { e.preventDefault(); submitted.push(value); setValue(''); } },
      React.createElement('input', { id: 'scan', 'data-wms-scan': 'submit', value, onChange: e => setValue(e.target.value) }));
  }
  const root = createRoot(doc.getElementById('root'));
  root.render(React.createElement(ScanForm));
  await sleep(20);
  const detach = attachHandheldScanner(doc, ON, { isVisible: () => true });
  doc.getElementById('other').focus();
  keys(doc, 'B-01');
  await sleep(30);
  assert.deepEqual(submitted, ['B-01']);
  assert.equal(doc.getElementById('scan').value, '', 'form cleared itself after submit');
  detach();
  root.unmount();
});
