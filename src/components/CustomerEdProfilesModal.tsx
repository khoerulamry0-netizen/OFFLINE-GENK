import React, { useState } from 'react';
import { Calendar, Plus, Trash2, X, ShieldCheck, Edit3 } from 'lucide-react';
import ModalFrame from './ModalFrame';
import {
  type CustomerEdProfile,
  type EdStrategy,
  SHELF_LIFE_PRESETS,
  buildCustomerEdProfileDocId,
  formatEdRuleBadge,
  profileToEdRule,
} from '../utils/outboundEdPolicy';

interface CustomerEdProfilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  profiles: CustomerEdProfile[];
  onSaveProfile: (profile: CustomerEdProfile) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  currentUserName?: string;
}

export default function CustomerEdProfilesModal({
  isOpen,
  onClose,
  profiles,
  onSaveProfile,
  onDeleteProfile,
  currentUserName = 'Admin',
}: CustomerEdProfilesModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState('');
  const [strategy, setStrategy] = useState<EdStrategy>('MIN_MONTHS');
  const [minMonths, setMinMonths] = useState<number>(12);
  const [minDateIso, setMinDateIso] = useState<string>('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  if (!isOpen) return null;

  const resetForm = () => {
    setEditingId(null);
    setCustomerName('');
    setStrategy('MIN_MONTHS');
    setMinMonths(12);
    setMinDateIso('');
    setNotes('');
  };

  const startEdit = (p: CustomerEdProfile) => {
    setEditingId(p.id);
    setCustomerName(p.customerName);
    setStrategy(p.strategy);
    setMinMonths(p.minMonths || 12);
    setMinDateIso(p.minDateIso || '');
    setNotes(p.notes || '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = customerName.trim();
    if (!cleanName) {
      alert('Nama Customer wajib diisi.');
      return;
    }
    if (strategy === 'MIN_DATE' && !minDateIso) {
      alert('Pilih tanggal Minimal ED terlebih dahulu.');
      return;
    }

    setBusy(true);
    try {
      const profile: CustomerEdProfile = {
        id: editingId || buildCustomerEdProfileDocId(cleanName),
        type: 'CUSTOMER_ED_PROFILE',
        customerName: cleanName,
        strategy,
        minMonths: strategy === 'MIN_MONTHS' ? Math.max(1, Math.floor(minMonths || 12)) : undefined,
        minDateIso: strategy === 'MIN_DATE' ? minDateIso : undefined,
        notes: notes.trim() || undefined,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUserName,
      };
      await onSaveProfile(profile);
      resetForm();
    } catch (err: any) {
      alert(err?.message || 'Gagal menyimpan profil ED customer.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (p: CustomerEdProfile) => {
    if (!confirm(`Hapus profil ED default untuk customer "${p.customerName}"?`)) return;
    setBusy(true);
    try {
      await onDeleteProfile(p.id);
      if (editingId === p.id) resetForm();
    } catch (err: any) {
      alert(err?.message || 'Gagal menghapus profil ED customer.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame titleId="customer-ed-profiles-title" onClose={onClose} className="max-w-3xl w-[95vw]">
      <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-800 bg-slate-900">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <h3 id="customer-ed-profiles-title" className="text-sm sm:text-base font-black text-white">
              Profil Aturan ED per Customer
            </h3>
            <p className="text-xs text-slate-400">
              Syarat ED otomatis terpasang saat Admin memilih / mengimpor order untuk customer ini (tetap bisa diubah per SKU).
            </p>
          </div>
        </div>
        <button
          type="button"
          data-modal-close
          aria-label="Tutup profil ED customer"
          onClick={onClose}
          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-5 space-y-5 bg-slate-950/90 max-h-[80vh] overflow-y-auto">
        {/* Form Add / Edit */}
        <form onSubmit={handleSubmit} className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-black uppercase tracking-wider text-emerald-400">
              {editingId ? 'Edit Profil ED Customer' : 'Tambah Profil ED Customer Baru'}
            </span>
            {editingId && (
              <button type="button" onClick={resetForm} className="text-xs text-slate-400 hover:text-white cursor-pointer">
                Batal Edit
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-400 mb-1">Nama Customer *</label>
              <input
                type="text"
                required
                value={customerName}
                onChange={e => setCustomerName(e.target.value)}
                placeholder="Contoh: BASKIT, APOTEK K24, SHOPEE"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-400 mb-1">Strategi Alokasi ED</label>
              <select
                value={strategy}
                onChange={e => setStrategy(e.target.value as EdStrategy)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 font-semibold"
              >
                <option value="FEFO">FEFO Standar (ED Terdekat)</option>
                <option value="MIN_MONTHS">FEFO + Minimal Sisa Bulan (Shelf Life)</option>
                <option value="MIN_DATE">FEFO + Minimal Tanggal ED Tertentu</option>
                <option value="LEFO">ED Terpanjang (LEFO / Batch Terbaru)</option>
              </select>
            </div>
          </div>

          {strategy === 'MIN_MONTHS' && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-slate-400">Minimal Sisa Umur:</span>
              {SHELF_LIFE_PRESETS.map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMinMonths(m)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold border cursor-pointer ${
                    minMonths === m
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-slate-950 text-slate-300 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  ≥ {m} Bulan
                </button>
              ))}
              <input
                type="number"
                min={1}
                max={60}
                value={minMonths}
                onChange={e => setMinMonths(Math.max(1, Number(e.target.value) || 1))}
                className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs font-mono text-center text-emerald-300"
              />
              <span className="text-[11px] text-slate-400">bulan</span>
            </div>
          )}

          {strategy === 'MIN_DATE' && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11px] font-bold text-slate-400">Minimal Tanggal ED:</label>
              <input
                type="date"
                required
                value={minDateIso}
                onChange={e => setMinDateIso(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-mono text-emerald-300"
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] font-bold text-slate-400 mb-1">Catatan (Opsional)</label>
            <input
              type="text"
              value={notes}
              onChange={e => setNotes(e.target.value)}
              placeholder="Contoh: Modern trade wajib sisa ED minimal 12 bulan"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5 stroke-[3]" />
              <span>{editingId ? 'Perbarui Profil' : 'Simpan Profil Customer'}</span>
            </button>
          </div>
        </form>

        {/* Existing Profiles List */}
        <div className="space-y-2">
          <div className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Daftar Profil Tersimpan ({profiles.length})</span>
          </div>

          {profiles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
              Belum ada profil ED customer. Tambahkan profil di atas (mis. <strong>BASKIT → FEFO ≥ 12 Bln</strong>).
            </div>
          ) : (
            <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
              {profiles.map(p => (
                <div key={p.id} className="p-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-black text-white">{p.customerName}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        {formatEdRuleBadge(profileToEdRule(p))}
                      </span>
                    </div>
                    {p.notes && <p className="text-[11px] text-slate-400 mt-0.5">{p.notes}</p>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => startEdit(p)}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 cursor-pointer"
                      title="Edit profil"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDelete(p)}
                      className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 cursor-pointer"
                      title="Hapus profil"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </ModalFrame>
  );
}
