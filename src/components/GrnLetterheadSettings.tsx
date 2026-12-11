import React, { useEffect, useRef, useState } from 'react';
import { FileText, ImagePlus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { db, doc, setDoc } from '../supabase';
import { useGrnLetterhead } from '../hooks/useGrnLetterhead';
import {
  DEFAULT_GRN_LETTERHEAD,
  GRN_LETTERHEAD_DOC_ID,
  GRN_LETTERHEAD_TYPE,
  GRN_LOGO_MAX_BYTES,
  grnLetterheadDetailLines,
  normalizeGrnLetterhead,
  setCurrentGrnLetterhead,
  type GrnLetterhead,
} from '../utils/grnLetterhead';
import type { UserAccount } from '../types';

interface Props {
  currentUser: UserAccount | null;
}

const inputClass =
  'w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-sm text-slate-100 focus:border-emerald-500 outline-none placeholder:text-slate-600';

/** Shrinks an uploaded image so the stored data URL stays small. */
function readLogo(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('File bukan gambar yang valid.'));
      img.onload = () => {
        const scale = Math.min(1, 480 / img.width, 200 / img.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Browser tidak mendukung pengolahan gambar.'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL('image/png');
        if (url.length > GRN_LOGO_MAX_BYTES) url = canvas.toDataURL('image/jpeg', 0.85);
        if (url.length > GRN_LOGO_MAX_BYTES) return reject(new Error('Logo terlalu besar. Gunakan gambar yang lebih kecil.'));
        resolve(url);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export default function GrnLetterheadSettings({ currentUser }: Props) {
  const saved = useGrnLetterhead();
  const [form, setForm] = useState<GrnLetterhead>(saved);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdmin = currentUser?.role === 'Administrator' || currentUser?.role === 'Admin';

  useEffect(() => {
    if (!dirty) setForm(saved);
  }, [saved, dirty]);

  const update = (patch: Partial<GrnLetterhead>) => {
    setForm(prev => ({ ...prev, ...patch }));
    setDirty(true);
    setMessage(null);
  };

  const handleLogo = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      update({ logoDataUrl: await readLogo(file), showLogo: true });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error).message });
    }
  };

  const handleSave = async () => {
    if (!isAdmin || busy) return;
    const clean = normalizeGrnLetterhead(form);
    if (!clean.companyName) {
      setMessage({ kind: 'error', text: 'Nama perusahaan / judul kop wajib diisi.' });
      return;
    }
    setBusy(true);
    try {
      await setDoc(doc(db, 'settings', GRN_LETTERHEAD_DOC_ID), {
        id: GRN_LETTERHEAD_DOC_ID,
        type: GRN_LETTERHEAD_TYPE,
        ...clean,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser?.fullName || currentUser?.username || 'Admin',
      });
      setCurrentGrnLetterhead(clean);
      setForm(clean);
      setDirty(false);
      setMessage({ kind: 'ok', text: 'Kop GRN tersimpan. Cetakan dan Excel GRN berikutnya memakai kop ini.' });
    } catch (err) {
      setMessage({ kind: 'error', text: (err as Error)?.message || 'Gagal menyimpan kop GRN.' });
    } finally {
      setBusy(false);
    }
  };

  const logoSrc = form.logoDataUrl || '/wms-logo.png';
  const details = grnLetterheadDetailLines(form);

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h2 className="text-xl md:text-2xl font-black text-slate-100 flex items-center gap-2">
          <FileText className="w-6 h-6 text-emerald-400" />
          <span>Kop GRN</span>
        </h2>
        <p className="text-slate-400 text-sm mt-1">
          Atur kop (header) yang tampil di cetakan GRN dan file Excel GRN. Berlaku untuk cabang yang sedang aktif.
        </p>
      </div>

      {/* Live preview */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
        <p className="text-[11px] font-bold uppercase text-slate-500 mb-2">Pratinjau</p>
        <div className="bg-white text-black rounded-lg p-4 overflow-x-auto">
          <div className="relative flex items-center justify-center min-h-[56px] min-w-[640px]">
            {(form.showLogo || form.brandName) && (
              <div className="absolute left-0 top-0 flex items-center gap-2">
                {form.showLogo && <img src={logoSrc} alt="Logo" className="h-11 w-auto object-contain" />}
                {form.brandName && <span className="text-xl font-black tracking-wide text-slate-900">{form.brandName}</span>}
              </div>
            )}
            <div className="text-center">
              <div className="text-sm font-extrabold tracking-wide">{form.companyName || '(Nama perusahaan)'}</div>
              {details.map(line => (
                <div key={line} className="text-[11px] font-bold">{line}</div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <fieldset disabled={!isAdmin || busy} className="grid gap-4 md:grid-cols-2">
        <label className="grid gap-1 text-xs font-bold text-slate-300 md:col-span-2">
          Nama Perusahaan / Judul Kop *
          <input className={inputClass} maxLength={120} value={form.companyName} onChange={e => update({ companyName: e.target.value })} placeholder="mis. PT. Contoh Sejahtera" />
        </label>
        <label className="grid gap-1 text-xs font-bold text-slate-300 md:col-span-2">
          Alamat baris 1
          <input className={inputClass} maxLength={200} value={form.addressLine1} onChange={e => update({ addressLine1: e.target.value })} placeholder="Jalan, nomor, kelurahan, kecamatan" />
        </label>
        <label className="grid gap-1 text-xs font-bold text-slate-300 md:col-span-2">
          Alamat baris 2 (opsional)
          <input className={inputClass} maxLength={200} value={form.addressLine2} onChange={e => update({ addressLine2: e.target.value })} placeholder="Kota, kode pos" />
        </label>
        <label className="grid gap-1 text-xs font-bold text-slate-300">
          Telepon (opsional)
          <input className={inputClass} maxLength={80} value={form.phone} onChange={e => update({ phone: e.target.value })} placeholder="(021) 1234567" />
        </label>
        <label className="grid gap-1 text-xs font-bold text-slate-300">
          Email (opsional)
          <input className={inputClass} maxLength={120} value={form.email} onChange={e => update({ email: e.target.value })} placeholder="gudang@contoh.com" />
        </label>
        <label className="grid gap-1 text-xs font-bold text-slate-300">
          Teks di samping logo (opsional)
          <input className={inputClass} maxLength={60} value={form.brandName} onChange={e => update({ brandName: e.target.value })} placeholder="Kosongkan untuk menyembunyikan" />
        </label>
        <div className="grid gap-1 text-xs font-bold text-slate-300">
          Logo
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={form.showLogo} onChange={e => update({ showLogo: e.target.checked })} className="accent-emerald-500" />
              Tampilkan logo
            </label>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={handleLogo} />
            <button type="button" onClick={() => fileRef.current?.click()} className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] inline-flex items-center gap-1.5 cursor-pointer">
              <ImagePlus className="w-3.5 h-3.5" /> Ganti logo
            </button>
            {form.logoDataUrl && (
              <button type="button" onClick={() => update({ logoDataUrl: '' })} className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-rose-500/30 text-rose-300 text-[11px] inline-flex items-center gap-1.5 cursor-pointer">
                <Trash2 className="w-3.5 h-3.5" /> Pakai logo aplikasi
              </button>
            )}
          </div>
          <span className="text-[10px] font-normal text-slate-500">PNG/JPG, otomatis diperkecil. Excel GRN tidak memuat logo.</span>
        </div>
      </fieldset>

      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm font-semibold ${message.kind === 'error' ? 'text-rose-400' : 'text-emerald-400'}`}>
          {message.text}
        </p>
      )}

      {isAdmin ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => void handleSave()} disabled={busy || !dirty} className="px-5 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-sm rounded-xl inline-flex items-center gap-2 cursor-pointer">
            <Save className="w-4 h-4" /> {busy ? 'Menyimpan…' : 'Simpan Kop GRN'}
          </button>
          <button type="button" disabled={busy} onClick={() => { setForm({ ...DEFAULT_GRN_LETTERHEAD }); setDirty(true); setMessage(null); }} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-sm rounded-xl inline-flex items-center gap-2 cursor-pointer">
            <RotateCcw className="w-4 h-4" /> Kembalikan bawaan
          </button>
          {dirty && (
            <button type="button" disabled={busy} onClick={() => { setForm(saved); setDirty(false); setMessage(null); }} className="px-4 py-2 text-slate-400 hover:text-slate-200 text-sm cursor-pointer">
              Batalkan perubahan
            </button>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate-400">Hanya Admin / Administrator yang dapat mengubah kop GRN.</p>
      )}
    </div>
  );
}
