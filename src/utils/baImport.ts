import * as XLSX from 'xlsx';
import type { ImportLine } from './orderImport';
import { ORDER_IMPORT_ED_TEMPLATE_HEADERS } from './orderImport';
import { normalizeCustomerKey } from './outboundEdPolicy';
import { nextBackorderRef } from './orderBackorder';

/** One "Berita Acara Orderan Offline" (Word) read as order rows. */
export interface BaRow { orderNumber: string; noPo: string; customerName: string; skuId: string; qty: string; minEd: string }
export interface BaDocument { rows: BaRow[]; warnings: string[] }

const MONTHS = ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember'];
const clean = (value: string) => value.replace(/[\u00a0\s]+/g, ' ').trim();
const kids = (node: Element) => Array.from(node.childNodes).filter(n => n.nodeType === 1) as Element[];
const SKIP = new Set(['del', 'moveFrom', 'Fallback', 'instrText', 'delText']);

/** Visible text only: deleted revisions are left out; nested tables are read separately. */
function textOf(node: Element, withTables = false): string {
  let out = '';
  for (const el of kids(node)) {
    const name = el.localName;
    if (SKIP.has(name) || (name === 'tbl' && !withTables)) continue;
    if (name === 't') out += el.textContent || '';
    else if (name === 'tab' || name === 'br' || name === 'cr') out += ' ';
    else if (name === 'noBreakHyphen') out += '-';
    else if (name === 'p') out += textOf(el, withTables) + '\n';
    else out += textOf(el, withTables);
  }
  return out;
}

/** Direct children of the given kind, looking through content controls and tracked insertions. */
function find(node: Element, name: string): Element[] {
  return kids(node).flatMap(el => {
    if (el.localName === name) return [el];
    return SKIP.has(el.localName) || ['tbl', 'tr', 'tc'].includes(el.localName) ? [] : find(el, name);
  });
}

const prop = (node: Element | undefined, name: string) => node && kids(node).find(el => el.localName === name);
const val = (node: Element | undefined) => node && (node.getAttribute('w:val') ?? node.getAttribute('val'));

/** Rows of a table as plain cells: vertically merged cells repeat their value, nested tables are spread into the outer row. */
function tableRows(table: Element): string[][] {
  const merged = new Map<number, string>();
  return find(table, 'tr').flatMap(row => {
    const rowProps = prop(row, 'trPr');
    if (prop(rowProps, 'del')) return [];
    let column = Number(val(prop(rowProps, 'gridBefore')) || 0);
    let nested: string[][] | null = null;
    let before: string[] = [];
    let cells: string[] = [];
    for (const cell of find(row, 'tc')) {
      const props = prop(cell, 'tcPr');
      const merge = prop(props, 'vMerge');
      const inner = find(cell, 'tbl');
      let text = clean(textOf(cell));
      if (merge && val(merge) !== 'restart') text = merged.get(column) || text;
      else if (merge) merged.set(column, text);
      else merged.delete(column);
      column += Number(val(prop(props, 'gridSpan')) || 1);
      if (inner.length && !nested) { nested = inner.flatMap(tableRows); before = cells; cells = []; }
      else cells.push(text);
    }
    return nested ? nested.map(line => [...before, ...line, ...cells]) : [cells];
  });
}

const HEADERS: Record<string, RegExp> = {
  no: /^(no|(no|nomor)?po)$/, customer: /^(nama)?(customer|pelanggan|distributor|toko)$/, sku: /^(kode)?(sku|item|barang|produk|product)(id)?$|^kode$/,
  qty: /^(qty|jumlah|quantity)(pcs)?$|^pcs$/, number: /^(no|nomor)(ba|order|surat|dokumen)$/,
};
const headerMap = (cells: string[]) => {
  const map: Record<string, number> = {};
  cells.forEach((cell, i) => {
    const key = cell.toLowerCase().replace(/[^a-z]/g, '');
    for (const [name, pattern] of Object.entries(HEADERS)) if (map[name] === undefined && pattern.test(key)) { map[name] = i; break; }
  });
  return map.sku !== undefined && map.qty !== undefined ? map : null;
};
// "1.200" and "12 pcs" are how people write a quantity in Word; anything else is left for the validator to reject.
const cleanQty = (value: string) => {
  const text = value.replace(/\s*pcs\.?$/i, '').trim();
  return /^\d{1,3}([.,]\d{3})+$/.test(text) ? text.replace(/[.,]/g, '') : text;
};
const looksLikeOrder = (cells: string[]) => cells.length >= 5 && /[0-9]/.test(cells[2]) && /^\d+$/.test(cleanQty(cells[3]));

/** Reads word/document.xml. Anything that cannot be read stops the import instead of being dropped silently. */
export function parseBaXml(xml: string): BaDocument {
  const dom = new DOMParser().parseFromString(xml, 'application/xml');
  const body = Array.from(dom.getElementsByTagName('*')).find(el => el.localName === 'body');
  if (!body || dom.getElementsByTagName('parsererror').length) throw new Error('isi dokumen Word tidak dapat dibaca.');
  const text = clean(textOf(body, true));
  const warnings: string[] = [];

  const dateMatch = text.match(new RegExp(`(\\d{1,2})\\s*(${MONTHS.join('|')})\\s*(\\d{4})`, 'i'));
  const datePart = dateMatch
    ? dateMatch[1].padStart(2, '0') + String(MONTHS.indexOf(dateMatch[2].toLowerCase()) + 1).padStart(2, '0') + dateMatch[3] : '';
  const letterCustomer = clean(text.match(/atas\s+customer\s*:?\s*(.+?)\s+kepada\b/i)?.[1] || '');

  const eds = new Set<string>();
  for (const m of text.matchAll(/\b(?:ED\s*MIN(?:IMAL|IMUM)?|MIN(?:IMAL|IMUM)?\.?\s*ED)\b[\s.:≥>=]*(\d{1,2})\s*(BULAN|BLN|TAHUN|THN)\b/gi)) {
    eds.add(`${Number(m[1]) * (/^t/i.test(m[2]) ? 12 : 1)}M`);
  }
  if (eds.size > 1) throw new Error(`ada lebih dari satu syarat ED (${[...eds].join(', ')}). Pakai satu syarat ED per BA.`);
  const minEd = [...eds][0] || '';
  if (!minEd) warnings.push(/\bED\b/.test(text)
    ? 'Tulisan syarat ED tidak dikenali. Tulis misalnya "*ED MIN 24 BULAN", atau pilih Aturan ED di bawah.'
    : 'Tidak ada syarat ED di BA; memakai profil ED customer atau aturan default.');

  const rows: BaRow[] = [];
  const notes: string[] = [];
  let last = { no: '', customer: '', number: '' };
  let otherCustomer = '';
  for (const table of find(body, 'tbl')) {
    const lines = tableRows(table);
    if (!lines.some(cells => headerMap(cells) || looksLikeOrder(cells))) continue; // e.g. the signature table
    let map: Record<string, number> | null = null;
    let width = 0;
    let started = false;
    for (const cells of lines) {
      const head = headerMap(cells);
      if (head) { map = head; width = cells.length; continue; }
      if (!cells.some(Boolean)) continue;
      const mapped = map && cells.length === width ? map : null;
      // Titles above the first item; an item whose Qty is empty must still reach the validator.
      if (!mapped && !started && !(cells.length >= 5 && /[0-9]/.test(cells[2]))) continue;
      const at = mapped || { no: 0, customer: 1, sku: 2, qty: 3, number: cells.length - 1 };
      const get = (key: string) => (at[key] === undefined ? '' : cells[at[key]] || '');
      if (cells.some(cell => /^(grand\s*|sub\s*)?(total|jumlah)\b/i.test(cell))) continue;
      const sku = get('sku').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s*-\s*/g, '-');
      const qty = cleanQty(get('qty'));
      if (!mapped && cells.length < 5) throw new Error(`baris tabel tidak terbaca: "${cells.filter(Boolean).join(' | ')}".`);
      if (!sku && !qty) continue;
      started = true;
      let group = { no: get('no'), customer: get('customer'), number: get('number') };
      // A cell left empty (not merged) on the following rows belongs to the same order.
      if (!group.no && !group.customer && !group.number) group = last;
      last = group;
      const customerName = group.customer || letterCustomer;
      if (letterCustomer && normalizeCustomerKey(customerName) !== normalizeCustomerKey(letterCustomer)) otherCustomer = customerName;
      const no = group.no.replace(/\D/g, '');
      // The order number is written as date + No PO (08-12-2026, 21 -> 0812202621); a difference is only pointed out.
      const expected = datePart && no ? [datePart + no, datePart + no.padStart(2, '0')] : [];
      if (group.number && expected.length && !expected.includes(group.number)) {
        const message = `No Order ${group.number} berbeda dari pola tanggal + No PO di surat (${expected[1]}). Periksa lagi.`;
        if (!warnings.includes(message)) warnings.push(message);
      }
      const used = new Set(Object.values(at));
      const extra = cells.filter((cell, i) => cell && !used.has(i));
      if (extra.length) notes.push(`${sku}: ${extra.join(' ')}`);
      rows.push({ orderNumber: group.number, noPo: group.no, customerName, skuId: sku, qty, minEd });
    }
  }
  if (!rows.length) throw new Error('tabel order tidak ditemukan. Susunan kolom BA: No, Customer, SKU, Qty, (kosong), No Order.');
  if (otherCustomer) warnings.push(`Customer di tabel (${otherCustomer}) berbeda dengan di surat (${letterCustomer}). Yang dipakai: customer di tabel.`);
  if (notes.length) warnings.push(`Kolom catatan di tabel tidak ikut diproses: ${notes.slice(0, 5).join('; ')}${notes.length > 5 ? ' …' : ''}.`);
  return { rows, warnings };
}

export function readBaDocx(data: ArrayBuffer): BaDocument {
  let entry: { content?: ArrayLike<number> } | null = null;
  try {
    entry = XLSX.CFB.find(XLSX.CFB.read(new Uint8Array(data), { type: 'array' }), '/word/document.xml') as typeof entry;
  } catch { /* reported below */ }
  if (!entry?.content) throw new Error('bukan file Word .docx yang valid, atau file dikunci password.');
  return parseBaXml(new TextDecoder('utf-8').decode(Uint8Array.from(entry.content)));
}

/** Joins several BA files into the table that the Excel order import already understands. */
export function combineBaDocuments(files: Array<{ name: string; doc: BaDocument }>): { table: unknown[][]; warnings: string[] } {
  const owner = new Map<string, string>();
  const table: unknown[][] = [['No Order', 'SKU', 'Qty (pcs)', 'Pelanggan', 'No PO', 'Min ED']];
  const warnings: string[] = [];
  for (const { name, doc } of files) {
    for (const row of doc.rows) {
      const key = row.orderNumber.toUpperCase();
      if (key && owner.has(key) && owner.get(key) !== name) throw new Error(`No Order ${row.orderNumber} ada di dua file: ${owner.get(key)} dan ${name}.`);
      owner.set(key, name);
      table.push([row.orderNumber, row.skuId, row.qty, row.customerName, row.noPo, row.minEd]);
    }
    warnings.push(...doc.warnings.map(w => (files.length > 1 ? `${name}: ${w}` : w)));
  }
  return { table, warnings };
}

export type ShortLine = ImportLine & { shortQty: number };

/** Shortage list in the order-import layout, so it can be uploaded again once the stock has arrived. */
export function shortageTable(lines: ShortLine[], usedNumbers: string[]): unknown[][] {
  const refs = new Map<string, string>();
  const rows = new Map<string, unknown[]>();
  for (const line of lines) {
    if (!line.shortQty) continue;
    if (!refs.has(line.orderNumber)) refs.set(line.orderNumber, nextBackorderRef(line.orderNumber, usedNumbers));
    const key = `${line.orderNumber}|${line.skuId}`;
    const old = rows.get(key);
    if (old) { old[2] = Number(old[2]) + line.shortQty; continue; }
    rows.set(key, [refs.get(line.orderNumber), line.skuId, line.shortQty, line.customerName, line.customerAddress, line.customerPhone, line.noPo, line.minEd || '', '']);
  }
  return [[...ORDER_IMPORT_ED_TEMPLATE_HEADERS], ...rows.values()];
}
