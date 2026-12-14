import type { BulkPendingOrder } from './BulkOutbound';
import type { WarehousePickingRouteConfig } from '../types';
import type { ChannelOperationType } from '../types';
import type { OrderSessionData } from '../utils/orderSession';
import type { OrderSessionResult } from '../utils/orderSession';
import { SERVER_SCAN_ENABLED } from '../supabase';
import { OutboundItem } from '../types';
import { formatNumber, normalizeDateToDmy } from '../utils/calculations';
import { CheckCircle, AlertTriangle, X, Sparkles, Barcode, Scan, PackageCheck, ArrowLeft, Check, PackageOpen, Play, UserCheck, Calendar, CheckCheck, Zap, RotateCcw, Edit3, Maximize2, Minimize2 } from 'lucide-react';
import BoxReceiptButtons from './BoxReceiptButtons';
import { nextPackingBoxNumber } from '../utils/orderReceipt';
import { OrderAgeBadge, OrderAgeSummary } from './OrderAgeBadge';
import { getLocationRank } from '../utils/warehouseRouting';

/** Extracted from BulkOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface BulkPackingViewProps {
  activeBox: string;
  activePackingRef: string;
  activeRouteConfig: WarehousePickingRouteConfig;
  ageNowMs: number;
  cancelPacking: () => void;
  channelMode: ChannelOperationType;
  confirmPackingCompleted: () => Promise<void>;
  currentUser: { username: string; role: string; fullName: string; };
  editingItemId: string;
  editingSkuQty: { skuId: string; val: number; };
  filteredPackerPendingOrders: BulkPendingOrder[];
  handlePackingScan: (scannedText: string, qtyToAdd?: number) => Promise<void>;
  handleRecoverPacking: () => Promise<void>;
  handleResetAllSkus: () => void;
  handleSetSkuQuantity: (items: OutboundItem[], targetQty: number) => void;
  handleValidateAllSkus: () => void;
  isOrderB2b: (ord: { items?: OutboundItem[]; }) => boolean;
  isOrderOnline: (ord: { items?: OutboundItem[]; }) => boolean;
  onBatchEditExpiredDate: (items: OutboundItem[], newRawExpDate: string) => Promise<boolean>;
  onUpdateOrderSession: (refNum: string, sessionData: OrderSessionData) => Promise<OrderSessionResult | false>;
  operatorFocusMode: boolean;
  outboundChannelFilter: "all" | "b2b" | "online";
  packerPendingOrders: BulkPendingOrder[];
  packingBoxes: React.RefObject<Record<string, { boxNumber: string; qty: number; }[]>>;
  packingLabel: { invoiceNumber: string; cartonTotal: string };
  pendingPcScan: { skuId: string; skuName: string; qty: number; allowNoCode: boolean } | null;
  onCancelPendingPc: () => void;
  setPackingLabel: React.Dispatch<React.SetStateAction<{ invoiceNumber: string; cartonTotal: string }>>;
  packingBusy: boolean;
  packingFilter: "all" | "pending" | "completed";
  packingFinished: boolean;
  packingManualCode: string;
  packingReady: boolean;
  packingScanError: string;
  packingScanMultiplier: number;
  packingScanSuccess: string;
  packingScannedQty: { [itemId: string]: number; };
  packingTask: { branch: string; actor: string; reference: string; basket: string; };
  pendingOrders: BulkPendingOrder[];
  setActiveBox: React.Dispatch<React.SetStateAction<string>>;
  setEditingItemId: React.Dispatch<React.SetStateAction<string>>;
  setEditingSkuQty: React.Dispatch<React.SetStateAction<{ skuId: string; val: number; }>>;
  setIssueModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setOutboundChannelFilter: React.Dispatch<React.SetStateAction<"all" | "b2b" | "online">>;
  setPackingFilter: React.Dispatch<React.SetStateAction<"all" | "pending" | "completed">>;
  setPackingManualCode: React.Dispatch<React.SetStateAction<string>>;
  setPackingScanError: React.Dispatch<React.SetStateAction<string>>;
  setPackingScanMultiplier: React.Dispatch<React.SetStateAction<number>>;
  setPackingScanSuccess: React.Dispatch<React.SetStateAction<string>>;
  setSoundEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setTempExpDate: React.Dispatch<React.SetStateAction<string>>;
  soundEnabled: boolean;
  startPacking: (ref: string) => Promise<void>;
  tempExpDate: string;
  toggleOperatorFocusMode: () => void;
  usesPackingBoxes: boolean;
}

export default function BulkPackingView({
  activeBox,
  activePackingRef,
  activeRouteConfig,
  ageNowMs,
  cancelPacking,
  channelMode,
  confirmPackingCompleted,
  currentUser,
  editingItemId,
  editingSkuQty,
  filteredPackerPendingOrders,
  handlePackingScan,
  handleRecoverPacking,
  handleResetAllSkus,
  handleSetSkuQuantity,
  handleValidateAllSkus,
  isOrderB2b,
  isOrderOnline,
  onBatchEditExpiredDate,
  onUpdateOrderSession,
  operatorFocusMode,
  outboundChannelFilter,
  packerPendingOrders,
  packingBoxes,
  packingLabel,
  setPackingLabel,
  pendingPcScan,
  onCancelPendingPc,
  packingBusy,
  packingFilter,
  packingFinished,
  packingManualCode,
  packingReady,
  packingScanError,
  packingScanMultiplier,
  packingScanSuccess,
  packingScannedQty,
  packingTask,
  pendingOrders,
  setActiveBox,
  setEditingItemId,
  setEditingSkuQty,
  setIssueModalOpen,
  setOutboundChannelFilter,
  setPackingFilter,
  setPackingManualCode,
  setPackingScanError,
  setPackingScanMultiplier,
  setPackingScanSuccess,
  setSoundEnabled,
  setTempExpDate,
  soundEnabled,
  startPacking,
  tempExpDate,
  toggleOperatorFocusMode,
  usesPackingBoxes,
}: BulkPackingViewProps) {
  return (
    <div className="space-y-6 animate-in fade-in duration-200">
              {packingScanError && <p role="alert" className="rounded-lg bg-red-100 p-3 text-sm text-red-900">{packingScanError}</p>}
              {packingScanSuccess && <p role="status" className="rounded-lg bg-emerald-100 p-3 text-sm text-emerald-900">{packingScanSuccess}</p>}
              {packingTask && SERVER_SCAN_ENABLED && (
                <button type="button" onClick={handleRecoverPacking} disabled={packingBusy}
                  className="px-3 py-2 text-xs font-bold rounded-lg bg-slate-700 text-white disabled:opacity-50">
                  Pulihkan sesi packing {packingTask.reference}
                </button>
              )}
              {activePackingRef === null ? (
                // LIST OF PENDING ORDERS
                <div className="space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#11141B] rounded-2xl p-6 border border-slate-800/60 shadow-md">
                    <div>
                      <h3 className="text-lg font-extrabold text-white flex items-center gap-2">
                        <PackageOpen className="w-5 h-5 text-amber-400" />
                        Antrean Packing & Scan Barang
                      </h3>
                      <p className="text-slate-400 mt-1 text-xs leading-relaxed">
                        Berikut adalah daftar dokumen order outbound (Pending) yang diinput oleh Administrator. Packer wajib memindai setiap item fisik untuk validasi SKU dan kuantitas sebelum dikirim.
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="bg-slate-900 border border-slate-800 px-4 py-2 rounded-xl text-center">
                        <p className="text-[10px] font-bold text-slate-400 uppercase">Total Antrean</p>
                        <p className="text-lg font-black text-amber-400 font-mono">{packerPendingOrders.length} Order</p>
                      </div>
                    </div>
                  </div>
    
                  {!channelMode && (
                  <div className="flex items-center justify-between gap-3 flex-wrap bg-[#161B25] p-2.5 rounded-xl border border-slate-800 text-xs">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11px] font-bold text-slate-400 px-1">Kanal:</span>
                      <button
                        type="button"
                        onClick={() => setOutboundChannelFilter('all')}
                        className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${outboundChannelFilter === 'all' ? 'bg-emerald-500 text-slate-950 shadow-sm' : 'text-slate-400 hover:text-white'}`}
                      >
                        Semua ({packerPendingOrders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutboundChannelFilter('b2b')}
                        className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${outboundChannelFilter === 'b2b' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'}`}
                      >
                        Khusus B2B ({packerPendingOrders.filter(isOrderB2b).length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutboundChannelFilter('online')}
                        className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${outboundChannelFilter === 'online' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-400 hover:text-white'}`}
                      >
                        Online ({packerPendingOrders.filter(isOrderOnline).length})
                      </button>
                    </div>
                    {outboundChannelFilter === 'b2b' && (
                      <span className="text-[11px] text-indigo-300 font-semibold px-2">
                        ✓ Menampilkan order dengan klasifikasi B2B terverifikasi
                      </span>
                    )}
                  </div>
                  )}
    
                  <OrderAgeSummary createdAts={filteredPackerPendingOrders.map(o => o.timestamp)} nowMs={ageNowMs} />
                  {filteredPackerPendingOrders.length === 0 ? (
                    <div className="bg-[#11141B] border border-slate-800/60 rounded-xl p-12 text-center shadow-lg">
                      <div className="inline-flex p-4 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 mb-4">
                        <PackageCheck className="w-10 h-10" />
                      </div>
                      <h4 className="text-sm font-bold text-slate-200">
                        {channelMode === 'B2B' || outboundChannelFilter === 'b2b' ? 'Tidak Ada Antrean Order B2B yang Siap Dikemas' : 'Luar Biasa! Semua Order Telah Selesai Dikemas'}
                      </h4>
                      <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                        {channelMode === 'B2B' || outboundChannelFilter === 'b2b'
                          ? 'Seluruh order berstatus B2B telah selesai dikemas atau belum ada order yang selesai dipick.'
                          : 'Tidak ada antrean order outbound berstatus Siap dikemas saat ini. Pekerjaan Anda terselesaikan dengan rapi!'}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {filteredPackerPendingOrders.map((ord) => {
                        return (
                          <div 
                            key={ord.referenceNumber}
                            className="bg-[#11141B] border border-slate-800 hover:border-slate-700/80 rounded-xl p-5 shadow-md flex flex-col justify-between transition-all"
                          >
                            <div className="space-y-3">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-xs font-black text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-md border border-emerald-500/20">
                                    {ord.referenceNumber}
                                  </span>
                                  {isOrderB2b(ord) && (
                                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                                      B2B{ord.noPo ? ` · PO: ${ord.noPo}` : ''}
                                    </span>
                                  )}
                                  <OrderAgeBadge createdAt={ord.timestamp} nowMs={ageNowMs} />
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {ord.packingBy && (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-purple-500/15 text-purple-300 border border-purple-500/30 flex items-center gap-1 animate-pulse">
                                      <UserCheck className="w-3 h-3 text-purple-400" />
                                      SEDANG DIPACKING: {ord.packingBy}
                                    </span>
                                  )}
                                  {ord.isPicked ? (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                                      <Check className="w-3 h-3 text-emerald-400 stroke-[3]" />
                                      READY TO PACK
                                    </span>
                                  ) : (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-amber-500/10 text-amber-400 border border-amber-500/20 animate-pulse">
                                      AWAITING PICKING
                                    </span>
                                  )}
                                </div>
                              </div>
    
                              <div className="space-y-1.5 text-xs text-slate-300">
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-medium">Customer:</span>
                                  <span className="font-bold text-slate-200">{ord.customerName || 'N/A'}</span>
                                </div>
                                {ord.orderNumber && (
                                  <div className="flex justify-between">
                                    <span className="text-slate-500 font-medium">No. Order:</span>
                                    <span className="font-mono font-bold text-slate-200">{ord.orderNumber}</span>
                                  </div>
                                )}
                                {ord.noPo && (
                                  <div className="flex justify-between">
                                    <span className="text-slate-500 font-medium">No. PO:</span>
                                    <span className="font-mono font-bold text-slate-200">{ord.noPo}</span>
                                  </div>
                                )}
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-medium">Tanggal Masuk:</span>
                                  <span className="font-mono text-slate-400">{new Date(ord.timestamp).toLocaleString('id-ID')}</span>
                                </div>
                              </div>
    
                              <div className="border-t border-slate-800/60 pt-3 flex items-center justify-between text-xs">
                                <div>
                                  <p className="text-[10px] text-slate-550 font-bold uppercase">Detail Item</p>
                                  <p className="text-slate-200 font-bold mt-0.5">
                                    {new Set(ord.items.map(i => i.skuId)).size} SKU <span className="text-slate-550">•</span> {ord.totalQty} Pcs
                                  </p>
                                </div>
                              </div>
                            </div>
    
                              <button
                                onClick={() => startPacking(ord.referenceNumber)}
                                disabled={packingBusy || (SERVER_SCAN_ENABLED && !!(packingTask && !packingFinished))}
                                className="w-full mt-4 py-2.5 bg-[#161B25] hover:bg-emerald-500 hover:text-slate-950 border border-slate-800 hover:border-emerald-500 text-slate-350 text-xs font-extrabold rounded-lg flex items-center justify-center gap-2 transition-all cursor-pointer shadow-sm group"
                              >
                                <Play className="w-3.5 h-3.5 text-emerald-400 group-hover:text-slate-950" />
                                Mulai Packing & Scan Barang
                              </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                // ACTIVE PACKING STATION
                (() => {
                  const activeOrder = pendingOrders.find(ord => ord.referenceNumber === activePackingRef);
                  if (!activeOrder) return (
                    <div className="rounded-xl bg-slate-800 p-4 text-sm text-white">
                      Order {activePackingRef} tidak lagi ada dalam daftar pending.
                      <button type="button" onClick={cancelPacking} disabled={packingBusy} className="ml-3 underline">Kembali</button>
                    </div>
                  );
    
                  // Sort active order items by picking location sequence (getLocationRank)
                  const sortedActiveOrderItems = [...activeOrder.items].sort((a, b) => {
                    const rankA = getLocationRank(a.location || '', activeRouteConfig);
                    const rankB = getLocationRank(b.location || '', activeRouteConfig);
                    if (rankA !== rankB) return rankA - rankB;
                    const locComp = (a.location || '').localeCompare(b.location || '');
                    if (locComp !== 0) return locComp;
                    return (a.skuId || '').localeCompare(b.skuId || '');
                  });
    
                  // Group items by exact SKU ID preserving Picker route order
                  const map = new Map<string, {
                    skuId: string;
                    skuName: string;
                    items: OutboundItem[];
                    totalQty: number;
                    locations: string[];
                    expiredDates: string[];
                  }>();
    
                  sortedActiveOrderItems.forEach(item => {
                    const key = item.skuId;
                    if (!map.has(key)) {
                      map.set(key, {
                        skuId: item.skuId,
                        skuName: item.skuName,
                        items: [item],
                        totalQty: item.qty,
                        locations: item.location ? [item.location] : [],
                        expiredDates: item.expiredDate ? [item.expiredDate] : []
                      });
                    } else {
                      const existing = map.get(key)!;
                      existing.items.push(item);
                      existing.totalQty += item.qty;
                      if (item.location && !existing.locations.includes(item.location)) {
                        existing.locations.push(item.location);
                      }
                      if (item.expiredDate && !existing.expiredDates.includes(item.expiredDate)) {
                        existing.expiredDates.push(item.expiredDate);
                      }
                    }
                  });
    
                  const mergedPackerItems = Array.from(map.values()).map(merged => {
                    merged.locations.sort((a, b) => getLocationRank(a, activeRouteConfig) - getLocationRank(b, activeRouteConfig));
                    return merged;
                  });
    
                  mergedPackerItems.sort((a, b) => {
                    const minRankA = a.locations.length > 0 ? Math.min(...a.locations.map(loc => getLocationRank(loc, activeRouteConfig))) : 10000;
                    const minRankB = b.locations.length > 0 ? Math.min(...b.locations.map(loc => getLocationRank(loc, activeRouteConfig))) : 10000;
                    if (minRankA !== minRankB) return minRankA - minRankB;
                    const locA = a.locations[0] || '';
                    const locB = b.locations[0] || '';
                    const locComp = locA.localeCompare(locB);
                    if (locComp !== 0) return locComp;
                    return a.skuId.localeCompare(b.skuId);
                  });
                  const totalOrderLines = mergedPackerItems.length;
                  const totalOrderPcs = activeOrder.totalQty;
                  
                  let totalScannedPcs = 0;
                  let completedSkuCount = 0;
                  mergedPackerItems.forEach(merged => {
                    const scanned = merged.items.reduce((sum, sub) => sum + (packingScannedQty[sub.id] || 0), 0);
                    totalScannedPcs += scanned;
                    if (scanned === merged.totalQty) {
                      completedSkuCount++;
                    }
                  });
    
                  const overallPercent = Math.round((totalScannedPcs / totalOrderPcs) * 100) || 0;
                  const isFullyPacked = completedSkuCount === totalOrderLines;
    
                  return (
                    <div
                      className={
                        operatorFocusMode
                          ? 'fixed inset-0 z-[70] bg-[#0A0C10] p-4 sm:p-6 overflow-y-auto wms-focus-mode'
                          : ''
                      }
                    >
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in zoom-in-95 duration-150">
                      <div className="lg:col-span-12 rounded-xl bg-slate-900 border border-slate-800 p-4 text-xs text-slate-300 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-md">
                        <div className="flex items-center gap-3">
                          <div className="p-2 bg-amber-500/10 text-amber-400 rounded-xl border border-amber-500/20 shrink-0">
                            <Zap className="w-5 h-5" />
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-extrabold text-white text-sm">Validasi Packing Outbound B2B (Grosir)</span>
                              <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                Validasi Manual & Bulk Aktif
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-400 mt-0.5">
                              Order B2B dengan kuantitas besar dapat divalidasi langsung per SKU atau seluruh order sekaligus tanpa harus scan satu per satu.
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 flex-wrap">
                          <button
                            type="button"
                            onClick={handleValidateAllSkus}
                            className="px-4 py-2 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 text-xs font-black rounded-xl flex items-center gap-1.5 shadow-md shadow-emerald-500/20 transition-all cursor-pointer"
                            title="Validasi semua kuantitas SKU sesuai order sekaligus"
                          >
                            <CheckCheck className="w-4 h-4 stroke-[2.5]" />
                            Validasi Semua Sesuai (B2B)
                          </button>
                          {totalScannedPcs > 0 && (
                            <button
                              type="button"
                              onClick={handleResetAllSkus}
                              className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-colors cursor-pointer border border-slate-700"
                              title="Kosongkan hitungan validasi"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              Reset Semua
                            </button>
                          )}
                        </div>
                      </div>
                      {/* Left Column: Items Checklist */}
                      <div className="lg:col-span-7 space-y-4">
                        <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800/60 shadow-md flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              onClick={cancelPacking}
                              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <ArrowLeft className="w-3.5 h-3.5" />
                              Kembali
                            </button>
                            {onUpdateOrderSession && (
                              <button
                                type="button"
                                onClick={() => setIssueModalOpen(true)}
                                className="px-3 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                                title="Laporkan stok kurang atau barang rusak ke Supervisor"
                              >
                                <AlertTriangle className="w-3.5 h-3.5" />
                                Lapor Kendala
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={toggleOperatorFocusMode}
                              className={`px-3 py-1.5 text-xs font-bold rounded-lg border flex items-center gap-1.5 cursor-pointer transition-colors ${
                                operatorFocusMode
                                  ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
                              }`}
                              title={operatorFocusMode ? 'Keluar Mode Fokus (Esc)' : 'Aktifkan Mode Fokus Operator'}
                            >
                              {operatorFocusMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5 text-emerald-400" />}
                              <span>{operatorFocusMode ? 'Keluar Fokus (Esc)' : 'Mode Fokus'}</span>
                            </button>
                          </div>
                          <div className="text-right">
                            <span className="text-[10px] font-bold text-slate-550 uppercase">PACKING STATION ORDER</span>
                            <h4 className="font-mono text-sm font-black text-emerald-400">{activePackingRef}</h4>
                          </div>
                        </div>
    
                        <div className="bg-[#11141B] rounded-xl border border-slate-800/60 overflow-hidden shadow-md">
                          <div className="bg-[#151922] px-5 py-3 border-b border-slate-800/80 flex flex-wrap justify-between items-center gap-2">
                            <div className="flex items-center gap-2.5 flex-wrap">
                              <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider">SKU yang Harus Dikemas</h3>
                              <div className="flex items-center bg-slate-900 border border-slate-800 rounded-lg p-0.5 text-[10px] font-bold">
                                <button
                                  type="button"
                                  onClick={() => setPackingFilter('all')}
                                  className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${packingFilter === 'all' ? 'bg-slate-800 text-emerald-400 font-black' : 'text-slate-400 hover:text-white'}`}
                                >
                                  Semua ({totalOrderLines})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPackingFilter('pending')}
                                  className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${packingFilter === 'pending' ? 'bg-slate-800 text-amber-400 font-black' : 'text-slate-400 hover:text-white'}`}
                                >
                                  Belum Selesai ({totalOrderLines - completedSkuCount})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPackingFilter('completed')}
                                  className={`px-2.5 py-0.5 rounded transition-colors cursor-pointer ${packingFilter === 'completed' ? 'bg-slate-800 text-emerald-400 font-black' : 'text-slate-400 hover:text-white'}`}
                                >
                                  Selesai ({completedSkuCount})
                                </button>
                              </div>
                            </div>
                            <span className="text-xs font-extrabold text-amber-400 font-mono bg-amber-450/5 border border-amber-400/20 px-2.5 py-0.5 rounded">
                              {completedSkuCount} / {totalOrderLines} SKU Terpenuhi
                            </span>
                          </div>
    
                          <div className="p-4 space-y-3.5 max-h-[550px] overflow-y-auto divide-y divide-slate-800/40">
                            {(() => {
                              const displayPackerItems = mergedPackerItems.filter(m => {
                                const sc = m.items.reduce((s, x) => s + (packingScannedQty[x.id] || 0), 0);
                                if (packingFilter === 'pending') return sc < m.totalQty;
                                if (packingFilter === 'completed') return sc === m.totalQty;
                                return true;
                              });
    
                              if (displayPackerItems.length === 0) {
                                return (
                                  <div className="py-12 text-center text-slate-400 flex flex-col items-center justify-center">
                                    <CheckCircle className="w-12 h-12 text-emerald-400 mb-2 animate-bounce" />
                                    <p className="font-bold text-sm text-slate-200">
                                      {packingFilter === 'pending' ? 'Semua SKU Telah Selesai Dikemas!' : 'Tidak ada item dalam filter ini.'}
                                    </p>
                                    <p className="text-xs text-slate-500 mt-1">Silakan konfirmasi penyelesaian order & cetak resi pada panel sebelah kanan.</p>
                                  </div>
                                );
                              }
    
                              return displayPackerItems.map((merged) => {
                              const scannedVal = merged.items.reduce((sum, sub) => sum + (packingScannedQty[sub.id] || 0), 0);
                              const boxTotals = new Map<string, number>();
                              if (usesPackingBoxes) for (const item of merged.items) {
                                for (const entry of packingBoxes.current[item.id] || []) {
                                  boxTotals.set(entry.boxNumber, (boxTotals.get(entry.boxNumber) || 0) + entry.qty);
                                }
                              }
                              const isDone = scannedVal === merged.totalQty;
                              const percent = Math.min(100, Math.round((scannedVal / merged.totalQty) * 100));
    
                              const locationText = merged.locations.length > 0 ? merged.locations.join(', ') : 'N/A';
                              
                              // Compute ED breakdown with quantities
                              const edMap = new Map<string, { qty: number; scanned: number }>();
                              merged.items.forEach(sub => {
                                const ed = sub.expiredDate || 'N/A';
                                const current = edMap.get(ed) || { qty: 0, scanned: 0 };
                                const subScanned = packingScannedQty[sub.id] || 0;
                                edMap.set(ed, {
                                  qty: current.qty + sub.qty,
                                  scanned: current.scanned + subScanned
                                });
                              });
                              const edBreakdown = Array.from(edMap.entries()).map(([date, info]) => ({ date, ...info }));
                              // Kode produksi (batch code) per SKU, dengan qty & progres scan per kode.
                              const pcMap = new Map<string, { qty: number; scanned: number }>();
                              merged.items.forEach(sub => {
                                const pc = sub.productionCode?.trim();
                                if (!pc) return;
                                const current = pcMap.get(pc) || { qty: 0, scanned: 0 };
                                pcMap.set(pc, { qty: current.qty + sub.qty, scanned: current.scanned + (packingScannedQty[sub.id] || 0) });
                              });
                              const expiredText = merged.expiredDates.length > 0 ? merged.expiredDates.join(', ') : 'N/A';
                              const isEditingExp = merged.items.some(sub => sub.id === editingItemId) || editingItemId === merged.skuId;
    
                              return (
                                <div key={merged.skuId} className={`pt-3.5 first:pt-0 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-all ${isDone ? 'opacity-80' : ''}`}>
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                      <span className="font-mono text-xs font-extrabold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/15">
                                        {merged.skuId}
                                      </span>
                                      <h4 className="text-xs font-bold text-slate-200">{merged.skuName}</h4>
                                    </div>
                                    {boxTotals.size > 0 && <p className="text-xs">{
                                      Array.from(boxTotals, ([box, qty]) => box + ': ' + formatNumber(qty) + ' pcs').join(' · ')
                                    }</p>}
                                    <div className="flex flex-wrap items-center gap-y-1 gap-x-3 text-[11px] text-slate-500">
                                      <span className="flex items-center gap-1">
                                        <strong className="text-slate-400">Rak:</strong> 
                                        <span className="font-mono font-bold text-white bg-slate-800 px-1.5 py-0.5 rounded text-[10px]">{locationText}</span>
                                      </span>
                                      {pcMap.size > 0 && <span className="flex flex-wrap items-center gap-1">
                                        <strong className="text-slate-400">Kode Prod.:</strong>
                                        {Array.from(pcMap, ([pc, info]) => <span key={pc} className={`font-mono font-bold px-1.5 py-0.5 rounded text-[10px] border ${info.scanned >= info.qty ? 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10' : 'text-amber-300 border-amber-500/40 bg-amber-500/10'}`}>
                                          {pc}{pcMap.size > 1 || info.qty !== merged.totalQty ? ` (${formatNumber(info.scanned)}/${formatNumber(info.qty)})` : ''}
                                        </span>)}
                                      </span>}
                                      <span className="flex items-center gap-1">
                                        <strong className="text-slate-400">Expired:</strong> 
                                        {isEditingExp ? (
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <div className="relative flex items-center">
                                              <input
                                                type="text"
                                                value={tempExpDate}
                                                onChange={(e) => setTempExpDate(e.target.value)}
                                                placeholder="DD/MM/YYYY"
                                                className="font-mono bg-slate-900 border border-slate-700 text-white text-[10px] pl-2 pr-7 py-0.5 rounded focus:ring-1 focus:ring-amber-500 outline-none w-36 font-bold"
                                              />
                                              <label className="absolute right-1 text-slate-400 hover:text-amber-400 transition-colors p-0.5 cursor-pointer" title="Pilih Tanggal dari Kalender">
                                                <Calendar className="w-3.5 h-3.5" />
                                                <input
                                                  type="date"
                                                  className="sr-only"
                                                  onChange={(e) => {
                                                    if (e.target.value) {
                                                      setTempExpDate(normalizeDateToDmy(e.target.value));
                                                    }
                                                  }}
                                                />
                                              </label>
                                            </div>
                                            <button
                                              onClick={async () => {
                                                if(!tempExpDate.trim()||!onBatchEditExpiredDate)return;
                                                const normDate=normalizeDateToDmy(tempExpDate.trim());
                                                const success=await onBatchEditExpiredDate(merged.items,normDate);
                                                if(!success){setPackingScanSuccess(null);setPackingScanError('Perubahan kedaluwarsa ditolak. Alokasi stok yang sudah dipotong harus tetap terlacak.');return;}
                                                setPackingScanSuccess('Kedaluwarsa order berhasil disimpan.');
                                                setPackingScanError(null);
                                                setEditingItemId(null);
                                              }}
                                              className="p-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded cursor-pointer transition-colors"
                                              title="Simpan Tanggal Expired"
                                            >
                                              <Check className="w-3 h-3" />
                                            </button>
                                            <button
                                              onClick={() => setEditingItemId(null)}
                                              className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded cursor-pointer transition-colors"
                                              title="Batal"
                                            >
                                              <X className="w-3 h-3" />
                                            </button>
                                          </div>
                                        ) : (
                                          <div className="flex flex-wrap items-center gap-1.5">
                                            {edBreakdown.map((b, bIdx) => (
                                              <div key={bIdx} className="flex items-center gap-1 bg-slate-900/80 border border-slate-800 px-2 py-0.5 rounded-md text-[10px] font-mono">
                                                <span className="text-amber-400 font-bold">{b.date}</span>
                                                <span className="text-emerald-400 font-extrabold">({b.qty} pcs)</span>
                                              </div>
                                            ))}
                                            <button
                                              onClick={() => {
                                                setEditingItemId(merged.skuId);
                                                setTempExpDate(expiredText);
                                              }}
                                              className="text-slate-550 hover:text-amber-400 p-0.5 transition-colors cursor-pointer"
                                              title="Ubah Expired Date sesuai fisik"
                                            >
                                              <Sparkles className="w-3 h-3 text-amber-500" />
                                            </button>
                                          </div>
                                        )}
                                      </span>
                                    </div>
                                  </div>
    
                                  <div className="flex flex-col sm:flex-row items-end sm:items-center gap-3 shrink-0">
                                    <div className="text-right space-y-1">
                                      <p className="text-xs font-black font-mono">
                                        <span className={isDone ? "text-emerald-400" : scannedVal > 0 ? "text-amber-400" : "text-slate-400"}>{scannedVal}</span>
                                        <span className="text-slate-550"> / {merged.totalQty} pcs</span>
                                      </p>
                                      <div className="w-24 bg-slate-800 h-1.5 rounded-full overflow-hidden">
                                        <div 
                                          className={`h-full transition-all duration-300 ${isDone ? 'bg-emerald-500' : 'bg-amber-400'}`}
                                          style={{ width: `${percent}%` }}
                                        />
                                      </div>
                                    </div>
    
                                    {editingSkuQty?.skuId === merged.skuId ? (
                                      <div className="flex items-center gap-1 bg-slate-900 border border-slate-700 p-1 rounded-lg">
                                        <input
                                          type="number"
                                          min="0"
                                          max={merged.totalQty}
                                          value={editingSkuQty.val}
                                          onChange={(e) => setEditingSkuQty({ skuId: merged.skuId, val: parseInt(e.target.value) || 0 })}
                                          className="w-16 px-1.5 py-1 bg-slate-950 border border-slate-700 text-white font-mono text-xs font-bold rounded outline-none text-center"
                                          autoFocus
                                        />
                                        <button
                                          type="button"
                                          onClick={() => handleSetSkuQuantity(merged.items, editingSkuQty.val)}
                                          className="p-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 rounded transition-colors cursor-pointer"
                                          title="Simpan Kuantitas"
                                        >
                                          <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setEditingSkuQty(null)}
                                          className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded transition-colors cursor-pointer"
                                          title="Batal"
                                        >
                                          <X className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="flex items-center gap-1.5 flex-wrap justify-end">
                                        {!isDone ? (
                                          <>
                                            <button
                                              type="button"
                                              onClick={() => handleSetSkuQuantity(merged.items, merged.totalQty)}
                                              className="px-2.5 py-1.5 bg-emerald-500/15 hover:bg-emerald-500 text-emerald-400 hover:text-slate-950 border border-emerald-500/30 text-[10px] font-black rounded-lg transition-all cursor-pointer flex items-center gap-1 shrink-0 shadow-sm"
                                              title={`Validasi langsung ${merged.totalQty} pcs (Sesuai Order)`}
                                            >
                                              <CheckCircle className="w-3.5 h-3.5" />
                                              Sesuai ({merged.totalQty})
                                            </button>
                                            
                                            <button
                                              type="button"
                                              onClick={() => handlePackingScan(merged.skuId, 1)}
                                              className="px-2 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-300 hover:text-white border border-slate-700 text-[10px] font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-0.5 shrink-0"
                                              title="Tambah +1 pcs"
                                            >
                                              +1
                                            </button>
    
                                            {merged.totalQty >= 10 && (
                                              <button
                                                type="button"
                                                onClick={() => handlePackingScan(merged.skuId, 10)}
                                                className="px-2 py-1.5 bg-slate-800 hover:bg-slate-750 text-amber-400 hover:text-amber-300 border border-slate-700 text-[10px] font-bold rounded-lg transition-colors cursor-pointer flex items-center gap-0.5 shrink-0"
                                                title="Tambah +10 pcs"
                                              >
                                                +10
                                              </button>
                                            )}
    
                                            <button
                                              type="button"
                                              onClick={() => setEditingSkuQty({ skuId: merged.skuId, val: scannedVal || merged.totalQty })}
                                              className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border border-slate-700 rounded-lg transition-colors cursor-pointer shrink-0"
                                              title="Ketik kuantitas manual"
                                            >
                                              <Edit3 className="w-3 h-3" />
                                            </button>
                                          </>
                                        ) : (
                                          <div className="flex items-center gap-1">
                                            <span className="px-2.5 py-1 bg-emerald-500/15 border border-emerald-500/30 rounded-lg text-emerald-400 flex items-center justify-center gap-1 text-[10px] font-black shrink-0">
                                              <Check className="w-3.5 h-3.5 stroke-[3]" />
                                              Lengkap ({merged.totalQty})
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => setEditingSkuQty({ skuId: merged.skuId, val: scannedVal })}
                                              className="p-1 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded text-[10px] cursor-pointer"
                                              title="Edit kuantitas"
                                            >
                                              <Edit3 className="w-3 h-3" />
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => handleSetSkuQuantity(merged.items, 0)}
                                              className="p-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 rounded text-[10px] cursor-pointer"
                                              title="Reset SKU ini ke 0"
                                            >
                                              <RotateCcw className="w-3 h-3" />
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              );
                            });
                          })()}
                          </div>
                        </div>
                      </div>
    
                      {/* Right Column: Console / Scanner simulator */}
                      <div className="lg:col-span-5 space-y-4">
                        <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800/60 shadow-md space-y-5">
                          <div>
                            <h3 className="text-sm font-extrabold text-white flex items-center gap-1.5">
                              <Barcode className="w-4 h-4 text-emerald-400" />
                              Simulasi Scanner Gun / Input Cepat
                            </h3>
                            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                              Tembak barcode fisik barang atau klik tombol SKU pintasan. Anda juga dapat menentukan jumlah Qty per scan untuk order kartonan/B2B.
                            </p>
                          </div>
    
                          {usesPackingBoxes && <div className="space-y-2">
                            <div className="grid grid-cols-[1fr_7rem] gap-2">
                              <label className="block text-xs font-bold">
                              No Invoice <span className="font-normal opacity-70">(otomatis dari No PO)</span>
                              <input value={packingLabel.invoiceNumber} readOnly tabIndex={-1}
                                className="mt-1 w-full cursor-default rounded-lg border border-slate-500 bg-transparent p-2 font-mono opacity-80"
                                placeholder="Kosong (order tanpa No PO)" />
                              </label>
                              <label className="block text-xs font-bold">
                              Total Carton
                              <input value={packingLabel.cartonTotal} inputMode="numeric" maxLength={4}
                                onChange={event => setPackingLabel(label => ({ ...label, cartonTotal: event.target.value.replace(/\D/g, '') }))}
                                className="mt-1 w-full rounded-lg border border-slate-500 bg-transparent p-2 font-mono"
                                placeholder="5" />
                              </label>
                            </div>
                            <label className="block text-xs font-bold">
                            No Box Aktif
                            <input value={activeBox} onChange={event => setActiveBox(event.target.value)} maxLength={40}
                              className="mt-1 w-full rounded-lg border border-slate-500 bg-transparent p-2 font-mono uppercase"
                              placeholder="BOX-001" />
                            </label>
                            {activeBox.trim() && <BoxReceiptButtons
                              activeBox={activeBox.trim().toUpperCase()}
                              onPrintActiveBox={printed => {
                                const used = new Set(Object.values(packingBoxes.current).flat().map(box => box.boxNumber));
                                setActiveBox(current => current.trim().toUpperCase() === printed ? nextPackingBoxNumber(printed, used) : current);
                              }}
                              items={activeOrder.items.map(item => ({ ...item, packingBoxes: packingBoxes.current[item.id],
                                invoiceNumber: packingLabel.invoiceNumber.trim() || undefined,
                                cartonTotal: Number(packingLabel.cartonTotal) > 0 ? Number(packingLabel.cartonTotal) : undefined }))}
                              blockedReason={!(Number(packingLabel.cartonTotal) > 0) ? 'Isi Total Carton dulu' : undefined}
                              currentUser={currentUser} />}
                          </div>}
                          {/* Simulated laser scan box */}
                          <form 
                            onSubmit={(e) => {
                              e.preventDefault();
                              void handlePackingScan(packingManualCode, packingScanMultiplier);
                            }}
                            className="space-y-3"
                          >
                            <div className="relative overflow-hidden bg-[#0A0D14] border border-slate-800 focus-within:border-emerald-500/50 rounded-xl p-4 flex flex-col items-center justify-center group min-h-[140px]">
                              {/* Flashing laser line effect */}
                              <div className="absolute top-1/2 left-0 w-full h-[2px] bg-rose-600/80 shadow-[0_0_10px_#e11d48] animate-pulse z-10"></div>
                              
                              <p className="text-[10px] font-bold text-slate-550 uppercase tracking-widest mb-3 z-0">
                                LASER BARCODE / SCANNER AKTIF
                              </p>
                              {pendingPcScan && <div role="status" className="relative z-20 mb-3 w-full rounded-lg border-2 border-amber-400 bg-amber-500/15 px-3 py-2 text-center text-xs font-bold text-amber-200">
                                LANGKAH 2: scan / ketik <span className="underline">KODE PRODUKSI</span> di kemasan SKU {pendingPcScan.skuId} ({pendingPcScan.qty} pcs)
                                {pendingPcScan.allowNoCode && <span className="block font-normal">Ketik - bila barangnya tanpa kode produksi.</span>}
                                <button type="button" onClick={onCancelPendingPc} className="ml-2 underline font-normal">batal</button>
                              </div>}
    
                              <div className="wms-scan-field relative z-20 w-full flex items-center gap-2">
                                <input
                                  type="text"
                                  placeholder={pendingPcScan ? `Scan / ketik KODE PRODUKSI ${pendingPcScan.skuId}...` : 'Input SKU / Scan Barcode...'} data-wms-scan="submit"
                                  value={packingManualCode}
                                  disabled={SERVER_SCAN_ENABLED ? (!packingReady || packingBusy) : packingBusy}
                                  onChange={(e) => setPackingManualCode(e.target.value)}
                                  className="w-full px-4 py-3 bg-[#11141B] border border-slate-850 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 text-white font-mono text-center text-sm font-bold rounded-lg outline-none placeholder:text-slate-600 shadow-inner"
                                  autoFocus
                                />
                                <div className="shrink-0 flex items-center gap-1 bg-[#11141B] border border-slate-850 px-2.5 py-2 rounded-lg" title="Jumlah pcs per scan (misal 1 karton/dus)">
                                  <span className="text-[10px] font-bold text-slate-500">Qty:</span>
                                  <input
                                    type="number"
                                    min="1"
                                    value={packingScanMultiplier}
                                    onChange={(e) => setPackingScanMultiplier(Math.max(1, parseInt(e.target.value) || 1))}
                                    className="w-14 bg-transparent text-amber-400 font-mono text-xs font-black text-center outline-none"
                                  />
                                </div>
                              </div>
                            </div>
                            <button
                              type="submit"
                              disabled={SERVER_SCAN_ENABLED ? (!packingReady || packingBusy) : packingBusy}
                              className="w-full py-2 bg-emerald-500 hover:bg-emerald-450 text-slate-950 font-black text-xs rounded-xl tracking-wider uppercase transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                            >
                              <Scan className="w-3.5 h-3.5" />
                              Kirim Scan (+{packingScanMultiplier} Pcs) (Enter)
                            </button>
                          </form>
    
                          {/* Audio toggle */}
                          <div className="flex items-center justify-between bg-slate-900/60 p-3 rounded-lg border border-slate-850">
                            <span className="text-xs text-[#8d9ab3] font-medium">Suara Hasil Scan</span>
                            <label className="flex items-center gap-1.5 cursor-pointer select-none text-xs text-slate-300 font-bold hover:text-white">
                              <input
                                type="checkbox"
                                checked={soundEnabled}
                                onChange={(e) => setSoundEnabled(e.target.checked)}
                                className="rounded border-slate-800 text-emerald-500 focus:ring-emerald-500 bg-[#161B25] w-4 h-4 cursor-pointer"
                              />
                              {soundEnabled ? 'Aktif' : 'Nonaktif'}
                            </label>
                          </div>
    
                          {/* Realtime Scan Banner logs */}
                          {packingScanSuccess && (
                            <div className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-xl p-4 text-xs font-extrabold flex items-center gap-2 animate-pulse">
                              <CheckCircle className="w-4 h-4 shrink-0" />
                              <span>{packingScanSuccess}</span>
                            </div>
                          )}
    
                          {packingScanError && (
                            <div className="bg-rose-500/10 border border-rose-500/20 text-rose-400 rounded-xl p-4 text-xs font-extrabold flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 shrink-0" />
                              <span>{packingScanError}</span>
                            </div>
                          )}
    
                          {/* Cheat sheet buttons of unique SKU codes in order */}
                          <div className="space-y-2 border-t border-slate-800/60 pt-4">
                            <div className="flex items-center justify-between">
                              <label className="block text-[10px] font-black text-[#8d9ab3] uppercase tracking-wider">
                                Pintasan SKU (Klik untuk Validasi +{packingScanMultiplier}):
                              </label>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {mergedPackerItems.map(m => m.skuId).map((sku: string) => {
                                const mItem = mergedPackerItems.find(m => m.skuId === sku);
                                const sc = mItem?.items.reduce((sum, sub) => sum + (packingScannedQty[sub.id] || 0), 0) || 0;
                                const isSkuDone = mItem && sc === mItem.totalQty;
    
                                return (
                                  <button
                                    key={sku}
                                    type="button"
                                    onClick={() => handlePackingScan(sku, packingScanMultiplier)}
                                    className={`px-2.5 py-1.5 border font-mono text-xs font-bold rounded-lg transition-all cursor-pointer flex items-center gap-1 ${
                                      isSkuDone 
                                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400' 
                                        : 'bg-[#161B25] hover:bg-emerald-500 hover:text-slate-950 border-slate-800 text-slate-300'
                                    }`}
                                    title={`Klik untuk validasi SKU ${sku} (+${packingScanMultiplier} pcs)`}
                                  >
                                    {isSkuDone && <Check className="w-3 h-3 stroke-[2.5]" />}
                                    {sku}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>
    
                        {/* Progress tracking summary */}
                        <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800/60 shadow-md space-y-4">
                          <div>
                            <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wide">Ringkasan Kemajuan Packing</h4>
                            <div className="flex justify-between items-end mt-2">
                              <p className="text-2xl font-black text-white font-mono">{overallPercent}%</p>
                              <p className="text-xs text-slate-400 font-mono font-semibold">{totalScannedPcs} / {totalOrderPcs} Pcs Kemas</p>
                            </div>
                            <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden mt-2">
                              <div 
                                className="h-full bg-emerald-500 bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-300"
                                style={{ width: `${overallPercent}%` }}
                              />
                            </div>
                          </div>
    
                          {/* Confirm Packing Button */}
                          <button
                            disabled={!isFullyPacked || packingBusy || (SERVER_SCAN_ENABLED && !packingReady)}
                            onClick={confirmPackingCompleted}
                            className={`w-full py-3.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 transition-all shadow-lg cursor-pointer ${
                              isFullyPacked 
                                ? 'bg-emerald-500 hover:bg-emerald-450 text-slate-950 shadow-emerald-500/20 font-black' 
                                : 'bg-slate-800/50 text-slate-600 cursor-not-allowed shadow-none border border-slate-850'
                            }`}
                          >
                            <PackageCheck className="w-4 h-4" />
                            KONFIRMASI & SELESAIKAN PACKING
                          </button>
                          {!isFullyPacked && (
                            <p className="text-[10px] text-slate-550 text-center italic">
                              *Tombol konfirmasi aktif jika semua kuantitas SKU telah divalidasi (100%).
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                    </div>
                  );
                })()
              )}
            </div>
  );
}
