import { useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { AlertTriangle, Download, Settings2 } from 'lucide-react';
import type { CatalogItem, OutboundItem, StockItem } from '../types';
import { computeMinStockAlerts, normalizeMinStock } from '../utils/minStock';

const PREVIEW_ROWS = 8;

/** Dashboard card: SKUs whose free stock is below the minimum set in the catalog. */
export default function MinStockAlertPanel({
  catalog,
  stock,
  orders,
  canManage,
  onOpenCatalog,
}: {
  catalog: CatalogItem[];
  stock: StockItem[];
  orders: OutboundItem[];
  canManage: boolean;
  onOpenCatalog?: () => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const configured = useMemo(() => catalog.filter(c => normalizeMinStock(c.minStock)).length, [catalog]);
  const alerts = useMemo(() => computeMinStockAlerts(catalog, stock, orders), [catalog, stock, orders]);

  if (!configured) {
    if (!canManage) return null;
    return (
      <div className="rounded-xl border border-slate-800 bg-[#11141B] px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-slate-400">
          <b className="text-slate-200">Stok minimum belum diatur.</b> Isi "Stok Minimum" per SKU di Katalog Barang (form edit atau kolom
          STOK MINIMUM saat impor Excel) agar WMS memberi peringatan sebelum stok habis.
        </span>
        {onOpenCatalog && (
          <button type="button" onClick={onOpenCatalog} className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-200 font-bold hover:bg-slate-800 cursor-pointer flex items-center gap-1">
            <Settings2 className="w-3.5 h-3.5" /> Atur di Katalog
          </button>
        )}
      </div>
    );
  }

  const exportXlsx = () => {
    const rows = alerts.map((a, i) => ({
      NO: i + 1,
      'SKU ID': a.skuId,
      'NAMA BARANG': a.skuName,
      BRAND: a.brand || '',
      'STOK MINIMUM (PCS)': a.minStock,
      'STOK BEBAS (PCS)': a.freeQty,
      'STOK BAIK TERMASUK DIPESAN (PCS)': a.goodQty,
      'KEKURANGAN (PCS)': a.shortBy,
    }));
    const sheet = XLSX.utils.json_to_sheet(rows);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Stok Minimum');
    XLSX.writeFile(book, `Stok_Di_Bawah_Minimum_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const visible = showAll ? alerts : alerts.slice(0, PREVIEW_ROWS);
  const ok = alerts.length === 0;

  return (
    <section
      aria-label="Stok di bawah minimum"
      className={`rounded-xl border p-4 space-y-3 ${ok ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-rose-500/40 bg-rose-500/5'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-black text-slate-100">
          <AlertTriangle className={`w-4 h-4 ${ok ? 'text-emerald-400' : 'text-rose-400'}`} />
          {ok ? 'Semua SKU di atas stok minimum' : `${alerts.length} SKU di bawah stok minimum`}
          <span className="text-[11px] font-semibold text-slate-400">({configured} SKU punya stok minimum)</span>
        </h3>
        <div className="flex gap-2">
          {!ok && (
            <button type="button" onClick={exportXlsx} className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-200 text-xs font-bold hover:bg-slate-800 cursor-pointer flex items-center gap-1">
              <Download className="w-3.5 h-3.5" /> Unduh Excel
            </button>
          )}
          {canManage && onOpenCatalog && (
            <button type="button" onClick={onOpenCatalog} className="px-3 py-1.5 rounded-lg border border-slate-700 text-slate-200 text-xs font-bold hover:bg-slate-800 cursor-pointer flex items-center gap-1">
              <Settings2 className="w-3.5 h-3.5" /> Atur di Katalog
            </button>
          )}
        </div>
      </div>
      {!ok && (
        <div className="overflow-x-auto rounded-lg border border-slate-800">
          <table className="w-full text-xs">
            <thead className="bg-slate-900/80 text-slate-400 text-[10px] uppercase">
              <tr>
                <th className="p-2 text-left">SKU</th>
                <th className="p-2 text-left">Nama Barang</th>
                <th className="p-2 text-right">Minimum</th>
                <th className="p-2 text-right">Stok Bebas</th>
                <th className="p-2 text-right">Kurang</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(a => (
                <tr key={a.skuId} className="border-t border-slate-800/70">
                  <td className="p-2 font-mono font-bold text-slate-200 whitespace-nowrap">{a.skuId}</td>
                  <td className="p-2 text-slate-300">{a.skuName}</td>
                  <td className="p-2 text-right font-mono text-slate-300">{a.minStock.toLocaleString('id-ID')}</td>
                  <td className={`p-2 text-right font-mono font-bold ${a.freeQty === 0 ? 'text-rose-400' : 'text-amber-300'}`}>
                    {a.freeQty.toLocaleString('id-ID')}
                    {a.goodQty > a.freeQty && (
                      <span className="block text-[10px] font-normal text-slate-500">{a.goodQty.toLocaleString('id-ID')} termasuk dipesan</span>
                    )}
                  </td>
                  <td className="p-2 text-right font-mono font-bold text-rose-300">{a.shortBy.toLocaleString('id-ID')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {alerts.length > PREVIEW_ROWS && (
            <button type="button" onClick={() => setShowAll(v => !v)} className="w-full py-2 text-xs font-bold text-indigo-300 hover:bg-slate-900 cursor-pointer">
              {showAll ? 'Tampilkan lebih sedikit' : `Lihat semua ${alerts.length} SKU`}
            </button>
          )}
        </div>
      )}
      <p className="text-[10px] text-slate-500">
        Stok bebas = stok layak pick (bukan rusak/kedaluwarsa/karantina/buffer) dikurangi qty yang sudah dipesan order Pending, semua gudang di cabang ini.
      </p>
    </section>
  );
}
