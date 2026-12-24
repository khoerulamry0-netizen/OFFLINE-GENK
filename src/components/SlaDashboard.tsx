import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { AlertTriangle, CheckCircle, Clock, FileSpreadsheet, Gauge, Settings } from 'lucide-react';
import { collection, db, doc, getActiveBranch, onSnapshot, setDoc } from '../supabase';
import type { OutboundItem, UserAccount } from '../types';
import { addDays, formatIsoDate, wibDate } from '../utils/shipments';
import {
  DEFAULT_SLA_SETTINGS, SLA_SETTINGS_ID, computeSlaDashboard, formatDays, formatHours, normalizeSlaSettings,
  type SlaSettings, type StageResult, type StageSummary, type WorkSummary,
} from '../utils/slaDashboard';
import ModalFrame from './ModalFrame';

const card = 'rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm';
const button = 'flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50';
const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal text-slate-900';
const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const number = (value: number | null, digits = 0) => (value === null ? '-' : value.toLocaleString('id-ID', { maximumFractionDigits: digits }));
const clock = (iso: string) => (iso ? new Date(iso).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-');

function StageCell({ result, format }: { result: StageResult; format: (n: number) => string }) {
  const [Icon, label, tone] = result.status === 'LATE' ? [AlertTriangle, 'Terlambat', 'text-red-700'] : result.status === 'ON_TIME' ? [CheckCircle, 'Tepat waktu', 'text-emerald-700'] : [Clock, result.done ? 'Selesai' : 'Berjalan', 'text-slate-500'];
  return <td className="p-2 whitespace-nowrap"><div className="flex items-center gap-1"><Icon className={`h-4 w-4 ${tone}`} aria-hidden />{label}</div><div className="text-xs text-slate-500">{format(result.value)}{result.done ? '' : ' berjalan'}</div></td>;
}

function SlaTile({ title, summary, target, format }: { title: string; summary: StageSummary; target: string; format: (n: number) => string }) {
  return (
    <div className={card}>
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-1 text-3xl font-bold">{summary.percent === null ? '-' : `${summary.percent}%`}</p>
      <p className="text-xs text-slate-500">{target ? `tepat waktu, target ${target}` : 'Target belum diisi'}</p>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <div><dt className="text-slate-500">Tepat waktu</dt><dd className="text-sm font-semibold">{target ? summary.onTime : '-'}</dd></div>
        <div><dt className="text-slate-500">Terlambat</dt><dd className="text-sm font-semibold">{target ? summary.late : '-'}</dd></div>
        <div><dt className="text-slate-500">Berjalan</dt><dd className="text-sm font-semibold">{summary.running}</dd></div>
      </dl>
      <p className="mt-2 text-xs text-slate-500">Rata-rata {summary.average === null ? '-' : format(summary.average)} dari {summary.done} order selesai</p>
    </div>
  );
}

function RateTile({ title, value, unit, work }: { title: string; value: number | null; unit: string; work: WorkSummary }) {
  return (
    <div className={card}>
      <p className="text-sm font-semibold">{title}</p>
      <p className="mt-1 text-3xl font-bold">{number(value, value !== null && value < 10 ? 1 : 0)}</p>
      <p className="text-xs text-slate-500">{unit} per jam kerja orang</p>
      <p className="mt-2 text-xs text-slate-500">{number(work.orders)} order, {number(work.sku)} SKU, {number(work.pcs)} pcs dalam {formatHours(work.hours)}</p>
    </div>
  );
}

export default function SlaDashboard({ orderHistory, currentUser }: { orderHistory: OutboundItem[]; currentUser: UserAccount | null }) {
  const branch = getActiveBranch();
  const isAdmin = currentUser?.role === 'Administrator' || currentUser?.role === 'Admin';
  const [now, setNow] = useState(() => new Date());
  const today = wibDate(now);
  const [preset, setPreset] = useState<'today' | '7d' | '30d' | 'custom'>('7d');
  const [custom, setCustom] = useState({ from: addDays(today, -6), to: today });
  const [settings, setSettings] = useState<SlaSettings>(DEFAULT_SLA_SETTINGS);
  const [form, setForm] = useState<SlaSettings | null>(null);
  const [measure, setMeasure] = useState<'Pcs' | 'Sku'>('Pcs');
  const [lateOnly, setLateOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');

  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(timer); }, []);
  useEffect(() => onSnapshot(collection(db, 'settings'), snapshot => {
    let found: unknown = null;
    snapshot.forEach(d => { if (d.id === SLA_SETTINGS_ID) found = d.data(); });
    setSettings(normalizeSlaSettings(found));
  }, error => setFailure('Target SLA gagal dimuat: ' + (error as Error).message)), []);

  const range = preset === 'custom' ? custom : { from: addDays(today, preset === 'today' ? 0 : preset === '7d' ? -6 : -29), to: today };
  const invalid = !range.from || !range.to || range.from > range.to;
  const data = useMemo(() => computeSlaDashboard(orderHistory, { from: range.from, to: range.to, settings, now }), [orderHistory, range.from, range.to, settings, now]);
  const list = lateOnly ? data.orders.filter(o => [o.ready, o.shipped, o.delivered].some(s => s.status === 'LATE')) : data.orders;
  const active = data.hourly.filter(h => h.pickPcs || h.packPcs).map(h => h.hour);
  const chart = active.length ? data.hourly.slice(Math.min(...active), Math.max(...active) + 1).map(h => ({ jam: `${String(h.hour).padStart(2, '0')}.00`, Picking: h[`pick${measure}`], Packing: h[`pack${measure}`] })) : [];
  const unit = measure === 'Pcs' ? 'pcs' : 'SKU';

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!form || busy) return;
    if (form.workOnly && !(form.workStart < form.workEnd)) { setFailure('Jam selesai harus setelah jam mulai.'); return; }
    if (form.workOnly && !form.workDays.length) { setFailure('Pilih minimal satu hari kerja.'); return; }
    setBusy(true); setFailure('');
    try { await setDoc(doc(db, 'settings', SLA_SETTINGS_ID), { id: SLA_SETTINGS_ID, type: 'SLA_TARGETS', ...normalizeSlaSettings(form) }); setForm(null); }
    catch (e) { setFailure((e as Error).message || 'Target SLA gagal disimpan.'); }
    finally { setBusy(false); }
  };

  const exportExcel = () => {
    const book = XLSX.utils.book_new();
    const add = (rows: Record<string, unknown>[], name: string) => XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), name);
    const round = (n: number | null) => (n === null ? '' : Math.round(n * 100) / 100);
    const status = (r: StageResult) => (r.status === 'LATE' ? 'Terlambat' : r.status === 'ON_TIME' ? 'Tepat waktu' : r.done ? 'Selesai' : 'Berjalan');
    add(([['Pick sampai siap kirim (jam)', data.ready, settings.readyHours], ['Pick sampai dikirim (jam)', data.shipped, settings.shippedHours], ['Pick sampai diterima (hari)', data.delivered, settings.deliveredDays]] as const)
      .map(([name, s, target]) => ({ 'Periode': `${formatIsoDate(range.from)} - ${formatIsoDate(range.to)}`, 'SLA': name, 'Target': target ?? '', 'Tepat Waktu': s.onTime, 'Terlambat': s.late, 'Berjalan': s.running, '% Tepat Waktu': s.percent ?? '', 'Rata-rata': round(s.average) })), 'Ringkasan SLA');
    add(data.people.map(p => ({ 'Nama': p.name, 'Order Pick': p.pick.orders, 'SKU Pick': p.pick.sku, 'Pcs Pick': p.pick.pcs, 'Jam Pick': round(p.pick.hours), 'Pcs/Jam Pick': round(p.pick.pcsPerHour), 'SKU/Jam Pick': round(p.pick.skuPerHour), 'Order Pack': p.pack.orders, 'SKU Pack': p.pack.sku, 'Pcs Pack': p.pack.pcs, 'Jam Pack': round(p.pack.hours), 'Pcs/Jam Pack': round(p.pack.pcsPerHour), 'SKU/Jam Pack': round(p.pack.skuPerHour) })), 'Produktivitas');
    add(data.hourly.filter(h => h.pickPcs || h.packPcs).map(h => ({ 'Jam': `${h.hour}.00`, 'Pcs Pick': h.pickPcs, 'SKU Pick': h.pickSku, 'Pcs Pack': h.packPcs, 'SKU Pack': h.packSku })), 'Per Jam');
    add(data.logistics.map(l => ({ 'Logistik': l.name, 'Target SLA (hari)': l.slaDays ?? '', 'Dikirim': l.shipped, 'Diterima': l.delivered, 'Tepat Waktu': l.onTime, 'Terlambat': l.late, 'Berjalan': l.running, 'Rata-rata (hari)': round(l.averageDays), '% Tepat Waktu': l.percent ?? '' })), 'SLA Logistik');
    add(data.orders.map(o => ({ 'No Order': o.orderNumber, 'Customer': o.customerName, 'Mulai Pick': clock(o.pickStart), 'Selesai Pick': clock(o.pickEnd), 'Mulai Pack': clock(o.packStart), 'Siap Kirim': clock(o.readyAt), 'Dikirim': clock(o.shippedAt), 'Diterima': formatIsoDate(o.deliveredDate), 'Jam ke Siap Kirim': round(o.ready.value), 'Hasil Siap Kirim': status(o.ready), 'Jam ke Dikirim': round(o.shipped.value), 'Hasil Dikirim': status(o.shipped), 'Hari ke Diterima': round(o.delivered.value), 'Hasil Diterima': status(o.delivered) })), 'Per Order');
    XLSX.writeFile(book, `SLA_Produktivitas_${branch}_${range.from}_sd_${range.to}.xlsx`);
  };

  return (
    <div className="sla-dashboard space-y-4">
      <style>{`.sla-dashboard{--viz-surface:#fff;--viz-pick:#257de0;--viz-pack:#f47230;--viz-ink:#565b62;--viz-grid:#e3e3dd}
        :root[data-theme="dark"] .sla-dashboard{--viz-surface:#1a1d20;--viz-pick:#338ced;--viz-pack:#e76624;--viz-ink:#a9adb3;--viz-grid:#33383e}`}</style>
      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold"><Gauge className="h-5 w-5" /> SLA & Produktivitas ({branch})</h2>
            <p className="text-xs text-slate-500">Waktu dihitung {settings.workOnly ? `pada jam kerja ${settings.workStart} sampai ${settings.workEnd} WIB, ${settings.workDays.map(d => DAYS[d]).join(', ')}` : '24 jam'}. SLA diterima dan SLA logistik dihitung dalam hari kalender.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {isAdmin && <button type="button" onClick={() => { setFailure(''); setForm(settings); }} className={button}><Settings className="h-4 w-4" /> Atur Target</button>}
            <button type="button" disabled={invalid} onClick={exportExcel} className={button}><FileSpreadsheet className="h-4 w-4" /> Export Excel</button>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {([['today', 'Hari Ini'], ['7d', '7 Hari'], ['30d', '30 Hari'], ['custom', 'Pilih Tanggal']] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={preset === id} onClick={() => setPreset(id)} className={button + (preset === id ? ' wms-solid' : '')}>{label}</button>)}
          {preset === 'custom' && <>
            <input type="date" aria-label="Dari tanggal" value={custom.from} max={today} onChange={e => setCustom({ ...custom, from: e.target.value })} className="rounded-lg border border-slate-300 bg-white p-2 text-sm" />
            <span className="text-sm">sampai</span>
            <input type="date" aria-label="Sampai tanggal" value={custom.to} max={today} onChange={e => setCustom({ ...custom, to: e.target.value })} className="rounded-lg border border-slate-300 bg-white p-2 text-sm" />
          </>}
        </div>
        {invalid && <p role="alert" className="mt-2 text-sm text-red-700">Tanggal akhir harus sama atau setelah tanggal awal.</p>}
        {failure && !form && <p role="alert" className="mt-2 text-sm text-red-700">{failure}</p>}
        {data.withoutStart > 0 && <p className="mt-2 text-xs text-slate-500">{data.withoutStart} order tidak masuk SLA karena waktu mulai picking-nya tidak tercatat.</p>}
      </section>

      <div className="grid gap-4 md:grid-cols-3">
        <SlaTile title="Pick sampai siap kirim" summary={data.ready} target={settings.readyHours ? formatHours(settings.readyHours) : ''} format={formatHours} />
        <SlaTile title="Pick sampai dikirim" summary={data.shipped} target={settings.shippedHours ? formatHours(settings.shippedHours) : ''} format={formatHours} />
        <SlaTile title="Pick sampai diterima" summary={data.delivered} target={settings.deliveredDays ? formatDays(settings.deliveredDays) : ''} format={formatDays} />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <RateTile title="Picking per qty" value={data.pick.pcsPerHour} unit="pcs" work={data.pick} />
        <RateTile title="Picking per SKU" value={data.pick.skuPerHour} unit="SKU" work={data.pick} />
        <RateTile title="Packing per qty" value={data.pack.pcsPerHour} unit="pcs" work={data.pack} />
        <RateTile title="Packing per SKU" value={data.pack.skuPerHour} unit="SKU" work={data.pack} />
      </div>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">Hasil picking dan packing per jam ({unit})</h3>
          <div className="flex gap-2">{(['Pcs', 'Sku'] as const).map(id => <button key={id} type="button" aria-pressed={measure === id} onClick={() => setMeasure(id)} className={button + (measure === id ? ' wms-solid' : '')}>{id === 'Pcs' ? 'Qty' : 'SKU'}</button>)}</div>
        </div>
        <p className="text-xs text-slate-500">Total periode, dikelompokkan menurut jam selesai (WIB).</p>
        {chart.length ? (
          <div className="mt-3 h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chart} barGap={2} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="var(--viz-grid)" />
                <XAxis dataKey="jam" tick={{ fill: 'var(--viz-ink)', fontSize: 12 }} tickLine={false} axisLine={{ stroke: 'var(--viz-grid)' }} />
                <YAxis allowDecimals={false} tickFormatter={v => number(v)} tick={{ fill: 'var(--viz-ink)', fontSize: 12 }} tickLine={false} axisLine={false} width={56} />
                <Tooltip cursor={{ fill: 'var(--viz-grid)', opacity: 0.4 }} formatter={value => `${number(Number(value))} ${unit}`} contentStyle={{ background: 'var(--viz-surface)', borderColor: 'var(--viz-grid)' }} itemStyle={{ color: 'var(--viz-ink)' }} labelStyle={{ color: 'var(--viz-ink)' }} />
                <Legend itemSorter={null} formatter={value => <span style={{ color: 'var(--viz-ink)' }}>{value}</span>} />
                <Bar dataKey="Picking" fill="var(--viz-pick)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="Packing" fill="var(--viz-pack)" maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : <p className="p-6 text-center text-sm text-slate-500">Belum ada picking atau packing pada periode ini.</p>}
        {chart.length > 0 && <details className="mt-2 text-sm"><summary className="cursor-pointer font-semibold">Lihat sebagai tabel</summary>
          <table className="mt-2 text-left text-sm"><thead><tr className="border-b text-xs text-slate-500"><th className="p-2">Jam</th><th className="p-2">Picking ({unit})</th><th className="p-2">Packing ({unit})</th></tr></thead><tbody>{chart.map(r => <tr key={r.jam} className="border-b"><td className="p-2">{r.jam}</td><td className="p-2">{number(r.Picking)}</td><td className="p-2">{number(r.Packing)}</td></tr>)}</tbody></table></details>}
      </section>

      <section className={card + ' overflow-x-auto'}>
        <h3 className="font-bold">Produktivitas per orang</h3>
        <table className="mt-2 w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Nama</th><th className="p-2">Picking</th><th className="p-2">Pcs/jam</th><th className="p-2">SKU/jam</th><th className="p-2">Packing</th><th className="p-2">Pcs/jam</th><th className="p-2">SKU/jam</th></tr></thead>
          <tbody>
            {data.people.map(p => <tr key={p.name} className="border-b"><td className="p-2 font-semibold">{p.name}</td>{[p.pick, p.pack].map((w, i) => <React.Fragment key={i}><td className="p-2">{w.orders ? <>{number(w.pcs)} pcs, {number(w.sku)} SKU<div className="text-xs text-slate-500">{w.orders} order, {formatHours(w.hours)}</div></> : '-'}</td><td className="p-2">{number(w.pcsPerHour)}</td><td className="p-2">{number(w.skuPerHour, 1)}</td></React.Fragment>)}</tr>)}
            {!data.people.length && <tr><td colSpan={7} className="p-6 text-center text-slate-500">Belum ada data.</td></tr>}
          </tbody>
        </table>
      </section>

      <section className={card + ' overflow-x-auto'}>
        <h3 className="font-bold">SLA logistik (last mile)</h3>
        <p className="text-xs text-slate-500">Order yang dikirim pada periode ini, dari tanggal kirim sampai diterima customer.</p>
        <table className="mt-2 w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Logistik</th><th className="p-2">Target</th><th className="p-2">Dikirim</th><th className="p-2">Diterima</th><th className="p-2">Tepat waktu</th><th className="p-2">Terlambat</th><th className="p-2">Rata-rata</th><th className="p-2">% tepat waktu</th></tr></thead>
          <tbody>
            {data.logistics.map(l => <tr key={l.name} className="border-b"><td className="p-2 font-semibold">{l.name}</td><td className="p-2">{l.slaDays ? formatDays(l.slaDays) : '-'}</td><td className="p-2">{l.shipped}</td><td className="p-2">{l.delivered}</td><td className="p-2">{l.onTime}</td><td className="p-2">{l.late}</td><td className="p-2">{l.averageDays === null ? '-' : formatDays(l.averageDays)}</td><td className="p-2 font-semibold">{l.percent === null ? '-' : `${l.percent}%`}</td></tr>)}
            {!data.logistics.length && <tr><td colSpan={8} className="p-6 text-center text-slate-500">Belum ada order yang dikirim pada periode ini.</td></tr>}
          </tbody>
        </table>
      </section>

      <section className={card + ' overflow-x-auto'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">Rincian per order ({list.length})</h3>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={lateOnly} onChange={e => setLateOnly(e.target.checked)} /> Hanya yang terlambat</label>
        </div>
        <table className="mt-2 w-full text-left text-sm">
          <thead><tr className="border-b text-xs uppercase text-slate-500"><th className="p-2">Order</th><th className="p-2">Mulai pick</th><th className="p-2">Siap kirim</th><th className="p-2">Dikirim</th><th className="p-2">Diterima</th></tr></thead>
          <tbody>
            {list.slice(0, 200).map(o => <tr key={o.ref} className="border-b align-top"><td className="p-2"><b>{o.orderNumber}</b><div className="text-xs text-slate-500">{o.customerName || '-'}</div></td><td className="p-2 whitespace-nowrap">{clock(o.pickStart)}</td><StageCell result={o.ready} format={formatHours} /><StageCell result={o.shipped} format={formatHours} /><StageCell result={o.delivered} format={formatDays} /></tr>)}
            {!list.length && <tr><td colSpan={5} className="p-6 text-center text-slate-500">{lateOnly ? 'Tidak ada order yang terlambat.' : 'Belum ada order pada periode ini.'}</td></tr>}
          </tbody>
        </table>
        {list.length > 200 && <p className="mt-2 text-xs text-slate-500">Menampilkan 200 order terbaru. Semua order ada di Export Excel.</p>}
      </section>

      {form && (
        <ModalFrame titleId="sla-settings-title" onClose={() => { if (!busy) setForm(null); }}>
          <form onSubmit={save} className="space-y-3 rounded-xl bg-white p-5 text-slate-900">
            <h3 id="sla-settings-title" className="text-lg font-bold">Atur Target SLA ({branch})</h3>
            {([['readyHours', 'Pick sampai siap kirim (jam)', 0.5], ['shippedHours', 'Pick sampai dikirim (jam)', 0.5], ['deliveredDays', 'Pick sampai diterima (hari kalender)', 1]] as const).map(([key, label, step]) => (
              <label key={key} className="block text-xs font-bold">{label}<input type="number" min={step} max={1000} step={step} value={form[key] ?? ''} onChange={e => setForm({ ...form, [key]: e.target.value ? Number(e.target.value) : null })} placeholder="Kosongkan jika belum ada target" className={field} /></label>
            ))}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.workOnly} onChange={e => setForm({ ...form, workOnly: e.target.checked })} /> Hitung jam kerja saja</label>
            {form.workOnly && <>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs font-bold">Jam mulai (WIB)<input required type="time" value={form.workStart} onChange={e => setForm({ ...form, workStart: e.target.value })} className={field} /></label>
                <label className="text-xs font-bold">Jam selesai (WIB)<input required type="time" value={form.workEnd} onChange={e => setForm({ ...form, workEnd: e.target.value })} className={field} /></label>
              </div>
              <fieldset className="flex flex-wrap gap-3 text-sm"><legend className="text-xs font-bold">Hari kerja</legend>{DAYS.map((name, day) => <label key={name} className="flex items-center gap-1"><input type="checkbox" checked={form.workDays.includes(day)} onChange={() => setForm({ ...form, workDays: form.workDays.includes(day) ? form.workDays.filter(d => d !== day) : [...form.workDays, day].sort() })} />{name}</label>)}</fieldset>
            </>}
            {failure && <p role="alert" className="text-sm text-red-700">{failure}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" data-modal-close disabled={busy} onClick={() => setForm(null)} className={button}>Batal</button>
              <button type="submit" disabled={busy} className={button + ' wms-solid'}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
            </div>
          </form>
        </ModalFrame>
      )}
    </div>
  );
}
