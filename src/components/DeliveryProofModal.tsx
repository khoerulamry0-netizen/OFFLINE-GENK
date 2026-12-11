import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Camera, CheckCircle2, Eraser, FileSignature, X } from 'lucide-react';
import { supabase, getActiveBranch } from '../supabase';
import type { OutboundItem } from '../types';
import {
  DELIVERY_PROOF_BUCKET,
  compressPhoto,
  deliveryProofPath,
  toLocalInputValue,
  type DeliveryProof,
} from '../utils/deliveryProof';

interface Props {
  /** Heading, e.g. the manifest number or "Order Completed 14 hari". */
  title: string;
  orderReferences: string[];
  orderHistory: OutboundItem[];
  canRecord: boolean;
  onClose: () => void;
}

/** Proof of delivery per order in a courier manifest: receiver, time, photo and/or signature. */
export default function DeliveryProofModal({ title, orderReferences, orderHistory, canRecord, onClose }: Props) {
  const branch = getActiveBranch();
  const [proofs, setProofs] = useState<DeliveryProof[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeRef, setActiveRef] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ ref: string; photo?: string; signature?: string } | null>(null);
  const [query, setQuery] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);

  const refs = useMemo(() => Array.from(new Set(orderReferences.map(r => r.trim()).filter(Boolean))), [orderReferences]);
  const orderInfo = useMemo(() => {
    const map = new Map<string, { customer?: string; pcs: number }>();
    for (const o of orderHistory) {
      const key = (o.referenceNumber || '').trim().toUpperCase();
      if (!key || o.status === 'Cancelled') continue;
      const cur = map.get(key) || { customer: o.customerName, pcs: 0 };
      cur.pcs += o.qty;
      map.set(key, cur);
    }
    return map;
  }, [orderHistory]);

  const load = async () => {
    if (!supabase) return;
    setError('');
    const rows: DeliveryProof[] = [];
    for (let i = 0; i < refs.length; i += 150) {
      const { data, error: e } = await supabase
        .from('delivery_proofs')
        .select('*')
        .eq('branch_id', branch)
        .in('order_reference', refs.slice(i, i + 150));
      if (e) {
        setError(/delivery_proofs/.test(e.message) ? 'Fitur bukti terima belum aktif di database.' : e.message);
        setProofs([]);
        return;
      }
      rows.push(...((data || []) as DeliveryProof[]));
    }
    setProofs(rows);
  };

  useEffect(() => {
    void load();
  }, [title, branch, orderReferences.length]);

  const proofFor = (ref: string) => proofs?.find(p => p.order_reference.toUpperCase() === ref.toUpperCase());
  const done = refs.filter(r => proofFor(r)).length;
  const shownRefs = refs.filter(r => {
    if (onlyMissing && proofFor(r)) return false;
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return r.toLowerCase().includes(q) || (orderInfo.get(r.toUpperCase())?.customer || '').toLowerCase().includes(q);
  });

  const openProof = async (p: DeliveryProof) => {
    if (!supabase) return;
    const sign = async (path: string | null) => {
      if (!path) return undefined;
      const { data } = await supabase!.storage.from(DELIVERY_PROOF_BUCKET).createSignedUrl(path, 600);
      return data?.signedUrl;
    };
    setViewing({ ref: p.order_reference, photo: await sign(p.photo_path), signature: await sign(p.signature_path) });
  };

  return createPortal(
    <div className="fixed inset-0 z-[140] bg-slate-950/75 flex items-center justify-center p-3">
      <section role="dialog" aria-modal="true" aria-label="Bukti terima pengiriman" className="w-full max-w-4xl max-h-[92vh] overflow-auto rounded-2xl bg-[#0f172a] border border-slate-800 text-slate-100 p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-black text-base flex items-center gap-2">
              <FileSignature className="w-5 h-5 text-emerald-400" /> Bukti Terima · {title}
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              {proofs ? `${done} dari ${refs.length} order sudah ada bukti terima.` : 'Memuat…'} Bukti yang sudah disimpan tidak dapat diubah.
            </p>
          </div>
          <button type="button" aria-label="Tutup" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        {error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</p>}
        {notice && <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">{notice}</p>}

        {refs.length > 5 && (
          <div className="flex flex-wrap items-center gap-3">
            <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Cari no. order / customer..." className="flex-1 min-w-[200px] rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-white" />
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input type="checkbox" checked={onlyMissing} onChange={e => setOnlyMissing(e.target.checked)} /> Hanya yang belum ada bukti
            </label>
          </div>
        )}
        {refs.length === 0 && <p className="text-xs text-slate-400">Tidak ada order pada daftar ini.</p>}
        <table className="w-full text-xs">
          <thead className="text-[10px] uppercase text-slate-400">
            <tr><th className="p-2 text-left">Order</th><th className="p-2 text-left">Customer</th><th className="p-2 text-right">Pcs</th><th className="p-2 text-left">Bukti Terima</th><th className="p-2 text-right">Aksi</th></tr>
          </thead>
          <tbody>
            {shownRefs.slice(0, 300).map(ref => {
              const info = orderInfo.get(ref.toUpperCase());
              const p = proofFor(ref);
              return (
                <tr key={ref} className="border-t border-slate-800">
                  <td className="p-2 font-mono font-bold">{ref}</td>
                  <td className="p-2 text-slate-300">{info?.customer || '-'}</td>
                  <td className="p-2 text-right font-mono">{info?.pcs ?? '-'}</td>
                  <td className="p-2">
                    {p ? (
                      <span className="text-emerald-300 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {p.received_by} · {new Date(p.received_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB
                      </span>
                    ) : (
                      <span className="text-amber-300">Belum ada</span>
                    )}
                  </td>
                  <td className="p-2 text-right">
                    {p ? (
                      <button type="button" onClick={() => void openProof(p)} className="px-2.5 py-1 rounded-lg border border-slate-700 text-[11px] font-bold cursor-pointer">Lihat</button>
                    ) : canRecord && proofs !== null && !error ? (
                      <button type="button" onClick={() => { setNotice(''); setActiveRef(ref); }} className="px-2.5 py-1 rounded-lg bg-emerald-500 text-slate-950 text-[11px] font-black cursor-pointer">Catat Bukti</button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {viewing && (
          <div className="rounded-xl border border-slate-800 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <b className="text-sm">Bukti {viewing.ref}</b>
              <button type="button" onClick={() => setViewing(null)} className="text-slate-400 hover:text-white cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            {(() => {
              const p = proofFor(viewing.ref);
              return p && (
                <p className="text-xs text-slate-300">
                  Diterima <b>{p.received_by}</b> · {new Date(p.received_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB · dicatat {p.recorded_by_name || '-'}
                  {p.notes ? ` · Catatan: ${p.notes}` : ''}
                </p>
              );
            })()}
            <div className="grid gap-3 sm:grid-cols-2">
              {viewing.photo && <a href={viewing.photo} target="_blank" rel="noreferrer"><img src={viewing.photo} alt={`Foto bukti ${viewing.ref}`} className="rounded-lg max-h-72 w-full object-contain bg-black" /></a>}
              {viewing.signature && <img src={viewing.signature} alt={`Tanda tangan ${viewing.ref}`} className="rounded-lg max-h-72 w-full object-contain bg-white" />}
            </div>
          </div>
        )}

        {activeRef && (
          <ProofForm
            branch={branch}
            reference={activeRef}
            onCancel={() => setActiveRef(null)}
            onSaved={async () => {
              setNotice(`Bukti terima order ${activeRef} tersimpan.`);
              setActiveRef(null);
              await load();
            }}
          />
        )}
      </section>
    </div>,
    document.body
  );
}

function ProofForm({ branch, reference, onCancel, onSaved }: { branch: string; reference: string; onCancel: () => void; onSaved: () => void | Promise<void> }) {
  const [receivedBy, setReceivedBy] = useState('');
  const [receivedAt, setReceivedAt] = useState(() => toLocalInputValue(new Date()));
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState('');
  const [hasInk, setHasInk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);

  useEffect(() => () => { if (photoPreview) URL.revokeObjectURL(photoPreview); }, [photoPreview]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * c.width) / r.width, y: ((e.clientY - r.top) * c.height) / r.height };
  };
  const start = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const { x, y } = point(e);
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#0f172a';
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = canvasRef.current?.getContext('2d');
    if (!ctx) return;
    const { x, y } = point(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    setHasInk(true);
  };
  const end = () => { drawing.current = false; };
  const clearSignature = () => {
    const c = canvasRef.current;
    c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    setHasInk(false);
  };

  const save = async () => {
    if (busy || !supabase) return;
    setError('');
    if (receivedBy.trim().length < 2) return setError('Isi nama penerima.');
    if (!photo && !hasInk) return setError('Lampirkan foto atau minta tanda tangan penerima.');
    const at = new Date(receivedAt);
    if (Number.isNaN(at.getTime())) return setError('Waktu diterima tidak valid.');
    if (branch !== getActiveBranch()) return setError('Cabang berubah. Tutup lalu buka ulang.');
    setBusy(true);
    try {
      const storage = supabase.storage.from(DELIVERY_PROOF_BUCKET);
      let photoPath: string | null = null;
      let signaturePath: string | null = null;
      if (photo) {
        const blob = await compressPhoto(photo);
        photoPath = deliveryProofPath(branch, reference, 'photo', crypto.randomUUID(), 'jpg');
        const { error: e } = await storage.upload(photoPath, blob, { contentType: 'image/jpeg', upsert: false });
        if (e) throw new Error('Upload foto gagal: ' + e.message);
      }
      if (hasInk && canvasRef.current) {
        const blob = await new Promise<Blob | null>(resolve => canvasRef.current!.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Tanda tangan gagal diproses.');
        signaturePath = deliveryProofPath(branch, reference, 'signature', crypto.randomUUID(), 'png');
        const { error: e } = await storage.upload(signaturePath, blob, { contentType: 'image/png', upsert: false });
        if (e) throw new Error('Upload tanda tangan gagal: ' + e.message);
      }
      const { error: e } = await supabase.rpc('record_delivery_proof', {
        p_branch_id: branch,
        p_order_reference: reference,
        p_received_by: receivedBy.trim(),
        p_received_at: at.toISOString(),
        p_notes: notes.trim() || null,
        p_photo_path: photoPath,
        p_signature_path: signaturePath,
      });
      if (e) throw new Error(e.message);
      await onSaved();
    } catch (e: any) {
      setError(e?.message || 'Bukti terima gagal disimpan.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-3">
      <b className="text-sm">Catat Bukti Terima · {reference}</b>
      {error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-xs text-rose-200">{error}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-[11px] font-bold text-slate-400 uppercase">Nama Penerima
          <input value={receivedBy} onChange={e => setReceivedBy(e.target.value)} maxLength={120} placeholder="Nama orang yang menerima barang" className="mt-1 w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white" />
        </label>
        <label className="text-[11px] font-bold text-slate-400 uppercase">Waktu Diterima
          <input type="datetime-local" value={receivedAt} onChange={e => setReceivedAt(e.target.value)} className="mt-1 w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white" />
        </label>
      </div>
      <label className="block text-[11px] font-bold text-slate-400 uppercase">Catatan (opsional)
        <input value={notes} onChange={e => setNotes(e.target.value)} maxLength={500} placeholder="Mis. diterima lengkap, 1 karton penyok" className="mt-1 w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-sm text-white" />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <span className="text-[11px] font-bold text-slate-400 uppercase flex items-center gap-1"><Camera className="w-3.5 h-3.5" /> Foto Barang Diterima / Surat Jalan</span>
          <input
            type="file" accept="image/*" capture="environment"
            onChange={e => {
              const f = e.target.files?.[0] || null;
              setPhoto(f);
              setPhotoPreview(f ? URL.createObjectURL(f) : '');
            }}
            className="block w-full text-xs text-slate-300"
          />
          {photoPreview && <img src={photoPreview} alt="Pratinjau foto" className="rounded-lg max-h-40 object-contain bg-black w-full" />}
        </div>
        <div className="space-y-2">
          <span className="text-[11px] font-bold text-slate-400 uppercase flex items-center justify-between">
            <span className="flex items-center gap-1"><FileSignature className="w-3.5 h-3.5" /> Tanda Tangan Penerima</span>
            <button type="button" onClick={clearSignature} className="flex items-center gap-1 text-slate-400 hover:text-white normal-case cursor-pointer"><Eraser className="w-3.5 h-3.5" /> Hapus</button>
          </span>
          <canvas
            ref={canvasRef} width={600} height={220}
            onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerLeave={end}
            className="w-full rounded-lg bg-white touch-none cursor-crosshair"
            aria-label="Area tanda tangan penerima"
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-3 py-2 rounded-lg border border-slate-700 text-xs font-bold cursor-pointer">Batal</button>
        <button type="button" disabled={busy} onClick={() => void save()} className="px-3 py-2 rounded-lg bg-emerald-500 text-slate-950 text-xs font-black disabled:opacity-40 cursor-pointer">
          {busy ? 'Menyimpan…' : 'Simpan Bukti Terima'}
        </button>
      </div>
    </div>
  );
}
