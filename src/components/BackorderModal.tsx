import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PackageMinus, X } from 'lucide-react';
import { db, collection, getDocs, doc, writeBatch, getActiveBranch } from '../supabase';
import { prepareBackorderSplit, planBackorderBatchRecords, type BackorderOrder } from '../utils/orderBackorder';

/**
 * Supervisor action for a not-yet-picked Pending order: ship what is available now and move
 * the rest to a new Pending backorder reference ("<ref>-BO1"). Stock is not touched.
 */
export default function BackorderModal({
  reference,
  actor,
  onClose,
  onDone,
}: {
  reference: string;
  actor: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [rows, setRows] = useState<BackorderOrder[] | null>(null);
  const [ship, setShip] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const branch = getActiveBranch();

  const loadRows = async () => {
    const snap = await getDocs(collection(db, 'orders'));
    return snap.docs.map(d => d.data() as unknown as BackorderOrder);
  };

  useEffect(() => {
    let alive = true;
    loadRows()
      .then(all => {
        if (!alive) return;
        const mine = all.filter(o => o.referenceNumber === reference && o.status === 'Pending');
        if (!mine.length) setError('Order tidak ditemukan atau sudah tidak berstatus Pending.');
        else if (mine.some(o => o.picked || o.isPicked || o.stockDeducted)) {
          setError('Order ini sudah dipick / stok sudah terpotong. Backorder hanya untuk order yang belum dipick.');
        }
        setRows(mine);
        setShip(Object.fromEntries(mine.map(o => [o.id, String(o.qty)])));
      })
      .catch(e => alive && setError(e?.message || 'Gagal memuat order.'));
    return () => {
      alive = false;
    };
  }, [reference]);

  const parsed = Object.fromEntries(Object.entries(ship).map(([id, v]) => [id, v.trim() === '' ? NaN : Number(v)]));
  const totalOrder = (rows || []).reduce((n, o) => n + o.qty, 0);
  const totalShip = (rows || []).reduce((n, o) => n + (Number.isFinite(parsed[o.id]) ? parsed[o.id] : 0), 0);
  const blocked = !rows?.length || rows.some(o => o.picked || o.isPicked || o.stockDeducted);

  const save = async () => {
    if (busy || blocked) return;
    setBusy(true);
    setError('');
    try {
      if (branch !== getActiveBranch()) throw new Error('Cabang berubah. Tutup lalu buka ulang.');
      const [fresh, batchSnap] = await Promise.all([loadRows(), getDocs(collection(db, 'batches'))]);
      const now = new Date().toISOString();
      const plan = prepareBackorderSplit(fresh, reference, parsed, {
        actor,
        now,
        newId: () => 'ord_bo_' + crypto.randomUUID(),
      });
      const batchRecords = planBackorderBatchRecords(batchSnap.docs.map(d => d.data() as any), plan, { actor, now });
      if (!window.confirm(
        `Order ${reference}: kirim ${plan.shipTotal.toLocaleString('id-ID')} pcs sekarang, ` +
        `${plan.backorderTotal.toLocaleString('id-ID')} pcs dipindah ke backorder ${plan.backorderRef} (Pending, stok tidak dipotong). Lanjutkan?`
      )) return;
      const batch = writeBatch(db);
      for (const o of plan.updates) batch.set({ ...doc(db, 'orders', o.id), expectedRevision: o.__wms_revision ?? null }, o);
      for (const o of plan.creates) batch.set({ ...doc(db, 'orders', o.id), expectedRevision: null }, o);
      for (const b of batchRecords) batch.set({ ...doc(db, 'batches', b.id), expectedRevision: b.__wms_revision ?? null }, b);
      const timestamp = new Date().toISOString();
      for (const o of [...plan.updates.filter(u => u.referenceNumber === plan.backorderRef), ...plan.creates]) {
        const id = 'log_backorder_' + crypto.randomUUID();
        batch.set({ ...doc(db, 'logs', id), expectedRevision: null }, {
          id, timestamp, type: 'ADJUSTMENT', skuId: o.skuId, skuName: o.skuName, qty: o.qty,
          locationFrom: 'Order ' + reference, locationTo: 'Backorder ' + plan.backorderRef,
          warehouseId: o.warehouseId, expiredDate: o.expiredDate, ...(o.productionCode ? { productionCode: o.productionCode } : {}), user: actor,
          description: `Backorder ${plan.backorderRef} dari ${reference}: ${o.qty} pcs ditunda, stok belum dipotong.`,
        });
      }
      if (branch !== getActiveBranch()) throw new Error('Cabang berubah. Tutup lalu buka ulang.');
      await batch.commit();
      onDone(`Order ${reference} dikirim ${plan.shipTotal.toLocaleString('id-ID')} pcs; ${plan.backorderTotal.toLocaleString('id-ID')} pcs menjadi backorder ${plan.backorderRef} (Pending).`);
    } catch (e: any) {
      setError(e?.message || 'Backorder gagal disimpan.');
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[140] bg-slate-950/75 flex items-center justify-center p-3">
      <section role="dialog" aria-modal="true" aria-label="Kirim sebagian dan buat backorder" className="w-full max-w-3xl max-h-[90vh] overflow-auto rounded-2xl bg-[#0f172a] border border-slate-800 text-slate-100 p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-black text-base flex items-center gap-2"><PackageMinus className="w-5 h-5 text-amber-400" /> Kirim Sebagian &amp; Backorder · {reference}</h3>
            <p className="text-xs text-slate-400 mt-1">
              Isi qty yang <b>bisa dikirim sekarang</b> per SKU. Sisanya dipindah ke order backorder baru (Pending) dan masuk antrean picking
              lagi. Stok tidak dipotong di langkah ini. Jika stok sistem tidak sesuai rak, koreksi lewat Count Barang.
            </p>
          </div>
          <button type="button" aria-label="Tutup" onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        {error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</p>}
        {!rows ? (
          <p className="text-xs text-slate-400">Memuat order…</p>
        ) : rows.length > 0 && (
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase text-slate-400">
              <tr><th className="p-2 text-left">SKU</th><th className="p-2 text-left">Lokasi · ED</th><th className="p-2 text-right">Qty Order</th><th className="p-2 text-right">Kirim Sekarang</th><th className="p-2 text-right">Backorder</th></tr>
            </thead>
            <tbody>
              {rows.map(o => {
                const v = parsed[o.id];
                const valid = Number.isSafeInteger(v) && v >= 0 && v <= o.qty;
                return (
                  <tr key={o.id} className="border-t border-slate-800">
                    <td className="p-2"><div className="font-mono font-bold">{o.skuId}</div><div className="text-[10px] text-slate-400">{o.skuName}</div></td>
                    <td className="p-2 text-slate-300">{o.location} · {o.expiredDate}</td>
                    <td className="p-2 text-right font-mono">{o.qty}</td>
                    <td className="p-2 text-right">
                      <input
                        type="number" min={0} max={o.qty} step={1} disabled={blocked || busy}
                        aria-label={`Qty kirim ${o.skuId}`}
                        value={ship[o.id] ?? ''}
                        onChange={e => setShip(prev => ({ ...prev, [o.id]: e.target.value }))}
                        className={`w-20 rounded-lg bg-slate-900 border px-2 py-1 text-right font-mono ${valid ? 'border-slate-700' : 'border-rose-500'}`}
                      />
                    </td>
                    <td className="p-2 text-right font-mono font-bold text-amber-300">{valid ? o.qty - v : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
          <span className="text-xs text-slate-400">Total: kirim <b className="text-slate-100">{totalShip}</b> dari {totalOrder} pcs · backorder <b className="text-amber-300">{Math.max(0, totalOrder - totalShip)}</b> pcs</span>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="px-3 py-2 rounded-lg border border-slate-700 text-xs font-bold cursor-pointer">Batal</button>
            <button type="button" disabled={blocked || busy} onClick={() => void save()} className="px-3 py-2 rounded-lg bg-amber-500 text-slate-950 text-xs font-black disabled:opacity-40 cursor-pointer">
              {busy ? 'Menyimpan…' : 'Simpan Backorder'}
            </button>
          </div>
        </div>
      </section>
    </div>,
    document.body
  );
}
