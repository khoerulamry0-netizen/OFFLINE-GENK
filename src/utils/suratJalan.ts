import type { OutboundItem } from '../types';
import { grnLetterheadDetailLines, type GrnLetterhead } from './grnLetterhead';

export type SuratJalanLine = { skuId: string; skuName: string; productionCode: string; expiredDate: string; qty: number; boxes: string[] };
export type SuratJalanData = {
  number: string; reference: string; orderNumber: string; noPo: string; batch: string; date: string;
  customerName: string; customerAddress: string; customerPhone: string; branch: string; packer: string;
  lines: SuratJalanLine[]; totalQty: number; boxCount: number;
};

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const first = (items: OutboundItem[], get: (i: OutboundItem) => string | undefined) => items.map(get).map(v => (v || '').trim()).find(Boolean) || '';
const cleanName = (skuId: string, name: string) => {
  const sku = (skuId || '').trim();
  return sku && name?.startsWith(sku + ' ') ? name.slice(sku.length + 1).trim() || name : name || '';
};

/** One Surat Jalan for the given order rows (cancelled rows are left out). Same SKU + lot rows are merged. */
export function buildSuratJalan(items: OutboundItem[], branch: string, batchLabel?: string): SuratJalanData | null {
  const rows = items.filter(i => i.status !== 'Cancelled');
  if (!rows.length) return null;
  const map = new Map<string, SuratJalanLine>();
  const allBoxes = new Set<string>();
  for (const r of rows) {
    const key = [r.skuId.trim().toUpperCase(), (r.productionCode || '').trim().toUpperCase(), r.expiredDate || ''].join('|');
    const line = map.get(key) || { skuId: r.skuId, skuName: cleanName(r.skuId, r.skuName), productionCode: (r.productionCode || '').trim(), expiredDate: r.expiredDate || '', qty: 0, boxes: [] };
    line.qty += Number(r.qty) || 0;
    for (const b of r.packingBoxes || []) {
      if (!b?.boxNumber || !(b.qty > 0)) continue;
      allBoxes.add(b.boxNumber);
      if (!line.boxes.includes(b.boxNumber)) line.boxes.push(b.boxNumber);
    }
    map.set(key, line);
  }
  const lines = [...map.values()].sort((a, b) => a.skuId.localeCompare(b.skuId) || a.productionCode.localeCompare(b.productionCode));
  lines.forEach(l => l.boxes.sort());
  const reference = first(rows, i => i.referenceNumber) || batchLabel || '-';
  const doneAt = first(rows, i => i.completedAt || i.packedAt) || rows[0].timestamp;
  return {
    number: 'SJ-' + reference,
    reference,
    orderNumber: first(rows, i => i.orderNumber),
    noPo: first(rows, i => i.noPo),
    batch: batchLabel || first(rows, i => i.batchNumber) || reference,
    date: doneAt,
    customerName: first(rows, i => i.customerName),
    customerAddress: first(rows, i => i.customerAddress),
    customerPhone: first(rows, i => i.customerPhone),
    branch,
    packer: first(rows, i => i.packedBy),
    lines,
    totalQty: lines.reduce((s, l) => s + l.qty, 0),
    boxCount: allBoxes.size,
  };
}

const fmt = (n: number) => n.toLocaleString('id-ID');
const dateText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '-' : d.toLocaleDateString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'long', year: 'numeric' });
};

export function suratJalanHtml(sj: SuratJalanData, kop: GrnLetterhead, logoUrl: string): string {
  const details = grnLetterheadDetailLines(kop);
  const logo = kop.showLogo || kop.brandName
    ? `<div class="logo">${kop.showLogo ? `<img src="${esc(logoUrl)}" alt="" onerror="this.style.display='none'"/>` : ''}${kop.brandName ? `<span>${esc(kop.brandName)}</span>` : ''}</div>` : '';
  const rows = sj.lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td class="mono">${esc(l.skuId)}</td><td>${esc(l.skuName)}</td><td class="c mono">${esc(l.productionCode || '-')}</td><td class="c mono">${esc(l.expiredDate || '-')}</td><td class="c">${esc(l.boxes.join(', ') || '-')}</td><td class="r b">${fmt(l.qty)}</td></tr>`).join('');
  const info = (k: string, v: string) => `<tr><td class="k">${k}</td><td>: ${esc(v || '-')}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"/><title>${esc(sj.number)}</title><style>
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
body { font-family: Arial, Helvetica, sans-serif; color: #000; font-size: 11px; margin: 0; }
.kop { display: flex; align-items: center; gap: 14px; border-bottom: 3px double #000; padding-bottom: 8px; }
.logo { display: flex; align-items: center; gap: 6px; min-width: 90px; }
.logo img { max-height: 54px; max-width: 120px; object-fit: contain; }
.logo span { font-weight: 800; font-size: 13px; }
.kop-text { flex: 1; text-align: center; }
.kop-text h1 { margin: 0; font-size: 18px; letter-spacing: .5px; }
.kop-text p { margin: 2px 0 0; font-size: 10px; }
h2 { text-align: center; margin: 12px 0 2px; font-size: 16px; letter-spacing: 2px; text-decoration: underline; }
.no { text-align: center; font-family: monospace; font-size: 12px; margin-bottom: 10px; }
.meta { display: flex; gap: 16px; margin-bottom: 10px; }
.meta > div { flex: 1; border: 1px solid #000; padding: 6px 8px; }
.meta h3 { margin: 0 0 4px; font-size: 10px; text-transform: uppercase; }
.meta table td { padding: 1px 0; vertical-align: top; }
.meta .k { width: 92px; }
table.items { width: 100%; border-collapse: collapse; }
table.items th, table.items td { border: 1px solid #000; padding: 4px 5px; vertical-align: top; }
table.items th { background: #eee; font-size: 10px; text-transform: uppercase; }
.c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; } .mono { font-family: monospace; }
tfoot td { font-weight: 700; }
.note { margin-top: 8px; font-size: 10px; }
.sign { display: flex; justify-content: space-between; gap: 12px; margin-top: 22px; text-align: center; }
.sign > div { flex: 1; }
.sign .line { margin-top: 60px; border-top: 1px solid #000; padding-top: 3px; }
tr { page-break-inside: avoid; }
</style></head><body>
<div class="kop">${logo}<div class="kop-text"><h1>${esc(kop.companyName || 'OFFLINE DIVISION')}</h1>${details.map(d => `<p>${esc(d)}</p>`).join('')}</div>${logo ? '<div style="min-width:90px"></div>' : ''}</div>
<h2>SURAT JALAN</h2>
<div class="no">No. ${esc(sj.number)}</div>
<div class="meta">
 <div><h3>Kepada Yth.</h3><table>${info('Nama', sj.customerName)}${info('Alamat', sj.customerAddress)}${info('Telepon', sj.customerPhone)}</table></div>
 <div><h3>Dokumen</h3><table>${info('Tanggal', dateText(sj.date))}${info('No. Referensi', sj.reference)}${info('No. Order', sj.orderNumber)}${info('No. PO', sj.noPo)}${info('Batch', sj.batch)}${info('Gudang', 'Cabang ' + sj.branch)}</table></div>
</div>
<table class="items"><thead><tr><th style="width:28px">No</th><th style="width:90px">SKU</th><th>Nama Barang</th><th style="width:90px">Kode Produksi</th><th style="width:76px">Exp. Date</th><th style="width:90px">Box / Koli</th><th style="width:70px">Qty (Pcs)</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot><tr><td colspan="5" class="r">TOTAL</td><td class="c">${sj.boxCount ? fmt(sj.boxCount) + ' koli' : '-'}</td><td class="r">${fmt(sj.totalQty)}</td></tr></tfoot></table>
<p class="note">Barang telah diterima dalam keadaan baik dan jumlah yang sesuai, kecuali dicatat di bawah ini.<br/>Catatan: ..............................................................................................................................</p>
<div class="sign">
 <div>Dibuat oleh,<div class="line">( ${esc(sj.packer || 'Gudang')} )</div></div>
 <div>Pengirim / Sopir,<div class="line">( ............................ )</div></div>
 <div>Penerima,<div class="line">( ............................ )</div></div>
</div>
</body></html>`;
}

/** Print an HTML document through a hidden iframe (same approach as the GRN print). */
export function printHtmlDocument(html: string, id = 'surat-jalan-print-iframe') {
  document.getElementById(id)?.remove();
  const iframe = document.createElement('iframe');
  iframe.id = id;
  Object.assign(iframe.style, { position: 'fixed', right: '0', bottom: '0', width: '0', height: '0', border: '0' });
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) return;
  doc.open(); doc.write(html); doc.close();
  const go = () => { iframe.contentWindow?.focus(); iframe.contentWindow?.print(); };
  const imgs = [...doc.images];
  if (!imgs.length) setTimeout(go, 150);
  else Promise.all(imgs.map(img => img.complete ? null : new Promise(res => { img.onload = img.onerror = res; }))).then(() => setTimeout(go, 150));
}
