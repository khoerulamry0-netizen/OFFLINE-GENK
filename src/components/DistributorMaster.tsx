import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Building2, Download, FileSpreadsheet, Plus, Search, Upload } from 'lucide-react';
import { getActiveBranch, supabase } from '../supabase';
import { reloadMasterPartners, useMasterPartners } from '../hooks/useMasterPartners';
import {
  DISTRIBUTOR_COLUMNS, PAYMENT_STATUSES, distributorExportRows, findDistributor, parseDistributorTable, statusLabel,
  type Distributor, type DistributorInput, type PaymentStatus,
} from '../utils/masterPartners';
import type { OutboundItem, UserAccount } from '../types';
import ModalFrame from './ModalFrame';

const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900';
const button = 'flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50';
const badge: Record<PaymentStatus, string> = {
  KIRIM: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  HOLD: 'border-amber-300 bg-amber-50 text-amber-900',
  TERMINATE: 'border-red-300 bg-red-50 text-red-800',
};
const time = (value: string) => new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' });
type History = { id: number; old_status: PaymentStatus | null; new_status: PaymentStatus; reason: string; actor_name: string; created_at: string };

export default function DistributorMaster({ currentUser, orderHistory }: { currentUser: UserAccount | null; orderHistory: OutboundItem[] }) {
  const { distributors, logistics, loading, error } = useMasterPartners();
  const canEdit = currentUser?.role === 'Administrator' || currentUser?.role === 'Admin';
  const canSetStatus = currentUser?.role === 'Administrator' || currentUser?.role === 'Finance';
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | PaymentStatus>('ALL');
  const [form, setForm] = useState<DistributorInput | null>(null);
  const [statusForm, setStatusForm] = useState<{ item: Distributor; status: PaymentStatus; reason: string; history: History[] | null; historyError: string } | null>(null);
  const [importRows, setImportRows] = useState<{ file: string; rows: DistributorInput[]; errors: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [notice, setNotice] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const logisticName = useMemo(() => new Map(logistics.map(l => [l.id, l.name])), [logistics]);
  // Orders of the active branch that are still waiting to be picked, per distributor.
  const waiting = useMemo(() => {
    const refs = new Map<string, Set<string>>();
    for (const order of orderHistory) {
      if (order.status !== 'Pending' || order.picked || order.isPicked || order.branchTransferId) continue;
      const match = findDistributor(order.customerName, distributors);
      if (match) refs.set(match.id, (refs.get(match.id) || new Set()).add(order.referenceNumber));
    }
    return refs;
  }, [orderHistory, distributors]);

  const visible = distributors.filter(d => {
    if (statusFilter !== 'ALL' && d.payment_status !== statusFilter) return false;
    const term = search.trim().toLowerCase();
    return !term || [d.code, d.name, d.address, d.phone, logisticName.get(d.logistic_id || '')].some(v => String(v || '').toLowerCase().includes(term));
  });

  const run = async (name: string, args: Record<string, unknown>, done: (data: any) => string) => {
    if (busy || !supabase) return;
    setBusy(true); setFailure(''); setNotice('');
    const { data, error: failed } = await supabase.rpc(name, args);
    if (failed) setFailure(failed.message);
    else {
      setForm(null); setStatusForm(null); setImportRows(null);
      setNotice(done(data));
      await reloadMasterPartners();
    }
    setBusy(false);
  };

  const openStatus = (item: Distributor) => {
    setFailure('');
    setStatusForm({ item, status: item.payment_status, reason: '', history: null, historyError: '' });
    void supabase?.from('distributor_status_history').select('id,old_status,new_status,reason,actor_name,created_at').eq('distributor_id', item.id)
      .order('created_at', { ascending: false }).limit(20)
      .then(({ data, error: failed }) => setStatusForm(prev => prev?.item.id === item.id ? { ...prev, history: (data as History[]) || [], historyError: failed?.message || '' } : prev));
  };

  const writeBook = (rows: Record<string, unknown>[], file: string) => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Distributor');
    XLSX.writeFile(book, file);
  };
  const template = () => writeBook([Object.fromEntries(DISTRIBUTOR_COLUMNS.map((name, i) => [name, ['DST-001', 'PT Contoh Distributor', 'Jl. Contoh No. 1, Bandung', '08123456789', logistics[0]?.name || '', ''][i]]))], 'Template_Master_Distributor.xlsx');
  const readFile = async (file?: File) => {
    if (!file) return;
    setFailure(''); setNotice('');
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Ukuran file maksimal 10 MB.');
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true });
      const table = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1, defval: '', raw: true });
      setImportRows({ file: file.name, ...parseDistributorTable(table, logistics, distributors) });
    } catch (e) { setFailure((e as Error).message || 'File tidak dapat dibaca.'); }
    finally { if (fileInput.current) fileInput.current.value = ''; }
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Building2 className="h-5 w-5" /> Master Distributor</h2>
          <p className="text-xs text-slate-500">Berlaku untuk semua cabang. Nama harus sama dengan Customer Name di order (PT/CV dan tanda baca diabaikan). Status pembayaran diubah oleh Finance atau Administrator.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canEdit && <>
            <button type="button" onClick={template} className={button}><Download className="h-4 w-4" /> Template</button>
            <button type="button" onClick={() => fileInput.current?.click()} className={button}><Upload className="h-4 w-4" /> Impor Excel</button>
            <input ref={fileInput} type="file" accept=".xlsx,.csv" aria-label="File master distributor" className="hidden" onChange={e => void readFile(e.target.files?.[0])} />
          </>}
          <button type="button" disabled={!visible.length} onClick={() => writeBook(distributorExportRows(visible, logistics), `Master_Distributor_${new Date().toISOString().slice(0, 10)}.xlsx`)} className={button}><FileSpreadsheet className="h-4 w-4" /> Export Excel</button>
          {canEdit && <button type="button" onClick={() => { setFailure(''); setForm({ code: '', name: '', address: '', phone: '', logisticId: '', notes: '' }); }} className={button + ' bg-slate-900 text-white'}><Plus className="h-4 w-4" /> Tambah Distributor</button>}
        </div>
      </header>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">Data gagal dimuat: {error}</p>}
      {notice && <p role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
      {failure && !form && !statusForm && !importRows && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{failure}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} aria-label="Cari distributor" placeholder="Cari kode, nama, alamat, atau logistik" className="w-full rounded-lg border border-slate-300 bg-white p-2 pl-9 text-sm" />
        </div>
        {(['ALL', ...PAYMENT_STATUSES.map(s => s.id)] as const).map(id => (
          <button key={id} type="button" aria-pressed={statusFilter === id} onClick={() => setStatusFilter(id)} className={`rounded-lg border px-3 py-2 text-sm font-semibold ${statusFilter === id ? 'bg-slate-900 text-white' : ''}`}>
            {id === 'ALL' ? 'Semua' : statusLabel(id)} ({id === 'ALL' ? distributors.length : distributors.filter(d => d.payment_status === id).length})
          </button>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Kode</th><th className="p-2">Distributor</th><th className="p-2">Logistik</th><th className="p-2">Status Pembayaran</th><th className="p-2">Order menunggu picking ({getActiveBranch()})</th><th className="p-2"></th></tr></thead>
          <tbody>
            {visible.map(d => (
              <tr key={d.id} className="border-b align-top">
                <td className="p-2 font-mono">{d.code}</td>
                <td className="p-2"><b>{d.name}</b><div className="text-xs text-slate-500">{[d.address, d.phone].filter(Boolean).join(' · ') || '-'}</div>{d.notes && <div className="text-xs text-slate-500">{d.notes}</div>}</td>
                <td className="p-2">{logisticName.get(d.logistic_id || '') || '-'}</td>
                <td className="p-2">
                  <span className={`inline-block rounded border px-2 py-0.5 text-xs font-bold ${badge[d.payment_status]}`}>{statusLabel(d.payment_status)}</span>
                  {d.status_reason && <div className="text-xs">{d.status_reason}</div>}
                  <div className="text-xs text-slate-500">{d.status_updated_by || '-'}, {time(d.status_updated_at)}</div>
                </td>
                <td className="p-2">{waiting.get(d.id)?.size || 0}</td>
                <td className="p-2"><div className="flex justify-end gap-2">
                  <button type="button" onClick={() => openStatus(d)} className="rounded-lg border px-3 py-1 font-semibold">{canSetStatus ? 'Ubah Status' : 'Riwayat'}</button>
                  {canEdit && <button type="button" onClick={() => { setFailure(''); setForm({ id: d.id, code: d.code, name: d.name, address: d.address, phone: d.phone, logisticId: d.logistic_id || '', notes: d.notes }); }} className="rounded-lg border px-3 py-1 font-semibold">Edit</button>}
                </div></td>
              </tr>
            ))}
            {!visible.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">{loading ? 'Memuat data…' : distributors.length ? 'Tidak ada distributor yang cocok.' : 'Belum ada distributor. Tambahkan satu per satu atau impor dari Excel.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {form && (
        <ModalFrame titleId="distributor-form-title" onClose={() => { if (!busy) setForm(null); }}>
          <form onSubmit={e => { e.preventDefault(); void run('save_distributors', { p_rows: [form] }, () => `✓ ${form.name.trim()} tersimpan.`); }} className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="distributor-form-title" className="text-lg font-bold">{form.id ? 'Edit Distributor' : 'Tambah Distributor'}</h3>
            <label className="block text-xs font-bold">Kode *<input required maxLength={40} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">Nama Distributor *<input required maxLength={200} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">Alamat<textarea rows={2} maxLength={500} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">No HP<input maxLength={40} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">Logistik default
              <select value={form.logisticId} onChange={e => setForm({ ...form, logisticId: e.target.value })} className={field}>
                <option value="">Belum ditentukan</option>
                {logistics.filter(l => l.is_active || l.id === form.logisticId).map(l => <option key={l.id} value={l.id}>{l.name} (SLA {l.sla_days} hari){l.is_active ? '' : ', nonaktif'}</option>)}
              </select>
            </label>
            <label className="block text-xs font-bold">Catatan<input maxLength={500} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={field} /></label>
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setForm(null)} className={button}>Batal</button>
              <button type="submit" disabled={busy} className={button + ' bg-slate-900 text-white'}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </form>
        </ModalFrame>
      )}

      {statusForm && (
        <ModalFrame titleId="distributor-status-title" onClose={() => { if (!busy) setStatusForm(null); }}>
          <form onSubmit={e => { e.preventDefault(); void run('set_distributor_status', { p_id: statusForm.item.id, p_status: statusForm.status, p_reason: statusForm.reason }, () => `✓ ${statusForm.item.name} sekarang berstatus ${statusLabel(statusForm.status)}.`); }} className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="distributor-status-title" className="text-lg font-bold">Status Pembayaran: {statusForm.item.name}</h3>
            {canSetStatus && <>
              <fieldset className="space-y-2">
                <legend className="text-xs font-bold">Status</legend>
                {PAYMENT_STATUSES.map(s => (
                  <label key={s.id} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="payment-status" checked={statusForm.status === s.id} onChange={() => setStatusForm({ ...statusForm, status: s.id })} />
                    <b>{s.label}</b> <span className="text-slate-500">{s.hint}</span>
                  </label>
                ))}
              </fieldset>
              <label className="block text-xs font-bold">Alasan {statusForm.status !== 'KIRIM' && '*'}<input required={statusForm.status !== 'KIRIM'} minLength={3} maxLength={500} value={statusForm.reason} onChange={e => setStatusForm({ ...statusForm, reason: e.target.value })} placeholder="Contoh: Invoice bulan lalu belum dibayar" className={field} /></label>
            </>}
            <div>
              <p className="text-xs font-bold">Riwayat perubahan</p>
              <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
                {statusForm.history?.map(h => <li key={h.id}>{time(h.created_at)}: {h.old_status ? statusLabel(h.old_status) + ' → ' : ''}<b>{statusLabel(h.new_status)}</b> oleh {h.actor_name || '-'}{h.reason ? ` (${h.reason})` : ''}</li>)}
                {!statusForm.history?.length && <li className="text-slate-500">{statusForm.historyError || (statusForm.history ? 'Belum pernah diubah.' : 'Memuat…')}</li>}
              </ul>
            </div>
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setStatusForm(null)} className={button}>Tutup</button>
              {canSetStatus && <button type="submit" disabled={busy || statusForm.status === statusForm.item.payment_status} className={button + ' bg-slate-900 text-white'}>{busy ? 'Menyimpan…' : 'Simpan Status'}</button>}
            </div>
          </form>
        </ModalFrame>
      )}

      {importRows && (
        <ModalFrame titleId="distributor-import-title" onClose={() => { if (!busy) setImportRows(null); }}>
          <div className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="distributor-import-title" className="text-lg font-bold">Impor {importRows.file}</h3>
            <p className="text-sm">{importRows.rows.length} baris: {importRows.rows.filter(r => !distributors.some(d => d.code.toUpperCase() === r.code)).length} baru, {importRows.rows.filter(r => distributors.some(d => d.code.toUpperCase() === r.code)).length} memperbarui kode yang sudah ada. Status pembayaran tidak ikut diubah; distributor baru berstatus Kirim.</p>
            {importRows.errors.length > 0 && <ul role="alert" className="max-h-56 list-disc space-y-1 overflow-y-auto pl-5 text-sm text-red-700">{importRows.errors.map(e => <li key={e}>{e}</li>)}</ul>}
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setImportRows(null)} className={button}>Batal</button>
              <button type="button" disabled={busy || !importRows.rows.length || importRows.errors.length > 0} onClick={() => void run('save_distributors', { p_rows: importRows.rows }, data => `✓ Impor selesai: ${data?.created || 0} baru, ${data?.updated || 0} diperbarui.`)} className={button + ' bg-slate-900 text-white'}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </div>
        </ModalFrame>
      )}
    </section>
  );
}
