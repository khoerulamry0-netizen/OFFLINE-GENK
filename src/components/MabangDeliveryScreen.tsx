import type { PendingOrderGroup } from './MabangWmsOutbound';
import type { OutboundItem } from '../types';
import type { ShippingOrderData } from './ShippingReceiptModal';
import { scanServerUnavailable } from '../utils/packingValidation';
import { SERVER_SCAN_ENABLED } from '../supabase';
import { AlertTriangle, Package, Printer, Check, Copy, X } from 'lucide-react';
import { getBarcodeForSku } from '../data/barcodeMap';

/** Extracted from MabangWmsOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface MabangDeliveryScreenProps {
  autoPrintReceipt: boolean;
  copiedKey: string;
  deliveryActiveOrder: PendingOrderGroup;
  deliveryBasketInput: string;
  deliveryBasketInputRef: React.RefObject<HTMLInputElement>;
  deliveryBusy: boolean;
  deliveryBusyRef: React.RefObject<boolean>;
  deliveryNotification: { type: "success" | "error" | "info"; message: string; };
  deliveryProductInput: string;
  deliveryProductRef: React.RefObject<HTMLInputElement>;
  deliveryReady: boolean;
  deliveryScannedCounts: { [itemId: string]: number; };
  deliveryTask: { branch: string; actor: string; reference: string; basket: string; };
  deliveryWeight: string;
  deliveryWeightInputRef: React.RefObject<HTMLInputElement>;
  handleCancelDelivery: () => void;
  handleCompleteDelivery: () => Promise<void>;
  handleCopyText: (text: string, key: string, e?: React.MouseEvent) => Promise<void>;
  handleDeliveryScanProduct: (e?: React.FormEvent) => Promise<void>;
  handleLoadDeliveryBasket: (e?: React.FormEvent) => Promise<void>;
  handlePrintAgain: () => void;
  handleRecoverDelivery: () => Promise<void>;
  handleWeightSubmit: (e?: React.FormEvent) => Promise<void>;
  lastPackedReceipt: ShippingOrderData;
  lastWeightFocusTimeRef: React.RefObject<number>;
  playBuzzer: (isSuccess: boolean) => void;
  setAutoPrintReceipt: React.Dispatch<React.SetStateAction<boolean>>;
  setDeliveryBasketInput: React.Dispatch<React.SetStateAction<string>>;
  setDeliveryNotification: React.Dispatch<React.SetStateAction<{ type: "success" | "error" | "info"; message: string; }>>;
  setDeliveryProductInput: React.Dispatch<React.SetStateAction<string>>;
  setDeliveryScannedCounts: React.Dispatch<React.SetStateAction<{ [itemId: string]: number; }>>;
  setDeliveryWeight: React.Dispatch<React.SetStateAction<string>>;
  speakVoice: (text: string) => void;
}

export default function MabangDeliveryScreen({
  autoPrintReceipt,
  copiedKey,
  deliveryActiveOrder,
  deliveryBasketInput,
  deliveryBasketInputRef,
  deliveryBusy,
  deliveryBusyRef,
  deliveryNotification,
  deliveryProductInput,
  deliveryProductRef,
  deliveryReady,
  deliveryScannedCounts,
  deliveryTask,
  deliveryWeight,
  deliveryWeightInputRef,
  handleCancelDelivery,
  handleCompleteDelivery,
  handleCopyText,
  handleDeliveryScanProduct,
  handleLoadDeliveryBasket,
  handlePrintAgain,
  handleRecoverDelivery,
  handleWeightSubmit,
  lastPackedReceipt,
  lastWeightFocusTimeRef,
  playBuzzer,
  setAutoPrintReceipt,
  setDeliveryBasketInput,
  setDeliveryNotification,
  setDeliveryProductInput,
  setDeliveryScannedCounts,
  setDeliveryWeight,
  speakVoice,
}: MabangDeliveryScreenProps) {
  return (
    <div className="space-y-3">
              {SERVER_SCAN_ENABLED && <div role="alert" className="p-3 bg-amber-100 text-amber-900 font-bold">{scanServerUnavailable} Hitungan di layar belum tercatat di server.</div>}
              {/* Green Tips Box (Exact Mabang) */}
              <div className="wms-info-panel bg-[#E7F6E7] border border-[#BDE5BD] text-[#2F6F2F] text-xs p-3 rounded-lg leading-relaxed shadow-sm">
                <span className="font-bold">Tips! </span>
                <span>1. Pindai nomor tugas atau keranjang untuk menampilkan barang yang akan dikemas. &nbsp;&nbsp;</span>
                <span>2. Bawa keranjang yang sudah selesai disortir, lalu pindai kode keranjangnya. &nbsp;&nbsp;</span>
                <span>3. Verifikasi semua barang sebelum menyelesaikan pengemasan. Cetak otomatis hanya aktif jika Anda memilihnya.</span>
              </div>
    
              {/* Action & Scan Bar */}
              <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-sm flex flex-wrap items-center gap-3">
                {/* Courier dropdown */}
                <div className="flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-600 border-r border-slate-300">Ekspedisi</span>
                  <span className="px-2.5 py-1.5 text-slate-700 font-bold">
                    {deliveryActiveOrder?.courier || 'Semua Ekspedisi'}
                  </span>
                </div>
    
                {/* Shop dropdown */}
                <div className="flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-600 border-r border-slate-300">Toko</span>
                  <span className="px-2.5 py-1.5 text-slate-700 font-bold">
                    {deliveryActiveOrder?.shopName || 'Toko Online'}
                  </span>
                </div>
    
                {/* Pindai kode keranjang form */}
                <form onSubmit={handleLoadDeliveryBasket} className="flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-600 border-r border-slate-300 font-bold">Pindai kode keranjang</span>
                  <input
                    ref={deliveryBasketInputRef} data-wms-scan="submit"
                    type="text"
                    placeholder="Pindai / ketik nomor keranjang (contoh B-01)..."
                    value={deliveryBasketInput}
                    onChange={e => setDeliveryBasketInput(e.target.value)}
                    className="px-2.5 py-1.5 text-xs outline-none w-48 sm:w-60 text-slate-800 focus:ring-1 focus:ring-sky-500 font-mono font-bold"
                  />
                  <button type="submit" className="px-2.5 py-1.5 bg-sky-50 text-sky-700 font-bold border-l border-slate-300 hover:bg-sky-100">
                    Cari
                  </button>
                </form>
    
                {/* Weight Input (g) */}
                <form onSubmit={handleWeightSubmit} className="flex items-center text-xs border border-slate-300 rounded-md overflow-hidden bg-white focus-within:ring-2 focus-within:ring-amber-500 focus-within:border-amber-500 shadow-xs">
                  <span className="px-2.5 py-1.5 bg-slate-100 text-slate-700 font-bold border-r border-slate-300 select-none">Berat paket</span>
                  <input
                    ref={deliveryWeightInputRef}
                    type="number"
                    min="1"
                    step="any"
                    placeholder="0"
                    value={deliveryWeight}
                    disabled={deliveryBusy || !deliveryReady}
                    onChange={e => setDeliveryWeight(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        // Cegah enter sisa/bocor dari scanner barcode saat baru saja fokus (< 350ms)
                        if (Date.now() - lastWeightFocusTimeRef.current < 350) {
                          return;
                        }
                        handleWeightSubmit();
                      }
                    }}
                    className="px-2 py-1.5 text-xs outline-none w-20 text-slate-800 text-center font-bold font-mono focus:bg-amber-50"
                  />
                  <button 
                    type="submit" 
                    title="Simpan berat & cetak resi (Enter)" 
                    disabled={deliveryBusy || !deliveryReady}
                    className="px-2.5 py-1.5 bg-sky-500 hover:bg-sky-600 text-white font-bold select-none cursor-pointer transition-colors"
                  >
                    /g
                  </button>
                </form>
    
                {/* Scan Product Barcode Inspection */}
                <form onSubmit={handleDeliveryScanProduct} className="wms-scan-field flex items-center text-xs border border-emerald-400 rounded-md overflow-hidden bg-white shadow-sm ring-1 ring-emerald-200">
                  <span className="px-2.5 py-1.5 bg-emerald-500 text-white font-bold">Pindai SKU</span>
                  <input
                    ref={deliveryProductRef} data-wms-scan="submit"
                    type="text"
                    placeholder="Tembak barcode produk..."
                    value={deliveryProductInput}
                    disabled={deliveryBusy || !deliveryReady}
                    onChange={e => setDeliveryProductInput(e.target.value)}
                    className="px-2.5 py-1.5 text-xs outline-none w-40 sm:w-48 text-slate-800 focus:ring-1 focus:ring-emerald-500 font-mono font-bold"
                  />
                </form>
    
                {/* Action buttons & Auto-Print Toggle */}
                <div className="flex flex-wrap items-center gap-2.5 ml-auto">
                  <button
                    type="button"
                    onClick={handlePrintAgain}
                    disabled={!lastPackedReceipt}
                    className={`px-3 py-1.5 text-xs font-bold rounded-md border flex items-center gap-1.5 shadow-xs transition-all cursor-pointer ${
                      lastPackedReceipt
                        ? 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100 active:scale-95'
                        : 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed opacity-60'
                    }`}
                    title={lastPackedReceipt ? `Cetak ulang resi pesanan terakhir (${lastPackedReceipt.orderId || lastPackedReceipt.referenceNumber})` : 'Belum ada order yang diselesaikan'}
                  >
                    <Printer className="w-3.5 h-3.5 text-amber-600" />
                    <span>Print Again</span>
                    {lastPackedReceipt && (
                      <span className="max-w-[80px] truncate text-[10px] font-mono font-normal opacity-75 hidden md:inline">
                        ({lastPackedReceipt.orderId || lastPackedReceipt.referenceNumber})
                      </span>
                    )}
                  </button>
                  <label className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 px-2.5 py-1.5 rounded-md cursor-pointer select-none transition-colors">
                    <input
                      type="checkbox"
                      checked={autoPrintReceipt}
                      onChange={e => setAutoPrintReceipt(e.target.checked)}
                      className="w-3.5 h-3.5 text-emerald-600 rounded cursor-pointer accent-emerald-600"
                    />
                    <Printer className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Auto-Cetak Resi</span>
                  </label>
                  {SERVER_SCAN_ENABLED && (
                    <button type="button" onClick={handleRecoverDelivery}
                      disabled={!deliveryTask || deliveryBusy}
                      className="px-3 py-1.5 text-xs font-bold rounded-md border border-slate-300 disabled:opacity-50">
                      Pulihkan sesi packing
                    </button>
                  )}
                  {deliveryActiveOrder && (
                    <button
                      type="button"
                      onClick={handleCancelDelivery}
                      className="px-3 py-1.5 text-xs font-bold rounded-md border border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                      title="Batalkan atau ganti keranjang yang sedang dibuka"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Ganti Keranjang</span>
                    </button>
                  )}
                  <button
                    onClick={() => handleCompleteDelivery()}
                    disabled={deliveryBusy || !deliveryReady || !deliveryActiveOrder || !deliveryActiveOrder.isSorted}
                    className={`px-4 py-1.5 text-xs font-bold rounded-md flex items-center gap-1.5 shadow-sm transition-all cursor-pointer ${
                      deliveryActiveOrder && deliveryActiveOrder.isSorted
                        ? 'bg-emerald-600 hover:bg-emerald-700 text-white active:scale-95'
                        : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Selesai Packing</span>
                  </button>
                </div>
    
                {/* Notification alert (DIPERBESAR JIKA ERROR KARENA TANPA SPEAKER) */}
                {deliveryNotification && (
                  deliveryNotification.type === 'error' ? (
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
                            PERINGATAN SALAH SCAN PACKING (CEK VISUAL):
                          </div>
                          <div className="wms-scan-error-message text-sm sm:text-base md:text-lg font-black text-white leading-tight drop-shadow-sm mt-0.5">
                            {deliveryNotification.message}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setDeliveryNotification(null)}
                        className="wms-scan-error-close px-3 py-1.5 bg-black/40 hover:bg-black/60 text-white font-bold rounded-lg text-xs cursor-pointer shrink-0 transition-colors border border-white/20"
                        title="Tutup Peringatan"
                      >
                        TUTUP (✕)
                      </button>
                    </div>
                  ) : (
                    <div
                      className={`wms-scan-status-banner w-full text-xs sm:text-sm font-bold px-3.5 py-2.5 rounded-lg flex items-center justify-between shadow-sm ${
                        deliveryNotification.type === 'success'
                          ? 'is-success bg-emerald-500 text-white border-2 border-emerald-600'
                          : 'is-info bg-blue-600 text-white border-2 border-blue-700'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-base">{deliveryNotification.type === 'success' ? '✓' : 'ℹ'}</span>
                        <span>{deliveryNotification.message}</span>
                      </div>
                      <button type="button" onClick={() => setDeliveryNotification(null)} className="text-white hover:text-slate-200 cursor-pointer p-1">
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )
                )}
              </div>
    
              {/* Summary Bar */}
              <div className="bg-white p-3 rounded-lg border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-slate-700 font-semibold">
                <div className="flex flex-wrap items-center gap-4">
                  <span>Baris barang: <b className="text-sky-600">{deliveryActiveOrder ? deliveryActiveOrder.items.length : 0}</b> baris;</span>
                  <span>Jumlah total: <b className="text-sky-600">{deliveryActiveOrder ? deliveryActiveOrder.totalQty : 0}</b> pcs;</span>
                  <span>Keranjang sortir: <b className={`font-mono ${deliveryActiveOrder?.isSorted ? 'text-emerald-600' : 'text-rose-600 font-black'}`}>{deliveryActiveOrder?.basketNumber || '--'}{deliveryActiveOrder && !deliveryActiveOrder.isSorted ? ' ⚠ (KERANJANG INDUK / BELUM DISORTIR)' : ''}</b> ;</span>
                  <span>Picker: <b className="text-slate-900">{deliveryActiveOrder?.pickingBy || deliveryActiveOrder?.pickedBy || '--'}</b> ;</span>
                  <span>Toko: <b className="text-slate-900">{deliveryActiveOrder?.shopName || '--'}</b> ;</span>
                </div>
              </div>
    
              {/* Warning Banner if keranjang induk is loaded */}
              {deliveryActiveOrder && !deliveryActiveOrder.isSorted && (
                <div role="alert" className="wms-inline-danger-banner bg-rose-50 border-2 border-rose-400 p-3.5 rounded-lg flex items-center justify-between gap-3 text-rose-900 animate-pulse">
                  <div className="flex items-center gap-2.5">
                    <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                    <div className="text-xs sm:text-sm">
                      <strong>PERINGATAN: Keranjang "{deliveryActiveOrder.basketNumber}" adalah Keranjang Induk Picker!</strong>
                      <p className="text-xs text-rose-700 mt-0.5">Pesanan ini belum melalui Meja Sortir (Tahap 2). Silakan keluarkan keranjang ini dan bawa ke Meja Sortir terlebih dahulu.</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleCancelDelivery}
                    className="wms-inline-danger-btn px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-md text-xs cursor-pointer shrink-0 transition-colors"
                  >
                    Keluarkan Keranjang
                  </button>
                </div>
              )}
    
              {/* Red Bold Order Note (Exact Mabang Catatan order:) */}
              <div className="bg-rose-50 border border-rose-200 p-3 rounded-lg flex items-start gap-2">
                <span className="text-[#D32F2F] font-black text-sm shrink-0">Catatan order:</span>
                <span className="text-[#D32F2F] font-bold text-xs sm:text-sm">
                  {deliveryActiveOrder?.notes || 'Tidak ada catatan khusus dari pembeli (Kemasan standar).'}
                </span>
              </div>
    
              {/* Table of delivery items */}
              <div className="bg-white rounded-lg border border-slate-200 shadow-sm overflow-hidden">
                {!deliveryActiveOrder ? (
                  <div className="py-16 text-center text-slate-400 space-y-2">
                    <div className="w-14 h-14 mx-auto rounded-full bg-slate-100 flex items-center justify-center text-slate-300">
                      <Package className="w-8 h-8" />
                    </div>
                    <p className="text-sm font-bold text-slate-500">Menunggu keranjang untuk dikemas</p>
                    <p className="text-xs text-slate-400 font-mono">Pindai kode keranjang untuk memulai pemeriksaan </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-100 text-slate-600 font-bold border-b border-slate-200">
                          <th className="p-3 w-14 text-center">Gambar</th>
                          <th className="p-3">SKU / Kode asal / Lokasi / Nama</th>
                          <th className="p-3 text-center">SKU platform / Varian / Jumlah</th>
                          <th className="p-3 text-center">Sudah / Belum diperiksa</th>
                          <th className="p-3 text-center">Tindakan</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {deliveryActiveOrder.items.map(item => {
                          const inspected = deliveryScannedCounts[item.id] || 0;
                          const isComplete = inspected >= item.qty;
                          const barcode = getBarcodeForSku(item.skuId);
    
                          return (
                            <tr key={item.id} className={isComplete ? 'bg-emerald-50/50' : 'hover:bg-slate-50'}>
                              <td className="p-3 text-center">
                                <div className="w-9 h-9 mx-auto rounded bg-slate-100 border border-slate-200 flex items-center justify-center text-[9px] font-bold text-slate-400 uppercase">
                                  {item.skuId.slice(0, 3)}
                                </div>
                              </td>
                              <td className="p-3 space-y-0.5">
                                <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                                  <span className="inline-flex items-center gap-1 font-mono">
                                    <span>{item.skuId}</span>
                                    <button
                                      type="button"
                                      onClick={(e) => handleCopyText(item.skuId, `pack-${item.id}`, e)}
                                      title="Salin SKU ID"
                                      aria-label={`Salin SKU ${item.skuId}`}
                                      className="p-1 hover:bg-slate-200 text-slate-400 hover:text-slate-700 rounded transition-colors cursor-pointer inline-flex items-center justify-center"
                                    >
                                      {copiedKey === `pack-${item.id}` ? (
                                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                                      ) : (
                                        <Copy className="w-3.5 h-3.5" />
                                      )}
                                    </button>
                                  </span>
                                  {barcode && (
                                    <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded text-[10px] font-mono">
                                      {barcode}
                                    </span>
                                  )}
                                </div>
                                <div className="text-slate-600 font-medium">{item.skuName}</div>
                                <div className="text-[11px] text-amber-700 font-bold">
                                  Bin: {item.location} • Exp: {item.expiredDate || '-'}
                                </div>
                              </td>
                              <td className="p-3 text-center font-bold text-slate-800">
                                <div>Standar</div>
                                <div className="text-sky-700 font-mono text-sm">{item.qty} pcs</div>
                              </td>
                              <td className="p-3 text-center">
                                <div className="text-sm font-black">
                                  <span className={isComplete ? 'text-emerald-600' : 'text-amber-600'}>
                                    {inspected}
                                  </span>
                                  <span className="text-slate-400"> / {item.qty}</span>
                                </div>
                                <div className="text-[10px] font-bold mt-0.5">
                                  {isComplete ? (
                                    <span className="wms-status-success text-emerald-700">✓ Sudah Diperiksa</span>
                                  ) : (
                                    <span className="text-amber-600">Menunggu pemindaian</span>
                                  )}
                                </div>
                              </td>
                              <td className="p-3 text-center">
                                <button
                                  type="button"
                                  disabled={isComplete}
                                  onClick={() => {
                                    if (isComplete || !deliveryActiveOrder || deliveryBusyRef.current) return;
                                    const nextCounts = { ...deliveryScannedCounts, [item.id]: (deliveryScannedCounts[item.id] || 0) + 1 };
                                    setDeliveryScannedCounts(nextCounts);
                                    playBuzzer(true);
                                    speakVoice(`Validasi ${item.skuId}`);
                                    const allPacked = deliveryActiveOrder.items.every(it => (nextCounts[it.id] || 0) >= it.qty);
                                    if (allPacked) {
                                      setDeliveryNotification({ 
                                        type: 'success', 
                                        message: '✓ Seluruh barang lengkap (100%)! Silakan masukkan berat paket, lalu tekan Enter untuk cetak resi.' 
                                      });
                                      speakVoice('Semua barang lengkap. Masukkan berat paket lalu tekan Enter.');
                                      setTimeout(() => {
                                        lastWeightFocusTimeRef.current = Date.now();
                                        deliveryWeightInputRef.current?.focus();
                                        deliveryWeightInputRef.current?.select();
                                      }, 150);
                                    } else {
                                      setDeliveryNotification({ type: 'success', message: `✓ Validasi ${item.skuId}: ${nextCounts[item.id]}/${item.qty} pcs.` });
                                    }
                                  }}
                                  className={`px-2.5 py-1 rounded text-xs font-bold transition-all cursor-pointer ${
                                    isComplete
                                      ? 'bg-emerald-100 text-emerald-700 cursor-default'
                                      : 'bg-emerald-600 hover:bg-emerald-700 text-white active:scale-95'
                                  }`}
                                >
                                  {isComplete ? '✓ Valid' : '+1 Validasi'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
    
              {/* Two-Column Informasi order Box (Exact Mabang) */}
              <div className="bg-white rounded-lg border border-slate-200 shadow-sm p-4 space-y-3">
                <h3 className="text-xs font-bold text-slate-700 border-b border-slate-200 pb-2">
                  Informasi order
                </h3>
    
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Left Box: Cyan/Sky Tinted */}
                  <div className="bg-[#EBF7FC] border border-[#C5E9F7] p-4 rounded-lg space-y-2 text-xs">
                    <div>
                      <span className="font-extrabold text-[#006699] text-base block">
                        Toko: {deliveryActiveOrder?.shopName || 'Toko Online'}
                      </span>
                    </div>
                    <div>
                      <span className="font-black text-[#006699] text-sm block">
                        Bahan kemasan: Polymailer Plastik Tebal / Bubble Wrap 3 Lapis
                      </span>
                    </div>
                    <div className="pt-1 text-[#004466]">
                      <span className="font-bold">Nomor order: </span>
                      <span className="font-mono font-bold">{deliveryActiveOrder?.referenceNumber || '--'}</span>
                    </div>
                    <div className="text-[#004466]">
                      <span className="font-bold">Platform / Resi : </span>
                      <span className="font-mono font-bold">{deliveryActiveOrder?.orderId || '--'}</span>
                    </div>
                  </div>
    
                  {/* Right Box: Green Tinted */}
                  <div className="bg-[#EBF7EB] border border-[#C7ECC7] p-4 rounded-lg space-y-1.5 text-xs text-[#1E5C1E]">
                    <div>
                      <span className="font-bold">Nama: </span>
                      <span className="font-extrabold text-sm">{deliveryActiveOrder?.customerName || '--'}</span>
                    </div>
                    <div>
                      <span className="font-bold">Alamat: </span>
                      <span>{deliveryActiveOrder?.customerAddress || '--'}</span>
                    </div>
                    <div>
                      <span className="font-bold">Telepon: </span>
                      <span className="font-mono">{deliveryActiveOrder?.customerPhone || '--'}</span>
                    </div>
                    <div>
                      <span className="font-bold">Kota / Wilayah: </span>
                      <span>--</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
  );
}
