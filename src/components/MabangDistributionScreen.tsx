import type { PendingOrderGroup } from './MabangWmsOutbound';
import type { MabangScreen } from './MabangWmsOutbound';
import type { OutboundItem } from '../types';
import type { StockItem } from '../types';
import { isStockPickable } from '../utils/calculations';
import { Box, RefreshCw, ArrowRight, Check, Copy, X } from 'lucide-react';
import { getBarcodeForSku } from '../data/barcodeMap';

/** Extracted from MabangWmsOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface MabangDistributionScreenProps {
  copiedKey: string;
  distActiveBatchOrders: PendingOrderGroup[];
  distBasketInput: string;
  distBasketInputRef: React.RefObject<HTMLInputElement>;
  distBoundBasket: string;
  distConsolidatedItems: { skuId: string; skuName: string; warehouseId?: string; location: string; expiredDate?: string; productionCode?: string; totalQty: number; orderRefs: string[]; items: OutboundItem[]; }[];
  distDisplayImages: boolean;
  distDisplayItems: { skuId: string; skuName: string; warehouseId?: string; location: string; expiredDate?: string; productionCode?: string; totalQty: number; orderRefs: string[]; items: OutboundItem[]; }[];
  distHideCompleted: boolean;
  distNotification: { type: "success" | "error" | "info"; message: string; };
  distPickedCounts: { [skuKey: string]: number; };
  distPrioritize: boolean;
  distProductInput: string;
  distShipVia: string;
  distTotalConsolidatedQty: number;
  distTotalNeedPick: number;
  distTotalPickedQty: number;
  distTotalSkus: number;
  finalizeBatchPicking: (basketCode: string, ordersToFinalize?: PendingOrderGroup[]) => Promise<void>;
  handleBindBasket: (e?: React.FormEvent) => Promise<void>;
  handleCopyText: (text: string, key: string, e?: React.MouseEvent) => Promise<void>;
  handleDistScanProduct: (e?: React.FormEvent) => void;
  handleGetTask: (excludeOrderRefs?: string[]) => void;
  handleManualCompletePick: () => void;
  handlePickAllCurrentBatch: () => void;
  handleStartNextBatch: () => void;
  isBindingBasket: boolean;
  isPickerRole: boolean;
  pickingLotKey: (item: { skuId: string; location?: string; expiredDate?: string; warehouseId?: string; productionCode?: string; }) => string;
  playBuzzer: (isSuccess: boolean) => void;
  setDistBasketInput: React.Dispatch<React.SetStateAction<string>>;
  setDistDisplayImages: React.Dispatch<React.SetStateAction<boolean>>;
  setDistHideCompleted: React.Dispatch<React.SetStateAction<boolean>>;
  setDistNotification: React.Dispatch<React.SetStateAction<{ type: "success" | "error" | "info"; message: string; }>>;
  setDistPickedCounts: React.Dispatch<React.SetStateAction<{ [skuKey: string]: number; }>>;
  setDistPrioritize: React.Dispatch<React.SetStateAction<boolean>>;
  setDistProductInput: React.Dispatch<React.SetStateAction<string>>;
  setDistShipVia: React.Dispatch<React.SetStateAction<string>>;
  speakVoice: (text: string) => void;
  stock: StockItem[];
  switchScreen: (next: MabangScreen) => void;
  typedBasketConflict: { basket: string; count: number; isPicked: boolean; };
  unpickedOrders: PendingOrderGroup[];
}

export default function MabangDistributionScreen({
  copiedKey,
  distActiveBatchOrders,
  distBasketInput,
  distBasketInputRef,
  distBoundBasket,
  distConsolidatedItems,
  distDisplayImages,
  distDisplayItems,
  distHideCompleted,
  distNotification,
  distPickedCounts,
  distPrioritize,
  distProductInput,
  distShipVia,
  distTotalConsolidatedQty,
  distTotalNeedPick,
  distTotalPickedQty,
  distTotalSkus,
  finalizeBatchPicking,
  handleBindBasket,
  handleCopyText,
  handleDistScanProduct,
  handleGetTask,
  handleManualCompletePick,
  handlePickAllCurrentBatch,
  handleStartNextBatch,
  isBindingBasket,
  isPickerRole,
  pickingLotKey,
  playBuzzer,
  setDistBasketInput,
  setDistDisplayImages,
  setDistHideCompleted,
  setDistNotification,
  setDistPickedCounts,
  setDistPrioritize,
  setDistProductInput,
  setDistShipVia,
  speakVoice,
  stock,
  switchScreen,
  typedBasketConflict,
  unpickedOrders,
}: MabangDistributionScreenProps) {
  return (
    <div className="space-y-3">
    
              {/* Action & Filter Bar */}
              <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-sm flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs text-slate-700 font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={distPrioritize}
                    onChange={e => setDistPrioritize(e.target.checked)}
                    className="w-4 h-4 text-sky-600 rounded border-slate-300 focus:ring-sky-500"
                  />
                  <span>Prioritaskan pengiriman</span>
                </label>
    
                {/* Courier dropdown */}
                <div className="flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-600 border-r border-slate-300">Ekspedisi</span>
                  <select
                    value={distShipVia}
                    onChange={e => setDistShipVia(e.target.value)}
                    className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white outline-none cursor-pointer"
                  >
                    <option value="ALL">Semua Ekspedisi ({unpickedOrders.length} item)</option>
                    <option value="J&T Express">J&T Express</option>
                    <option value="Shopee Xpress">Shopee Xpress</option>
                    <option value="SiCepat">SiCepat</option>
                    <option value="JNE">JNE</option>
                    <option value="Ninja Xpress">Ninja Xpress</option>
                  </select>
                </div>
    
                {/* Get Task Button */}
                <button
                  onClick={() => handleGetTask()}
                  className="px-4 py-1.5 text-xs font-bold text-white bg-[#1890FF] hover:bg-sky-600 rounded-md flex items-center gap-1.5 shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Ambil tugas</span>
                </button>
    
                {/* Scan / Input Kode produk */}
                <form onSubmit={handleDistScanProduct} className="wms-scan-field flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-600 border-r border-slate-300">Kode produk</span>
                  <input
                    type="text"
                    placeholder="Pindai barcode produk..."
                    value={distProductInput}
                    onChange={e => setDistProductInput(e.target.value)}
                    className="px-2.5 py-1.5 text-xs outline-none w-40 sm:w-48 text-slate-800"
                  />
                </form>
    
                {/* Bind basket input - Isi manual sesuai kode keranjang fisik masing-masing */}
                <form 
                  onSubmit={handleBindBasket} 
                  className={`flex items-center text-xs border rounded-md overflow-hidden bg-white transition-all ${
                    typedBasketConflict
                      ? 'border-rose-500 ring-2 ring-rose-300 shadow-md'
                      : distActiveBatchOrders.length > 0 && !distBoundBasket 
                      ? 'border-amber-500 ring-2 ring-amber-300 shadow-md animate-pulse' 
                      : 'border-slate-300'
                  }`}
                >
                  <span className={`px-2.5 py-1.5 font-bold border-r ${
                    typedBasketConflict
                      ? 'bg-rose-100 text-rose-900 border-rose-300'
                      : distActiveBatchOrders.length > 0 && !distBoundBasket 
                      ? 'bg-amber-100 text-amber-900 border-amber-300' 
                      : 'bg-slate-100 text-slate-600 border-slate-300'
                  }`}>
                    Kode Keranjang
                  </span>
                  <input
                    ref={distBasketInputRef} data-wms-scan="submit"
                    type="text"
                    placeholder={distActiveBatchOrders.length > 0 && !distBoundBasket ? "Ketik/scan kode keranjang..." : "Kode keranjang..."}
                    value={distBasketInput}
                    onChange={e => setDistBasketInput(e.target.value)}
                    className="px-2.5 py-1.5 text-xs outline-none w-36 sm:w-44 text-slate-900 font-bold font-mono focus:ring-1 focus:ring-amber-500"
                  />
                  <button
                    type="submit"
                    disabled={isBindingBasket || Boolean(typedBasketConflict)}
                    className={`px-3 py-1.5 font-black border-l cursor-pointer transition-all ${
                      typedBasketConflict
                        ? 'bg-rose-600 text-white border-rose-700 cursor-not-allowed'
                        : distActiveBatchOrders.length > 0 && !distBoundBasket
                        ? 'bg-amber-500 hover:bg-amber-600 text-slate-950 border-amber-400'
                        : 'bg-sky-50 text-sky-700 hover:bg-sky-100 border-slate-300'
                    }`}
                  >
                    {isBindingBasket ? 'Menyimpan…' : typedBasketConflict ? 'Sedang Dipakai' : 'Ikat'}
                  </button>
                </form>
    
                {/* Warning badge jika keranjang yang diketik sedang aktif dipakai */}
                {typedBasketConflict && (
                  <div className="wms-inline-danger-banner flex items-center gap-1.5 px-2.5 py-1 bg-rose-50 border border-rose-300 rounded-md text-[11px] font-bold text-rose-700 animate-pulse">
                    <span>⚠️ Keranjang "{typedBasketConflict.basket}" sedang aktif dipakai ({typedBasketConflict.count} Order {typedBasketConflict.isPicked ? 'di Sortir/Packing' : 'di Picking'}). Gunakan keranjang lain!</span>
                  </div>
                )}
    
                {/* Notification alert (DIPERBESAR JIKA ERROR KARENA TANPA SPEAKER) */}
                {distNotification && (
                  distNotification.type === 'error' ? (
                    <div
                      role="alert"
                      className="wms-scan-error-alert w-full bg-rose-600 bg-gradient-to-r from-rose-600 via-red-600 to-rose-700 text-white border-4 border-rose-950 rounded-xl p-3.5 sm:p-4 shadow-2xl animate-bounce flex items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3">
                        <div className="wms-scan-error-badge w-10 h-10 rounded-full bg-white text-rose-600 flex items-center justify-center font-black text-xl shrink-0 shadow-lg ring-4 ring-rose-300">
                          ✕
                        </div>
                        <div>
                          <div className="wms-scan-error-title text-[11px] font-black uppercase tracking-wider text-rose-100 flex items-center gap-1.5">
                            <span className="wms-scan-error-dot w-2 h-2 rounded-full bg-white animate-ping"></span>
                            PERINGATAN SALAH SCAN PICKING (CEK VISUAL):
                          </div>
                          <div className="wms-scan-error-message text-sm sm:text-base md:text-lg font-black text-white leading-tight drop-shadow-sm mt-0.5">
                            {distNotification.message}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDistNotification(null)}
                        className="wms-scan-error-close px-3 py-1.5 bg-black/40 hover:bg-black/60 text-white font-bold rounded-lg text-xs cursor-pointer shrink-0 transition-colors border border-white/20"
                        title="Tutup Peringatan"
                      >
                        TUTUP (✕)
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`wms-scan-status-banner w-full text-xs sm:text-sm font-bold px-3.5 py-2.5 rounded-lg flex items-center justify-between shadow-sm ${
                        distNotification.type === 'success'
                          ? 'is-success bg-emerald-500 text-white border-2 border-emerald-600'
                          : 'is-info bg-blue-600 text-white border-2 border-blue-700'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-base">{distNotification.type === 'success' ? '✓' : 'ℹ'}</span>
                        <span>{distNotification.message}</span>
                      </div>
                      <button type="button" onClick={() => setDistNotification(null)} className="text-white hover:text-slate-200 cursor-pointer p-1">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )
                )}
              </div>
    
              {/* Currently Counter & Bound Basket Header */}
              <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-base sm:text-lg font-black text-slate-800">
                    Baris lokasi: <span className="text-sky-600">{distActiveBatchOrders.length > 0 ? (distHideCompleted && distTotalPickedQty < distTotalConsolidatedQty ? distDisplayItems.length : distConsolidatedItems.length) : distTotalSkus}</span> · Belum diambil: <span className="text-sky-600">{distActiveBatchOrders.length > 0 ? (distTotalConsolidatedQty - distTotalPickedQty) : distTotalNeedPick}</span> pcs
                  </span>
    
                  {distActiveBatchOrders.length > 0 && (
                    <span className="px-2 py-0.5 bg-blue-50 text-blue-700 border border-blue-200 rounded text-xs font-bold">
                      Batch: {distActiveBatchOrders.length} nomor order
                    </span>
                  )}
    
                  {/* Toggle Sembunyikan Item Lengkap */}
                  {distActiveBatchOrders.length > 0 && (
                    <label className="flex items-center gap-1.5 text-xs text-slate-700 font-bold bg-amber-50 border border-amber-200 px-2 py-1 rounded-md cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={distHideCompleted}
                        onChange={e => setDistHideCompleted(e.target.checked)}
                        className="w-3.5 h-3.5 text-amber-600 rounded border-amber-300"
                      />
                      <span>Hilangkan dari daftar jika sudah lengkap</span>
                    </label>
                  )}
    
                  <label className="hidden sm:flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={distDisplayImages}
                      onChange={e => setDistDisplayImages(e.target.checked)}
                      className="w-3.5 h-3.5 text-sky-600 rounded border-slate-300"
                    />
                    <span>Tampilkan gambar produk</span>
                  </label>
                </div>
    
                {/* Master Basket Indicator */}
                <div className={`flex items-center gap-2 border px-3 py-1 rounded-lg transition-all ${
                  distBoundBasket 
                    ? 'bg-emerald-50 border-emerald-300' 
                    : distActiveBatchOrders.length > 0 
                    ? 'bg-amber-50 border-amber-300' 
                    : 'bg-slate-50 border-slate-200'
                }`}>
                  <Box className={`w-5 h-5 ${distBoundBasket ? 'text-emerald-600' : 'text-amber-600'}`} />
                  <span className="text-xs font-bold text-slate-700">Keranjang Induk:</span>
                  <span className={`text-sm sm:text-base font-black font-mono ${distBoundBasket ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {distBoundBasket || (distActiveBatchOrders.length > 0 ? '(Wajib Diikat)' : '--')}
                  </span>
                </div>
              </div>
    
              {/* Table or Empty State */}
              <div className="bg-white rounded-lg border border-slate-200 shadow-sm overflow-hidden">
                {distActiveBatchOrders.length === 0 ? (
                  <div className="py-16 text-center text-slate-400 space-y-2">
                    <div className="w-14 h-14 mx-auto rounded-full bg-slate-100 flex items-center justify-center text-slate-300">
                      <Box className="w-8 h-8" />
                    </div>
                    <p className="text-sm font-bold text-slate-500">Belum ada tugas pengambilan</p>
                    <p className="text-xs text-slate-400 font-mono">Ambil tugas untuk memuat maksimal 20 order.</p>
                    <button
                      onClick={() => handleGetTask()}
                      className="mt-3 px-4 py-2 text-xs font-bold bg-sky-500 hover:bg-sky-600 text-white rounded-lg shadow-sm"
                    >
                      Ambil Tugas Picking Global (Maks 20 Order)
                    </button>
                  </div>
                ) : (
                  <div>
                    <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-bold text-slate-700">
                          Tugas Picking Global: <span className="font-mono text-sky-700">{distActiveBatchOrders.length} Order Digabung</span>
                        </span>
                        <span className="text-xs text-slate-500 font-medium">
                          ({distActiveBatchOrders.map(o => o.referenceNumber).slice(0, 3).join(', ')}{distActiveBatchOrders.length > 3 ? ` +${distActiveBatchOrders.length - 3} lainnya` : ''})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-bold text-emerald-700">
                          Progress: {distTotalPickedQty} / {distTotalConsolidatedQty} pcs
                        </span>
    
                        {distHideCompleted && distConsolidatedItems.length - distDisplayItems.length > 0 && distTotalPickedQty < distTotalConsolidatedQty && (
                          <span className="px-2 py-0.5 text-[11px] font-bold bg-emerald-100 text-emerald-800 rounded-md border border-emerald-300">
                            ✓ {distConsolidatedItems.length - distDisplayItems.length} SKU selesai (disembunyikan)
                          </span>
                        )}
    
                        {distTotalPickedQty >= distTotalConsolidatedQty && distTotalConsolidatedQty > 0 ? (
                          <div className="flex items-center gap-2">
                            <span className="px-2.5 py-1 text-xs font-black bg-emerald-100 text-emerald-800 border border-emerald-300 rounded-md flex items-center gap-1.5">
                              <span>✓ Semua {distTotalConsolidatedQty} Pcs Lengkap</span>
                            </span>
                            {isPickerRole ? (
                              <button
                                type="button"
                                onClick={handleStartNextBatch}
                                className="px-4 py-1.5 text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white rounded-md shadow-md flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                                title="Selesaikan dan ambil 20 order batch berikutnya"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>+ Lanjut Pengambilan Berikutnya</span>
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => switchScreen('sorting')}
                                  className="px-3.5 py-1.5 text-xs font-black bg-gradient-to-r from-sky-600 to-blue-600 hover:from-sky-500 hover:to-blue-500 text-white rounded-md shadow-md flex items-center gap-1.5 cursor-pointer active:scale-95 transition-all"
                                  title="Bawa keranjang induk ke meja sortir untuk disortir ke 20 basket"
                                >
                                  <span>🚀 Beralih ke Sortir &gt;</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={handleStartNextBatch}
                                  className="px-3 py-1.5 text-xs font-bold bg-slate-800 hover:bg-slate-700 text-white rounded-md shadow-sm cursor-pointer"
                                  title="Selesaikan dan ambil 20 order batch berikutnya"
                                >
                                  + Ambil Batch Baru
                                </button>
                              </>
                            )}
                          </div>
                        ) : (
                          <>
                            {/* TOMBOL LANGSUNG AMBIL SEMUA (TIDAK PERLU KLIK SATU-SATU) */}
                            <button
                              type="button"
                              onClick={handlePickAllCurrentBatch}
                              className="px-3.5 py-1.5 text-xs font-black rounded-md flex items-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-95 bg-amber-500 hover:bg-amber-600 text-slate-950 ring-2 ring-amber-300 animate-pulse"
                              title="Ambil seluruh barang batch sekaligus tanpa klik satu-satu"
                            >
                              <span>⚡ LANGSUNG AMBIL SEMUA</span>
                            </button>
    
                            <button
                              type="button"
                              onClick={handleManualCompletePick}
                              className="px-3 py-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-md shadow-sm cursor-pointer"
                            >
                              ✔ Selesaikan & Ikat Induk
                            </button>
                          </>
                        )}
                      </div>
                    </div>
    
                    {/* Banner Notifikasi Selesai di Atas Tabel */}
                    {distTotalPickedQty >= distTotalConsolidatedQty && distTotalConsolidatedQty > 0 && (
                      <div className="mx-3 mt-3 p-3 bg-gradient-to-r from-emerald-500/15 via-teal-500/10 to-sky-500/10 border-2 border-emerald-500/40 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-3 text-emerald-900 shadow-sm">
                        <div className="flex items-center gap-2.5">
                          <span className="w-8 h-8 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-base shrink-0 shadow-sm">
                            ✓
                          </span>
                          <div>
                            <div className="text-xs font-extrabold text-emerald-950">
                              Batch Selesai! Keranjang Induk <span className="font-mono bg-emerald-200 px-1.5 py-0.5 rounded font-black text-emerald-950">{distBoundBasket || 'GB-01'}</span> Berisi {distTotalConsolidatedQty} Pcs ({distConsolidatedItems.length} baris lokasi).
                            </div>
                            <div className="text-[11px] text-emerald-800">
                              Tabel rute di bawah tetap disimpan untuk pengecekan fisik. Silakan bawa keranjang ke meja sortir atau klik tombol di samping.
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
                          {isPickerRole ? (
                            <button
                              type="button"
                              onClick={handleStartNextBatch}
                              className="flex-1 sm:flex-none px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-lg shadow-md cursor-pointer flex items-center justify-center gap-1.5 transition-all active:scale-95"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>+ Lanjut Pengambilan Berikutnya (Batch Baru)</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => switchScreen('sorting')}
                                className="flex-1 sm:flex-none px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black text-xs rounded-lg shadow-md cursor-pointer flex items-center justify-center gap-1.5 transition-all active:scale-95"
                              >
                                <span>Lanjut ke 2. Sortir</span>
                                <ArrowRight className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={handleStartNextBatch}
                                className="flex-1 sm:flex-none px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-bold text-xs rounded-lg shadow-xs cursor-pointer flex items-center justify-center gap-1"
                              >
                                <RefreshCw className="w-3.5 h-3.5 text-sky-600" />
                                <span>Batch Baru</span>
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
    
                    {/* TAMPILAN KHUSUS MOBILE: KARTU ERGONOMIS UNTUK PICKER DI LORONG GUDANG (md:hidden) */}
                    <div className="block md:hidden p-3 space-y-3 bg-slate-100">
                      {/* Tombol Ambil Semua Mengambang / Cepat di Mobile */}
                      {distTotalPickedQty < distTotalConsolidatedQty && (
                        <button
                          type="button"
                          onClick={handlePickAllCurrentBatch}
                          className="w-full py-3 bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-slate-950 font-black text-sm rounded-xl shadow-lg flex items-center justify-center gap-2 ring-2 ring-amber-300 active:scale-98 cursor-pointer"
                        >
                          <span>⚡ LANGSUNG AMBIL SEMUA ({distTotalConsolidatedQty - distTotalPickedQty} pcs lagi)</span>
                        </button>
                      )}
    
                      {distDisplayItems.map((grp, idx) => {
                        const key = pickingLotKey(grp);
                        const picked = distPickedCounts[key] || 0;
                        const isDone = picked >= grp.totalQty;
                        const barcode = getBarcodeForSku(grp.skuId);
    
                        return (
                          <div
                            key={`mob-${grp.skuId}`}
                            className={`rounded-xl border p-3.5 shadow-sm transition-all ${
                              isDone 
                                ? 'bg-emerald-50/80 border-emerald-300 ring-2 ring-emerald-200' 
                                : 'bg-white border-slate-300 active:scale-99'
                            }`}
                          >
                            {/* Header Kartu: Urutan Rute & Lokasi Rak Besar */}
                            <div className="flex items-center justify-between gap-2 mb-2 pb-2 border-b border-slate-200">
                              <div className="flex items-center gap-1.5">
                                <span className="px-2.5 py-1 bg-sky-600 text-white font-black text-xs rounded-lg font-mono shadow-xs">
                                  Rute #{idx + 1}
                                </span>
                                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                                  isDone ? 'bg-emerald-200 text-emerald-900' : 'bg-amber-100 text-amber-900'
                                }`}>
                                  {isDone ? '✓ SELESAI' : 'MENUNGGU PICK'}
                                </span>
                              </div>
    
                              {/* Lokasi Rak Besar & Jelas untuk Picker */}
                              <div className="px-3 py-1 bg-amber-300 border-2 border-amber-500 text-slate-950 font-black font-mono text-sm rounded-lg shadow-sm">
                                📍 {(grp.warehouseId || 'WH-CENTRAL')+' · '+grp.location}
                              </div>
                            </div>
    
                            {/* Info Produk */}
                            <div className="flex gap-3 mb-3">
                              <div className="w-14 h-14 shrink-0 rounded-lg bg-slate-100 border border-slate-200 flex flex-col items-center justify-center text-slate-500 font-mono text-[10px] uppercase font-bold">
                                <span className="text-[9px] text-sky-600 font-extrabold">#{idx + 1}</span>
                                <span>{grp.skuId.slice(0, 3)}</span>
                              </div>
    
                              <div className="min-w-0 flex-1">
                                <div className="font-bold text-slate-900 text-sm leading-tight line-clamp-2">
                                  {grp.skuName}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 mt-1 font-mono text-xs">
                                  <span className="inline-flex items-center gap-1 font-black text-slate-700">
                                    <span>{grp.skuId}</span>
                                    <button
                                      type="button"
                                      onClick={(e) => handleCopyText(grp.skuId, `pick-mob-${grp.skuId}`, e)}
                                      title="Salin SKU ID"
                                      aria-label={`Salin SKU ${grp.skuId}`}
                                      className="p-0.5 hover:bg-slate-200 text-slate-400 hover:text-slate-700 rounded transition-colors cursor-pointer inline-flex items-center justify-center"
                                    >
                                      {copiedKey === `pick-mob-${grp.skuId}` ? (
                                        <Check className="w-3 h-3 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3 h-3" />
                                      )}
                                    </button>
                                  </span>
                                  {barcode && (
                                    <span className="text-slate-500 text-[11px] bg-slate-100 px-1.5 py-0.5 rounded">
                                      {barcode}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  Tersedia di rak: <span className="font-bold text-slate-700">{stock.filter(item => pickingLotKey(item) === key && isStockPickable(item)).reduce((total, item) => total + Number(item.qty || 0), 0)} pcs</span>
                                  {grp.expiredDate && ` • Exp: ${grp.expiredDate}`}
                                  {grp.productionCode && ` • PC: ${grp.productionCode}`}
                                </div>
                              </div>
                            </div>
    
                            {/* Baris Hitungan & Tombol Ambil (+ Ambil 1) Ramah Jempol */}
                            <div className="bg-slate-50 p-2.5 rounded-lg border border-slate-200 flex items-center justify-between gap-3">
                              <div>
                                <span className="text-[11px] text-slate-500 block">Jumlah Diambil:</span>
                                <div className="font-mono text-lg font-black">
                                  <span className={isDone ? 'text-emerald-600' : 'text-amber-600'}>
                                    {picked}
                                  </span>
                                  <span className="text-slate-400 text-sm"> / {grp.totalQty} pcs</span>
                                </div>
                              </div>
    
                              <div className="flex items-center gap-2">
                                {/* Tombol Ambil Semua Barang SKU Ini Langsung */}
                                {!isDone && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!distBoundBasket) {
                                        setDistNotification({ type: 'error', message: 'Harap ikat nomor keranjang distribusi induk terlebih dahulu!' });
                                        playBuzzer(false);
                                        speakVoice('Harap ikat keranjang induk dahulu');
                                        return;
                                      }
                                      const nextCounts = { ...distPickedCounts, [key]: grp.totalQty };
                                      setDistPickedCounts(nextCounts);
                                      playBuzzer(true);
                                      speakVoice(`Semua ${grp.skuName.split(' ')[0]} diambil`);
    
                                      const allDone = distConsolidatedItems.length > 0 && distConsolidatedItems.every(g => {
                                        const k = pickingLotKey(g);
                                        return (nextCounts[k] || 0) >= g.totalQty;
                                      });
                                      if (allDone) {
                                        finalizeBatchPicking(distBoundBasket, distActiveBatchOrders);
                                      }
                                    }}
                                    className="px-3.5 py-2.5 rounded-xl font-black text-xs bg-amber-500 hover:bg-amber-600 text-slate-950 transition-all shadow-sm cursor-pointer active:scale-95 flex items-center gap-1"
                                    title="Langsung ambil seluruh pcs barang ini"
                                  >
                                    ⚡ Ambil Semua ({grp.totalQty} pcs)
                                  </button>
                                )}
    
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!distBoundBasket) {
                                      setDistNotification({ type: 'error', message: 'Harap ikat nomor keranjang distribusi induk terlebih dahulu!' });
                                      playBuzzer(false);
                                      speakVoice('Harap ikat keranjang induk dahulu');
                                      return;
                                    }
                                    const currentVal = distPickedCounts[key] || 0;
                                    if (currentVal < grp.totalQty) {
                                      const nextVal = currentVal + 1;
                                      const nextCounts = { ...distPickedCounts, [key]: nextVal };
                                      setDistPickedCounts(nextCounts);
                                      playBuzzer(true);
                                      speakVoice(`Satu ${grp.skuName.split(' ')[0]}`);
    
                                      const allDone = distConsolidatedItems.length > 0 && distConsolidatedItems.every(g => {
                                        const k = pickingLotKey(g);
                                        return (nextCounts[k] || 0) >= g.totalQty;
                                      });
                                      if (allDone) {
                                        finalizeBatchPicking(distBoundBasket, distActiveBatchOrders);
                                      }
                                    }
                                  }}
                                  disabled={isDone}
                                  className={`px-3 py-2.5 rounded-xl font-bold text-xs transition-all shadow-sm flex items-center gap-1 cursor-pointer active:scale-95 ${
                                    isDone
                                      ? 'bg-emerald-600 text-white cursor-default opacity-90'
                                      : 'bg-sky-600 hover:bg-sky-700 text-white active:bg-sky-800'
                                  }`}
                                >
                                  {isDone ? (
                                    <span>✓ Lengkap</span>
                                  ) : (
                                    <span>+1x</span>
                                  )}
                                </button>
                              </div>
                            </div>
    
                            {/* Indikator Order Terkait */}
                            <div className="mt-2 text-[11px] text-slate-500 flex items-center justify-between">
                              <span>Untuk {grp.orderRefs.length} order pesanan</span>
                              <span className="font-mono text-[10px] text-slate-400">
                                {grp.orderRefs.slice(0, 2).join(', ')}{grp.orderRefs.length > 2 ? '...' : ''}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
    
                    {/* TAMPILAN DESKTOP: TABEL LENGKAP MABANG (hidden md:block) */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200">
                            <th className="p-3 w-16 text-center">Gambar</th>
                            <th className="p-3">SKU / Kode asal / Lokasi / Nama</th>
                            <th className="p-3 text-center">Sudah / Belum diambil</th>
                            <th className="p-3 text-center">Stok gudang</th>
                            <th className="p-3 text-center">Tindakan</th>
                            <th className="p-3 text-center">Alokasi Order</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {distDisplayItems.map((grp, idx) => {
                            const key = pickingLotKey(grp);
                            const picked = distPickedCounts[key] || 0;
                            const isDone = picked >= grp.totalQty;
                            const barcode = getBarcodeForSku(grp.skuId);
    
                            return (
                              <tr key={grp.skuId} className={isDone ? 'bg-emerald-50/50' : 'hover:bg-slate-50'}>
                                <td className="p-3 text-center">
                                  <div className="w-10 h-10 mx-auto rounded-lg bg-slate-100 border border-slate-200 flex flex-col items-center justify-center text-slate-500 font-mono text-[9px] uppercase font-bold">
                                    <span className="text-[8px] text-sky-600 font-extrabold">#{idx + 1}</span>
                                    <span>{grp.skuId.slice(0, 3)}</span>
                                  </div>
                                </td>
                                <td className="p-3 space-y-1">
                                  <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                                    <span className="px-1.5 py-0.5 bg-sky-100 text-sky-800 rounded text-[10px] font-black font-mono">
                                      Rute #{idx + 1}
                                    </span>
                                    <span className="inline-flex items-center gap-1 font-mono">
                                      <span>{grp.skuId}</span>
                                      <button
                                        type="button"
                                        onClick={(e) => handleCopyText(grp.skuId, `pick-desk-${grp.skuId}`, e)}
                                        title="Salin SKU ID"
                                        aria-label={`Salin SKU ${grp.skuId}`}
                                        className="p-0.5 hover:bg-slate-200 text-slate-400 hover:text-slate-700 rounded transition-colors cursor-pointer inline-flex items-center justify-center"
                                      >
                                        {copiedKey === `pick-desk-${grp.skuId}` ? (
                                          <Check className="w-3 h-3 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                      </button>
                                    </span>
                                    {barcode && (
                                      <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px] font-mono">
                                        Barcode: {barcode}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-slate-600 font-medium">{grp.skuName}</div>
                                  <div className="flex items-center gap-2 text-[11px] text-slate-500">
                                    <span className="px-2.5 py-1 bg-amber-100/80 text-amber-900 border border-amber-300 rounded font-black font-mono shadow-xs">
                                      📍 Lokasi Rute: {(grp.warehouseId || 'WH-CENTRAL')+' · '+grp.location}
                                    </span>
                                    <span>Exp: {grp.expiredDate || '-'}</span>
                                  </div>
                                </td>
                                <td className="p-3 text-center">
                                  <div className="text-sm font-black">
                                    <span className={isDone ? 'text-emerald-600 font-black text-base' : 'text-amber-600'}>
                                      {picked}
                                    </span>
                                    <span className="text-slate-400"> / {grp.totalQty}</span>
                                  </div>
                                </td>
                                <td className="p-3 text-center font-mono font-bold text-slate-700">
                                  {stock.filter(item => pickingLotKey(item) === key && isStockPickable(item)).reduce((total, item) => total + Number(item.qty || 0), 0)} pcs
                                </td>
                                <td className="p-3 text-center">
                                  <div className="flex items-center justify-center gap-1.5">
                                    {/* Tombol Ambil Semua SKU ini */}
                                    {!isDone && (
                                      <button
                                        onClick={() => {
                                          if (!distBoundBasket) {
                                            setDistNotification({ type: 'error', message: 'Harap ikat nomor keranjang distribusi induk terlebih dahulu!' });
                                            playBuzzer(false);
                                            speakVoice('Harap ikat keranjang induk dahulu');
                                            return;
                                          }
                                          const nextCounts = { ...distPickedCounts, [key]: grp.totalQty };
                                          setDistPickedCounts(nextCounts);
                                          playBuzzer(true);
                                          speakVoice(`Semua ${grp.skuName.split(' ')[0]} diambil`);
    
                                          const allDone = distConsolidatedItems.length > 0 && distConsolidatedItems.every(g => {
                                            const k = pickingLotKey(g);
                                            return (nextCounts[k] || 0) >= g.totalQty;
                                          });
                                          if (allDone) {
                                            finalizeBatchPicking(distBoundBasket, distActiveBatchOrders);
                                          }
                                        }}
                                        className="px-2.5 py-1 rounded text-xs font-black bg-amber-500 hover:bg-amber-600 text-slate-950 cursor-pointer shadow-xs active:scale-95 transition-all"
                                        title="Langsung ambil seluruh pcs barang ini"
                                      >
                                        ⚡ Ambil Semua ({grp.totalQty})
                                      </button>
                                    )}
    
                                    <button
                                      onClick={() => {
                                        if (!distBoundBasket) {
                                          setDistNotification({ type: 'error', message: 'Harap ikat nomor keranjang distribusi induk terlebih dahulu!' });
                                          playBuzzer(false);
                                          speakVoice('Harap ikat keranjang induk dahulu');
                                          return;
                                        }
                                        const currentVal = distPickedCounts[key] || 0;
                                        if (currentVal < grp.totalQty) {
                                          const nextVal = currentVal + 1;
                                          const nextCounts = { ...distPickedCounts, [key]: nextVal };
                                          setDistPickedCounts(nextCounts);
                                          playBuzzer(true);
                                          speakVoice(`Satu ${grp.skuName.split(' ')[0]}`);
    
                                          const allDone = distConsolidatedItems.length > 0 && distConsolidatedItems.every(g => {
                                            const k = pickingLotKey(g);
                                            return (nextCounts[k] || 0) >= g.totalQty;
                                          });
                                          if (allDone) {
                                            finalizeBatchPicking(distBoundBasket, distActiveBatchOrders);
                                          }
                                        }
                                      }}
                                      disabled={isDone}
                                      className={`px-2.5 py-1 rounded text-xs font-bold transition-all ${
                                        isDone
                                          ? 'bg-emerald-100 text-emerald-700 cursor-default'
                                          : 'bg-sky-500 hover:bg-sky-600 text-white cursor-pointer active:scale-95'
                                      }`}
                                    >
                                      {isDone ? '✓ Lengkap' : '+ Ambil 1'}
                                    </button>
                                  </div>
                                </td>
                                <td className="p-3 text-center text-slate-500 text-[11px]">
                                  <span className="font-semibold text-sky-700">{grp.orderRefs.length} Order</span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>
  );
}
