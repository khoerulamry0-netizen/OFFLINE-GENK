import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { ClipboardCheck, Download } from 'lucide-react';
import type { CatalogItem, PhysicalAuditItem, StockItem, Warehouse } from '../types';
import { computeStockAccuracy, type AccuracyGroup, type CountMode } from '../utils/stockAccuracy';

type Preset = '7d' | '30d' | '90d' | 'custom';

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const toDateInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtInt = (n: number) => n.toLocaleString('id-ID');
const fmtSigned = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString('id-ID');
const fmtRp = (n: number | null) => (n == null ? '-' : (n < 0 ? '−Rp ' : 'Rp ') + Math.abs(Math.round(n)).toLocaleString('id-ID'));
const fmtPct = (n: number | null) => (n == null ? '-' : `${n.toLocaleString('id-ID', { maximumFractionDigits: 1 })}%`);
const groupPct = (g: AccuracyGroup) => (g.lines ? Math.round((g.accurate / g.lines) * 1000) / 10 : null);

const KIND_LABEL: Record<string, string> = {
  MATCH: 'Cocok',
  PLUS: 'Lebih',
  MINUS: 'Kurang',
  FOUND: 'Temuan (sistem 0)',
  MISSING: 'Hilang (fisik 0)',
};

function pctTone(n: number | null) {
  if (n == null) return 'text-slate-300';
  if (n >= 98) return 'text-emerald-400';
  if (n >= 95) return 'text-amber-300';
  return 'text-rose-400';
}

function Tile({ label, value, hint, tone = 'text-slate-100' }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-[#11151C] p-3">
      <div className="text-[10px] font-bold uppercase text-slate-400">{label}</div>
      <div className={`mt-1 text-xl font-black ${tone}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-slate-500">{hint}</div>}
    </div>
  );
}

function GroupTable({ title, rows, keyLabel, limit = 15, showValue }: { title: string; rows: AccuracyGroup[]; keyLabel: string; limit?: number; showValue: boolean }) {
  return (
    <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-4">
      <h3 className="text-sm font-black text-slate-100">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-xs text-slate-500">Tidak ada data.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="text-slate-500">
              <tr>
                <th className="p-1.5">{keyLabel}</th>
                <th className="p-1.5 text-right">Baris</th>
                <th className="p-1.5 text-right">Akurat</th>
                <th className="p-1.5 text-right">Sistem (pcs)</th>
                <th className="p-1.5 text-right">Selisih bersih</th>
                <th className="p-1.5 text-right">Selisih absolut</th>
                {showValue && <th className="p-1.5 text-right">Nilai selisih</th>}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map(g => (
                <tr key={g.key} className="border-t border-slate-800 text-slate-300">
                  <td className="p-1.5 font-mono text-slate-100">{g.key}</td>
                  <td className="p-1.5 text-right">{fmtInt(g.lines)}</td>
                  <td className={`p-1.5 text-right font-bold ${pctTone(groupPct(g))}`}>{fmtPct(groupPct(g))}</td>
                  <td className="p-1.5 text-right">{fmtInt(g.systemQty)}</td>
                  <td className={`p-1.5 text-right ${g.netVariance < 0 ? 'text-rose-300' : g.netVariance > 0 ? 'text-amber-200' : ''}`}>{fmtSigned(g.netVariance)}</td>
                  <td className="p-1.5 text-right">{fmtInt(g.absVariance)}</td>
                  {showValue && <td className="p-1.5 text-right">{fmtRp(g.valueVariance)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > limit && <p className="mt-1 text-[11px] text-slate-500">+{rows.length - limit} lainnya ada di file Excel.</p>}
        </div>
      )}
    </div>
  );
}

/** Inventory record accuracy from approved DCC / stock-opname results. */
export default function StockAccuracyReport({
  audits,
  catalog,
  stock,
  warehouses = [],
}: {
  audits: PhysicalAuditItem[];
  catalog: CatalogItem[];
  stock: StockItem[];
  warehouses?: Warehouse[];
}) {
  const today = startOfDay(new Date());
  const [preset, setPreset] = useState<Preset>('30d');
  const [from, setFrom] = useState(toDateInput(addDays(today, -29)));
  const [to, setTo] = useState(toDateInput(today));
  const [warehouseId, setWarehouseId] = useState('');
  const [mode, setMode] = useState<CountMode>('ALL');
  const [tolerancePct, setTolerancePct] = useState(0);

  const range = useMemo(() => {
    const t = startOfDay(new Date());
    if (preset === '7d') return { from: addDays(t, -6), to: addDays(t, 1) };
    if (preset === '30d') return { from: addDays(t, -29), to: addDays(t, 1) };
    if (preset === '90d') return { from: addDays(t, -89), to: addDays(t, 1) };
    return { from: new Date(from + 'T00:00:00'), to: addDays(new Date(to + 'T00:00:00'), 1) };
  }, [preset, from, to]);
  const invalidRange = !(range.from.getTime() < range.to.getTime());

  const report = useMemo(
    () =>
      computeStockAccuracy(invalidRange ? [] : audits, {
        fromMs: range.from.getTime(),
        toMs: range.to.getTime(),
        warehouseId: warehouseId || null,
        mode,
        tolerancePct,
        catalog,
        stock,
      }),
    [audits, catalog, stock, range, warehouseId, mode, tolerancePct, invalidRange]
  );
  const t = report.totals;
  const showValue = t.valueVariance != null;
  const coveragePct = report.coverage.skuWithStock ? Math.round((report.coverage.skuCounted / report.coverage.skuWithStock) * 1000) / 10 : null;
  const locCoveragePct = report.coverage.locationsWithStock ? Math.round((report.coverage.locationsCounted / report.coverage.locationsWithStock) * 1000) / 10 : null;
  const periodLabel = `${toDateInput(range.from)}_sd_${toDateInput(addDays(range.to, -1))}`;

  const exportXlsx = () => {
    const groupRows = (rows: AccuracyGroup[], label: string) =>
      rows.map(g => ({
        [label]: g.key,
        BARIS: g.lines,
        'BARIS AKURAT': g.accurate,
        'AKURASI BARIS (%)': groupPct(g) ?? '',
        'QTY SISTEM': g.systemQty,
        'QTY FISIK': g.physicalQty,
        'SELISIH BERSIH': g.netVariance,
        'SELISIH ABSOLUT': g.absVariance,
        'NILAI SELISIH (RP)': g.valueVariance ?? '',
      }));
    const summary = [
      { METRIK: 'Periode', NILAI: periodLabel.replace('_sd_', ' s/d ') },
      { METRIK: 'Gudang', NILAI: warehouseId || 'Semua' },
      { METRIK: 'Jenis hitung', NILAI: mode === 'ALL' ? 'Semua' : mode },
      { METRIK: 'Toleransi (%)', NILAI: tolerancePct },
      { METRIK: 'Baris dihitung (final)', NILAI: t.lines },
      { METRIK: 'Akurasi baris (%)', NILAI: t.lineAccuracyPct ?? '' },
      { METRIK: 'Akurasi unit (%)', NILAI: t.unitAccuracyPct ?? '' },
      { METRIK: 'Qty sistem', NILAI: t.systemQty },
      { METRIK: 'Qty fisik', NILAI: t.physicalQty },
      { METRIK: 'Selisih bersih (pcs)', NILAI: t.netVariance },
      { METRIK: 'Selisih absolut (pcs)', NILAI: t.absVariance },
      { METRIK: 'Nilai selisih (Rp, harga jual)', NILAI: t.valueVariance ?? '' },
      { METRIK: 'Cakupan SKU', NILAI: `${report.coverage.skuCounted} dari ${report.coverage.skuWithStock}` },
      { METRIK: 'Cakupan lokasi', NILAI: `${report.coverage.locationsCounted} dari ${report.coverage.locationsWithStock}` },
      { METRIK: 'Menunggu persetujuan', NILAI: report.pending.awaitingApproval },
      { METRIK: 'Diminta hitung ulang', NILAI: report.pending.recount },
    ];
    const detail = report.lines.map(l => ({
      WAKTU: new Date(l.timestamp).toLocaleString('id-ID'),
      GUDANG: l.warehouseId,
      LOKASI: l.location,
      SKU: l.skuId,
      'NAMA BARANG': l.skuName,
      BRAND: l.brand,
      ED: l.expiredDate,
      'QTY SISTEM': l.systemQty,
      'QTY FISIK': l.physicalQty,
      SELISIH: l.difference,
      HASIL: KIND_LABEL[l.kind],
      AKURAT: l.accurate ? 'YA' : 'TIDAK',
      'NILAI SELISIH (RP)': l.value ?? '',
      JENIS: l.mode,
      OPERATOR: l.operator,
    }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(summary), 'Ringkasan');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(detail), 'Detail');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(groupRows(report.byDay, 'TANGGAL')), 'Per Hari');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(groupRows(report.bySku, 'SKU')), 'Per SKU');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(groupRows(report.byBrand, 'BRAND')), 'Per Brand');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(groupRows(report.byZone, 'ZONA')), 'Per Zona');
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(groupRows(report.byOperator, 'OPERATOR')), 'Per Operator');
    XLSX.writeFile(book, `Akurasi_Stok_${periodLabel}.xlsx`);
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
  const kindCounts = [
    { label: 'Cocok', n: t.lines - t.plus - t.minus - t.found - t.missing },
    { label: 'Lebih', n: t.plus },
    { label: 'Kurang', n: t.minus },
    { label: 'Temuan (sistem 0)', n: t.found },
    { label: 'Hilang (fisik 0)', n: t.missing },
  ];

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-black text-slate-100">
              <ClipboardCheck className="h-5 w-5 text-indigo-400" /> Akurasi Stok
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Dari hasil DCC dan stok opname yang sudah disetujui. Satu baris = satu SKU di satu lokasi dan ED.
            </p>
          </div>
          <button
            type="button"
            onClick={exportXlsx}
            disabled={t.lines === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            <Download className="h-4 w-4" /> Ekspor Excel
          </button>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {presetBtn('7d', '7 hari')}
          {presetBtn('30d', '30 hari')}
          {presetBtn('90d', '90 hari')}
          {presetBtn('custom', 'Pilih tanggal')}
          {preset === 'custom' && (
            <span className="flex items-center gap-1 text-xs text-slate-300">
              <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1" />
              s/d
              <input type="date" value={to} onChange={e => setTo(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1" />
            </span>
          )}
          <select aria-label="Gudang" value={warehouseId} onChange={e => setWarehouseId(e.target.value)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200">
            <option value="">Semua gudang</option>
            {warehouses.map(w => (
              <option key={w.id} value={w.id}>{w.name || w.id}</option>
            ))}
          </select>
          <select aria-label="Jenis hitung" value={mode} onChange={e => setMode(e.target.value as CountMode)} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200">
            <option value="ALL">DCC + Opname</option>
            <option value="DCC">DCC saja</option>
            <option value="OPNAME">Opname saja</option>
          </select>
          <select aria-label="Toleransi" value={tolerancePct} onChange={e => setTolerancePct(Number(e.target.value))} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-slate-200">
            <option value={0}>Toleransi 0% (harus pas)</option>
            <option value={1}>Toleransi 1%</option>
            <option value={2}>Toleransi 2%</option>
            <option value={5}>Toleransi 5%</option>
          </select>
        </div>
        {invalidRange && <p className="mt-2 text-xs text-rose-300">Tanggal akhir harus sama atau setelah tanggal awal.</p>}
        {(report.pending.awaitingApproval > 0 || report.pending.recount > 0) && (
          <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            Belum dihitung dalam akurasi: {fmtInt(report.pending.awaitingApproval)} baris menunggu persetujuan, {fmtInt(report.pending.recount)} baris diminta hitung ulang.
          </p>
        )}
      </div>

      {t.lines === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-6 text-center text-sm text-slate-400">
          Belum ada hasil hitung yang disetujui pada periode dan filter ini.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Tile label="Akurasi baris" value={fmtPct(t.lineAccuracyPct)} hint={`${fmtInt(t.accurate)} dari ${fmtInt(t.lines)} baris akurat`} tone={pctTone(t.lineAccuracyPct)} />
            <Tile label="Akurasi unit" value={fmtPct(t.unitAccuracyPct)} hint={`selisih ${fmtInt(t.absVariance)} dari ${fmtInt(t.systemQty)} pcs sistem`} tone={pctTone(t.unitAccuracyPct)} />
            <Tile label="Selisih bersih" value={`${fmtSigned(t.netVariance)} pcs`} hint="fisik − sistem" tone={t.netVariance < 0 ? 'text-rose-400' : t.netVariance > 0 ? 'text-amber-300' : 'text-emerald-400'} />
            <Tile label="Nilai selisih" value={fmtRp(t.valueVariance)} hint={showValue ? 'bersih, pakai harga jual katalog' : 'harga jual belum diisi'} />
            <Tile label="Cakupan SKU" value={fmtPct(coveragePct)} hint={`${fmtInt(report.coverage.skuCounted)} dari ${fmtInt(report.coverage.skuWithStock)} SKU berstok`} />
            <Tile label="Cakupan lokasi" value={fmtPct(locCoveragePct)} hint={`${fmtInt(report.coverage.locationsCounted)} dari ${fmtInt(report.coverage.locationsWithStock)} lokasi berstok`} />
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#11151C] p-4">
            <h3 className="text-sm font-black text-slate-100">Hasil hitung</h3>
            <div className="mt-2 flex flex-wrap gap-2 text-xs">
              {kindCounts.map(k => (
                <span key={k.label} className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-300">
                  {k.label}: <b className="text-slate-100">{fmtInt(k.n)}</b>
                </span>
              ))}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Akurasi baris = baris yang qty fisiknya sama dengan sistem (atau dalam toleransi) dibagi semua baris. Akurasi unit = 1 − total selisih absolut ÷ total qty sistem.
              Target umum gudang: ≥ 98%.
            </p>
          </div>

          <GroupTable title="Per hari" rows={report.byDay} keyLabel="Tanggal" limit={90} showValue={showValue} />
          <GroupTable title="SKU dengan selisih terbesar" rows={report.bySku} keyLabel="SKU" showValue={showValue} />
          <div className="grid gap-4 xl:grid-cols-2">
            <GroupTable title="Per brand (akurasi terendah dulu)" rows={report.byBrand} keyLabel="Brand" showValue={showValue} />
            <GroupTable title="Per zona lokasi (akurasi terendah dulu)" rows={report.byZone} keyLabel="Zona" showValue={showValue} />
          </div>
          <GroupTable title="Per petugas hitung" rows={report.byOperator} keyLabel="Petugas" showValue={showValue} />
        </>
      )}
    </div>
  );
}
