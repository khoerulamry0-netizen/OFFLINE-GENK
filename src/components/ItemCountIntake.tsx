import { useRef, useState, type FormEvent } from 'react';
import { ScanBarcode } from 'lucide-react';
import type { CatalogItem, PhysicalAuditItem, StockItem } from '../types';
import { normalizeDateToDmy } from '../utils/calculations';
import { supabase } from '../supabase';
import BarcodeScannerModal from './BarcodeScannerModal';

const inputClass = 'min-w-0 w-full rounded-lg border px-3 py-2.5';
const actionClass = 'rounded-lg bg-teal-700 px-4 py-2.5 font-semibold text-white disabled:opacity-50';

const normalize = (value: string) => value.trim().toUpperCase();
const countDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Jakarta' });
const countTime = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' });

type CountIdentity = {
  skuId: string; skuName: string; barcode: string; warehouseId: string; location: string;
  expiredDate: string; reason: string; box: string; productionCode?: string;
};

function sameCount(a: CountIdentity, b: CountIdentity) {
  const sameItem = (Boolean(a.skuId.trim()) && normalize(a.skuId) === normalize(b.skuId)) ||
    (Boolean(a.barcode.trim()) && normalize(a.barcode) === normalize(b.barcode)) ||
    (!a.skuId && !b.skuId && !a.barcode && !b.barcode && Boolean(a.skuName) && normalize(a.skuName) === normalize(b.skuName));
  return sameItem && normalize(a.warehouseId) === normalize(b.warehouseId) &&
    normalize(a.location) === normalize(b.location) &&
    normalizeDateToDmy(a.expiredDate) === normalizeDateToDmy(b.expiredDate) &&
    normalize(a.productionCode || '') === normalize(b.productionCode || '') &&
    a.reason === b.reason && normalize(a.box) === normalize(b.box);
}

function countIdentity(row: PhysicalAuditItem): CountIdentity {
  return {...row.itemCount!, skuId:row.skuId, skuName:row.skuName, location:row.location, expiredDate:row.expiredDate, productionCode:row.productionCode || ''};
}
type Props = {
  branch: string;
  stock: StockItem[];
  catalog: CatalogItem[];
  audits: PhysicalAuditItem[];
  isAdmin: boolean;
  readOnly?: boolean;
  userId?: string;
  onSaved: () => void;
};

export default function ItemCountIntake({branch, stock, catalog, audits, isAdmin, readOnly = false, userId, onSaved}: Props) {
  const [barcode, setBarcode] = useState('');
  const [skuId, setSkuId] = useState('');
  const [skuName, setSkuName] = useState('');
  const [brand, setBrand] = useState('');
  const [noExpiry, setNoExpiry] = useState(false);
  const [scanner, setScanner] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [officer, setOfficer] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const request = useRef<{body: string; id: string} | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const warehouses = [...new Set(['WH-CENTRAL', ...stock.map(row => row.warehouseId || 'WH-CENTRAL')])];
  const entries = audits.filter(audit => audit.itemCount && (isAdmin || readOnly || (userId && audit.countOperatorId === userId))).sort((a,b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const officers = new Map<string, string>();
  for (const row of entries) {
    const id = row.countOperatorId || row.operator;
    if (!officers.has(id)) officers.set(id, row.operator);
  }
  const query = normalize(search);
  const visibleEntries = entries.filter(row => {
    const count = row.itemCount!;
    const day = countDay.format(new Date(row.timestamp));
    if ((fromDate && day < fromDate) || (toDate && day > toDate)) return false;
    if (officer && (row.countOperatorId || row.operator) !== officer) return false;
    return [row.skuId, row.skuName || '', count.barcode, count.brand, row.location, count.box].some(value => normalize(value).includes(query));
  });

  const selectedEntries = visibleEntries.filter(row => selectedIds.has(row.id));
  const allSelected = visibleEntries.length > 0 && selectedEntries.length === visibleEntries.length;

  function toggleCount(id: string) {
    setSelectedIds(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function exportCounts() {
    if (!isAdmin || !visibleEntries.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.json_to_sheet(visibleEntries.map(row => {
        const count = row.itemCount!;
        return {
          'Cabang': branch, 'SKU ID': row.skuId, 'SKU Name': row.skuName,
          'Barcode': count.barcode, 'Brand': count.brand, 'Gudang': count.warehouseId, 'Rak': row.location,
          'No. Box': count.box, 'Kondisi': count.reason, 'Expired date': row.expiredDate, 'Kode Produksi': row.productionCode || '',
          'Fisik (pcs)': row.physicalQty,
          'Petugas': row.operator, 'Waktu hitung (WIB)': countTime.format(new Date(row.timestamp)),
        };
      }));
      sheet['!autofilter'] = {ref:sheet['!ref']!};
      sheet['!cols'] = [14,18,42,22,18,18,16,15,12,16,14,22,24].map(wch => ({wch}));
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Hasil hitung fisik');
      const period = [fromDate, toDate].filter(Boolean).join('_') || countDay.format(new Date());
      const filename = ['Count Barang', branch, officers.get(officer), period].filter(Boolean).join('_');
      XLSX.writeFile(book, filename.replace(/[<>:"/\\|?*]/g, '_') + '.xlsx');
    } catch {
      setError('Ekspor Excel gagal. Silakan coba lagi.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteSelected() {
    if (!supabase || busy || !selectedEntries.length) return;
    if (!window.confirm(`Hapus ${selectedEntries.length} catatan hasil hitung yang dipilih?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await supabase.rpc('delete_item_counts', {
        p_branch: branch,
        p_items: selectedEntries.map(row => ({id: row.id, state: row.itemCount!.state})),
      });
      if (result.error) throw result.error;
      setSelectedIds(new Set());
      setNotice(`${selectedEntries.length} catatan hasil hitung dihapus.`);
      onSaved();
    } catch (cause) {
      setError((cause as {message?: string})?.message || 'Hasil hitung gagal dihapus.');
    } finally {
      setBusy(false);
    }
  }

  function lookUp(value: string) {
    const code = value.trim().toUpperCase();
    if (!code) return;
    const item = [...catalog, ...stock].find(row => row.barcode?.toUpperCase() === code || row.skuId.toUpperCase() === code);
    if (item) {
      setSkuId(item.skuId);
      setSkuName(item.skuName || '');
      setBrand(item.brand || '');
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !supabase) return;
    const form = new FormData(event.currentTarget);
    const qty = String(form.get('qty') ?? '');
    if ((!barcode.trim() && !skuId.trim() && !skuName.trim()) || !/^\d+$/.test(qty) || !Number.isSafeInteger(Number(qty))) {
      setError('Isi nama barang, barcode, atau SKU ID serta qty bulat minimal nol.');
      return;
    }
    const entry = {
      barcode, skuId, skuName: skuName.trim(), brand, qty: Number(qty), reason: form.get('reason'),
      expiredDate: noExpiry ? 'No Expired' : normalizeDateToDmy(String(form.get('expiry') ?? '')),
      productionCode: String(form.get('productionCode') ?? '').trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 64),
      box: String(form.get('box') ?? ''), location: String(form.get('location') ?? ''), warehouseId: String(form.get('warehouse') ?? ''),
    };
    const body = JSON.stringify(entry);
    if (request.current?.body !== body) {
      const today = countDay.format(new Date());
      const previous = entries.find(row =>
        countDay.format(new Date(row.timestamp)) === today &&
        sameCount(countIdentity(row), {...entry, reason:String(entry.reason)}));
      if (previous && !window.confirm(
        `Kemungkinan hitung berulang. Sudah tercatat ${previous.physicalQty} pcs${previous.location ? ' di ' + previous.location : ''} pada ${countTime.format(new Date(previous.timestamp))} WIB. Kirim sebagai hitungan baru?`
      )) return;
    }
    if (request.current?.body !== body) request.current = {body, id:crypto.randomUUID()};
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await supabase.rpc('submit_item_count', {p_branch:branch, p_entry:{...entry,id:request.current.id}});
      if (result.error) throw result.error;
      formRef.current?.reset();
      setBarcode('');
      setSkuId('');
      setSkuName('');
      setBrand('');
      setNoExpiry(false);
      request.current = null;
      setNotice('Hasil hitung tersimpan.');
      onSaved();
    } catch (cause) {
      setError((cause as {message?: string})?.message || 'Hasil hitung gagal disimpan.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="mx-auto grid max-w-5xl gap-5 p-3 sm:p-6">
    <header><h1 className="text-2xl font-bold">Count Barang</h1><p className="mt-1 text-sm">Catat barang di luar stok sistem. Jika barang belum punya kode, isi SKU Name dengan nama barang.</p></header>
    {!readOnly && <form ref={formRef} onSubmit={submit} className="grid gap-4 rounded-xl border p-4 sm:grid-cols-2">
      <label className="grid gap-1">Barcode
        <span className="flex gap-2">
          <input aria-label="Barcode" data-wms-scan="field" value={barcode} onChange={event => { setBarcode(event.target.value); setSkuName(''); }} onBlur={() => lookUp(barcode)}
            className={inputClass} maxLength={100} autoComplete="off" />
          <button type="button" className={actionClass} aria-label="Scan barcode" onClick={() => setScanner(true)}><ScanBarcode size={21} /></button>
        </span>
      </label>
      <label className="grid gap-1">SKU ID<input value={skuId} onChange={event => { setSkuId(event.target.value); setSkuName(''); }}
        onBlur={() => lookUp(skuId)} className={inputClass} maxLength={100} autoComplete="off" /></label>
      <label className="grid gap-1">SKU Name<input value={skuName} onChange={event => setSkuName(event.target.value)}
        className={inputClass} /></label>
      <label className="grid gap-1">Brand<input value={brand} onChange={event => setBrand(event.target.value)}
        className={inputClass} maxLength={100} /></label>
      <label className="grid gap-1">Qty fisik (pcs)<input name="qty" type="number" inputMode="numeric" min={0} step={1} className={inputClass} required /></label>
      <label className="grid gap-1">Reason (kondisi)<select name="reason" className={inputClass} required defaultValue="">
        <option value="" disabled>Pilih kondisi</option><option value="GOOD">Good</option><option value="DAMAGE">Damage</option>
      </select></label>
      <div className="grid gap-1">
        <label className="grid gap-1">Expired date<input name="expiry" type="date" className={inputClass} disabled={noExpiry} required={!noExpiry} /></label>
        <label className="text-sm"><input type="checkbox" checked={noExpiry} onChange={event => setNoExpiry(event.target.checked)} /> Tanpa kedaluwarsa</label>
      </div>
      <label className="grid gap-1">Kode Produksi (opsional)<input name="productionCode" className={inputClass + ' uppercase'} maxLength={64} /></label>
      <label className="grid gap-1">No. Box (opsional)<input name="box" className={inputClass} maxLength={100} /></label>
      <label className="grid gap-1">Lokasi rak (opsional)<input name="location" className={inputClass} maxLength={100} /></label>
      <label className="grid gap-1">Gudang<select name="warehouse" className={inputClass}>{warehouses.map(id => <option key={id}>{id}</option>)}</select></label>
      <button type="submit" disabled={busy} className={actionClass + ' sm:col-span-2'}>{busy ? 'Memproses…' : 'Kirim hasil hitung'}</button>
    </form>}
    {error && <p role="alert" className="text-red-600">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Riwayat hasil hitung</h2>
        {isAdmin && <button type="button" className={actionClass} disabled={busy || !visibleEntries.length}
          onClick={exportCounts}>Ekspor Excel ({visibleEntries.length})</button>}
      </div>
      <div className="grid gap-3" onChangeCapture={() => setSelectedIds(new Set())}>
      <label className="grid gap-1">Cari hasil hitung
        <input className={inputClass} value={search} onChange={event => setSearch(event.target.value)}
          placeholder="SKU ID, SKU Name, barcode, brand, rak, atau nomor box" />
      </label>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1">Dari tanggal (WIB)<input type="date" className={inputClass} value={fromDate} max={toDate || undefined} onChange={event => setFromDate(event.target.value)} /></label>
        <label className="grid gap-1">Sampai tanggal (WIB)<input type="date" className={inputClass} value={toDate} min={fromDate || undefined} onChange={event => setToDate(event.target.value)} /></label>
        <label className="grid gap-1">Petugas<select className={inputClass} value={officer} onChange={event => setOfficer(event.target.value)}>
          <option value="">Semua petugas</option>
          {[...officers].sort((a,b) => a[1].localeCompare(b[1], 'id')).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
      </div>
      </div>
      <p className="text-sm">{visibleEntries.length} dari {entries.length} catatan</p>
      {!readOnly && visibleEntries.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2"><input type="checkbox" checked={allSelected} disabled={busy}
          ref={node => { if (node) node.indeterminate = selectedEntries.length > 0 && !allSelected; }}
          onChange={() => setSelectedIds(allSelected ? new Set() : new Set(visibleEntries.map(row => row.id)))} />
          Pilih semua ({visibleEntries.length})</label>
        <button type="button" disabled={busy || !selectedEntries.length} onClick={deleteSelected}
          className="rounded-lg border px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50 dark:text-red-300">
          Hapus terpilih ({selectedEntries.length})</button>
      </div>}
      {!visibleEntries.length && <p>{entries.length ? 'Tidak ada hasil yang cocok.' : 'Belum ada hasil hitung.'}</p>}
      {visibleEntries.map(row => {
        const count = row.itemCount!;
        return <article key={row.id} className="grid gap-3 rounded-xl border p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-start gap-2">{!readOnly && <input type="checkbox" className="mt-1" checked={selectedIds.has(row.id)}
              aria-label={`Pilih ${row.skuName || row.skuId || count.barcode}${row.location ? ', rak ' + row.location : ''}, ${row.physicalQty} pcs`}
              disabled={busy} onChange={() => toggleCount(row.id)} />}
              <div><h3 className="break-words font-semibold">{row.skuName || row.skuId || count.barcode}</h3>
              <p className="text-sm">{[row.skuId, count.brand].filter(Boolean).join(' · ')}</p></div></div>
            <strong>{row.physicalQty} pcs</strong>
          </div>
          <p className="text-sm">{count.warehouseId}{row.location && ` · Rak ${row.location}`} · {count.reason === 'GOOD' ? 'Good' : 'Damage'}</p>
          <p className="text-sm">{row.operator} · {countTime.format(new Date(row.timestamp))} WIB</p>
          <details className="text-sm"><summary className="cursor-pointer font-medium">Detail hitungan</summary>
            <div className="mt-2 grid gap-1 sm:grid-cols-2">
              <p>Barcode: {count.barcode || '—'}</p><p>No. Box: {count.box || '—'}</p>
              <p>Expired date: {row.expiredDate}</p>
              {row.productionCode && <p>Kode Produksi: {row.productionCode}</p>}
            </div>
          </details>
          {entries.some(other => other.id !== row.id &&
            countDay.format(new Date(row.timestamp)) === countDay.format(new Date(other.timestamp)) &&
            sameCount(countIdentity(row), countIdentity(other))) &&
            <p className="font-semibold text-amber-700 dark:text-amber-300">Kemungkinan hitung berulang</p>}
        </article>;
      })}
    </section>
    {scanner && <BarcodeScannerModal isOpen stock={stock} title="Scan barcode barang" onClose={() => setScanner(false)}
      onScanSuccess={value => { setBarcode(value); setSkuId(''); setBrand(''); setSkuName(''); lookUp(value); setScanner(false); }} />}
  </section>;
}
