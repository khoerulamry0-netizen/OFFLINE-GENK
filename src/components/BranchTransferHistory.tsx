import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Download } from 'lucide-react';
import { getActiveBranch, supabase } from '../supabase';
import { readAllRows } from '../utils/readAllRows';
import {
  filterTransfers, TRANSFER_EXPORT_SHEETS, TRANSFER_STATUS_LABELS, transferExportSheets, transferNumber, transferTotals, wibTime,
  type TransferDirection, type TransferRecord,
} from '../utils/branchTransferHistory';

const jakartaDate = (ms: number) => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
const PAGE = 50;
const number = (value: number | null) => (value === null ? '—' : value.toLocaleString('id-ID'));

/** Read-only history of the transfers in and out of the active branch. */
export default function BranchTransferHistory({ directory }: { directory: Array<{ id: string; name: string }> }) {
  const branch = getActiveBranch();
  const [from, setFrom] = useState(() => jakartaDate(Date.now() - 29 * 86400000));
  const [to, setTo] = useState(() => jakartaDate(Date.now()));
  const [direction, setDirection] = useState<TransferDirection>('ALL');
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [list, setList] = useState<TransferRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState('');
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [sheets, setSheets] = useState<string[]>([...TRANSFER_EXPORT_SHEETS]);
  const turn = useRef(0);

  const load = async () => {
    const mine = ++turn.current;
    const current = () => mine === turn.current && branch === getActiveBranch();
    setLoading(true);
    setError('');
    setList([]);
    try {
      if (!supabase) throw new Error('Koneksi database belum tersedia.');
      if (from && to && from > to) throw new Error('Tanggal awal harus sebelum tanggal akhir.');
      const rows = await readAllRows<TransferRecord>(() => {
        let query = supabase!.from('branch_transfers').select('*').or(`source_branch.eq.${branch},destination_branch.eq.${branch}`);
        if (from) query = query.gte('created_at', `${from}T00:00:00+07:00`);
        if (to) query = query.lte('created_at', `${to}T23:59:59.999999+07:00`);
        return query as any;
      }, 'id', current);
      if (current()) setList(rows);
    } catch (e: any) {
      if (current()) setError(e.message || 'History transfer gagal dimuat.');
    } finally {
      if (mine === turn.current) setLoading(false);
    }
  };
  useEffect(() => {
    void load();
    return () => { turn.current++; };
  }, [branch, from, to]);
  useEffect(() => { setPicked(new Set()); }, [branch, from, to]);
  useEffect(() => { setPage(0); setOpen(''); }, [branch, from, to, direction, status, search]);

  const shown = useMemo(() => filterTransfers(list, branch, { direction, status, search }), [list, branch, direction, status, search]);
  const totals = useMemo(() => shown.reduce((sum, t) => {
    const x = transferTotals(t);
    return { sent: sum.sent + x.sent, good: sum.good + (x.good || 0), damaged: sum.damaged + (x.damaged || 0), missing: sum.missing + (x.missing || 0) };
  }, { sent: 0, good: 0, damaged: 0, missing: 0 }), [shown]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));

  // Ticks survive a change of search or filter, so transfers can be collected across several searches.
  const chosen = useMemo(() => filterTransfers(list, branch, { direction: 'ALL', status: '', search: '' }).filter(t => picked.has(t.id)), [list, branch, picked]);
  const shownPicked = shown.filter(t => picked.has(t.id)).length;
  const toExport = chosen.length ? chosen : shown;
  const tick = (ids: string[], on: boolean) => setPicked(old => {
    const next = new Set(old);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });

  const exportExcel = () => {
    const book = XLSX.utils.book_new();
    for (const { name, rows } of transferExportSheets(toExport, branch, new Map(directory.map(b => [b.id, b.name])))) {
      if (!sheets.includes(name)) continue;
      const sheet = XLSX.utils.json_to_sheet(rows);
      sheet['!cols'] = Object.keys(rows[0] || {}).map(key => ({
        wch: Math.min(45, Math.max(key.length, ...rows.slice(0, 200).map(r => String(r[key]).length)) + 2),
      }));
      if (sheet['!ref']) sheet['!autofilter'] = { ref: sheet['!ref'] };
      XLSX.utils.book_append_sheet(book, sheet, name);
    }
    XLSX.writeFile(book, `History_Transfer_${branch}_${from || 'awal'}_sd_${to || jakartaDate(Date.now())}.xlsx`);
  };

  const field = 'rounded-lg border border-slate-700 bg-slate-900 p-2 text-sm';
  const button = 'inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm font-bold disabled:opacity-50';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs font-bold space-y-1">Dibuat dari<input type="date" value={from} onChange={e => setFrom(e.target.value)} className={field + ' block'} /></label>
        <label className="text-xs font-bold space-y-1">Sampai<input type="date" value={to} onChange={e => setTo(e.target.value)} className={field + ' block'} /></label>
        <label className="text-xs font-bold space-y-1">Arah
          <select value={direction} onChange={e => setDirection(e.target.value as TransferDirection)} className={field + ' block'}>
            <option value="ALL">Keluar dan masuk</option><option value="OUT">Keluar dari {branch}</option><option value="IN">Masuk ke {branch}</option>
          </select>
        </label>
        <label className="text-xs font-bold space-y-1">Status
          <select value={status} onChange={e => setStatus(e.target.value)} className={field + ' block'}>
            <option value="">Semua status</option>
            {Object.entries(TRANSFER_STATUS_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="text-xs font-bold space-y-1 flex-1 min-w-[200px]">Cari
          <input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="No transfer, SKU, cabang, catatan" className={field + ' block w-full'} />
        </label>
        <button type="button" onClick={() => void load()} disabled={loading} className={button}>Muat ulang</button>
        <button type="button" onClick={exportExcel} disabled={loading || !toExport.length || !sheets.length} className={button + ' wms-solid'}>
          <Download className="w-4 h-4" />Export Excel {chosen.length ? `(${chosen.length} dipilih)` : '(semua)'}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <legend className="float-left mr-4 font-bold">Isi file Excel:</legend>
          {TRANSFER_EXPORT_SHEETS.map(name => (
            <label key={name} className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" className="w-4 h-4" checked={sheets.includes(name)} onChange={e => setSheets(old => (e.target.checked ? [...old, name] : old.filter(x => x !== name)))} />{name}
            </label>
          ))}
        </fieldset>
        {!sheets.length && <span role="alert" className="text-rose-400">Centang minimal satu isi file.</span>}
        {chosen.length > 0
          ? <span>{chosen.length} transfer dipilih{chosen.length > shownPicked ? `, ${chosen.length - shownPicked} di luar filter saat ini` : ''}. <button type="button" onClick={() => setPicked(new Set())} className="underline font-bold">Kosongkan pilihan</button></span>
          : <span className="text-slate-400">Centang transfer yang mau diexport. Tanpa centang, semua hasil filter ikut.</span>}
      </div>
      {error && <p role="alert" className="text-rose-400 border rounded-lg p-3">{error}</p>}
      {!error && (
        <p role="status" className="text-sm">
          {loading ? 'Memuat history transfer…' : <><b>{shown.length.toLocaleString('id-ID')} transfer</b> · {number(totals.sent)} pcs ditransfer · diterima baik {number(totals.good)} · rusak {number(totals.damaged)} · kurang {number(totals.missing)}</>}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr>
            <th className="p-2 w-8"><input type="checkbox" className="w-4 h-4" aria-label="Pilih semua hasil filter" disabled={!shown.length}
              checked={shown.length > 0 && shownPicked === shown.length} ref={el => { if (el) el.indeterminate = shownPicked > 0 && shownPicked < shown.length; }}
              onChange={e => tick(shown.map(t => t.id), e.target.checked)} /></th>
            {['No Transfer / Dibuat', 'Rute', 'Status', 'SKU', 'Transfer', 'Baik', 'Rusak', 'Kurang', 'Dikirim', 'Diterima', ''].map((h, i) => <th key={i} className="p-2 whitespace-nowrap">{h}</th>)}</tr></thead>
          <tbody>
            {shown.slice(page * PAGE, (page + 1) * PAGE).map(t => {
              const x = transferTotals(t);
              const at = (s: string) => wibTime([...t.events].reverse().find(e => e.status === s)?.at) || '—';
              return (
                <React.Fragment key={t.id}>
                  <tr className="border-t border-slate-800">
                    <td className="p-2"><input type="checkbox" className="w-4 h-4" aria-label={`Pilih ${transferNumber(t)}`} checked={picked.has(t.id)} onChange={e => tick([t.id], e.target.checked)} /></td>
                    <td className="p-2 whitespace-nowrap font-bold">{transferNumber(t)}<div className="text-xs font-normal text-slate-400">{wibTime(t.created_at)}</div></td>
                    <td className="p-2 whitespace-nowrap">{t.source_branch} → {t.destination_branch}<div className="text-xs text-slate-400">{t.source_branch === branch ? 'Keluar' : 'Masuk'}</div></td>
                    <td className="p-2 font-bold">{TRANSFER_STATUS_LABELS[t.status] || t.status}</td>
                    <td className="p-2">{new Set(t.items.map(i => i.stock?.skuId)).size}</td>
                    <td className="p-2">{number(x.sent)}</td><td className="p-2">{number(x.good)}</td>
                    <td className={'p-2' + (x.damaged ? ' font-bold text-rose-400' : '')}>{number(x.damaged)}</td>
                    <td className={'p-2' + (x.missing ? ' font-bold text-rose-400' : '')}>{number(x.missing)}</td>
                    <td className="p-2 whitespace-nowrap">{at('SHIPPED')}</td><td className="p-2 whitespace-nowrap">{at('RECEIVED')}</td>
                    <td className="p-2"><button type="button" aria-expanded={open === t.id} onClick={() => setOpen(open === t.id ? '' : t.id)} className={button}>{open === t.id ? 'Tutup' : 'Rincian'}</button></td>
                  </tr>
                  {open === t.id && (
                    <tr><td colSpan={12} className="p-3 bg-slate-800 space-y-3">
                      <p>Catatan: {t.notes || '—'}{t.receipt_notes ? ` · Catatan penerimaan: ${t.receipt_notes}` : ''}</p>
                      <table className="w-full text-xs">
                        <thead><tr>{['SKU', 'Nama Barang', 'ED', 'Kode Produksi', 'Lokasi Asal', 'Transfer', 'Baik', 'Rusak', 'Kurang', 'Lokasi Tujuan'].map(h => <th key={h} className="p-1.5">{h}</th>)}</tr></thead>
                        <tbody>{t.items.map((item, i) => {
                          const got = t.status === 'RECEIVED' ? t.receipt?.[i] : undefined;
                          return <tr key={i}><td className="p-1.5 font-mono whitespace-nowrap">{item.stock?.skuId}</td><td className="p-1.5">{item.stock?.skuName}</td><td className="p-1.5">{item.stock?.expiredDate}</td><td className="p-1.5">{item.stock?.productionCode || '—'}</td><td className="p-1.5 whitespace-nowrap">{item.stock?.location}</td><td className="p-1.5">{number(Number(item.qty))}</td><td className="p-1.5">{number(got ? Number(got.good) : null)}</td><td className="p-1.5">{number(got ? Number(got.damaged) : null)}</td><td className="p-1.5">{number(got ? Number(item.qty) - Number(got.good) - Number(got.damaged) : null)}</td><td className="p-1.5">{got?.location || '—'}</td></tr>;
                        })}</tbody>
                      </table>
                      <ul className="text-xs space-y-1">{t.events.map((e, i) => <li key={i}><b>{TRANSFER_STATUS_LABELS[e.status] || e.status}</b> · {wibTime(e.at)} WIB · {e.name}{e.notes ? ' · ' + e.notes : ''}</li>)}</ul>
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
        {!loading && !error && !shown.length && <p className="text-center p-8 text-slate-400">Tidak ada transfer cabang {branch} yang cocok. Ubah tanggal atau filter.</p>}
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-2 text-sm">
          <button type="button" disabled={!page} onClick={() => setPage(page - 1)} className={button}>Sebelumnya</button>
          <span>Halaman {page + 1} dari {pages}</span>
          <button type="button" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} className={button}>Berikutnya</button>
        </div>
      )}
    </div>
  );
}
