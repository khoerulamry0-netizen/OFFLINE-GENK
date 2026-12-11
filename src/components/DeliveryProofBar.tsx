import { useMemo, useState } from 'react';
import { FileSignature } from 'lucide-react';
import type { OutboundItem } from '../types';
import DeliveryProofModal from './DeliveryProofModal';

const PERIODS = [7, 14, 30] as const;

/** Entry point for proof of delivery from the B2B order history (Completed orders in a period). */
export default function DeliveryProofBar({ orders, role }: { orders: OutboundItem[]; role?: string }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(14);
  const [open, setOpen] = useState(false);

  const refs = useMemo(() => {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const byRef = new Map<string, { allDone: boolean; at: number }>();
    for (const o of orders) {
      if (o.status === 'Cancelled') continue;
      const ref = (o.referenceNumber || '').trim();
      if (!ref) continue;
      const t = Date.parse(o.completedAt || o.packedAt || o.timestamp || '');
      const cur = byRef.get(ref) || { allDone: true, at: 0 };
      cur.allDone = cur.allDone && o.status === 'Completed';
      cur.at = Math.max(cur.at, Number.isFinite(t) ? t : 0);
      byRef.set(ref, cur);
    }
    return [...byRef.entries()]
      .filter(([, v]) => v.allDone && v.at >= cutoff)
      .sort((a, b) => b[1].at - a[1].at)
      .map(([ref]) => ref);
  }, [orders, days]);

  return (
    <div className="bg-[#11141B] border border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-sm">
        <FileSignature className="w-5 h-5 text-emerald-400" />
        <div>
          <b className="text-slate-100">Bukti Terima Customer</b>
          <p className="text-[11px] text-slate-400">Catat penerima, waktu, foto dan tanda tangan untuk order yang sudah Completed.</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {PERIODS.map(d => (
          <button key={d} type="button" onClick={() => setDays(d)} className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${days === d ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300'}`}>
            {d} hari
          </button>
        ))}
        <button type="button" onClick={() => setOpen(true)} className="px-3 py-1.5 rounded-lg bg-emerald-500 text-slate-950 text-xs font-black cursor-pointer">
          Buka ({refs.length} order)
        </button>
      </div>
      {open && (
        <DeliveryProofModal
          title={`Order Completed ${days} hari terakhir`}
          orderReferences={refs}
          orderHistory={orders}
          canRecord={['Administrator', 'Admin', 'Shipping'].includes(role || '')}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
