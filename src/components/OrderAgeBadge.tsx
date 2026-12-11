import { Clock } from 'lucide-react';
import { getOrderAge, summarizeOrderAges, ORDER_AGE_LATE_HOURS, ORDER_AGE_WARN_HOURS } from '../utils/orderAging';

const levelClass = {
  ok: 'bg-slate-500/10 text-slate-300 border-slate-500/30',
  warn: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  late: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
} as const;

/** "Umur" of an order since it was created; amber after 24 hours, red after 48 hours. */
export function OrderAgeBadge({ createdAt, nowMs }: { createdAt?: string; nowMs: number }) {
  const age = getOrderAge(createdAt, nowMs);
  if (!age) return null;
  return (
    <span
      title={`Umur order sejak dibuat. Kuning ≥ ${ORDER_AGE_WARN_HOURS} jam, merah ≥ ${ORDER_AGE_LATE_HOURS} jam.`}
      className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase border flex items-center gap-1 ${levelClass[age.level]}`}
    >
      <Clock className="w-3 h-3" />
      {age.level === 'late' ? 'TERLAMBAT · ' : ''}
      {age.label}
    </span>
  );
}

/** One-line summary above a queue: how many orders are older than 24 / 48 hours. */
export function OrderAgeSummary({ createdAts, nowMs }: { createdAts: Array<string | undefined>; nowMs: number }) {
  const { warn, late } = summarizeOrderAges(createdAts, nowMs);
  if (!warn && !late) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs">
      <Clock className="w-4 h-4 text-amber-400" />
      <span className="font-bold text-slate-200">Order tertahan:</span>
      {late > 0 && (
        <span className="px-2 py-0.5 rounded-full border border-rose-500/40 bg-rose-500/15 text-rose-300 font-black">
          {late} order ≥ {ORDER_AGE_LATE_HOURS} jam
        </span>
      )}
      {warn > 0 && (
        <span className="px-2 py-0.5 rounded-full border border-amber-500/40 bg-amber-500/15 text-amber-300 font-black">
          {warn} order {ORDER_AGE_WARN_HOURS}–{ORDER_AGE_LATE_HOURS} jam
        </span>
      )}
      <span className="text-slate-400">Prioritaskan order dengan label merah.</span>
    </div>
  );
}
