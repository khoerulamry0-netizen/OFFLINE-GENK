import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { PackageMinus, Printer, FileSpreadsheet, Search } from 'lucide-react';
import { collection, db, getActiveBranch, onSnapshot } from '../supabase';
import type { OutboundItem, StockItem, UserAccount } from '../types';
import { getLockedStockSummary, isStockPickable } from '../utils/calculations';
import {
  STOCK_OUT_REASONS, canonicalStockId, nextStockOutNumber, reasonLabel, stockOutCondition, stockOutExportRows,
  type StockOutDocument, type StockOutReason, type StockOutRequest,
} from '../utils/stockOut';

const field = 'w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900';
const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function printStockOut(document: StockOutDocument, branch: string) {
  const win = window.open('', '_blank', 'width=900,height=700');
  if (!win) { alert('Pop-up diblokir browser. Izinkan pop-up untuk mencetak.'); return; }
  const rows = document.items.map((item, i) => `<tr><td>${i + 1}</td><td>${escapeHtml(item.skuId)}</td><td>${escapeHtml(item.skuName)}</td><td>${escapeHtml(item.location)}</td><td>${escapeHtml(item.condition)}</td><td>${escapeHtml(item.expiredDate)}</td><td>${escapeHtml(item.productionCode || '-')}</td><td style="text-align:right">${item.qty.toLocaleString('id-ID')}</td></tr>`).join('');
  win.document.write(`<!DOCTYPE html><html><head><title>${escapeHtml(document.documentNumber)}</title><style>
    body{font-family:Arial,sans-serif;font-size:12px;color:#000;margin:24px}
    h1{font-size:18px;margin:0 0 4px} table{width:100%;border-collapse:collapse;margin-top:12px}
    th,td{border:1px solid #000;padding:5px 6px;text-align:left} th{background:#eee}
    .meta td{border:none;padding:2px 6px} .sign{display:flex;justify-content:space-between;margin-top:48px;text-align:center}
    .sign div{width:30%} .line{margin-top:64px;border-top:1px solid #000;padding-top:4px}
  </style></head><body>
    <h1>BERITA ACARA PENGELUARAN STOK NON-JUAL</h1>
    <table class="meta">
      <tr><td>No Dokumen</td><td>: <b>${escapeHtml(document.documentNumber)}</b></td><td>Cabang</td><td>: ${escapeHtml(branch)}</td></tr>
      <tr><td>Tanggal</td><td>: ${escapeHtml(new Date(document.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }))}</td><td>Alasan</td><td>: ${escapeHtml(reasonLabel(document.reason))}</td></tr>
      <tr><td>Penerima</td><td>: ${escapeHtml(document.recipient)}</td><td>No Referensi</td><td>: ${escapeHtml(document.referenceNumber || '-')}</td></tr>
      <tr><td>Catatan</td><td colspan="3">: ${escapeHtml(document.notes || '-')}</td></tr>
    </table>
    <table><thead><tr><th>No</th><th>SKU</th><th>Nama Barang</th><th>Lokasi Asal</th><th>Kondisi</th><th>ED</th><th>Kode Prod.</th><th>Qty</th></tr></thead>
    <tbody>${rows}<tr><td colspan="7" style="text-align:right"><b>TOTAL</b></td><td style="text-align:right"><b>${document.totalQty.toLocaleString('id-ID')}</b></td></tr></tbody></table>
    <div class="sign"><div>Dibuat oleh<div class="line">${escapeHtml(document.user)}</div></div><div>Diperiksa oleh<div class="line">&nbsp;</div></div><div>Diterima oleh<div class="line">${escapeHtml(document.recipient)}</div></div></div>
    <script>window.onload=()=>{window.print()}</script>
  </body></html>`);
  win.document.close();
}

export default function StockOutManager({ stock, orderHistory, currentUser, onSubmit }: {
  stock: StockItem[];
  orderHistory: OutboundItem[];
  currentUser: UserAccount | null;
  onSubmit: (request: StockOutRequest, documentNumber: string) => Promise<StockOutDocument | null>;
}) {
  const branch = getActiveBranch();
  const [view, setView] = useState<'create' | 'history'>('create');
  const [documents, setDocuments] = useState<StockOutDocument[]>([]);
  const [reason, setReason] = useState<StockOutReason>('PEMUSNAHAN');
  const [recipient, setRecipient] = useState('');
  const [referenceNumber, setReferenceNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [search, setSearch] = useState('');
  const [qtyById, setQtyById] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [lastDocument, setLastDocument] = useState<StockOutDocument | null>(null);
  const [historySearch, setHistorySearch] = useState('');

  useEffect(() => onSnapshot(collection(db, 'stock_out'), snapshot => {
    const list: StockOutDocument[] = [];
    snapshot.forEach(d => { const data = d.data() as unknown as StockOutDocument; if (data && Array.isArray(data.items)) list.push(data); });
    list.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    setDocuments(list);
  }), []);

  const locked = useMemo(() => getLockedStockSummary(orderHistory), [orderHistory]);
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return stock
      .filter(item => item.qty > 0 && (showAll || !isStockPickable(item)))
      .filter(item => !term || [item.skuId, item.skuName, item.location, item.brand, item.productionCode].some(v => String(v || '').toLowerCase().includes(term)))
      .map(item => ({ item, condition: stockOutCondition(item), free: Math.max(0, item.qty - (locked.byCanonicalId.get(canonicalStockId(item)) || 0)) }))
      .sort((a, b) => a.item.location.localeCompare(b.item.location) || a.item.skuId.localeCompare(b.item.skuId));
  }, [stock, showAll, search, locked]);

  const lines = Object.entries(qtyById).map(([stockId, value]) => ({ stockId, qty: Number(value) })).filter(line => line.qty > 0);
  const totalQty = lines.reduce((sum, line) => sum + (Number.isSafeInteger(line.qty) ? line.qty : 0), 0);

  const submit = async () => {
    if (busy) return;
    if (!lines.length) { alert('Isi qty keluar minimal pada 1 baris stok.'); return; }
    if (!recipient.trim()) { alert('Isi Penerima terlebih dahulu.'); return; }
    if (!window.confirm(`Keluarkan ${lines.length} baris stok (${totalQty.toLocaleString('id-ID')} pcs) dari cabang ${branch}?\nAlasan: ${reasonLabel(reason)}\nPenerima: ${recipient.trim()}\n\nStok akan langsung berkurang.`)) return;
    setBusy(true);
    try {
      const result = await onSubmit({ reason, recipient, referenceNumber, notes, lines }, nextStockOutNumber(documents, new Date()));
      if (result) {
        setLastDocument(result);
        setQtyById({});
        setNotes('');
        setReferenceNumber('');
      }
    } finally { setBusy(false); }
  };

  const filteredDocuments = documents.filter(d => {
    const term = historySearch.trim().toLowerCase();
    return !term || [d.documentNumber, d.recipient, d.referenceNumber, reasonLabel(d.reason), ...d.items.map(i => i.skuId)].some(v => String(v || '').toLowerCase().includes(term));
  });

  const exportExcel = () => {
    if (!filteredDocuments.length) { alert('Belum ada dokumen untuk diekspor.'); return; }
    const sheet = XLSX.utils.json_to_sheet(stockOutExportRows(filteredDocuments));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Pengeluaran Non-Jual');
    XLSX.writeFile(book, `Pengeluaran_Stok_NonJual_${branch}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><PackageMinus className="h-5 w-5" /> Pengeluaran Stok Non-Jual</h2>
          <p className="text-xs text-slate-500">Keluarkan stok Urban, Damage, Karantina, atau Expired tanpa order penjualan. Stok langsung berkurang, tercatat di Riwayat, dan bisa dicetak Berita Acara.</p>
        </div>
        <div className="flex gap-2 text-sm">
          <button type="button" onClick={() => setView('create')} className={`rounded-lg border px-3 py-1.5 font-semibold ${view === 'create' ? 'bg-slate-900 text-white' : ''}`}>Buat Pengeluaran</button>
          <button type="button" onClick={() => setView('history')} className={`rounded-lg border px-3 py-1.5 font-semibold ${view === 'history' ? 'bg-slate-900 text-white' : ''}`}>Riwayat Dokumen ({documents.length})</button>
        </div>
      </header>

      {view === 'create' && <>
        {lastDocument && (
          <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
            <span>✓ {lastDocument.documentNumber} tersimpan: {lastDocument.items.length} baris, {lastDocument.totalQty.toLocaleString('id-ID')} pcs.</span>
            <button type="button" onClick={() => printStockOut(lastDocument, branch)} className="flex items-center gap-1 rounded-lg bg-emerald-700 px-3 py-1.5 font-semibold text-white"><Printer className="h-4 w-4" /> Cetak Berita Acara</button>
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-4">
          <label className="text-xs font-bold">Alasan *
            <select value={reason} onChange={e => setReason(e.target.value as StockOutReason)} className={field + ' mt-1'}>
              {STOCK_OUT_REASONS.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
          </label>
          <label className="text-xs font-bold">Penerima *
            <input value={recipient} onChange={e => setRecipient(e.target.value)} maxLength={120} placeholder="Supplier / vendor pemusnahan / tim" className={field + ' mt-1'} />
          </label>
          <label className="text-xs font-bold">No Referensi
            <input value={referenceNumber} onChange={e => setReferenceNumber(e.target.value)} maxLength={80} placeholder="No retur / BA / memo" className={field + ' mt-1'} />
          </label>
          <label className="text-xs font-bold">Catatan
            <input value={notes} onChange={e => setNotes(e.target.value)} maxLength={500} placeholder="Opsional" className={field + ' mt-1'} />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="absolute left-2 top-2.5 h-4 w-4 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Cari SKU / nama / lokasi / brand / kode produksi" className={field + ' pl-8'} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={showAll} onChange={e => setShowAll(e.target.checked)} />
            Tampilkan juga stok baik (layak jual)
          </label>
        </div>
        <p className="text-xs text-slate-500">{showAll ? 'Menampilkan semua stok.' : 'Menampilkan stok yang tidak bisa dipick: Urban, Damage, Karantina, Expired, staging/buffer.'} {rows.length} baris.</p>

        <div className="max-h-[480px] overflow-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-100 text-xs uppercase">
              <tr><th className="p-2">SKU / Nama</th><th className="p-2">Lokasi</th><th className="p-2">Kondisi</th><th className="p-2">ED / Kode Prod.</th><th className="p-2 text-right">Stok</th><th className="p-2 text-right">Bisa Keluar</th><th className="p-2">Qty Keluar</th></tr>
            </thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={7} className="p-4 text-center text-slate-500">Tidak ada stok yang cocok.</td></tr>}
              {rows.map(({ item, condition, free }) => {
                const value = qtyById[item.id] || '';
                const over = Number(value) > free;
                return (
                  <tr key={item.id} className="border-t">
                    <td className="p-2"><div className="font-mono text-xs font-bold">{item.skuId}</div><div className="text-xs">{item.skuName}</div></td>
                    <td className="p-2 font-mono text-xs">{item.location}</td>
                    <td className="p-2"><span className={`rounded px-2 py-0.5 text-xs font-bold ${condition === 'Baik' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{condition}</span></td>
                    <td className="p-2 text-xs">{item.expiredDate}{item.productionCode ? <div className="font-mono">PC {item.productionCode}</div> : null}</td>
                    <td className="p-2 text-right font-mono">{item.qty.toLocaleString('id-ID')}</td>
                    <td className="p-2 text-right font-mono">{free.toLocaleString('id-ID')}</td>
                    <td className="p-2">
                      <div className="flex items-center gap-1">
                        <input aria-label={`Qty keluar ${item.skuId} ${item.location}`} inputMode="numeric" value={value} disabled={free <= 0}
                          onChange={e => setQtyById(prev => ({ ...prev, [item.id]: e.target.value.replace(/\D/g, '').slice(0, 9) }))}
                          className={`w-24 rounded border p-1 text-right font-mono ${over ? 'border-red-500 bg-red-50' : 'border-slate-300'}`} placeholder="0" />
                        <button type="button" disabled={free <= 0} onClick={() => setQtyById(prev => ({ ...prev, [item.id]: String(free) }))} className="rounded border px-2 py-1 text-xs font-semibold disabled:opacity-40">Semua</button>
                      </div>
                      {over && <div className="text-[11px] text-red-600">Maks {free}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <span className="text-sm">Dipilih: <b>{lines.length}</b> baris · <b>{totalQty.toLocaleString('id-ID')}</b> pcs</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => setQtyById({})} disabled={!lines.length || busy} className="rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-40">Kosongkan</button>
            <button type="button" onClick={submit} disabled={!lines.length || busy || !currentUser} className="rounded-lg bg-red-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">{busy ? 'Menyimpan…' : 'Keluarkan Stok'}</button>
          </div>
        </div>
      </>}

      {view === 'history' && <>
        <div className="flex flex-wrap items-center gap-3">
          <input value={historySearch} onChange={e => setHistorySearch(e.target.value)} placeholder="Cari no dokumen / penerima / SKU" className={field + ' max-w-md'} />
          <button type="button" onClick={exportExcel} className="flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-semibold"><FileSpreadsheet className="h-4 w-4" /> Export Excel</button>
        </div>
        <div className="space-y-2">
          {filteredDocuments.length === 0 && <p className="p-4 text-center text-sm text-slate-500">Belum ada dokumen pengeluaran.</p>}
          {filteredDocuments.map(d => (
            <details key={d.id} className="rounded-lg border p-3">
              <summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2 text-sm">
                <span><b className="font-mono">{d.documentNumber}</b> · {new Date(d.timestamp).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} · {reasonLabel(d.reason)} · ke {d.recipient}</span>
                <span className="font-mono">{d.items.length} baris · {d.totalQty.toLocaleString('id-ID')} pcs</span>
              </summary>
              <div className="mt-2 space-y-2">
                <p className="text-xs text-slate-600">Oleh {d.user}{d.referenceNumber ? ` · Ref ${d.referenceNumber}` : ''}{d.notes ? ` · ${d.notes}` : ''}</p>
                <table className="w-full text-left text-xs">
                  <thead><tr className="bg-slate-100"><th className="p-1">SKU</th><th className="p-1">Nama</th><th className="p-1">Lokasi</th><th className="p-1">Kondisi</th><th className="p-1">ED</th><th className="p-1">Kode Prod.</th><th className="p-1 text-right">Qty</th></tr></thead>
                  <tbody>{d.items.map((item, i) => <tr key={i} className="border-t"><td className="p-1 font-mono">{item.skuId}</td><td className="p-1">{item.skuName}</td><td className="p-1 font-mono">{item.location}</td><td className="p-1">{item.condition}</td><td className="p-1">{item.expiredDate}</td><td className="p-1 font-mono">{item.productionCode || '-'}</td><td className="p-1 text-right font-mono">{item.qty.toLocaleString('id-ID')}</td></tr>)}</tbody>
                </table>
                <button type="button" onClick={() => printStockOut(d, branch)} className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold"><Printer className="h-4 w-4" /> Cetak Berita Acara</button>
              </div>
            </details>
          ))}
        </div>
      </>}
    </section>
  );
}
