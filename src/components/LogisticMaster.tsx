import React, { useState } from 'react';
import { Plus, Truck } from 'lucide-react';
import { supabase } from '../supabase';
import { reloadMasterPartners, useMasterPartners } from '../hooks/useMasterPartners';
import type { Logistic } from '../utils/masterPartners';
import ModalFrame from './ModalFrame';

const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900';
type Form = { id: string; name: string; slaDays: string; isActive: boolean; notes: string };

export default function LogisticMaster() {
  const { distributors, logistics, loading, error } = useMasterPartners();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  const open = (item?: Logistic) => {
    setFormError('');
    setForm({ id: item?.id || '', name: item?.name || '', slaDays: item ? String(item.sla_days) : '', isActive: item?.is_active ?? true, notes: item?.notes || '' });
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form || busy || !supabase) return;
    setBusy(true); setFormError('');
    const { error: failed } = await supabase.rpc('save_logistic', { p: form });
    if (failed) setFormError(failed.message);
    else { setForm(null); await reloadMasterPartners(); }
    setBusy(false);
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Truck className="h-5 w-5" /> Master Logistik</h2>
          <p className="text-xs text-slate-500">Daftar ekspedisi dan target SLA pengirimannya. Berlaku untuk semua cabang. Perubahan SLA hanya berlaku untuk order baru.</p>
        </div>
        <button type="button" onClick={() => open()} className="flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white"><Plus className="h-4 w-4" /> Tambah Logistik</button>
      </header>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">Data gagal dimuat: {error}</p>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Nama Logistik</th><th className="p-2">Target SLA</th><th className="p-2">Dipakai Distributor</th><th className="p-2">Status</th><th className="p-2">Catatan</th><th className="p-2"></th></tr></thead>
          <tbody>
            {logistics.map(item => (
              <tr key={item.id} className="border-b">
                <td className="p-2 font-semibold">{item.name}</td>
                <td className="p-2">{item.sla_days} hari</td>
                <td className="p-2">{distributors.filter(d => d.logistic_id === item.id).length}</td>
                <td className="p-2">{item.is_active ? 'Aktif' : 'Nonaktif'}</td>
                <td className="p-2">{item.notes || '-'}</td>
                <td className="p-2 text-right"><button type="button" onClick={() => open(item)} className="rounded-lg border px-3 py-1 font-semibold">Edit</button></td>
              </tr>
            ))}
            {!logistics.length && <tr><td colSpan={6} className="p-6 text-center text-slate-500">{loading ? 'Memuat data…' : 'Belum ada logistik. Tambahkan ekspedisi yang dipakai gudang.'}</td></tr>}
          </tbody>
        </table>
      </div>
      {form && (
        <ModalFrame titleId="logistic-form-title" onClose={() => { if (!busy) setForm(null); }}>
          <form onSubmit={save} className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="logistic-form-title" className="text-lg font-bold">{form.id ? 'Edit Logistik' : 'Tambah Logistik'}</h3>
            <label className="block text-xs font-bold">Nama Logistik *<input required maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">Target SLA pengiriman (hari) *<input required type="number" min={1} max={90} step={1} value={form.slaDays} onChange={e => setForm({ ...form, slaDays: e.target.value })} className={field} /></label>
            <label className="block text-xs font-bold">Catatan<input maxLength={500} value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={field} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isActive} onChange={e => setForm({ ...form, isActive: e.target.checked })} /> Aktif (bisa dipakai order baru)</label>
            {formError && <p role="alert" className="text-sm text-red-700">{formError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close onClick={() => setForm(null)} disabled={busy} className="rounded-lg border px-4 py-2 text-sm font-semibold">Batal</button>
              <button type="submit" disabled={busy} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </form>
        </ModalFrame>
      )}
    </section>
  );
}
