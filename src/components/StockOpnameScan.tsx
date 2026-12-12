import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { supabase, getActiveBranch } from '../supabase';
import type { CatalogItem, StockItem, UserAccount, Warehouse } from '../types';
import BarcodeScannerModal from './BarcodeScannerModal';
import { readAllRows } from '../utils/readAllRows';
import { readWorkbookMatrices } from '../utils/excelSheets';
import {
  buildWmsReference, lookupSoItem, parseErpReferenceSheet, reconcileStockOpname, searchSoItems, stockOpnameReportSheets, stockOpnameStats,
  type SoCount, type SoReference, type SoReferenceInput, type SoRow, type SoSession, type SoZone,
} from '../utils/stockOpnameScan';

type Props = { currentUser: UserAccount | null; stock: StockItem[]; catalog: CatalogItem[]; warehouses: Warehouse[] };
type Tab = 'scan' | 'reconcile' | 'admin';
type BatchRow = { id: string; batchCode: string; expiredIso: string; cartons: string; inners: string; loose: string };
type Item = { skuId: string; skuName: string; barcode: string; unregistered: boolean };
type QueueEntry = { sessionId: string; rows: any[]; label: string };

const field = 'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100';
const btn = 'rounded-lg border border-slate-600 px-3 py-2 text-sm font-bold disabled:opacity-50';
const primary = 'rounded-lg bg-emerald-500 px-3 py-2 text-sm font-extrabold text-slate-950 disabled:opacity-50';
const card = 'rounded-2xl border border-slate-700 bg-slate-900 p-4 space-y-3';
const statusLabel: Record<string, string> = { OPEN: 'OPEN', RECOUNT: 'RECOUNT (Count 2)', CLOSED: 'CLOSED' };
const newRow = (): BatchRow => ({ id: crypto.randomUUID(), batchCode: '', expiredIso: '', cartons: '', inners: '', loose: '' });
const isoToDmy = (iso: string) => (iso ? iso.split('-').reverse().join('/') : '');
const int = (v: string) => (v.trim() === '' ? 0 : Math.floor(Number(v)));
const pct = (v: number) => (v * 100).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + '%';

export default function StockOpnameScan({ currentUser, stock, catalog, warehouses }: Props) {
  const branch = getActiveBranch();
  const role = currentUser?.role || '';
  const isAdmin = role === 'Administrator' || role === 'Admin';
  const canCount = isAdmin || role === 'Operator Opname';
  const canSeeReference = isAdmin || role === 'Viewer';
  const tabs: Tab[] = [...(canCount ? ['scan' as Tab] : []), ...(canSeeReference ? ['reconcile' as Tab] : []), ...(isAdmin ? ['admin' as Tab] : [])];
  const [tab, setTab] = useState<Tab>(tabs[0] || 'reconcile');
  const [sessions, setSessions] = useState<SoSession[]>([]);
  const [sessionId, setSessionId] = useState(() => localStorage.getItem('wms_so_session_' + branch) || '');
  const [counts, setCounts] = useState<SoCount[]>([]);
  const [reference, setReference] = useState<SoReference[]>([]);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const session = sessions.find(s => s.id === sessionId);
  const warehouseList = useMemo(() => {
    const ids = new Map<string, string>([['WH-CENTRAL', 'Gudang Pusat']]);
    for (const w of warehouses) ids.set(w.id, w.name || w.id);
    return [...ids].map(([id, name]) => ({ id, name }));
  }, [warehouses]);

  const loadSessions = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase.from('so_sessions').select('*').eq('branch_id', branch).order('created_at', { ascending: false }).limit(100);
    if (!alive.current) return;
    if (error) { setError('Gagal memuat sesi Stock Opname: ' + error.message); return; }
    setSessions((data || []) as SoSession[]);
  }, [branch]);

  const loadSessionData = useCallback(async (id: string) => {
    if (!supabase || !id) { setCounts([]); setReference([]); return; }
    try {
      const [c, r] = await Promise.all([
        readAllRows<SoCount>(() => supabase!.from('so_counts').select('*').eq('session_id', id) as any, 'id', () => alive.current, 1000),
        canSeeReference ? (async () => {
          const all: SoReference[] = [];
          for (let from = 0; ; from += 1000) {
            const { data, error } = await supabase!.from('so_reference').select('*').eq('session_id', id).order('warehouse_id').order('sku_id').range(from, from + 999);
            if (error) throw error;
            all.push(...((data || []) as SoReference[]));
            if (!data || data.length < 1000) return all;
          }
        })() : Promise.resolve([]),
      ]);
      if (!alive.current) return;
      setCounts(c); setReference(r as SoReference[]);
    } catch (e: any) { if (alive.current) setError('Gagal memuat data sesi: ' + (e?.message || e)); }
  }, [canSeeReference]);

  useEffect(() => { alive.current = true; void loadSessions(); return () => { alive.current = false; }; }, [loadSessions]);
  useEffect(() => { localStorage.setItem('wms_so_session_' + branch, sessionId); void loadSessionData(sessionId); }, [sessionId, branch, loadSessionData]);
  useEffect(() => {
    if (!sessionId) return;
    const t = window.setInterval(() => { if (!document.hidden) { void loadSessionData(sessionId); void loadSessions(); } }, 20000);
    return () => clearInterval(t);
  }, [sessionId, loadSessionData, loadSessions]);
  useEffect(() => { if (!sessionId && sessions.length) setSessionId((sessions.find(s => s.status !== 'CLOSED') || sessions[0]).id); }, [sessions, sessionId]);

  const sessionPicker = (onlyActive: boolean) => (
    <label className="block text-sm">Sesi Stock Opname
      <select aria-label="Pilih Sesi Stock Opname" className={field} value={sessionId} onChange={e => setSessionId(e.target.value)}>
        <option value="">Pilih sesi</option>
        {sessions.filter(s => !onlyActive || s.status !== 'CLOSED').map(s => <option key={s.id} value={s.id}>{s.name} · {statusLabel[s.status]}</option>)}
      </select>
    </label>
  );

  return (
    <section className="space-y-4 text-slate-100" aria-label="Stock Opname Scan">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-extrabold">Stock Opname Scan</h2>
          <p className="text-sm text-slate-400">Cabang {branch} · Sesi SO → scan rak → scan SKU (blind count, multi-batch) → rekonsiliasi & ekspor Excel.</p>
        </div>
        <div role="tablist" className="flex gap-2">
          {tabs.map(t => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={tab === t ? primary : btn}>
            {t === 'scan' ? 'Scan Gudang' : t === 'reconcile' ? 'Rekonsiliasi' : 'Admin Setup'}</button>)}
        </div>
      </div>
      {error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300 whitespace-pre-line">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</p>}
      {tab === 'scan' && canCount && <ScanTab {...{ branch, currentUser, stock, catalog, warehouseList, sessions, session, sessionPicker, counts, setError, setNotice, reload: () => loadSessionData(sessionId) }} />}
      {tab === 'reconcile' && canSeeReference && <ReconcileTab {...{ session, sessionPicker, counts, reference, warehouseList, branch }} />}
      {tab === 'admin' && isAdmin && <AdminTab {...{ branch, stock, catalog, warehouseList, sessions, sessionId, setSessionId, reference, counts, busy, setBusy, setError, setNotice, reloadSessions: loadSessions, reloadData: () => loadSessionData(sessionId) }} />}
    </section>
  );
}

/* ----------------------------- Scan Gudang ----------------------------- */
function ScanTab({ branch, currentUser, stock, catalog, warehouseList, session, sessionPicker, counts, setError, setNotice, reload }: {
  branch: string; currentUser: UserAccount | null; stock: StockItem[]; catalog: CatalogItem[]; warehouseList: Array<{ id: string; name: string }>;
  sessions: SoSession[]; session?: SoSession; sessionPicker: (onlyActive: boolean) => React.ReactNode; counts: SoCount[];
  setError: (v: string) => void; setNotice: (v: string) => void; reload: () => Promise<void>;
}) {
  const prefsKey = 'wms_so_prefs_' + branch;
  const prefs = (() => { try { return JSON.parse(localStorage.getItem(prefsKey) || '{}'); } catch { return {}; } })();
  const [started, setStarted] = useState<boolean>(!!prefs.started);
  const [warehouseId, setWarehouseId] = useState<string>(prefs.warehouseId || 'WH-CENTRAL');
  const [zone, setZone] = useState<SoZone>(prefs.zone || 'BESAR');
  const [round, setRound] = useState<1 | 2>(prefs.round === 2 ? 2 : 1);
  const [rackInput, setRackInput] = useState(''), [rack, setRack] = useState<string>(prefs.rack || '');
  const [skuInput, setSkuInput] = useState(''), [item, setItem] = useState<Item | null>(null), [notFound, setNotFound] = useState('');
  const [ppc, setPpc] = useState(''), [ppi, setPpi] = useState(''), [showInner, setShowInner] = useState(false), [editRatio, setEditRatio] = useState(false);
  const [rows, setRows] = useState<BatchRow[]>([newRow()]);
  const [saving, setSaving] = useState(false);
  const [scanner, setScanner] = useState<null | 'rack' | 'sku' | number>(null);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const queueKey = 'wms_so_queue_' + branch;
  const [queue, setQueue] = useState<QueueEntry[]>(() => { try { return JSON.parse(localStorage.getItem(queueKey) || '[]'); } catch { return []; } });
  const skuRef = useRef<HTMLInputElement>(null), rackRef = useRef<HTMLInputElement>(null);

  useEffect(() => { localStorage.setItem(prefsKey, JSON.stringify({ started, warehouseId, zone, round, rack })); }, [prefsKey, started, warehouseId, zone, round, rack]);
  useEffect(() => { localStorage.setItem(queueKey, JSON.stringify(queue)); }, [queueKey, queue]);
  useEffect(() => { const on = () => setOnline(true), off = () => setOnline(false); window.addEventListener('online', on); window.addEventListener('offline', off); return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); }; }, []);
  useEffect(() => { if (session?.status === 'RECOUNT') setRound(2); }, [session?.status]);

  const knownRacks = useMemo(() => [...new Set(stock.filter(s => (s.warehouseId || 'WH-CENTRAL') === warehouseId).map(s => String(s.location || '').toUpperCase()).filter(Boolean))].sort(), [stock, warehouseId]);
  const mine = useMemo(() => counts.filter(c => c.counter_id === currentUser?.id).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 5), [counts, currentUser?.id]);
  const suggestions = useMemo(() => (item ? [] : searchSoItems(skuInput, catalog)), [skuInput, catalog, item]);

  if (!started || !session || session.status === 'CLOSED') {
    return <div className={card + ' max-w-2xl'}>
      <h3 className="text-lg font-extrabold">Masuk Sesi Scan</h3>
      <p className="text-sm text-slate-400">Petugas: <b>{currentUser?.fullName || currentUser?.username}</b>. Stok sistem disembunyikan agar hasil hitung objektif (blind count).</p>
      {sessionPicker(true)}
      {session?.status === 'CLOSED' && <p className="text-sm text-amber-300">Sesi ini sudah CLOSED. Pilih sesi lain.</p>}
      <label className="block text-sm">Gudang (kanal)
        <select className={field} value={warehouseId} onChange={e => { setWarehouseId(e.target.value); setRack(''); }}>
          {warehouseList.map(w => <option key={w.id} value={w.id}>{w.id} — {w.name}</option>)}
        </select>
      </label>
      <fieldset className="grid grid-cols-2 gap-2"><legend className="mb-1 text-sm">Zona Penyimpanan</legend>
        {([['BESAR', 'Gudang Besar', 'Karton / Inner / Loose'], ['KECIL', 'Gudang Kecil', 'Inner / Eceran (Pcs)']] as const).map(([z, t, s]) =>
          <button type="button" key={z} onClick={() => setZone(z)} className={'rounded-xl border p-3 text-left ' + (zone === z ? 'border-emerald-400 bg-emerald-500/10' : 'border-slate-700')}><b>{t}</b><div className="text-xs text-slate-400">{s}</div></button>)}
      </fieldset>
      <fieldset className="grid grid-cols-2 gap-2"><legend className="mb-1 text-sm">Putaran Hitung</legend>
        {([[1, 'Count 1', 'Hitung Awal'], [2, 'Count 2', 'Recount']] as const).map(([r, t, s]) =>
          <button type="button" key={r} onClick={() => setRound(r)} className={'rounded-xl border p-3 text-left ' + (round === r ? 'border-emerald-400 bg-emerald-500/10' : 'border-slate-700')}><b>{t}</b><div className="text-xs text-slate-400">{s}</div></button>)}
      </fieldset>
      <button className={primary + ' w-full py-3'} disabled={!session || session.status === 'CLOSED'} onClick={() => { setStarted(true); setTimeout(() => rackRef.current?.focus(), 50); }}>Masuk Sesi Scan</button>
      <ul className="list-disc space-y-1 pl-5 text-xs text-slate-400">
        <li><b>Blind Count & Multi-Batch:</b> stok sistem disembunyikan. Satu SKU bisa diisi beberapa batch sekaligus dalam satu simpan.</li>
        <li><b>Recount (Count 2):</b> jika SKU dihitung ulang di Count 2, rekonsiliasi memakai total Count 2 tanpa menghapus jejak Count 1.</li>
        <li><b>Offline:</b> jika koneksi putus, hasil simpan masuk antrean di perangkat dan bisa disinkronkan nanti.</li>
      </ul>
    </div>;
  }

  const lockRack = (value: string) => {
    const v = value.trim().toUpperCase();
    if (!v) { setError('Scan atau ketik kode rak terlebih dahulu sebelum menghitung barang.'); return; }
    if (knownRacks.length && !knownRacks.includes(v) && !window.confirm('Rak ' + v + ' belum ada di stok ' + warehouseId + '. Tetap pakai rak ini?')) return;
    setRack(v); setRackInput(''); setError(''); setTimeout(() => skuRef.current?.focus(), 50);
  };
  const chooseItem = (found: { skuId: string; skuName: string; barcode: string; pcsPerCarton: number; pcsPerInner: number }) => {
    setItem({ skuId: found.skuId, skuName: found.skuName, barcode: found.barcode, unregistered: false });
    setPpc(found.pcsPerCarton ? String(found.pcsPerCarton) : ''); setPpi(found.pcsPerInner ? String(found.pcsPerInner) : '');
    setShowInner(false); setNotFound(''); setSkuInput(''); setRows([newRow()]);
  };
  const findSku = (value: string) => {
    const found = lookupSoItem(value, catalog, stock);
    if (found) chooseItem(found); else setNotFound(value.trim());
  };
  const pcsOf = (r: BatchRow) => zone === 'BESAR' ? int(r.cartons) * int(ppc) + (showInner ? int(r.inners) * int(ppi) : 0) + int(r.loose) : int(r.loose);
  const total = rows.reduce((s, r) => s + pcsOf(r), 0);
  const resetItem = () => { setItem(null); setRows([newRow()]); setNotFound(''); setTimeout(() => skuRef.current?.focus(), 50); };

  const send = async (entry: QueueEntry) => {
    if (!supabase) throw new Error('Server tidak tersedia');
    const { error } = await supabase.rpc('so_submit_counts', { p_session: entry.sessionId, p_rows: entry.rows });
    if (error) throw error;
  };
  const isNetworkError = (e: any) => !navigator.onLine || /fetch|network|Failed to fetch|timeout/i.test(String(e?.message || e));
  const save = async () => {
    if (!item || !session) return;
    if (session.status === 'CLOSED') { setError('Sesi SO sudah berstatus CLOSED. Input data tidak diizinkan.'); return; }
    const zeroIdx = rows.findIndex(r => pcsOf(r) <= 0);
    if (zeroIdx >= 0) { setError(`Baris batch #${zeroIdx + 1} masih 0 pcs. Isi jumlah barang atau hapus baris kosong.`); return; }
    if (zone === 'BESAR' && rows.some(r => int(r.cartons) > 0) && int(ppc) <= 0) { setError('Isi per Karton (Pcs) wajib diisi jika menghitung karton.'); return; }
    const payload = rows.map(r => ({
      id: r.id, round, zone, warehouseId, location: rack, skuId: item.skuId, barcode: item.barcode, skuName: item.skuName, unregistered: item.unregistered,
      batchCode: r.batchCode.trim(), expiredDate: isoToDmy(r.expiredIso),
      cartons: zone === 'BESAR' ? int(r.cartons) : 0, pcsPerCarton: zone === 'BESAR' ? int(ppc) : 0,
      inners: zone === 'BESAR' && showInner ? int(r.inners) : 0, pcsPerInner: zone === 'BESAR' && showInner ? int(ppi) : 0, loose: int(r.loose),
    }));
    const entry: QueueEntry = { sessionId: session.id, rows: payload, label: `${item.skuId || item.barcode} @ ${rack}` };
    setSaving(true); setError('');
    try {
      if (!navigator.onLine) throw new Error('offline');
      await send(entry);
      setNotice(`Tersimpan ${payload.length} batch (${total} pcs) di rak ${rack}.`);
      resetItem(); void reload();
    } catch (e: any) {
      if (isNetworkError(e)) {
        setQueue(q => [...q, entry]);
        setNotice(`${payload.length} batch disimpan di Antrean Offline (perangkat offline). Akan disinkronkan saat koneksi kembali.`);
        resetItem();
      } else setError('Gagal menyimpan: ' + (e?.message || e));
    } finally { setSaving(false); }
  };
  const syncQueue = async () => {
    setSaving(true); setError('');
    const left: QueueEntry[] = []; let ok = 0; let lastErr = '';
    for (const entry of queue) {
      try { await send(entry); ok += entry.rows.length; } catch (e: any) { left.push(entry); lastErr = e?.message || String(e); }
    }
    setQueue(left); setSaving(false);
    if (ok) setNotice(`Antrean offline berhasil disinkronkan (${ok} baris batch).`);
    if (left.length) setError('Sinkronisasi antrean gagal: ' + lastErr);
    void reload();
  };
  const removeCount = async (c: SoCount) => {
    if (!supabase || !window.confirm(`Hapus scan ${c.sku_id || c.barcode} (${c.qty} pcs) di rak ${c.location}?`)) return;
    const { error } = await supabase.rpc('so_delete_count', { p_id: c.id });
    if (error) setError('Gagal menghapus: ' + error.message); else { setNotice(`Scan ${c.sku_id || c.barcode} (${c.batch_code || 'tanpa batch'}) berhasil dihapus.`); void reload(); }
  };

  return <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 p-3 text-xs">
        <span className="rounded bg-sky-500/20 px-2 py-1 font-bold text-sky-300">{session.name}</span>
        <span className="rounded bg-slate-700 px-2 py-1 font-bold">{warehouseId}</span>
        <span className="rounded bg-slate-700 px-2 py-1 font-bold">{zone === 'BESAR' ? 'Gudang Besar (Karton)' : 'Gudang Kecil (Loose)'}</span>
        <span className="rounded bg-violet-500/20 px-2 py-1 font-bold text-violet-300">Count {round}</span>
        <span className={'rounded px-2 py-1 font-bold ' + (online ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300')}>{online ? 'Online' : 'Offline'}</span>
        <button className={btn + ' ml-auto'} onClick={() => { setStarted(false); setRack(''); resetItem(); }}>Ganti Zona / Keluar</button>
      </div>
      {queue.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200">
        {queue.length} transaksi ({queue.reduce((s, q) => s + q.rows.length, 0)} baris batch) tersimpan di antrean perangkat menunggu koneksi.
        <button className={btn} disabled={saving || !online} onClick={() => void syncQueue()}>{saving ? 'Menyinkronkan…' : 'Sinkronkan Antrean'}</button>
      </div>}

      <div className={card}>
        <h3 className="font-extrabold">1. Lokasi Rak Aktif</h3>
        {rack ? <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3">
          <div><div className="text-xs text-emerald-300">Rak Terkunci</div><div className="font-mono text-xl font-extrabold">{rack}</div></div>
          <button className={btn} onClick={() => { setRack(''); resetItem(); setTimeout(() => rackRef.current?.focus(), 50); }}>Ganti Rak</button>
        </div> : <form className="flex gap-2" onSubmit={e => { e.preventDefault(); lockRack(rackInput); }}>
          <input ref={rackRef} aria-label="Scan atau ketik kode rak" className={field} value={rackInput} onChange={e => setRackInput(e.target.value)} placeholder="Scan kode rak (cth: E1-01-01)" list="so-racks" autoFocus />
          <datalist id="so-racks">{knownRacks.map(r => <option key={r} value={r} />)}</datalist>
          <button type="button" className={btn} onClick={() => setScanner('rack')}>Kamera</button>
          <button className={primary}>Kunci Rak</button>
        </form>}
      </div>

      <div className={card + (rack ? '' : ' opacity-50 pointer-events-none')}>
        <div className="flex items-center justify-between gap-2"><h3 className="font-extrabold">2. Scan SKU & Input Multi-Batch</h3><span className="text-xs text-slate-400">Stok sistem disembunyikan</span></div>
        {!item ? <>
          <form className="flex gap-2" onSubmit={e => { e.preventDefault(); findSku(skuInput); }}>
            <input ref={skuRef} aria-label="Scan barcode atau ketik kode SKU" className={field} value={skuInput} onChange={e => { setSkuInput(e.target.value); setNotFound(''); }} placeholder="Scan barcode atau ketik SKU / nama barang..." />
            <button type="button" className={btn} onClick={() => setScanner('sku')}>Kamera</button>
            <button className={primary}>Pilih SKU</button>
          </form>
          {suggestions.length > 0 && <ul className="divide-y divide-slate-800 rounded-lg border border-slate-700">
            {suggestions.map(c => <li key={c.id}><button type="button" className="w-full p-2 text-left text-sm hover:bg-slate-800" onClick={() => findSku(String(c.skuId || c.id))}><b>{c.skuId || c.id}</b> · {c.skuName}{c.barcode ? ' · ' + c.barcode : ''}</button></li>)}
          </ul>}
          {notFound && <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
            Kode <b>{notFound}</b> tidak ada di katalog. Tetap catat sebagai temuan fisik?
            <button className={btn + ' ml-2'} onClick={() => { const v = notFound; const digits = /^\d{6,}$/.test(v); setItem({ skuId: digits ? '' : v.toUpperCase(), barcode: digits ? v : '', skuName: '[SKU Fisik Baru / Tidak Ada di Katalog]', unregistered: true }); setRows([newRow()]); setNotFound(''); setSkuInput(''); }}>Catat SKU Fisik Ini</button>
          </div>}
        </> : <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700 p-3">
            <div><div className="font-mono font-extrabold">{item.skuId || item.barcode}</div><div className="text-sm text-slate-300">{item.skuName}</div>{item.unregistered && <div className="text-xs text-amber-300">Temuan fisik (tidak ada di katalog)</div>}</div>
            <div className="flex gap-2">{zone === 'BESAR' && <button className={btn} onClick={() => setEditRatio(!editRatio)}>Atur Isi Ctn/Inner</button>}<button className={btn} onClick={resetItem}>Ganti SKU</button></div>
          </div>
          {zone === 'BESAR' && (editRatio || !int(ppc)) && <div className="grid grid-cols-2 gap-2">
            <label className="text-sm">Isi per Karton (Pcs)<input type="number" min={0} className={field} value={ppc} onChange={e => setPpc(e.target.value)} /></label>
            <label className="text-sm">Isi per Inner Box (Pcs)<input type="number" min={0} className={field} value={ppi} onChange={e => setPpi(e.target.value)} /></label>
          </div>}
          {zone === 'BESAR' && !showInner && <button className="text-xs font-bold text-sky-300" onClick={() => { setShowInner(true); if (!int(ppi)) setEditRatio(true); }}>+ Pakai Hitung Inner</button>}
          <div className="space-y-2">
            {rows.map((r, i) => <div key={r.id} className="grid gap-2 rounded-xl border border-slate-700 p-3 sm:grid-cols-[1.3fr_1fr_repeat(3,0.7fr)_auto] items-end">
              <label className="text-xs">Kode Batch / Produksi #{i + 1}
                <div className="flex gap-1"><input className={field} value={r.batchCode} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, batchCode: e.target.value } : x))} placeholder="Scan batch + Enter… (kosong = tanpa batch)" />
                  <button type="button" className={btn} aria-label={'Scan kamera batch baris ' + (i + 1)} onClick={() => setScanner(i)}>📷</button></div>
              </label>
              <label className="text-xs">Exp Date (opsional)<input type="date" className={field} value={r.expiredIso} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, expiredIso: e.target.value } : x))} /></label>
              {zone === 'BESAR' ? <>
                <label className="text-xs">Karton<input type="number" min={0} inputMode="numeric" className={field} value={r.cartons} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, cartons: e.target.value } : x))} /></label>
                {showInner ? <label className="text-xs">Inner<input type="number" min={0} inputMode="numeric" className={field} value={r.inners} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, inners: e.target.value } : x))} /></label> : <span />}
                <label className="text-xs">Loose Pcs<input type="number" min={0} inputMode="numeric" className={field} value={r.loose} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, loose: e.target.value } : x))} /></label>
              </> : <label className="text-xs sm:col-span-3">Jumlah Pcs (Eceran)<input type="number" min={0} inputMode="numeric" className={field} value={r.loose} onChange={e => setRows(rows.map(x => x.id === r.id ? { ...x, loose: e.target.value } : x))} /></label>}
              <div className="text-right text-xs"><div className="font-mono font-bold">{pcsOf(r)} pcs</div>{rows.length > 1 && <button className="text-rose-300" aria-label={'Hapus baris batch ' + (i + 1)} onClick={() => setRows(rows.filter(x => x.id !== r.id))}>Hapus</button>}</div>
            </div>)}
          </div>
          <button className={btn} onClick={() => setRows([...rows, newRow()])}>+ Tambah Batch Lain (SKU Sama)</button>
          <div className="flex items-center justify-between rounded-xl bg-slate-950 p-3"><span className="text-sm">Total Fisik ({rows.length} baris batch)</span><span className="font-mono text-2xl font-extrabold">{total.toLocaleString('id-ID')} pcs</span></div>
          <button className={primary + ' w-full py-3'} disabled={saving} onClick={() => void save()}>{saving ? 'Menyimpan…' : 'SIMPAN SEMUA BATCH'}</button>
        </>}
      </div>
    </div>

    <aside className={card + ' h-fit'}>
      <h3 className="font-extrabold">5 Scan Terakhir Anda</h3>
      {!mine.length ? <p className="text-sm text-slate-400">Belum ada riwayat scan di sesi ini.</p> : <ul className="space-y-2 text-sm">
        {mine.map(c => <li key={c.id} className="rounded-lg border border-slate-700 p-2">
          <div className="flex justify-between gap-2"><b className="font-mono">{c.sku_id || c.barcode}</b><span className="font-mono">{c.qty} pcs</span></div>
          <div className="text-xs text-slate-400">Rak {c.location} · {c.batch_code || '[Tanpa Batch]'}{c.expired_date ? ' · ED ' + c.expired_date : ''} · Count {c.round}</div>
          {session.status !== 'CLOSED' && <button className="text-xs text-rose-300" onClick={() => void removeCount(c)}>Hapus</button>}
        </li>)}
      </ul>}
    </aside>

    {scanner !== null && <BarcodeScannerModal isOpen stock={stock} title={scanner === 'rack' ? 'Scan Kamera — Kode Rak' : scanner === 'sku' ? 'Scan Kamera — Barcode / SKU' : 'Scan Kamera — Kode Batch'}
      onClose={() => setScanner(null)}
      onScanSuccess={value => {
        const s = scanner; setScanner(null);
        if (s === 'rack') lockRack(value);
        else if (s === 'sku') findSku(value);
        else if (typeof s === 'number') setRows(rows.map((x, i) => i === s ? { ...x, batchCode: value.trim() } : x));
      }} />}
  </div>;
}

/* ----------------------------- Rekonsiliasi ----------------------------- */
function ReconcileTab({ session, sessionPicker, counts, reference, warehouseList, branch }: {
  session?: SoSession; sessionPicker: (onlyActive: boolean) => React.ReactNode; counts: SoCount[]; reference: SoReference[];
  warehouseList: Array<{ id: string; name: string }>; branch: string;
}) {
  const used = useMemo(() => {
    const ids = new Set([...reference.map(r => r.warehouse_id), ...counts.map(c => c.warehouse_id)]);
    const list = warehouseList.filter(w => ids.has(w.id));
    for (const id of ids) if (!list.some(w => w.id === id)) list.push({ id, name: id });
    return list.length ? list : warehouseList.slice(0, 1);
  }, [reference, counts, warehouseList]);
  const [wh, setWh] = useState('');
  const warehouseId = used.some(w => w.id === wh) ? wh : used[0]?.id || 'WH-CENTRAL';
  const [filter, setFilter] = useState<'ALL' | 'VARIANCE' | 'UNCOUNTED' | 'MATCH' | 'COUNT_2'>('ALL');
  const [q, setQ] = useState(''), [open, setOpen] = useState<string>('');
  const rows = useMemo(() => reconcileStockOpname(reference, counts, warehouseId), [reference, counts, warehouseId]);
  const stats = useMemo(() => stockOpnameStats(rows, counts, warehouseId), [rows, counts, warehouseId]);
  const shown = rows.filter(r => (filter === 'ALL' || (filter === 'VARIANCE' && (r.status === 'SHORT' || r.status === 'OVER')) || (filter === 'UNCOUNTED' && r.status === 'UNCOUNTED') || (filter === 'MATCH' && r.status === 'MATCH') || (filter === 'COUNT_2' && r.round === 2))
    && (!q.trim() || [r.skuId, r.barcode, r.skuName].some(v => v.toLowerCase().includes(q.trim().toLowerCase()))));
  const exportXlsx = () => {
    const s = stockOpnameReportSheets(rows, counts, warehouseId);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.summary), 'Summary Rekonsiliasi');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.batches), 'Rincian Per Batch');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(s.audit), 'Audit Log Lokasi');
    XLSX.writeFile(wb, `SO_${branch}_${warehouseId}_${(session?.name || 'sesi').replace(/[^A-Za-z0-9]+/g, '_')}.xlsx`);
  };
  const badge = (r: SoRow) => r.status === 'MATCH' ? 'bg-emerald-500/20 text-emerald-300' : r.status === 'UNCOUNTED' ? 'bg-slate-700 text-slate-300' : 'bg-rose-500/20 text-rose-300';
  return <div className="space-y-4">
    <div className={card}>
      <div className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] items-end">
        {sessionPicker(false)}
        <label className="block text-sm">Gudang<select className={field} value={warehouseId} onChange={e => setWh(e.target.value)}>{used.map(w => <option key={w.id} value={w.id}>{w.id} — {w.name}</option>)}</select></label>
        <button className={primary} disabled={!session} onClick={exportXlsx}>Download Laporan (.xlsx)</button>
      </div>
      {session && <p className="text-xs text-slate-400">Status {statusLabel[session.status]} · acuan stok: {session.reference_source === 'WMS' ? 'snapshot stok WMS' : 'Excel ERP'} · diperbarui otomatis tiap 20 detik.</p>}
    </div>
    {session && <>
      <div className="grid gap-3 sm:grid-cols-4">
        {[['SKU Terhitung', `${stats.skuCounted} / ${stats.skuTotal}`], ['Area Rak Terhitung', `${stats.racksCounted} rak`], ['Akurasi SKU', pct(stats.skuAccuracy)], ['Akurasi Qty', pct(stats.qtyAccuracy)]].map(([k, v]) =>
          <div key={k} className="rounded-xl border border-slate-700 bg-slate-900 p-3"><div className="text-xs text-slate-400">{k}</div><div className="text-xl font-extrabold">{v}</div></div>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {([['ALL', 'Semua'], ['VARIANCE', 'Selisih (Short/Over)'], ['UNCOUNTED', 'Belum Dihitung'], ['MATCH', 'Match'], ['COUNT_2', 'Count 2']] as const).map(([k, l]) => <button key={k} className={filter === k ? primary : btn} onClick={() => setFilter(k)}>{l}</button>)}
        <input aria-label="Cari SKU, Barcode, atau Nama Barang" className={field + ' max-w-xs ml-auto'} value={q} onChange={e => setQ(e.target.value)} placeholder="Cari SKU, Barcode, Nama Barang..." />
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-700">
        <table className="w-full min-w-[900px] text-left text-sm">
          <thead className="bg-slate-800 text-xs uppercase"><tr>{['', 'SKU', 'Barcode', 'Nama Barang', 'Stok Acuan', 'Gudang Besar', 'Gudang Kecil', 'Total Fisik', 'Variance', 'Status', 'Round'].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{shown.map(r => <React.Fragment key={r.key}>
            <tr className="border-t border-slate-800">
              <td className="p-2">{r.counted && <button aria-label={'Lihat rincian batch untuk ' + r.skuId} onClick={() => setOpen(open === r.key ? '' : r.key)}>{open === r.key ? '▾' : '▸'}</button>}</td>
              <td className="p-2 font-mono font-bold">{r.skuId || '—'}</td><td className="p-2 font-mono text-xs">{r.barcode}</td><td className="p-2">{r.skuName}{r.unregistered && <span className="ml-1 text-xs text-amber-300">(temuan fisik)</span>}</td>
              <td className="p-2 text-right font-mono">{r.refQty ?? '—'}</td><td className="p-2 text-right font-mono">{r.big}</td><td className="p-2 text-right font-mono">{r.small}</td><td className="p-2 text-right font-mono font-bold">{r.total}</td>
              <td className={'p-2 text-right font-mono font-bold ' + (r.variance < 0 ? 'text-rose-300' : r.variance > 0 ? 'text-amber-300' : '')}>{r.variance > 0 ? '+' : ''}{r.variance}</td>
              <td className="p-2"><span className={'rounded px-2 py-0.5 text-xs font-bold ' + badge(r)}>{r.status === 'UNCOUNTED' ? 'BELUM DIHITUNG' : r.status}</span></td>
              <td className="p-2 text-xs">{r.round ? 'Count ' + r.round : '—'}</td>
            </tr>
            {open === r.key && <tr className="bg-slate-950"><td colSpan={11} className="p-3">
              <div className="text-xs font-bold mb-1">Rincian Per Batch — {r.skuId} ({warehouseId}) · basis Count {r.round}</div>
              <table className="w-full text-xs"><thead><tr><th className="p-1 text-left">Kode Batch</th><th className="p-1 text-left">Exp Date</th><th className="p-1 text-left">Lokasi Rak</th><th className="p-1 text-right">Total (Pcs)</th></tr></thead>
                <tbody>{r.batches.map(b => <tr key={b.batch + b.expiredDate}><td className="p-1">{b.batch || '[Tanpa Batch]'}</td><td className="p-1">{b.expiredDate || '—'}</td><td className="p-1">{b.locations.join(', ')}</td><td className="p-1 text-right font-mono">{b.qty}</td></tr>)}</tbody></table>
              {r.ignoredRound1.rows > 0 && <p className="mt-1 text-xs text-slate-400">Jejak audit recount: {r.ignoredRound1.rows} baris Count 1 (total {r.ignoredRound1.qty} pcs) diabaikan karena sudah digantikan Count 2.</p>}
            </td></tr>}
          </React.Fragment>)}</tbody>
        </table>
        {!shown.length && <p className="p-6 text-center text-sm text-slate-400">Tidak ada SKU yang cocok dengan filter atau pencarian.</p>}
      </div>
    </>}
  </div>;
}

/* ----------------------------- Admin Setup ----------------------------- */
function AdminTab({ branch, stock, catalog, warehouseList, sessions, sessionId, setSessionId, reference, counts, busy, setBusy, setError, setNotice, reloadSessions, reloadData }: {
  branch: string; stock: StockItem[]; catalog: CatalogItem[]; warehouseList: Array<{ id: string; name: string }>; sessions: SoSession[]; sessionId: string;
  setSessionId: (v: string) => void; reference: SoReference[]; counts: SoCount[]; busy: boolean; setBusy: (v: boolean) => void;
  setError: (v: string) => void; setNotice: (v: string) => void; reloadSessions: () => Promise<void>; reloadData: () => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [erpWh, setErpWh] = useState('WH-CENTRAL');
  const [erpPreview, setErpPreview] = useState<{ rows: SoReferenceInput[]; errors: string[]; file: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const session = sessions.find(s => s.id === sessionId);
  const wmsRef = useMemo(() => buildWmsReference(stock, catalog), [stock, catalog]);

  const call = async (params: Record<string, unknown>, done: string) => {
    if (!supabase) return null;
    setBusy(true); setError(''); setNotice('');
    try {
      const { data, error } = await supabase.rpc('so_session_action', params);
      if (error) throw error;
      setNotice(done); await reloadSessions(); await reloadData();
      return data;
    } catch (e: any) { setError(e?.message || String(e)); return null; } finally { setBusy(false); }
  };
  const create = async () => {
    if (!name.trim()) { setError('Isi nama sesi, cth: SO Bulanan Januari 2027'); return; }
    if (!window.confirm(`Buat sesi "${name.trim()}" dengan acuan stok WMS saat ini (${wmsRef.length} SKU-gudang)?`)) return;
    const id = crypto.randomUUID();
    const data = await call({ p_id: id, p_action: 'create', p_branch: branch, p_name: name.trim(), p_reference: wmsRef, p_source: 'WMS' }, `Sesi baru "${name.trim()}" dibuat dengan acuan ${wmsRef.length} SKU-gudang dari stok WMS.`);
    if (data) { setName(''); setSessionId(id); }
  };
  const toInput = (r: SoReference): SoReferenceInput => ({ warehouseId: r.warehouse_id, skuId: r.sku_id, barcode: r.barcode, skuName: r.sku_name, qty: Number(r.qty) });
  const readErp = (file: File) => {
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const wb = XLSX.read(new Uint8Array(e.target!.result as ArrayBuffer), { type: 'array' });
        let best: ReturnType<typeof parseErpReferenceSheet> | null = null;
        for (const sheet of readWorkbookMatrices(wb)) { const p = parseErpReferenceSheet(sheet.rows, erpWh); if (p.rows.length) { best = p; break; } best ||= p; }
        if (!best?.rows.length) { setError('File "' + file.name + '": ' + (best?.errors[0] || 'tidak ada baris data.')); return; }
        setErpPreview({ ...best, file: file.name });
      } catch (err: any) { setError('Gagal membaca file: ' + (err?.message || err)); }
    };
    reader.readAsArrayBuffer(file);
  };
  const erpTemplate = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['BARCODE', 'SKU ID', 'SKU NAME', 'QTY'], ['8991234567890', 'SKU-001', 'Contoh Barang', 120]]), 'ERP');
    XLSX.writeFile(wb, 'Template_Acuan_ERP_Stock_Opname.xlsx');
  };
  const counted = (id: string) => id === sessionId ? counts.length : null;

  return <div className="grid gap-4 lg:grid-cols-2">
    <div className={card}>
      <h3 className="font-extrabold">1. Buat Sesi SO Baru</h3>
      <input className={field} value={name} maxLength={120} onChange={e => setName(e.target.value)} placeholder="Cth: SO Bulanan Januari 2027" />
      <p className="text-xs text-slate-400">Acuan stok diambil dari stok WMS cabang {branch} saat sesi dibuat ({wmsRef.length} SKU-gudang). Bisa diganti dengan Excel ERP setelahnya.</p>
      <button className={primary} disabled={busy} onClick={() => void create()}>Buat Sesi</button>
    </div>
    <div className={card}>
      <h3 className="font-extrabold">2. Sesi Stock Opname</h3>
      <ul className="space-y-2 text-sm max-h-80 overflow-auto">{sessions.map(s => <li key={s.id} className={'rounded-lg border p-2 ' + (s.id === sessionId ? 'border-emerald-400' : 'border-slate-700')}>
        <button className="w-full text-left" onClick={() => setSessionId(s.id)}><b>{s.name}</b> · {statusLabel[s.status]}<div className="text-xs text-slate-400">{new Date(s.created_at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} · {s.created_by_name} · acuan {s.reference_source}{counted(s.id) !== null ? ' · ' + counted(s.id) + ' baris hitung' : ''}</div></button>
      </li>)}{!sessions.length && <li className="text-slate-400">Belum ada sesi.</li>}</ul>
    </div>
    {session && <div className={card + ' lg:col-span-2'}>
      <h3 className="font-extrabold">3. Atur Sesi: {session.name}</h3>
      <div className="flex flex-wrap gap-2">
        {(['OPEN', 'RECOUNT', 'CLOSED'] as const).map(st => <button key={st} className={session.status === st ? primary : btn} disabled={busy || session.status === st}
          onClick={() => { if (st !== 'CLOSED' || window.confirm('Tutup sesi? Petugas tidak bisa input lagi.')) void call({ p_id: session.id, p_action: 'set_status', p_status: st }, 'Status sesi: ' + st); }}>{statusLabel[st]}</button>)}
        <button className={btn} disabled={busy || session.status === 'CLOSED'} onClick={() => { if (window.confirm('Ganti seluruh acuan dengan stok WMS saat ini?')) void call({ p_id: session.id, p_action: 'set_reference', p_reference: wmsRef, p_source: 'WMS' }, `Acuan diperbarui dari stok WMS (${wmsRef.length} SKU-gudang).`); }}>Ambil ulang acuan dari stok WMS</button>
        <button className={btn + ' text-rose-300'} disabled={busy || session.status === 'CLOSED'} onClick={() => { if (window.confirm('Hapus sesi "' + session.name + '" beserta semua hasil hitungnya?')) void call({ p_id: session.id, p_action: 'delete' }, 'Sesi dihapus.').then(r => { if (r) setSessionId(''); }); }}>Hapus sesi</button>
      </div>
      <p className="text-xs text-slate-400">OPEN = hitung awal (Count 1). RECOUNT = hitung ulang SKU yang selisih (Count 2). CLOSED = terkunci, tidak menerima input. Acuan saat ini: {reference.length} SKU-gudang.</p>
      <div className="rounded-xl border border-slate-700 p-3 space-y-2">
        <h4 className="font-bold text-sm">Upload Excel ERP (opsional, mengganti acuan untuk satu gudang)</h4>
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm">Gudang<select className={field} value={erpWh} onChange={e => { setErpWh(e.target.value); setErpPreview(null); }}>{warehouseList.map(w => <option key={w.id} value={w.id}>{w.id} — {w.name}</option>)}</select></label>
          <button className={btn} onClick={erpTemplate}>Template Excel</button>
          <button className={btn} disabled={busy || session.status === 'CLOSED'} onClick={() => fileRef.current?.click()}>Pilih file Excel ERP</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" aria-label="File Excel ERP" onChange={e => { const f = e.target.files?.[0]; if (f) readErp(f); e.target.value = ''; }} />
        </div>
        <p className="text-xs text-slate-400">Kolom: BARCODE, SKU ID, SKU NAME, QTY.</p>
        {erpPreview && <div className="text-sm space-y-1">
          <p>{erpPreview.file}: <b>{erpPreview.rows.length} SKU</b> siap impor ke {erpWh}{erpPreview.errors.length ? `, ${erpPreview.errors.length} baris dilewati` : ''}.</p>
          {erpPreview.errors.slice(0, 5).map(e => <p key={e} className="text-xs text-amber-300">{e}</p>)}
          <div className="flex gap-2"><button className={primary} disabled={busy} onClick={() => void call({ p_id: session.id, p_action: 'set_reference', p_source: 'EXCEL', p_reference: [...reference.filter(r => r.warehouse_id !== erpWh).map(toInput), ...erpPreview.rows] }, `Acuan ${erpWh} diganti dengan ${erpPreview.rows.length} SKU dari Excel ERP.`).then(r => { if (r) setErpPreview(null); })}>Simpan {erpPreview.rows.length} SKU ERP {erpWh}</button>
            <button className={btn} onClick={() => setErpPreview(null)}>Batal</button></div>
        </div>}
      </div>
      <h4 className="font-bold text-sm">Riwayat sesi</h4>
      <ul className="text-xs text-slate-400 space-y-1">{session.events.map((e, i) => <li key={i}>{e.status} · {new Date(e.at).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} · {e.name}{e.notes ? ' · ' + e.notes : ''}</li>)}</ul>
    </div>}
  </div>;
}
