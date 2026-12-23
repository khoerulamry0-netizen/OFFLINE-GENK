import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { CheckCircle, FileSpreadsheet, Search, Truck, Upload } from 'lucide-react';
import { getActiveBranch, supabase } from '../supabase';
import { useMasterPartners } from '../hooks/useMasterPartners';
import {
  SLA_LABEL, STAGE_LABEL, buildShipments, formatIsoDate, parseShipmentTable, shipmentExportRows, wibDate,
  type Shipment, type ShipmentRow, type ShipmentStage, type SlaResult,
} from '../utils/shipments';
import type { OutboundItem, UserAccount } from '../types';
import ModalFrame from './ModalFrame';

const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900';
const button = 'flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50';
const primary = button + ' bg-slate-900 text-white';
const slaBadge: Record<Exclude<SlaResult, ''>, string> = {
  ON_TIME: 'border-emerald-300 bg-emerald-50 text-emerald-800', RUNNING: 'border-sky-300 bg-sky-50 text-sky-800',
  LATE: 'border-red-300 bg-red-50 text-red-800', OVERDUE: 'border-red-300 bg-red-50 text-red-800',
};
const time = (value: string) => (value ? new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) : '-');
const wibInput = (date: Date) => new Date(date.getTime() + 7 * 3600_000).toISOString().slice(0, 16);

type Action = ShipmentRow['action'];
type Dialog = { action: Action; items: Shipment[]; at: string; date: string; to: string; reason: string; logisticId: string; resi: Record<string, string> };
const TITLES: Record<Action, string> = { ship: 'Kirim Order', resi: 'Isi Nomor Resi', deliver: 'Paket Diterima Customer', undo_ship: 'Batal Kirim', undo_deliver: 'Batal Diterima' };

export default function ShipmentManager({ orderHistory, currentUser }: { orderHistory: OutboundItem[]; currentUser: UserAccount | null }) {
  const branch = getActiveBranch();
  const isAdmin = currentUser?.role === 'Administrator' || currentUser?.role === 'Admin';
  const { logistics } = useMasterPartners();
  const [stage, setStage] = useState<ShipmentStage>('READY');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [importing, setImporting] = useState<{ file: string; rows: ShipmentRow[]; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const shipments = useMemo(() => buildShipments(orderHistory), [orderHistory]);
  const term = search.trim().toLowerCase();
  const visible = shipments.filter(s => s.stage === stage && (!term || [s.orderNumber, s.ref, s.noPo, s.customerName, s.resi, s.logisticName].some(v => v.toLowerCase().includes(term))));
  const chosen = visible.filter(s => selected.has(s.ref));
  const count = (id: ShipmentStage) => shipments.filter(s => s.stage === id).length;
  const overdue = shipments.filter(s => s.sla === 'OVERDUE').length;

  const open = (action: Action, items: Shipment[]) => {
    setFailure(''); setNotice('');
    setDialog({ action, items, at: wibInput(new Date()), date: wibDate(new Date()), to: items.length === 1 ? items[0].deliveredTo : '', reason: '', logisticId: '', resi: Object.fromEntries(items.map(s => [s.ref, s.resi])) });
  };
  const save = async (rows: ShipmentRow[], message: string) => {
    if (busy || !supabase) return;
    setBusy(true); setFailure('');
    const { error } = await supabase.rpc('update_shipments', { p_branch_id: branch, p_rows: rows });
    if (error) setFailure(error.message);
    else { setDialog(null); setImporting(null); setSelected(new Set()); setNotice(message); }
    setBusy(false);
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!dialog) return;
    const { action, items } = dialog;
    const changed = action === 'resi' ? items.filter(s => (dialog.resi[s.ref] || '').trim() !== s.resi) : items;
    if (!changed.length) { setFailure('Belum ada nomor resi yang diubah.'); return; }
    void save(changed.map(s => {
      const row: ShipmentRow = { ref: s.ref, action };
      if (action === 'ship') Object.assign(row, { shippedAt: dialog.at + ':00+07:00', logisticId: dialog.logisticId, resi: dialog.resi[s.ref] || '' });
      if (action === 'resi') row.resi = dialog.resi[s.ref] || '';
      if (action === 'deliver') Object.assign(row, { deliveredDate: dialog.date, deliveredTo: dialog.to });
      if (action === 'undo_ship' || action === 'undo_deliver') row.reason = dialog.reason;
      return row;
    }), `✓ ${TITLES[action]}: ${changed.length} order tersimpan.`);
  };

  const download = (rows: Record<string, unknown>[], name: string) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Pengiriman');
    XLSX.writeFile(book, name);
  };
  const readFile = async (file?: File) => {
    if (!file) return;
    setFailure(''); setNotice('');
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Ukuran file maksimal 10 MB.');
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true });
      const table = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', raw: true });
      setImporting({ file: file.name, ...parseShipmentTable(table, shipments) });
    } catch (e) { setFailure((e as Error).message || 'File tidak dapat dibaca.'); }
    finally { if (fileInput.current) fileInput.current.value = ''; }
  };

  const actions: Array<{ action: Action; label: string }> = [
    ...(stage === 'READY' ? [{ action: 'ship' as const, label: 'Kirim' }] : [{ action: 'resi' as const, label: 'Isi Resi' }]),
    ...(stage === 'SHIPPED' ? [{ action: 'deliver' as const, label: 'Diterima' }] : []),
    ...(isAdmin && stage === 'SHIPPED' ? [{ action: 'undo_ship' as const, label: 'Batal Kirim' }] : []),
    ...(isAdmin && stage === 'DELIVERED' ? [{ action: 'undo_deliver' as const, label: 'Batal Diterima' }] : []),
  ];
  const allSelected = visible.length > 0 && visible.every(s => selected.has(s.ref));

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Truck className="h-5 w-5" /> Pengiriman ({branch})</h2>
          <p className="text-xs text-slate-500">Order yang selesai packing dikirim, diberi nomor resi, lalu ditandai diterima. SLA dihitung dari tanggal kirim dalam hari kalender.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => download(shipments.filter(s => s.stage === 'SHIPPED').map(s => ({ 'No Order': s.orderNumber, 'Customer': s.customerName, 'No Resi': s.resi, 'Tanggal Diterima': '', 'Penerima': '' })).concat(count('SHIPPED') ? [] : [{ 'No Order': '', 'Customer': '', 'No Resi': '', 'Tanggal Diterima': '', 'Penerima': '' }]), `Template_Update_Resi_${branch}.xlsx`)} className={button}><FileSpreadsheet className="h-4 w-4" /> Template Resi</button>
          <button type="button" onClick={() => fileInput.current?.click()} className={button}><Upload className="h-4 w-4" /> Impor Resi</button>
          <input ref={fileInput} type="file" accept=".xlsx,.csv" aria-label="File update resi" className="hidden" onChange={e => void readFile(e.target.files?.[0])} />
          <button type="button" disabled={!shipments.length} onClick={() => download(shipmentExportRows(shipments), `Pengiriman_${branch}_${wibDate(new Date())}.xlsx`)} className={button}><FileSpreadsheet className="h-4 w-4" /> Export Excel</button>
        </div>
      </header>

      {overdue > 0 && <p role="status" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{overdue} order sudah lewat batas SLA dan belum diterima customer.</p>}
      {notice && <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"><CheckCircle className="h-4 w-4" />{notice}</p>}
      {failure && !dialog && !importing && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{failure}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {(['READY', 'SHIPPED', 'DELIVERED'] as const).map(id => (
          <button key={id} type="button" aria-pressed={stage === id} onClick={() => { setStage(id); setSelected(new Set()); }} className={stage === id ? primary : button}>{STAGE_LABEL[id]} ({count(id)})</button>
        ))}
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} aria-label="Cari pengiriman" placeholder="Cari no order, PO, customer, resi, atau logistik" className="w-full rounded-lg border border-slate-300 bg-white p-2 pl-9 text-sm" />
        </div>
      </div>

      {chosen.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 p-2 text-sm">
          <b>{chosen.length} order dipilih</b>
          {actions.filter(a => !a.action.startsWith('undo')).map(a => <button key={a.action} type="button" onClick={() => open(a.action, chosen)} className={primary}>{a.label}</button>)}
          <button type="button" onClick={() => setSelected(new Set())} className={button}>Batal pilih</button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500">
            <th className="p-2"><input type="checkbox" aria-label="Pilih semua" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map(s => s.ref)))} /></th>
            <th className="p-2">Order</th><th className="p-2">Customer</th><th className="p-2">Jumlah</th><th className="p-2">Logistik / Resi</th>
            <th className="p-2">{stage === 'READY' ? 'Selesai Packing' : 'Dikirim'}</th>{stage !== 'READY' && <th className="p-2">{stage === 'SHIPPED' ? 'Batas SLA' : 'Diterima'}</th>}<th className="p-2"></th>
          </tr></thead>
          <tbody>
            {visible.map(s => (
              <tr key={s.ref} className="border-b align-top">
                <td className="p-2"><input type="checkbox" aria-label={`Pilih ${s.orderNumber}`} checked={selected.has(s.ref)} onChange={() => setSelected(prev => { const next = new Set(prev); if (!next.delete(s.ref)) next.add(s.ref); return next; })} /></td>
                <td className="p-2"><b>{s.orderNumber}</b>{s.noPo && <div className="text-xs text-slate-500">PO: {s.noPo}</div>}</td>
                <td className="p-2">{s.customerName || '-'}{s.customerAddress && <div className="max-w-xs text-xs text-slate-500">{s.customerAddress}</div>}</td>
                <td className="p-2 whitespace-nowrap">{s.qty.toLocaleString('id-ID')} pcs{s.cartons ? <div className="text-xs text-slate-500">{s.cartons} carton</div> : null}</td>
                <td className="p-2">{s.logisticName || 'Logistik belum diisi'}<div className="font-mono text-xs">{s.resi || (stage === 'READY' ? '' : 'Resi belum diisi')}</div></td>
                <td className="p-2">{time(stage === 'READY' ? s.completedAt : s.shippedAt)}{stage !== 'READY' && s.shippedBy && <div className="text-xs text-slate-500">{s.shippedBy}</div>}</td>
                {stage !== 'READY' && <td className="p-2">
                  {stage === 'SHIPPED' ? formatIsoDate(s.dueDate) : <>{formatIsoDate(s.deliveredDate)}{s.deliveredTo && <div className="text-xs text-slate-500">{s.deliveredTo}</div>}</>}
                  {s.sla && <div><span className={`inline-block rounded border px-2 py-0.5 text-xs font-bold ${slaBadge[s.sla]}`}>{SLA_LABEL[s.sla]}</span></div>}
                </td>}
                <td className="p-2"><div className="flex flex-wrap justify-end gap-2">{actions.map(a => <button key={a.action} type="button" onClick={() => open(a.action, [s])} className="rounded-lg border px-3 py-1 font-semibold">{a.label}</button>)}</div></td>
              </tr>
            ))}
            {!visible.length && <tr><td colSpan={8} className="p-6 text-center text-slate-500">{term ? 'Tidak ada order yang cocok.' : `Tidak ada order di tahap ${STAGE_LABEL[stage]}.`}</td></tr>}
          </tbody>
        </table>
      </div>

      {dialog && (
        <ModalFrame titleId="shipment-dialog-title" onClose={() => { if (!busy) setDialog(null); }}>
          <form onSubmit={submit} className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="shipment-dialog-title" className="text-lg font-bold">{TITLES[dialog.action]}: {dialog.items.length === 1 ? dialog.items[0].orderNumber : `${dialog.items.length} order`}</h3>
            {dialog.action === 'ship' && <>
              <label className="block text-xs font-bold">Waktu diserahkan ke logistik (WIB) *<input required type="datetime-local" value={dialog.at} max={wibInput(new Date())} onChange={e => setDialog({ ...dialog, at: e.target.value })} className={field} /></label>
              <label className="block text-xs font-bold">Logistik
                <select value={dialog.logisticId} onChange={e => setDialog({ ...dialog, logisticId: e.target.value })} className={field}>
                  <option value="">{dialog.items.length === 1 ? dialog.items[0].logisticName || 'Belum ditentukan' : 'Sesuai logistik masing-masing order'}</option>
                  {logistics.filter(l => l.is_active).map(l => <option key={l.id} value={l.id}>{l.name} (SLA {l.sla_days} hari)</option>)}
                </select>
              </label>
              {!dialog.logisticId && dialog.items.some(s => !s.logisticName) && <p className="text-xs text-amber-900">{dialog.items.filter(s => !s.logisticName).length} order belum punya logistik. Tanpa logistik, SLA tidak bisa dihitung.</p>}
            </>}
            {(dialog.action === 'ship' || dialog.action === 'resi') && (
              <fieldset className="max-h-72 space-y-2 overflow-y-auto">
                <legend className="text-xs font-bold">Nomor resi {dialog.action === 'ship' && '(boleh menyusul)'}</legend>
                {dialog.items.map(s => <label key={s.ref} className="block text-xs">{s.orderNumber}, {s.customerName || '-'}<input maxLength={300} value={dialog.resi[s.ref] || ''} onChange={e => setDialog({ ...dialog, resi: { ...dialog.resi, [s.ref]: e.target.value } })} placeholder="Lebih dari satu resi: pisahkan dengan koma" className={field} /></label>)}
              </fieldset>
            )}
            {dialog.action === 'deliver' && <>
              <label className="block text-xs font-bold">Tanggal diterima (sesuai tracking) *<input required type="date" value={dialog.date} max={wibDate(new Date())} min={dialog.items.map(s => wibDate(s.shippedAt)).sort().pop()} onChange={e => setDialog({ ...dialog, date: e.target.value })} className={field} /></label>
              <label className="block text-xs font-bold">Nama penerima<input maxLength={120} value={dialog.to} onChange={e => setDialog({ ...dialog, to: e.target.value })} className={field} /></label>
            </>}
            {(dialog.action === 'undo_ship' || dialog.action === 'undo_deliver') && <>
              <p className="text-sm">{dialog.action === 'undo_ship' ? 'Order kembali ke Siap Kirim. Waktu kirim dan nomor resi dihapus.' : 'Order kembali ke status Dikirim. Tanggal diterima dihapus.'}</p>
              <label className="block text-xs font-bold">Alasan *<input required minLength={3} maxLength={500} value={dialog.reason} onChange={e => setDialog({ ...dialog, reason: e.target.value })} className={field} /></label>
            </>}
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setDialog(null)} className={button}>Tutup</button>
              <button type="submit" disabled={busy} className={primary}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </form>
        </ModalFrame>
      )}

      {importing && (
        <ModalFrame titleId="shipment-import-title" onClose={() => { if (!busy) setImporting(null); }}>
          <div className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="shipment-import-title" className="text-lg font-bold">Impor {importing.file}</h3>
            <p className="text-sm">{importing.rows.filter(r => r.action === 'resi').length} nomor resi dan {importing.rows.filter(r => r.action === 'deliver').length} tanggal diterima akan disimpan. Sel kosong tidak mengubah data.</p>
            {importing.errors.length > 0 && <ul role="alert" className="max-h-56 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-red-700">{importing.errors.map(e => <li key={e}>{e}</li>)}</ul>}
            {importing.rows.length > 1000 && <p role="alert" className="text-sm text-red-700">Maksimal 1.000 perubahan per file.</p>}
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setImporting(null)} className={button}>Batal</button>
              <button type="button" disabled={busy || !importing.rows.length || importing.rows.length > 1000 || importing.errors.length > 0} onClick={() => void save(importing.rows, `✓ Impor selesai: ${importing.rows.length} perubahan tersimpan.`)} className={primary}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </div>
        </ModalFrame>
      )}
    </section>
  );
}
