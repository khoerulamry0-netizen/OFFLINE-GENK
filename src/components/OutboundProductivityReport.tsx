import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { BarChart3, Download } from 'lucide-react';
import type { ChannelOperationType, OutboundItem } from '../types';
import { resolveOrderType } from '../utils/orderType';
import { computeOutboundProductivity } from '../utils/productivity';

type Preset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const toDateInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }) : '-');
const fmtDuration = (min: number) => (min < 60 ? `${min} mnt` : `${Math.floor(min / 60)} jam ${min % 60} mnt`);

/** Picker / packer output per person for B2B (or the given channel) orders. */
export default function OutboundProductivityReport({ orders, channelMode = 'B2B' }: { orders: OutboundItem[]; channelMode?: ChannelOperationType }) {
  const today = startOfDay(new Date());
  const [preset, setPreset] = useState<Preset>('today');
  const [from, setFrom] = useState(toDateInput(addDays(today, -6)));
  const [to, setTo] = useState(toDateInput(today));

  const range = useMemo(() => {
    const t = startOfDay(new Date());
    if (preset === 'today') return { from: t, to: addDays(t, 1) };
    if (preset === 'yesterday') return { from: addDays(t, -1), to: t };
    if (preset === '7d') return { from: addDays(t, -6), to: addDays(t, 1) };
    if (preset === '30d') return { from: addDays(t, -29), to: addDays(t, 1) };
    const f = new Date(from + 'T00:00:00');
    const e = new Date(to + 'T00:00:00');
    return { from: f, to: addDays(e, 1) };
  }, [preset, from, to]);

  const invalidRange = !(range.from.getTime() < range.to.getTime());
  const report = useMemo(
    () =>
      invalidRange
        ? { rows: [], totals: { pickOrders: 0, pickPcs: 0, packOrders: 0, packPcs: 0, directOrders: 0 } }
        : computeOutboundProductivity(orders, {
            fromMs: range.from.getTime(),
            toMs: range.to.getTime(),
            include: o => resolveOrderType(o) === channelMode,
          }),
    [orders, range, channelMode, invalidRange]
  );

  const exportXlsx = () => {
    const rows = report.rows.map((r, i) => ({
      NO: i + 1,
      NAMA: r.name,
      'ORDER DIPICK': r.pickOrders,
      'BARIS DIPICK': r.pickLines,
      'PCS DIPICK': r.pickPcs,
      'ORDER DIPACK': r.packOrders,
      'BARIS DIPACK': r.packLines,
      'PCS DIPACK': r.packPcs,
      'OUTBOUND LANGSUNG (ORDER)': r.directOrders,
      'AKTIVITAS PERTAMA': fmtTime(r.firstAt),
      'AKTIVITAS TERAKHIR': fmtTime(r.lastAt),
      'RENTANG AKTIF (MENIT)': r.activeMinutes,
      'PCS PER JAM (PERKIRAAN)': r.pcsPerHour ?? '',
    }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Produktivitas');
    XLSX.writeFile(book, `Produktivitas_${channelMode}_${toDateInput(range.from)}_sd_${toDateInput(addDays(range.to, -1))}.xlsx`);
  };

  const presetBtn = (id: Preset, label: string) => (
    <button
      key={id}
      type="button"
      onClick={() => setPreset(id)}
      className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${preset === id ? 'bg-indigo-600 text-white' : 'bg-slate-800 text-slate-300 hover:text-white'}`}
    >
      {label}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="bg-[#11141B] rounded-xl border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-black text-white flex items-center gap-2"><BarChart3 className="w-5 h-5 text-indigo-400" /> Produktivitas Picker &amp; Packer {channelMode}</h2>
            <p className="text-xs text-slate-400 mt-1">Dihitung dari nama dan waktu picking/packing yang dicap server pada setiap order. Order yang dibatalkan dan Outbound Cepat tidak dihitung.</p>
          </div>
          <button type="button" disabled={!report.rows.length} onClick={exportXlsx} className="px-3 py-2 rounded-lg border border-slate-700 text-slate-200 text-xs font-bold hover:bg-slate-800 disabled:opacity-40 cursor-pointer flex items-center gap-1">
            <Download className="w-4 h-4" /> Unduh Excel
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {presetBtn('today', 'Hari Ini')}
          {presetBtn('yesterday', 'Kemarin')}
          {presetBtn('7d', '7 Hari')}
          {presetBtn('30d', '30 Hari')}
          {presetBtn('custom', 'Pilih Tanggal')}
          {preset === 'custom' && (
            <span className="flex items-center gap-2 text-xs text-slate-300">
              <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1" aria-label="Dari tanggal" />
              s/d
              <input type="date" value={to} onChange={e => setTo(e.target.value)} className="rounded-lg bg-slate-900 border border-slate-700 px-2 py-1" aria-label="Sampai tanggal" />
            </span>
          )}
        </div>
        {invalidRange && <p role="alert" className="text-xs text-rose-300">Tanggal akhir harus sama atau setelah tanggal awal.</p>}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            ['Order Dipick', report.totals.pickOrders],
            ['Pcs Dipick', report.totals.pickPcs],
            ['Order Dipack', report.totals.packOrders],
            ['Pcs Dipack', report.totals.packPcs],
            ['Outbound Langsung', report.totals.directOrders],
          ].map(([label, value]) => (
            <div key={label as string} className="rounded-lg border border-slate-800 bg-slate-900/50 p-3">
              <div className="text-[10px] uppercase font-bold text-slate-400">{label}</div>
              <div className="text-xl font-black text-white font-mono">{Number(value).toLocaleString('id-ID')}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-[#11141B] rounded-xl border border-slate-800 overflow-x-auto">
        {report.rows.length === 0 ? (
          <p className="p-10 text-center text-xs text-slate-400">Belum ada aktivitas picking/packing pada periode ini.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="bg-slate-900/80 text-slate-400 text-[10px] uppercase">
              <tr>
                <th className="p-3 text-left">Nama</th>
                <th className="p-3 text-right">Order Dipick</th>
                <th className="p-3 text-right">Pcs Dipick</th>
                <th className="p-3 text-right">Order Dipack</th>
                <th className="p-3 text-right">Pcs Dipack</th>
                <th className="p-3 text-right" title="Order yang langsung diselesaikan tanpa picking/packing">Langsung</th>
                <th className="p-3 text-left">Aktif Pertama – Terakhir</th>
                <th className="p-3 text-right" title="Jumlah per hari dari aktivitas pertama sampai terakhir">Rentang Aktif</th>
                <th className="p-3 text-right" title="(Pcs dipick + dipack) per jam rentang aktif; perkiraan">Pcs/Jam*</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map(r => (
                <tr key={r.key} className="border-t border-slate-800/70">
                  <td className="p-3 font-bold text-slate-100">{r.name}</td>
                  <td className="p-3 text-right font-mono">{r.pickOrders.toLocaleString('id-ID')}</td>
                  <td className="p-3 text-right font-mono text-emerald-300">{r.pickPcs.toLocaleString('id-ID')}</td>
                  <td className="p-3 text-right font-mono">{r.packOrders.toLocaleString('id-ID')}</td>
                  <td className="p-3 text-right font-mono text-sky-300">{r.packPcs.toLocaleString('id-ID')}</td>
                  <td className="p-3 text-right font-mono text-slate-400">{r.directOrders || '-'}</td>
                  <td className="p-3 text-slate-400 whitespace-nowrap">{fmtTime(r.firstAt)} – {fmtTime(r.lastAt)}</td>
                  <td className="p-3 text-right text-slate-300 whitespace-nowrap">{r.activeMinutes ? fmtDuration(r.activeMinutes) : '-'}</td>
                  <td className="p-3 text-right font-mono font-bold text-white">{r.pcsPerHour ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-[10px] text-slate-500">
        * Pcs/Jam adalah perkiraan: WMS hanya mencatat waktu selesai picking/packing, bukan jam istirahat. Rentang aktif dihitung per hari dari aktivitas pertama sampai terakhir; ditampilkan bila minimal 15 menit.
      </p>
    </div>
  );
}
