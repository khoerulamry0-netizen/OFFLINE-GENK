import type { SortBasketSlot } from './MabangWmsOutbound';

import { scanServerUnavailable } from '../utils/packingValidation';
import { DEV_BASELINE_SORTING, SERVER_SCAN_ENABLED } from '../supabase';
import { Scan, Package, Layers, Check, Copy, X, Minimize2 } from 'lucide-react';
import { getBarcodeForSku } from '../data/barcodeMap';

/** Extracted from MabangWmsOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface MabangSortingScreenProps {
  allBasketsBound: boolean;
  clearSortSessionFromStorage: (masterBasket?: string | null) => void;
  clearSortingIndicatorOnSelection: boolean;
  copiedKey: string;
  handleApplyPackerPrefix: (prefixToUse?: string) => boolean;
  handleBaselineEndSorting: () => Promise<void>;
  handleBaselineLoadSortTask: (e?: React.FormEvent) => Promise<void>;
  handleBaselineSortScanProduct: (e?: React.FormEvent) => void;
  handleBindSlotBasket: (slotNum: number, basketVal?: string) => void;
  handleCopyText: (text: string, key: string, e?: React.MouseEvent) => Promise<void>;
  handleEndSorting: () => Promise<void>;
  handleLoadSortTask: (e?: React.FormEvent | null, explicitQuery?: string) => Promise<void>;
  handleRecoverSorting: () => Promise<void>;
  handleSortScanProduct: (e?: React.FormEvent) => Promise<void>;
  nextUnboundSlot: SortBasketSlot;
  resolveSortingTarget: (barcode: string, orders: { reference: string; basket: string; }[]) => Promise<string>;
  saveSortSessionToStorage: (masterBasket: string, packerPrefix: string, slots: SortBasketSlot[]) => void;
  savingSort: boolean;
  setSortBasketInputManual: React.Dispatch<React.SetStateAction<string>>;
  setSortLastAssignedSlot: React.Dispatch<React.SetStateAction<number>>;
  setSortLastScannedSku: React.Dispatch<React.SetStateAction<{ skuId: string; skuName: string; barcode: string; basketCode: string; slotNumber: number; itemScanned: number; itemRequired: number; }>>;
  setSortNotification: React.Dispatch<React.SetStateAction<{ type: "success" | "error" | "info"; message: string; }>>;
  setSortPackerPrefix: React.Dispatch<React.SetStateAction<string>>;
  setSortProductInput: React.Dispatch<React.SetStateAction<string>>;
  setSortRightPanelMode: React.Dispatch<React.SetStateAction<"sku" | "slot">>;
  setSortSelectedSlotNumber: React.Dispatch<React.SetStateAction<number>>;
  setSortSlots: React.Dispatch<React.SetStateAction<SortBasketSlot[]>>;
  setSortTargetSlotForBind: React.Dispatch<React.SetStateAction<number>>;
  setSortTaskInput: React.Dispatch<React.SetStateAction<string>>;
  sortActiveMasterBasket: string;
  sortBasketInputManual: string;
  sortBasketInputRef: React.RefObject<HTMLInputElement>;
  sortCompactMode: boolean;
  sortLastAssignedSlot: number;
  sortLastScannedSku: { skuId: string; skuName: string; barcode: string; basketCode: string; slotNumber: number; itemScanned: number; itemRequired: number; };
  sortNotification: { type: "success" | "error" | "info"; message: string; };
  sortPackerPrefix: string;
  sortPackerPrefixRef: React.RefObject<HTMLInputElement>;
  sortProductInput: string;
  sortProductRef: React.RefObject<HTMLInputElement>;
  sortRightPanelMode: "sku" | "slot";
  sortSelectedSlotNumber: number;
  sortServerReady: boolean;
  sortSlots: SortBasketSlot[];
  sortTargetSlotForBind: number;
  sortTaskInput: string;
  sortTaskInputRef: React.RefObject<HTMLInputElement>;
  toggleSortCompactMode: () => void;
  useBaselineSort: boolean;
}

export default function MabangSortingScreen({
  allBasketsBound,
  clearSortSessionFromStorage,
  clearSortingIndicatorOnSelection,
  copiedKey,
  handleApplyPackerPrefix,
  handleBaselineEndSorting,
  handleBaselineLoadSortTask,
  handleBaselineSortScanProduct,
  handleBindSlotBasket,
  handleCopyText,
  handleEndSorting,
  handleLoadSortTask,
  handleRecoverSorting,
  handleSortScanProduct,
  nextUnboundSlot,
  resolveSortingTarget,
  saveSortSessionToStorage,
  savingSort,
  setSortBasketInputManual,
  setSortLastAssignedSlot,
  setSortLastScannedSku,
  setSortNotification,
  setSortPackerPrefix,
  setSortProductInput,
  setSortRightPanelMode,
  setSortSelectedSlotNumber,
  setSortSlots,
  setSortTargetSlotForBind,
  setSortTaskInput,
  sortActiveMasterBasket,
  sortBasketInputManual,
  sortBasketInputRef,
  sortCompactMode,
  sortLastAssignedSlot,
  sortLastScannedSku,
  sortNotification,
  sortPackerPrefix,
  sortPackerPrefixRef,
  sortProductInput,
  sortProductRef,
  sortRightPanelMode,
  sortSelectedSlotNumber,
  sortServerReady,
  sortSlots,
  sortTargetSlotForBind,
  sortTaskInput,
  sortTaskInputRef,
  toggleSortCompactMode,
  useBaselineSort,
}: MabangSortingScreenProps) {
  const boundCount = sortSlots.filter(s => s.isBasketBound).length;
  const completedCount = sortSlots.filter(s => s.isComplete).length;
  const totalBatchQty = sortSlots.reduce((sum, s) => sum + s.order.totalQty, 0);
  const totalBatchScanned = sortSlots.reduce(
    (sum, s) => sum + Object.values(s.itemsDecomposed).reduce((a, b) => a + b, 0),
    0
  );
  const allSlotsComplete = sortSlots.length > 0 && sortSlots.every(s => s.isComplete);
  const selectedSlot = sortSlots.find(s => s.slotNumber === (sortSelectedSlotNumber || 1)) || sortSlots[0] || null;
  const lastAssignedSlotObj = sortLastAssignedSlot
    ? sortSlots.find(s => s.slotNumber === sortLastAssignedSlot) || null
    : null;
  const showAssignedBanner = Boolean(lastAssignedSlotObj);
  const pickerDisplay = sortSlots[0]?.order.pickedBy || sortSlots[0]?.order.pickingBy || '-';
  const heroSlotObj = showAssignedBanner
    ? lastAssignedSlotObj
    : sortLastScannedSku
    ? sortSlots.find(s => s.slotNumber === sortLastScannedSku.slotNumber) || null
    : null;
  const heroSlotDecomp = heroSlotObj
    ? Object.values(heroSlotObj.itemsDecomposed).reduce((a, b) => a + b, 0)
    : 0;
  
  return (
  <div className="space-y-2.5">
    {DEV_BASELINE_SORTING ? <div role="status" className="p-2.5 bg-amber-100 text-amber-900 font-bold text-xs rounded border border-amber-300">Mode sortir baseline untuk pengujian development lokal. Scan belum divalidasi server; jangan gunakan untuk operasional.</div> :
      SERVER_SCAN_ENABLED && !sortServerReady && <div role="alert" className="p-2.5 bg-amber-100 text-amber-900 font-bold text-xs rounded border border-amber-300">{scanServerUnavailable}</div>}
  
    {/* Green Tips Strip (Mabang WMS style - ringkas 1 baris) */}
    <div className="wms-info-panel bg-[#E7F6E7] border border-[#BDE5BD] text-[#2F6F2F] text-xs px-3 py-2 rounded-md leading-snug shadow-xs">
      <span className="font-bold">Tips! </span>
      <span>1. Scan keranjang induk (contoh: GB-01) untuk memuat batch order &rarr; </span>
      <span>2. Pastikan 20 anak keranjang terikat (isi Kode Packer bila memakai awalan otomatis) &rarr; </span>
      <span className="text-[#D32F2F] font-bold">{useBaselineSort ? '3. Scan barcode SKU; sistem menentukan basket tujuan otomatis.' : resolveSortingTarget ? '3. Scan barcode SKU; server menentukan basket tujuan otomatis.' : '3. Pilih basket tujuan, lalu scan barcode produk untuk divalidasi server.'}</span>
    </div>
  
    {/* Top Action Toolbar + Picker/Induk Info + Hero Status Container */}
    <div className="bg-white rounded-md border border-slate-300 shadow-xs overflow-hidden">
      {/* Toolbar Row */}
      <div className="p-2.5 border-b border-slate-200 flex flex-wrap items-center gap-2 bg-[#FAFAFA]">
        {/* 1. Muat Induk */}
        <form onSubmit={useBaselineSort ? handleBaselineLoadSortTask : handleLoadSortTask} className="flex items-center text-xs border border-slate-300 rounded overflow-hidden bg-white">
          <span className="px-2 py-1.5 bg-slate-100 text-slate-700 border-r border-slate-300 font-bold whitespace-nowrap">1. Muat Induk</span>
          <input
            ref={sortTaskInputRef} data-wms-scan="submit"
            type="text"
            placeholder="Pindai keranjang induk (contoh GB-01)..."
            value={sortTaskInput}
            onChange={e => setSortTaskInput(e.target.value)}
            className="px-2 py-1.5 text-xs outline-none w-40 sm:w-48 text-slate-800 focus:ring-1 focus:ring-sky-500"
          />
          <button type="submit" className="px-2.5 py-1.5 bg-sky-50 text-sky-700 font-bold border-l border-slate-300 hover:bg-sky-100 whitespace-nowrap cursor-pointer">
            Muat Order
          </button>
        </form>
  
        {/* 2. Kode Packer */}
        <div className="flex items-center text-xs border border-indigo-300 bg-indigo-50/40 rounded overflow-hidden">
          <span className="px-2 py-1.5 bg-indigo-600 text-white font-bold shrink-0 whitespace-nowrap">
            2. Kode Packer
          </span>
          <input
            ref={sortPackerPrefixRef} data-wms-scan="submit"
            type="text"
            placeholder="Kosong (Manual)"
            value={sortPackerPrefix}
            onChange={e => setSortPackerPrefix(e.target.value.toUpperCase())}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const applied = sortPackerPrefix.trim() ? handleApplyPackerPrefix() : true;
                if (applied) {
                  setTimeout(() => {
                    sortProductRef.current?.focus();
                    sortProductRef.current?.select();
                  }, 100);
                }
              }
            }}
            className="px-2 py-1.5 text-xs font-black font-mono w-24 text-center uppercase bg-white outline-none text-indigo-950 focus:ring-1 focus:ring-indigo-500 placeholder:text-slate-400 placeholder:font-normal"
          />
          {sortPackerPrefix.trim() ? (
            <button
              type="button"
              onClick={() => handleApplyPackerPrefix()}
              className="px-2 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer shrink-0 transition-colors whitespace-nowrap"
              title={`Terapkan kode ${sortPackerPrefix}1 s/d ${sortPackerPrefix}${sortSlots.length || 20} ke semua slot`}
            >
              Setel ({sortPackerPrefix}1-{sortPackerPrefix}{sortSlots.length || 20})
            </button>
          ) : null}
        </div>
  
        {/* 3. Scan Produk */}
        <form onSubmit={useBaselineSort ? handleBaselineSortScanProduct : handleSortScanProduct} className={`wms-scan-field flex items-center text-xs border rounded overflow-hidden bg-white ${
          allBasketsBound
            ? 'border-emerald-500 ring-2 ring-emerald-200'
            : 'border-slate-300'
        }`}>
          <span className={`px-2 py-1.5 font-bold text-white whitespace-nowrap ${allBasketsBound ? 'bg-emerald-600' : 'bg-slate-500'}`}>
            3. Scan Produk
          </span>
          <input
            type="text"
            placeholder="Tembak barcode SKU untuk sortir..."
            ref={sortProductRef} data-wms-scan="submit"
            value={sortProductInput}
            onChange={e => setSortProductInput(e.target.value)}
            disabled={savingSort || sortSlots.length === 0}
            className="px-2.5 py-1.5 text-xs outline-none w-44 sm:w-52 text-slate-800 focus:ring-1 focus:ring-emerald-500"
          />
        </form>
  
        {/* Selesaikan sortir */}
        <button
          onClick={useBaselineSort ? handleBaselineEndSorting : handleEndSorting}
          disabled={useBaselineSort
            ? savingSort || sortSlots.length === 0 || !allBasketsBound || sortSlots.some(s=>!s.isComplete)
            : !SERVER_SCAN_ENABLED || !sortServerReady || savingSort || sortSlots.length === 0 || !allBasketsBound || sortSlots.some(s=>!s.isComplete)}
          className={`px-3 py-1.5 text-xs font-bold rounded flex items-center gap-1.5 shadow-xs transition-all cursor-pointer whitespace-nowrap ${
            sortSlots.length > 0 && allBasketsBound && allSlotsComplete
              ? 'bg-[#52C41A] hover:bg-emerald-600 text-white ring-2 ring-emerald-300'
              : sortSlots.length > 0 && allBasketsBound
              ? 'bg-[#52C41A]/80 hover:bg-emerald-600 text-white'
              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
          }`}
        >
          <Check className="w-3.5 h-3.5" />
          <span>{savingSort ? 'Menyimpan sortir…' : 'Selesaikan sortir'}</span>
        </button>
  
        {!useBaselineSort && (
          <button
            type="button"
            onClick={handleRecoverSorting}
            disabled={!SERVER_SCAN_ENABLED || savingSort || sortSlots.length === 0}
            className="px-2.5 py-1.5 text-xs font-bold rounded bg-[#1890FF] hover:bg-sky-600 text-white disabled:bg-slate-300 cursor-pointer whitespace-nowrap"
          >
            Pulihkan sesi
          </button>
        )}
  
        {sortSlots.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (window.confirm(`Apakah Anda yakin ingin mereset sesi sortir untuk keranjang induk "${sortActiveMasterBasket || 'ini'}"?\n\nSeluruh barang yang telah discan akan dikembalikan ke 0 untuk batch ini.`)) {
                clearSortSessionFromStorage(sortActiveMasterBasket);
                const resetSlots = sortSlots.map(s => {
                  const initialDecomp: { [itemId: string]: number } = {};
                  s.order.items.forEach(it => { initialDecomp[it.id] = 0; });
                  return {
                    ...s,
                    itemsDecomposed: initialDecomp,
                    isComplete: false
                  };
                });
                setSortSlots(resetSlots);
                setSortLastAssignedSlot(null);
                setSortLastScannedSku(null);
                if (sortActiveMasterBasket) {
                  saveSortSessionToStorage(sortActiveMasterBasket, sortPackerPrefix, resetSlots);
                }
                setSortNotification({ type: 'info', message: 'Sesi sortir berhasil di-reset kembali ke 0.' });
              }
            }}
            disabled={savingSort}
            className="px-2.5 py-1.5 text-xs font-bold rounded bg-rose-50 text-rose-700 border border-rose-300 hover:bg-rose-100 transition-colors cursor-pointer whitespace-nowrap"
            title="Mulai ulang sortir keranjang induk ini dari 0"
          >
            Mulai Ulang (Reset 0)
          </button>
        )}
  
        {/* Mabang Right Info Readout: Picker & Induk */}
        <div className="ml-auto flex items-center gap-2 text-xs">
          {sortActiveMasterBasket && (
            <span className="px-2 py-0.5 bg-sky-100 text-sky-800 border border-sky-200 rounded font-mono font-bold">
              Induk: {sortActiveMasterBasket}
            </span>
          )}
          <span className="text-slate-500 font-medium">Picker:</span>
          <span className="font-bold text-[#1890FF]">{pickerDisplay}</span>
        </div>
      </div>
  
      {/* Mabang 3-Column Hero Status Strip: Basket | SKU / Barcode | Tersortir / Total */}
      <div className="bg-[#F2F4F7]">
        <div className="grid grid-cols-3 text-center text-[11px] font-semibold text-slate-600 border-b border-slate-200 bg-[#E8ECEF] py-1">
          <span>Basket</span>
          <span>SKU / Barcode</span>
          <span>Tersortir / Total</span>
        </div>
  
        {allSlotsComplete ? (
          <div className="py-3.5 px-4 text-center bg-[#EDF8EE]">
            <span className="block text-xl sm:text-2xl font-black text-[#00897B] tracking-tight">
              Sortir Batch Selesai — Klik &ldquo;Selesaikan sortir&rdquo;
            </span>
            <span className="block text-xs font-semibold text-emerald-700 mt-0.5">
              {completedCount}/{sortSlots.length} Keranjang Lengkap &middot; Total {totalBatchScanned}/{totalBatchQty} pcs
            </span>
          </div>
        ) : sortSlots.length > 0 && (showAssignedBanner || sortLastScannedSku) ? (
          <div className="grid grid-cols-3 items-center text-center py-2.5 px-3 bg-white">
            <div className="flex flex-col items-center justify-center min-w-0">
              <span className="text-3xl sm:text-4xl font-black font-mono text-[#00897B] leading-none truncate max-w-full">
                {showAssignedBanner ? lastAssignedSlotObj?.basketCode : sortLastScannedSku?.basketCode}
              </span>
              {showAssignedBanner && lastAssignedSlotObj && (
                <span className="mt-1 px-2 py-0.5 bg-amber-300 text-slate-950 rounded text-[11px] font-black">
                  Masukkan ke Keranjang: {lastAssignedSlotObj.basketCode}
                </span>
              )}
            </div>
  
            <div className="flex flex-col items-center justify-center px-2 min-w-0">
              <span className="text-sm sm:text-base font-black font-mono text-slate-900 truncate max-w-full">
                {sortLastScannedSku?.skuId || '-'}
              </span>
              {sortLastScannedSku?.barcode && (
                <span className="text-xs font-mono text-slate-600 truncate max-w-full">
                  {sortLastScannedSku.barcode}
                </span>
              )}
              {sortLastScannedSku?.skuName && (
                <span className="text-[11px] text-slate-500 truncate max-w-full" title={sortLastScannedSku.skuName}>
                  {sortLastScannedSku.skuName}
                </span>
              )}
            </div>
  
            <div className="flex flex-col items-center justify-center min-w-0">
              <span className="text-3xl sm:text-4xl font-black font-mono text-[#00897B] leading-none tabular-nums">
                {sortLastScannedSku ? `${sortLastScannedSku.itemScanned}/${sortLastScannedSku.itemRequired}` : '0/0'}
              </span>
              {heroSlotObj && (
                <span className="text-[11px] font-mono text-slate-500 mt-1">
                  Total keranjang: {heroSlotDecomp}/{heroSlotObj.order.totalQty} pcs
                </span>
              )}
            </div>
          </div>
        ) : sortSlots.length > 0 ? (
          <div className="px-4 py-2.5 flex items-center gap-3 bg-[#E9ECEF] text-slate-700 text-xs">
            <div className="w-6 h-6 rounded-full border border-slate-400 flex items-center justify-center text-slate-500 shrink-0 font-bold">
              {allBasketsBound ? '✓' : '!'}
            </div>
            <div>
              <div className="font-bold text-slate-800">
                {allBasketsBound ? 'Siap Sortir' : `Menunggu Pengikatan Keranjang (${boundCount}/${sortSlots.length})`}
              </div>
              <div className="text-[11px] text-slate-600">
                {allBasketsBound
                  ? 'Semua anak keranjang sudah terikat — silakan tembak barcode SKU pada kolom Scan Produk.'
                  : 'Isi/scan seluruh kode anak keranjang atau ketik Kode Packer sebelum memulai scan produk.'}
              </div>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-3 items-center text-center py-2.5 px-3 text-xs text-slate-400">
            <span className="font-mono font-bold">&mdash;</span>
            <span>Belum ada keranjang induk dimuat</span>
            <span className="font-mono font-bold">0/0</span>
          </div>
        )}
      </div>
    </div>
  
    {/* Notification alert (DIPERBESAR KHUSUSNYA JIKA ERROR / SALAH SCAN KARENA TANPA SPEAKER) */}
    {sortNotification && (
      sortNotification.type === 'error' ? (
        <div
          role="alert"
          className="wms-scan-error-alert w-full bg-rose-600 bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 text-white border-4 border-rose-950 rounded-xl p-3.5 sm:p-4 shadow-xl flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <div className="wms-scan-error-badge w-10 h-10 rounded-full bg-white text-rose-600 flex items-center justify-center font-black text-xl shrink-0 shadow-lg ring-4 ring-rose-300">
              ✕
            </div>
            <div>
              <div className="wms-scan-error-title text-[11px] font-black uppercase tracking-wider text-rose-100 flex items-center gap-1.5">
                <span className="wms-scan-error-dot w-2 h-2 rounded-full bg-white animate-ping"></span>
                PERINGATAN SALAH SCAN PRODUK (CEK VISUAL):
              </div>
              <div className="wms-scan-error-message text-sm sm:text-base md:text-lg font-black text-white leading-tight drop-shadow-sm mt-0.5">
                {sortNotification.message}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSortNotification(null)}
            className="wms-scan-error-close px-3 py-1.5 bg-black/40 hover:bg-black/60 text-white font-bold rounded-lg text-xs cursor-pointer shrink-0 transition-colors border border-white/20"
            title="Tutup Peringatan"
          >
            TUTUP (✕)
          </button>
        </div>
      ) : (
        <div
          className={`wms-scan-status-banner w-full text-xs sm:text-sm font-bold px-3.5 py-2.5 rounded-lg flex items-center justify-between shadow-xs ${
            sortNotification.type === 'success'
              ? 'is-success bg-emerald-500 text-white border border-emerald-600'
              : 'is-info bg-blue-600 text-white border border-blue-700'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="text-base">{sortNotification.type === 'success' ? '✓' : 'ℹ'}</span>
            <span>{sortNotification.message}</span>
          </div>
          <button type="button" onClick={() => setSortNotification(null)} className="text-white hover:text-slate-200 cursor-pointer p-1">
            <X className="w-4 h-4" />
          </button>
        </div>
      )
    )}
  
    {/* Main Mabang Split Area: Left 4x5 Task list Grid + Right Dual-Mode Panel */}
    <div className="bg-white rounded-md border border-slate-300 shadow-xs overflow-hidden">
      {sortSlots.length === 0 ? (
        <div className="py-14 text-center text-slate-400 space-y-2">
          <div className="w-14 h-14 mx-auto rounded-full bg-slate-100 flex items-center justify-center text-slate-300">
            <Layers className="w-8 h-8" />
          </div>
          <p className="text-sm font-bold text-slate-500">Keranjang Induk Belum Dimuat !</p>
          <p className="text-xs text-slate-400 font-mono">Scan barcode keranjang induk di atas untuk memecah ke 20 basket </p>
          <button
            onClick={() => DEV_BASELINE_SORTING ? handleBaselineLoadSortTask() : handleLoadSortTask()}
            disabled={!sortTaskInput.trim()}
            className="mt-3 px-4 py-2 text-xs font-bold bg-sky-500 hover:bg-sky-600 text-white rounded-lg shadow-xs cursor-pointer disabled:bg-slate-300"
          >
            Muat keranjang induk yang dipindai
          </button>
        </div>
      ) : (
        <div className="p-2.5 space-y-2.5">
          {/* Banner Input Manual Anak Keranjang jika ada yang belum terikat */}
          {!allBasketsBound && (
            <div className="bg-amber-50 border-2 border-amber-400 p-2.5 rounded-lg flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded bg-amber-500 text-white font-black flex items-center justify-center text-xs shrink-0">
                  #{sortTargetSlotForBind || nextUnboundSlot?.slotNumber || 1}
                </div>
                <div>
                  <div className="text-xs font-black text-amber-950 flex items-center gap-1.5 flex-wrap">
                    <span>Wajib Isi Manual Kode Anak Keranjang untuk Slot #{sortTargetSlotForBind || nextUnboundSlot?.slotNumber || 1}</span>
                    <span className="text-[10px] bg-amber-200 text-amber-900 px-1.5 py-0.5 rounded font-mono font-bold">
                      {boundCount} / {sortSlots.length} Terikat
                    </span>
                  </div>
                  <p className="text-[11px] text-amber-800">
                    Pindai barcode atau ketik kode anak keranjang fisik yang nantinya dimuat di menu Packing.
                  </p>
                </div>
              </div>
  
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleBindSlotBasket(sortTargetSlotForBind || nextUnboundSlot?.slotNumber || 1);
                }}
                className="flex items-center gap-1.5 ml-auto"
              >
                <input
                  ref={sortBasketInputRef} data-wms-scan="submit"
                  type="text"
                  placeholder={`Kode anak keranjang Slot #${sortTargetSlotForBind || nextUnboundSlot?.slotNumber || 1}...`}
                  value={sortBasketInputManual}
                  onChange={(e) => setSortBasketInputManual(e.target.value.toUpperCase())}
                  className="px-2.5 py-1.5 text-xs font-black font-mono bg-white border-2 border-amber-400 rounded outline-none text-slate-900 w-48 sm:w-60 focus:ring-2 focus:ring-amber-500 placeholder:text-slate-400 placeholder:font-normal"
                />
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-black rounded text-xs cursor-pointer transition-colors shrink-0"
                >
                  Ikat Slot #{sortTargetSlotForBind || nextUnboundSlot?.slotNumber || 1}
                </button>
              </form>
            </div>
          )}
  
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
            {/* PANEL KIRI (8/12): Mabang Task list 4 Kolom x 5 Baris */}
            <div className="lg:col-span-8 space-y-2">
              {/* Header Task list + Contoh Warna Status + Mode Kompak */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-slate-200 text-xs">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 font-bold text-slate-800">
                    <Layers className="w-3.5 h-3.5 text-slate-600" />
                    <span>Task list</span>
                  </span>
                  <span className="text-[11px] font-mono font-bold text-slate-600">
                    ({completedCount}/{sortSlots.length} Lengkap &middot; {totalBatchScanned}/{totalBatchQty} pcs)
                  </span>
                  <span className="text-[11px] font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded">
                    Terpilih: {selectedSlot?.basketCode || `Slot #${sortSelectedSlotNumber || 1} (Belum Diikat)`}
                  </span>
                </div>
  
                <div className="flex items-center gap-1.5 text-[11px] flex-wrap">
                  <span className="text-slate-500">Contoh:</span>
                  <span className="px-2 py-0.5 rounded bg-[#D9363E] text-white font-semibold">Belum Diikat / Error</span>
                  <span className="px-2 py-0.5 rounded bg-[#F5F7FA] border border-slate-300 text-slate-700 font-semibold">Menunggu sortir</span>
                  <span className="px-2 py-0.5 rounded bg-[#B7EB34] border border-[#8CCB1E] text-slate-900 font-semibold">Sortir lengkap</span>
                  <button
                    type="button"
                    onClick={toggleSortCompactMode}
                    className={`ml-1 px-2 py-0.5 text-[11px] font-bold rounded border transition-all cursor-pointer flex items-center gap-1 ${
                      sortCompactMode
                        ? 'bg-indigo-600 text-white border-indigo-500'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                    title="Mode Kompak untuk Layar Tablet / PDA Handheld agar 20 keranjang muat lebih rapat"
                  >
                    <Minimize2 className="w-3 h-3" />
                    <span>{sortCompactMode ? 'Kompak: ON' : 'Kompak: OFF'}</span>
                  </button>
                </div>
              </div>
  
              {/* Grid 4 Kolom x 5 Baris (20 Basket Fit Cleanly) */}
              <div className={`grid grid-cols-2 sm:grid-cols-4 ${sortCompactMode ? 'gap-1.5' : 'gap-2'}`}>
                {sortSlots.map(slot => {
                  const isAssigned = sortLastAssignedSlot === slot.slotNumber;
                  const isSelected = (sortSelectedSlotNumber || 1) === slot.slotNumber;
                  const totalItems = slot.order.totalQty;
                  const currentDecomp = Object.values(slot.itemsDecomposed).reduce((a, b) => a + b, 0);
  
                  return (
                    <div
                      key={slot.slotNumber}
                      onClick={() => {
                        setSortSelectedSlotNumber(slot.slotNumber);
                        setSortTargetSlotForBind(slot.slotNumber);
                        setSortRightPanelMode('slot');
                        if (clearSortingIndicatorOnSelection) setSortLastAssignedSlot(null);
                      }}
                      className={`rounded border transition-all cursor-pointer select-none text-left flex flex-col justify-between ${
                        sortCompactMode ? 'p-1.5' : 'p-2'
                      } ${
                        !slot.isBasketBound
                          ? 'bg-[#FFF1F0] border-[#D9363E] text-rose-950 hover:bg-rose-50'
                          : slot.isComplete
                          ? 'bg-[#B7EB34] border-[#8CCB1E] text-slate-900 hover:brightness-95'
                          : isAssigned
                          ? 'bg-emerald-50 border-emerald-600 ring-2 ring-emerald-400 text-slate-900'
                          : 'bg-[#F5F7FA] border-slate-300 text-slate-800 hover:bg-white hover:border-sky-400'
                      } ${isSelected ? 'ring-2 ring-indigo-600 ring-offset-1 z-10' : ''}`}
                    >
                      {/* Baris 1: Basket code + qty */}
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex items-baseline gap-1 min-w-0">
                          <span className={`text-[10px] shrink-0 ${slot.isComplete ? 'text-slate-700' : 'text-slate-500'}`}>
                            Basket:
                          </span>
                          <div className={`font-black font-mono leading-tight truncate ${
                            sortCompactMode ? 'text-xs' : 'text-sm'
                          } ${
                            !slot.isBasketBound
                              ? 'text-[#D9363E]'
                              : slot.isComplete
                              ? 'text-slate-900'
                              : isAssigned
                              ? 'text-emerald-700'
                              : 'text-slate-900'
                          }`}>
                            {slot.isBasketBound && slot.basketCode ? slot.basketCode : `Slot #${slot.slotNumber}`}
                          </div>
                        </div>
                        <span className={`text-[10px] font-mono font-bold px-1 py-0.5 rounded shrink-0 ${
                          slot.isComplete
                            ? 'bg-black/10 text-slate-900'
                            : !slot.isBasketBound
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-slate-200/80 text-slate-700'
                        }`}>
                          {currentDecomp}/{totalItems} pcs
                        </span>
                      </div>
  
                      {/* Baris 2: Order */}
                      <div className={`flex items-baseline gap-1 text-[10px] leading-tight truncate ${sortCompactMode ? 'mt-0.5' : 'mt-1'}`}>
                        <span className={`shrink-0 ${slot.isComplete ? 'text-slate-700' : 'text-slate-500'}`}>Order:</span>
                        <span className="font-mono font-semibold truncate" title={slot.order.referenceNumber}>
                          {slot.order.orderNumber || slot.order.referenceNumber}
                        </span>
                      </div>
  
                      {/* Baris 3: Batch / Pelanggan */}
                      <div className="flex items-baseline gap-1 text-[10px] leading-tight truncate mt-0.5">
                        <span className={`shrink-0 ${slot.isComplete ? 'text-slate-700' : 'text-slate-500'}`}>
                          {slot.order.batchNumber ? 'Batch:' : 'Cust:'}
                        </span>
                        <span className="truncate font-medium" title={`${slot.order.batchNumber || ''} ${slot.order.customerName || ''}`.trim()}>
                          {slot.order.batchNumber || slot.order.customerName}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
  
            {/* PANEL KANAN (4/12): Mabang Light Dual-Mode Panel (SKU Ter-scan vs Isi Basket Terpilih) */}
            <div className="lg:col-span-4 bg-white border border-slate-200 rounded-md overflow-hidden sticky top-20 shadow-xs text-slate-800">
              {/* Mode Switcher Tabs */}
              <div className="grid grid-cols-2 border-b border-slate-200 bg-[#F5F7FA] text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setSortRightPanelMode('sku')}
                  className={`py-2 px-2 text-center border-b-2 transition-colors cursor-pointer ${
                    sortRightPanelMode === 'sku'
                      ? 'bg-white text-sky-700 border-sky-600'
                      : 'text-slate-500 border-transparent hover:text-slate-700'
                  }`}
                >
                  SKU Ter-scan
                </button>
                <button
                  type="button"
                  onClick={() => setSortRightPanelMode('slot')}
                  className={`py-2 px-2 text-center border-b-2 transition-colors cursor-pointer truncate ${
                    sortRightPanelMode === 'slot'
                      ? 'bg-white text-sky-700 border-sky-600'
                      : 'text-slate-500 border-transparent hover:text-slate-700'
                  }`}
                >
                  Isi Basket ({selectedSlot?.isBasketBound && selectedSlot.basketCode ? selectedSlot.basketCode : `#${selectedSlot?.slotNumber || 1}`})
                </button>
              </div>
  
              {sortRightPanelMode === 'sku' ? (() => {
                const targetSkuKey = sortLastScannedSku ? sortLastScannedSku.skuId.trim().toUpperCase() : '';
                const matchingRows = sortLastScannedSku
                  ? sortSlots
                      .map(slot => {
                        const itemsForSku = slot.order.items.filter(
                          it => it.skuId.trim().toUpperCase() === targetSkuKey
                        );
                        if (itemsForSku.length === 0) return null;
                        const required = itemsForSku.reduce((sum, it) => sum + it.qty, 0);
                        const scanned = itemsForSku.reduce((sum, it) => sum + (slot.itemsDecomposed[it.id] || 0), 0);
                        return {
                          slot,
                          required,
                          scanned,
                          isDone: scanned >= required
                        };
                      })
                      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
                  : [];
  
                return (
                  <div>
                    {/* Top SKU Preview Box (Mabang Photo 1 & 2 right top card) */}
                    <div className="p-3 border-b border-slate-200 flex flex-col items-center text-center bg-white">
                      {sortLastScannedSku ? (
                        <>
                          <div className="w-16 h-16 rounded-md bg-teal-50 border border-teal-200 flex flex-col items-center justify-center text-teal-700">
                            <Package className="w-7 h-7" />
                            <span className="text-[9px] font-bold uppercase tracking-wider mt-0.5">SKU</span>
                          </div>
                          <div className="text-xs font-mono font-black text-slate-900 mt-1.5 break-all">
                            {sortLastScannedSku.skuId}
                          </div>
                          {sortLastScannedSku.barcode && (
                            <div className="text-[11px] font-mono text-slate-500">
                              {sortLastScannedSku.barcode}
                            </div>
                          )}
                          <div className="text-[11px] font-medium text-slate-700 mt-0.5 line-clamp-2 max-w-full" title={sortLastScannedSku.skuName}>
                            {sortLastScannedSku.skuName}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="w-16 h-16 rounded-md bg-slate-100 border border-dashed border-slate-300 flex items-center justify-center text-slate-300">
                            <Scan className="w-7 h-7" />
                          </div>
                          <div className="text-[11px] font-medium text-slate-400 mt-1.5">
                            Siap Scan Barcode SKU
                          </div>
                        </>
                      )}
                    </div>
  
                    {/* 3-Column Table Header: Basket | Tersortir / Total | Status */}
                    <div className="grid grid-cols-12 text-[11px] font-bold text-slate-600 bg-[#F5F7FA] border-b border-slate-200 px-3 py-1.5">
                      <div className="col-span-4 text-left">Basket</div>
                      <div className="col-span-4 text-center">Tersortir / Total</div>
                      <div className="col-span-4 text-right">Status</div>
                    </div>
  
                    {!sortLastScannedSku ? (
                      <div className="py-10 px-4 text-center text-slate-400">
                        <div className="w-9 h-9 mx-auto rounded-full border border-slate-300 flex items-center justify-center text-slate-400 mb-2">
                          <Package className="w-4 h-4" />
                        </div>
                        <div className="text-sm font-semibold text-slate-500">Initialize!</div>
                        <div className="text-[11px] text-slate-400 mt-0.5">Belum ada produk discan pada batch ini</div>
                      </div>
                    ) : matchingRows.length === 0 ? (
                      <div className="py-8 px-4 text-center text-xs text-slate-400">
                        Tidak ada slot lain yang menunggu SKU ini.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                        {matchingRows.map(entry => {
                          const isCurrentTarget = sortLastScannedSku.slotNumber === entry.slot.slotNumber;
                          return (
                            <div
                              key={entry.slot.slotNumber}
                              className={`grid grid-cols-12 items-center px-3 py-2 text-xs ${
                                isCurrentTarget ? 'bg-emerald-50/70' : 'bg-white'
                              }`}
                            >
                              <div className="col-span-4 text-left">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSortSelectedSlotNumber(entry.slot.slotNumber);
                                    setSortTargetSlotForBind(entry.slot.slotNumber);
                                    setSortRightPanelMode('slot');
                                    if (clearSortingIndicatorOnSelection) setSortLastAssignedSlot(null);
                                  }}
                                  className="font-mono font-black text-sm text-[#1890FF] hover:underline cursor-pointer"
                                  title="Klik untuk melihat detail keranjang ini"
                                >
                                  {entry.slot.isBasketBound && entry.slot.basketCode
                                    ? entry.slot.basketCode
                                    : `Slot #${entry.slot.slotNumber}`}
                                </button>
                              </div>
                              <div className="col-span-4 text-center font-mono font-bold text-sm text-sky-700 tabular-nums">
                                {entry.scanned}/{entry.required}
                              </div>
                              <div className="col-span-4 text-right">
                                {entry.isDone ? (
                                  <span className="inline-block px-2 py-0.5 rounded bg-[#52C41A] text-white text-[10px] font-bold">
                                    OK
                                  </span>
                                ) : (
                                  <span className="inline-block px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold">
                                    Kurang {entry.required - entry.scanned}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })() : (() => {
                const activeSlot = selectedSlot;
                if (!activeSlot) return null;
  
                const totalItems = activeSlot.order.totalQty;
                const currentDecomp = Object.values(activeSlot.itemsDecomposed).reduce((a, b) => a + b, 0);
                const remainingPcs = totalItems - currentDecomp;
  
                return (
                  <div className="p-3 space-y-3 bg-white">
                    {/* Header Panel Kanan: Keranjang Terpilih */}
                    <div className="border-b border-slate-200 pb-2.5 flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded text-[10px] font-mono font-bold">
                            Slot #{activeSlot.slotNumber}
                          </span>
                          <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                            activeSlot.isComplete
                              ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                              : !activeSlot.isBasketBound
                              ? 'bg-rose-100 text-rose-700 border border-rose-300'
                              : 'bg-amber-100 text-amber-800 border border-amber-300'
                          }`}>
                            {activeSlot.isComplete ? '✓ Lengkap / Siap Packing' : !activeSlot.isBasketBound ? '⚠ Wajib Input' : `Kurang ${remainingPcs} pcs`}
                          </span>
                        </div>
                        <h3 className="text-base sm:text-lg font-black font-mono text-slate-900 mt-1 flex items-baseline gap-1.5 flex-wrap">
                          <span>Anak Keranjang:</span>
                          <span className={activeSlot.isBasketBound && activeSlot.basketCode ? 'text-[#00897B] text-xl font-black' : 'text-amber-600 text-xs font-bold'}>
                            {activeSlot.isBasketBound && activeSlot.basketCode ? activeSlot.basketCode : '(Belum Diisi)'}
                          </span>
                        </h3>
  
                        {/* Form Input / Edit Anak Keranjang untuk Slot ini */}
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleBindSlotBasket(activeSlot.slotNumber);
                          }}
                          className="flex items-center gap-1.5 mt-2"
                        >
                          <input
                            type="text"
                            placeholder={`Kode anak keranjang Slot #${activeSlot.slotNumber}...`}
                            value={sortTargetSlotForBind === activeSlot.slotNumber ? sortBasketInputManual : ''}
                            onFocus={() => setSortTargetSlotForBind(activeSlot.slotNumber)}
                            onChange={(e) => {
                              setSortTargetSlotForBind(activeSlot.slotNumber);
                              setSortBasketInputManual(e.target.value.toUpperCase());
                            }}
                            className="px-2 py-1 text-xs bg-slate-50 border border-slate-300 rounded text-slate-900 font-mono font-bold flex-1 min-w-0 focus:ring-1 focus:ring-sky-500 placeholder:text-slate-400"
                          />
                          <button
                            type="submit"
                            className="px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded text-xs font-bold cursor-pointer shrink-0 transition-colors"
                          >
                            {activeSlot.isBasketBound ? 'Ubah' : 'Ikat'}
                          </button>
                        </form>
                      </div>
  
                      <div className="text-right shrink-0">
                        <span className="text-[10px] text-slate-500 block uppercase font-bold">Total</span>
                        <div className="font-mono text-base font-black text-slate-900 tabular-nums">
                          <span className={activeSlot.isComplete ? 'text-emerald-600' : 'text-amber-600'}>
                            {currentDecomp}
                          </span>
                          <span className="text-slate-400 text-xs"> / {totalItems} pcs</span>
                        </div>
                      </div>
                    </div>
  
                    {/* Info Pelanggan & Order */}
                    <div className="bg-slate-50 border border-slate-200 rounded p-2 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 text-[11px]">Pelanggan:</span>
                        <span className="font-bold text-slate-900 truncate max-w-[180px]">{activeSlot.order.customerName}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-500 text-[11px]">No. Order / Ref:</span>
                        <span className="font-mono text-sky-700 font-semibold text-[11px] truncate max-w-[180px]">{activeSlot.order.referenceNumber}</span>
                      </div>
                      {activeSlot.order.courier && (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-slate-500 text-[11px]">Ekspedisi:</span>
                          <span className="font-semibold text-slate-700 text-[11px]">{activeSlot.order.courier}</span>
                        </div>
                      )}
                    </div>
  
                    {/* Daftar Deskripsi Isi Produk per Basket */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs font-bold text-slate-700">
                        <span className="flex items-center gap-1.5">
                          <Package className="w-3.5 h-3.5 text-sky-600" />
                          <span>Isi Produk ({new Set(activeSlot.order.items.map(i=>i.skuId)).size} SKU &middot; {activeSlot.order.items.length} baris)</span>
                        </span>
                      </div>
  
                      <div className="space-y-1.5 max-h-[300px] overflow-y-auto pr-0.5 scrollbar-thin">
                        {activeSlot.order.items.map((it, idx) => {
                          const scanned = activeSlot.itemsDecomposed[it.id] || 0;
                          const isItemDone = scanned >= it.qty;
                          const barcode = getBarcodeForSku(it.skuId);
  
                          return (
                            <div
                              key={it.id || idx}
                              className={`p-2 rounded border text-xs transition-all ${
                                isItemDone
                                  ? 'bg-emerald-50 border-emerald-300 text-slate-800'
                                  : 'bg-white border-slate-200 text-slate-700'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-1 flex-wrap">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-sky-50 text-sky-800 border border-sky-200 rounded font-mono font-bold text-[11px]">
                                      <span>{it.skuId}</span>
                                      <button
                                        type="button"
                                        onClick={(e) => handleCopyText(it.skuId, `sort-${activeSlot.slotNumber}-${it.id || idx}`, e)}
                                        title="Salin SKU ID"
                                        aria-label={`Salin SKU ${it.skuId}`}
                                        className="p-0.5 hover:bg-sky-200/60 text-sky-700 rounded transition-colors cursor-pointer inline-flex items-center justify-center"
                                      >
                                        {copiedKey === `sort-${activeSlot.slotNumber}-${it.id || idx}` ? (
                                          <Check className="w-3 h-3 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3 h-3 text-sky-600" />
                                        )}
                                      </button>
                                    </span>
                                    {barcode && (
                                      <span className="text-[10px] text-slate-500 font-mono">
                                        ({barcode})
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] font-semibold text-slate-900 mt-1 leading-snug line-clamp-2 hover:line-clamp-none break-words" title={it.skuName}>
                                    {it.skuName}
                                  </p>
                                  {it.location && (
                                    <div className="text-[10px] text-amber-700 mt-0.5 font-mono">
                                      Rak: {it.location} {it.expiredDate ? `• Exp: ${it.expiredDate}` : ''}
                                    </div>
                                  )}
                                </div>
  
                                <div className="text-right shrink-0">
                                  <div className={`font-mono text-xs font-black px-1.5 py-0.5 rounded border ${
                                    isItemDone
                                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                      : 'bg-amber-50 text-amber-800 border-amber-300'
                                  }`}>
                                    {scanned}/{it.qty} <span className="text-[9px] font-normal">pcs</span>
                                  </div>
                                  <div className="text-[10px] mt-0.5 font-bold">
                                    {isItemDone ? (
                                      <span className="text-emerald-700">✓ Lengkap</span>
                                    ) : (
                                      <span className="text-amber-700">Kurang {it.qty - scanned}</span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
  
                    {/* Guarded Disabled Manual Validation Info */}
                    <div className="pt-2 border-t border-slate-200">
                      <button
                        type="button"
                        disabled
                        title="Validasi manual dinonaktifkan."
                        className="w-full py-1.5 text-[11px] font-bold rounded bg-slate-100 text-slate-400 border border-slate-200 flex items-center justify-center gap-1.5 cursor-not-allowed"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{activeSlot.isComplete ? 'Keranjang Ini Sudah Lengkap' : 'Wajib Scan Barcode (Manual Dinonaktifkan)'}</span>
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  </div>
  );
}
