import { pickingBlock, type Distributor } from '../utils/masterPartners';
import type { BulkPendingOrder } from './BulkOutbound';
import type { ChannelOperationType } from '../types';
import type { OrderSessionData } from '../utils/orderSession';
import type { OrderSessionResult } from '../utils/orderSession';
import type { StockItem } from '../types';
import { OutboundItem } from '../types';
import { CheckCircle, AlertTriangle, Trash2, X, Layers, ClipboardList, PackageCheck, ArrowLeft, Check, Play, Circle, Lock, UserCheck, ShieldAlert, Maximize2, Minimize2 } from 'lucide-react';
import { OrderAgeBadge, OrderAgeSummary } from './OrderAgeBadge';
import { Navigation } from 'lucide-react';
import type { WarehousePickingRouteConfig } from '../types';
import { comparePickingRoute } from '../utils/warehouseRouting';

/** Extracted from BulkOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface BulkPickingViewProps {
  activeRouteConfig?: WarehousePickingRouteConfig;
  activePickerRef: string;
  ageNowMs: number;
  channelMode: ChannelOperationType;
  confirmPickingCompleted: () => void;
  confirmedPickingIds: { [id: string]: boolean; };
  currentUser: { username: string; role: string; fullName: string; };
  filteredPickerPendingOrders: BulkPendingOrder[];
  distributors: Distributor[];
  handleCancelPicking: () => void;
  handleForceReleaseLock: (refNum: string, type: "picking" | "packing") => void;
  handleStartPicking: (refNum: string) => Promise<void>;
  hideConfirmedPicker: boolean;
  isOrderB2b: (ord: { items?: OutboundItem[]; }) => boolean;
  isOrderOnline: (ord: { items?: OutboundItem[]; }) => boolean;
  onUpdateOrderSession: (refNum: string, sessionData: OrderSessionData) => Promise<OrderSessionResult | false>;
  operatorFocusMode: boolean;
  outboundChannelFilter: "all" | "b2b" | "online";
  pendingOrders: BulkPendingOrder[];
  pickerPendingOrders: BulkPendingOrder[];
  pickingItems: OutboundItem[];
  playFinishSound: () => void;
  savingPicking: boolean;
  setConfirmedPickingIds: React.Dispatch<React.SetStateAction<{ [id: string]: boolean; }>>;
  setHideConfirmedPicker: React.Dispatch<React.SetStateAction<boolean>>;
  setIssueModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setOutboundChannelFilter: React.Dispatch<React.SetStateAction<"all" | "b2b" | "online">>;
  setPickingItems: React.Dispatch<React.SetStateAction<OutboundItem[]>>;
  setShowBatchPickingModal: React.Dispatch<React.SetStateAction<boolean>>;
  setShowMobilePickingSummary: React.Dispatch<React.SetStateAction<boolean>>;
  showMobilePickingSummary: boolean;
  startingSession: boolean;
  stock: StockItem[];
  toggleOperatorFocusMode: () => void;
}

export default function BulkPickingView({
  activeRouteConfig,
  activePickerRef,
  ageNowMs,
  channelMode,
  confirmPickingCompleted,
  confirmedPickingIds,
  currentUser,
  filteredPickerPendingOrders,
  distributors,
  handleCancelPicking,
  handleForceReleaseLock,
  handleStartPicking,
  hideConfirmedPicker,
  isOrderB2b,
  isOrderOnline,
  onUpdateOrderSession,
  operatorFocusMode,
  outboundChannelFilter,
  pendingOrders,
  pickerPendingOrders,
  pickingItems,
  playFinishSound,
  savingPicking,
  setConfirmedPickingIds,
  setHideConfirmedPicker,
  setIssueModalOpen,
  setOutboundChannelFilter,
  setPickingItems,
  setShowBatchPickingModal,
  setShowMobilePickingSummary,
  showMobilePickingSummary,
  startingSession,
  stock,
  toggleOperatorFocusMode,
}: BulkPickingViewProps) {
  return (
    <div className="space-y-6 animate-in fade-in duration-200">
              {activePickerRef === null ? (
                // LIST OF PENDING ORDERS FOR PICKER
                <div className="space-y-4">
                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#11141B] rounded-2xl p-6 border border-slate-800/60 shadow-md">
                    <div>
                      <h3 className="text-lg font-extrabold text-white flex items-center gap-2">
                        <Layers className="w-5 h-5 text-amber-400" />
                        Antrean Picking & Pengambilan Barang
                      </h3>
                      <p className="text-slate-400 mt-1 text-xs leading-relaxed">
                        Daftar order outbound yang memerlukan pengambilan fisik barang dari rak/lokasi gudang. Pilih order untuk menentukan atau menyesuaikan lokasi pengambilan beserta kuantitas aktual.
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setShowBatchPickingModal(true)}
                        className="px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-extrabold text-xs rounded-xl shadow-lg shadow-indigo-500/20 flex items-center gap-2 cursor-pointer transition-all border border-indigo-400/30"
                      >
                        <Navigation className="w-4 h-4" />
                        Wave / Batch Picking (Rute Terurut)
                      </button>
    
                      <div className="bg-slate-900 border border-slate-800 px-4 py-2 rounded-xl text-center">
                        <p className="text-[10px] font-bold text-slate-400 uppercase">Menunggu Pick</p>
                        <p className="text-lg font-black text-amber-400 font-mono">
                          {pickerPendingOrders.length} Order
                        </p>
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
                        Semua ({pickerPendingOrders.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutboundChannelFilter('b2b')}
                        className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${outboundChannelFilter === 'b2b' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'}`}
                      >
                        Khusus B2B ({pickerPendingOrders.filter(isOrderB2b).length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutboundChannelFilter('online')}
                        className={`px-3 py-1 rounded-lg font-bold transition-all cursor-pointer ${outboundChannelFilter === 'online' ? 'bg-slate-700 text-slate-200 shadow-sm' : 'text-slate-400 hover:text-white'}`}
                      >
                        Online ({pickerPendingOrders.filter(isOrderOnline).length})
                      </button>
                    </div>
                    {outboundChannelFilter === 'b2b' && (
                      <span className="text-[11px] text-indigo-300 font-semibold px-2">
                        ✓ Menampilkan order dengan klasifikasi B2B terverifikasi
                      </span>
                    )}
                  </div>
                  )}
    
                  <OrderAgeSummary createdAts={filteredPickerPendingOrders.map(o => o.timestamp)} nowMs={ageNowMs} />
                  {filteredPickerPendingOrders.length === 0 ? (
                    <div className="bg-[#11141B] border border-slate-800/60 rounded-xl p-12 text-center shadow-lg">
                      <div className="inline-flex p-4 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 mb-4">
                        <PackageCheck className="w-10 h-10" />
                      </div>
                      <h4 className="text-sm font-bold text-slate-200">
                        {channelMode === 'B2B' || outboundChannelFilter === 'b2b' ? 'Tidak Ada Antrean Order B2B yang Perlu Dipick' : 'Semua Order Berhasil Dipick!'}
                      </h4>
                      <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                        {channelMode === 'B2B' || outboundChannelFilter === 'b2b'
                          ? 'Seluruh order berstatus B2B telah selesai dipick atau belum ada order B2B baru.'
                          : 'Tidak ada antrean picking pending saat ini. Silakan berkoordinasi dengan tim packer.'}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {filteredPickerPendingOrders.map((ord) => {
                        const myName = currentUser?.fullName || currentUser?.username || 'User';
                        const isBeingPickedByOther = ord.pickingBy && ord.pickingBy !== myName && activePickerRef !== ord.referenceNumber;
    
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
                                  {ord.pickingBy && (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-sky-500/15 text-sky-400 border border-sky-500/30 flex items-center gap-1 animate-pulse">
                                      <UserCheck className="w-3 h-3 text-sky-400" />
                                      SEDANG DIPICKING: {ord.pickingBy}
                                    </span>
                                  )}
                                  {ord.isPicked ? (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                                      <Check className="w-3 h-3 text-emerald-400 stroke-[3]" />
                                      SUDAH DIPICKING
                                    </span>
                                  ) : (
                                    <span className="px-2.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-amber-500/10 text-amber-400 border border-amber-500/20 animate-pulse">
                                      BELUM DIPICKING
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
                                {ord.logisticName && (
                                  <div className="flex justify-between">
                                    <span className="text-slate-500 font-medium">Logistik:</span>
                                    <span className="font-bold text-slate-200">{ord.logisticName}{ord.logisticSlaDays ? ` (SLA ${ord.logisticSlaDays} hari)` : ''}</span>
                                  </div>
                                )}
                                {ord.noPo && (
                                  <div className="flex justify-between">
                                    <span className="text-slate-500 font-medium">No. PO:</span>
                                    <span className="font-mono font-bold text-slate-200">{ord.noPo}</span>
                                  </div>
                                )}
                                <div className="flex justify-between">
                                  <span className="text-slate-500 font-medium">Waktu Order:</span>
                                  <span className="font-mono text-slate-400">{new Date(ord.timestamp).toLocaleString('id-ID')}</span>
                                </div>
                              </div>
    
                              <div className="border-t border-slate-800/60 pt-3 flex items-center justify-between text-xs">
                                <div>
                                  <p className="text-[10px] text-slate-550 font-bold uppercase">Detail Item</p>
                                  <p className="text-slate-200 font-bold mt-0.5">
                                    {ord.items.length} Line Item <span className="text-slate-550">•</span> {ord.totalQty} Pcs
                                  </p>
                                </div>
                              </div>
                            </div>
    
                            {pickingBlock(ord, distributors) ? (
                              <div className="mt-4 space-y-1.5">
                                <button
                                  disabled
                                  className="w-full py-2.5 text-xs font-extrabold rounded-lg flex items-center justify-center gap-2 bg-slate-800 text-slate-400 border border-slate-700/80 cursor-not-allowed"
                                >
                                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                                  {pickingBlock(ord, distributors) === 'HOLD' ? 'HOLD: menunggu pembayaran' : 'TERMINATE: kontrak berakhir'}
                                </button>
                                <p className="px-1 text-[10px] text-slate-400">Picking terkunci. Hubungi Finance untuk mengubah status distributor.</p>
                              </div>
                            ) : isBeingPickedByOther ? (
                              <div className="mt-4 space-y-1.5">
                                <button
                                  disabled
                                  className="w-full py-2.5 text-xs font-extrabold rounded-lg flex items-center justify-center gap-2 bg-slate-800 text-slate-400 border border-slate-700/80 cursor-not-allowed opacity-80"
                                >
                                  <Lock className="w-3.5 h-3.5 text-amber-400" />
                                  Sedang Dipicking oleh {ord.pickingBy}
                                </button>
                                <div className="flex items-center justify-between px-1 text-[10px] text-slate-500">
                                  <span className="flex items-center gap-1"><ShieldAlert className="w-3 h-3 text-amber-400/80" /> Terkunci di perangkat lain</span>
                                  {(currentUser?.role === 'Administrator' || currentUser?.role === 'Admin' || currentUser?.role === 'Manager') && (
                                    <button
                                      onClick={() => handleForceReleaseLock(ord.referenceNumber, 'picking')}
                                      className="text-amber-400 hover:underline hover:text-amber-300 font-bold cursor-pointer"
                                    >
                                      Reset Lock
                                    </button>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <button
                                disabled={startingSession}
                                  onClick={() => void handleStartPicking(ord.referenceNumber)}
                                className={`w-full mt-4 py-2.5 text-xs font-extrabold rounded-lg flex items-center justify-center gap-2 transition-all cursor-pointer shadow-sm ${
                                  ord.isPicked
                                    ? 'bg-[#1b212f]/30 hover:bg-slate-800 text-slate-300 border border-slate-800'
                                    : 'bg-amber-500 hover:bg-amber-450 text-slate-950 shadow-amber-500/10'
                                }`}
                              >
                                <Play className="w-3.5 h-3.5" />
                                {ord.isPicked ? 'Sesuaikan / Edit Lokasi Picking' : 'Mulai Pengambilan (Picking)'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                // ACTIVE PICKING SESSION SCREEN
                (() => {
                  const activeOrder = pendingOrders.find(ord => ord.referenceNumber === activePickerRef);
                  if (!activeOrder) return null;
    
                  // Aggregate target quantities per SKU
                  const targetSkuQtys: { [sku: string]: number } = {};
                  activeOrder.items.forEach(it => {
                    targetSkuQtys[it.skuId] = (targetSkuQtys[it.skuId] || 0) + it.qty;
                  });
    
                  // Aggregate current picked quantities per SKU from pickingItems local state
                  const pickedSkuQtys: { [sku: string]: number } = {};
                  pickingItems.forEach(it => {
                    pickedSkuQtys[it.skuId] = (pickedSkuQtys[it.skuId] || 0) + it.qty;
                  });
    
                  return (
                    <div
                      className={
                        operatorFocusMode
                          ? 'fixed inset-0 z-[70] bg-[#0A0C10] p-4 sm:p-6 overflow-y-auto pb-28 wms-focus-mode'
                          : 'relative pb-24 lg:pb-0'
                      }
                    >
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 animate-in fade-in duration-200">
                      {/* Left Column: List of items to pick */}
                      <div className="lg:col-span-8 space-y-4">
                        <div className="bg-[#11141B] rounded-xl border border-slate-800 p-4 sm:p-5 space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                            <div className="flex items-center gap-2 flex-wrap">
                              <button
                                onClick={handleCancelPicking}
                                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-300 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                              >
                                <ArrowLeft className="w-4 h-4" />
                                Kembali
                              </button>
                              {onUpdateOrderSession && (
                                <button
                                  type="button"
                                  onClick={() => setIssueModalOpen(true)}
                                  className="px-3 py-1.5 bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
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
                                    : 'bg-slate-800 hover:bg-slate-750 text-slate-300 border-slate-700'
                                }`}
                                title={operatorFocusMode ? 'Keluar Mode Fokus (Esc)' : 'Aktifkan Mode Fokus Operator'}
                              >
                                {operatorFocusMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5 text-emerald-400" />}
                                <span>{operatorFocusMode ? 'Keluar Fokus (Esc)' : 'Mode Fokus'}</span>
                              </button>
                            </div>
    
                            {/* Hide Confirmed Toggle */}
                            <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-slate-400 hover:text-white font-medium bg-[#161B25] px-3 py-1.5 rounded-lg border border-slate-850">
                              <input
                                type="checkbox"
                                checked={hideConfirmedPicker}
                                onChange={(e) => setHideConfirmedPicker(e.target.checked)}
                                className="rounded border-slate-800 text-amber-500 focus:ring-amber-500 bg-[#11141B] w-4 h-4 cursor-pointer"
                              />
                              Sembunyikan Selesai (OK)
                            </label>
    
                            <div className="text-right">
                              <p className="text-[10px] font-bold text-slate-500 uppercase">Sesi Dokumen Picking</p>
                              <p className="font-mono text-xs font-extrabold text-amber-400">{activePickerRef}</p>
                            </div>
                          </div>
    
                          {/* Mobile Warning/Tips Banner */}
                          <div className="block lg:hidden bg-amber-500/10 border border-amber-500/20 text-amber-400 p-3 rounded-lg text-[11px] leading-relaxed">
                            💡 <strong>Mode HP Aktif:</strong> Gunakan tombol <span className="font-extrabold text-white">-</span> dan <span className="font-extrabold text-white">+</span> untuk merubah kuantitas tanpa mengetik. Klik tombol <strong>OK</strong> saat selesai di setiap item.
                          </div>
    
                          <div className="divide-y divide-slate-800/60 space-y-4">
                            {pickingItems
                              .map((item, originalIdx) => ({ item, originalIdx }))
                              .filter(({ item }) => !hideConfirmedPicker || !confirmedPickingIds[item.id])
                              .map(({ item, originalIdx }) => {
                                const itemWh = (item.warehouseId || 'WH-CENTRAL').toUpperCase();
                                const skuStockOptions = stock.filter(s => 
                                  (s.warehouseId || 'WH-CENTRAL').toUpperCase() === itemWh &&
                                  s.skuId.toLowerCase() === item.skuId.toLowerCase() && 
                                  s.qty > 0 &&
                                  s.status !== 'Damage' && s.status !== 'Expired'
                                ).sort((a, b) => comparePickingRoute(a.location, b.location, activeRouteConfig));
    
                                return (
                                  <div key={item.id} className="pt-4 first:pt-0 space-y-3">
                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-mono text-xs font-extrabold text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded border border-amber-500/15">
                                          {item.skuId}
                                        </span>
                                        <h4 className="text-xs font-bold text-slate-200">{item.skuName}</h4>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const targetTotal = targetSkuQtys[item.skuId] || item.qty;
    
                                            // Find unused or next stock option for new split line
                                            const unusedOpt = skuStockOptions.find(opt => 
                                              !(opt.location === item.location && opt.expiredDate === item.expiredDate && (opt.productionCode || '') === (item.productionCode || ''))
                                            ) || skuStockOptions[0];
    
                                            const newLoc = unusedOpt ? unusedOpt.location : item.location;
                                            const newExp = unusedOpt ? unusedOpt.expiredDate : item.expiredDate;
                                            const newPc = unusedOpt ? (unusedOpt.productionCode || undefined) : item.productionCode;
    
                                            // Calculate sum of other split lines for this SKU excluding parent item
                                            const otherLinesSum = pickingItems
                                              .filter(p => p.skuId === item.skuId && p.id !== item.id)
                                              .reduce((s, p) => s + p.qty, 0);
    
                                            const remainingNeeded = Math.max(0, targetTotal - (otherLinesSum + item.qty));
                                            const newSplitQty = remainingNeeded > 0 ? remainingNeeded : 0;
    
                                            const newSplit: OutboundItem = {
                                              ...item,
                                              id: `temp_pick_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`,
                                              location: newLoc,
                                              expiredDate: newExp,
                                              productionCode: newPc,
                                              qty: newSplitQty,
                                              picked: true
                                            };
    
                                            setPickingItems(prev => {
                                              const next = [...prev];
                                              const parentIdx = next.findIndex(p => p.id === item.id);
                                              if (parentIdx !== -1) {
                                                next.splice(parentIdx + 1, 0, newSplit);
                                              }
                                              return next;
                                            });
                                          }}
                                          className="px-2 py-1 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-[10px] font-bold rounded border border-emerald-500/20 transition-all cursor-pointer"
                                        >
                                          + Split Lokasi
                                        </button>
    
                                      {pickingItems.filter(p => p.skuId === item.skuId).length > 1 && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setPickingItems(prev => prev.filter(p => p.id !== item.id));
                                          }}
                                          className="p-1 text-rose-450 hover:text-rose-400 bg-rose-500/10 rounded transition-all cursor-pointer"
                                          title="Hapus baris split ini"
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                    </div>
                                    <div className={`grid grid-cols-1 md:grid-cols-3 gap-3.5 p-3 sm:p-4 rounded-xl border transition-all ${
                                      confirmedPickingIds[item.id]
                                        ? 'bg-emerald-950/15 border-emerald-500/40 shadow-md shadow-emerald-500/5'
                                        : 'bg-slate-950/40 border-slate-850/60'
                                    }`}>
                                      {/* Choose Location */}
                                      <div>
                                        <label className="block text-[9px] text-slate-400 font-bold uppercase mb-1">
                                          Lokasi Rak Gudang Ambil:
                                        </label>
                                        <select
                                          value={`${item.location}||${item.expiredDate}||${item.productionCode || ''}`}
                                          onChange={(e) => {
                                            const [loc, exp, pc] = e.target.value.split('||');
                                            setPickingItems(prev => prev.map(p => {
                                              if (p.id !== item.id) return p;
                                              return { ...p, location: loc, expiredDate: exp, productionCode: pc || undefined };
                                            }));
                                          }}
                                          className="w-full h-[40px] bg-[#11141B] border border-slate-800 text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:ring-1 focus:ring-amber-500 outline-none cursor-pointer font-bold"
                                        >
                                          {!skuStockOptions.some(opt => opt.location === item.location && opt.expiredDate === item.expiredDate && (opt.productionCode || '') === (item.productionCode || '')) && (
                                            <option value={`${item.location}||${item.expiredDate}||${item.productionCode || ''}`}>
                                              Rak {item.location} (Exp: {item.expiredDate}{item.productionCode ? ` · PC ${item.productionCode}` : ''})
                                            </option>
                                          )}
                                          {skuStockOptions.map((opt, oidx) => (
                                            <option key={oidx} value={`${opt.location}||${opt.expiredDate}||${opt.productionCode || ''}`}>
                                              Rak {opt.location} (Exp: {opt.expiredDate}{opt.productionCode ? ` · PC ${opt.productionCode}` : ''}) - Stok: {opt.qty} pcs
                                            </option>
                                          ))}
                                        </select>
                                      </div>
    
                                      {/* Choose quantity with elegant plus/minus buttons */}
                                      <div>
                                        <label className="block text-[9px] text-slate-400 font-bold uppercase mb-1">
                                          Kuantitas Diambil (Pcs):
                                        </label>
                                        <div className="flex items-center bg-[#11141B] border border-slate-800 rounded-lg p-0.5 w-full h-[40px]">
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setPickingItems(prev => prev.map(p => p.id === item.id ? { ...p, qty: Math.max(0, p.qty - 1) } : p));
                                            }}
                                            className="w-10 h-full flex items-center justify-center text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-750 rounded-md transition-colors cursor-pointer text-sm font-black active:scale-90 shrink-0"
                                          >
                                            -
                                          </button>
                                          <input
                                            type="number"
                                            min="0"
                                            value={item.qty}
                                            onChange={(e) => {
                                              const val = parseInt(e.target.value, 10);
                                              if (!isNaN(val)) {
                                                setPickingItems(prev => prev.map(p => p.id === item.id ? { ...p, qty: Math.max(0, val) } : p));
                                              }
                                            }}
                                            className="w-full h-full bg-transparent text-white font-extrabold text-xs text-center outline-none font-mono focus:ring-0 border-none"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setPickingItems(prev => prev.map(p => p.id === item.id ? { ...p, qty: p.qty + 1 } : p));
                                            }}
                                            className="w-10 h-full flex items-center justify-center text-slate-300 hover:text-white bg-slate-800 hover:bg-slate-750 rounded-md transition-colors cursor-pointer text-sm font-black active:scale-90 shrink-0"
                                          >
                                            +
                                          </button>
                                        </div>
                                      </div>
    
                                      {/* SKU Confirmation OK Button */}
                                      <div className="flex items-end">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const nextState = !confirmedPickingIds[item.id];
                                            setConfirmedPickingIds(prev => ({
                                              ...prev,
                                              [item.id]: nextState
                                            }));
                                            if (nextState) {
                                              playFinishSound();
                                            }
                                          }}
                                          className={`w-full h-[40px] px-3 text-xs font-bold rounded-lg border transition-all flex items-center justify-center gap-2 cursor-pointer ${
                                            confirmedPickingIds[item.id]
                                              ? 'bg-emerald-500 text-slate-950 border-emerald-500 hover:bg-emerald-450 shadow-md shadow-emerald-500/10 font-extrabold'
                                              : 'bg-[#11141B] hover:bg-slate-800 text-slate-300 border-slate-800'
                                          }`}
                                        >
                                          {confirmedPickingIds[item.id] ? (
                                            <>
                                              <CheckCircle className="w-4 h-4 text-slate-950 shrink-0" />
                                              <span>SUDAH OK</span>
                                            </>
                                          ) : (
                                            <>
                                              <Circle className="w-4 h-4 text-slate-500 shrink-0" />
                                              <span>KONFIRMASI OK</span>
                                            </>
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                  </div>                           </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
    
                      {/* Right Column (Desktop Only / Sidebar) */}
                      <div className="hidden lg:block lg:col-span-4 space-y-4">
                        <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800 shadow-md space-y-4 sticky top-24">
                          <div>
                            <h3 className="text-xs font-black text-slate-400 uppercase tracking-wider mb-2">
                              Ringkasan Target vs Hasil Pick
                            </h3>
                            <p className="text-[11px] text-slate-500 leading-relaxed mb-4">
                              Semua SKU harus diambil sesuai dengan jumlah total target order sebelum mengkonfirmasi.
                            </p>
                          </div>
    
                          <div className="space-y-2 max-h-[280px] overflow-y-auto divide-y divide-slate-800/40 pr-1">
                            {Object.keys(targetSkuQtys).map(sku => {
                              const target = targetSkuQtys[sku];
                              const picked = pickedSkuQtys[sku] || 0;
                              const isMatch = target === picked;
    
                              return (
                                <div key={sku} className="pt-2 first:pt-0 flex items-center justify-between text-xs">
                                  <div>
                                    <span className="font-mono font-bold text-slate-200">{sku}</span>
                                  </div>
                                  <div className="flex items-center gap-2 text-right">
                                    <span className="font-mono font-bold">
                                      <span className={isMatch ? 'text-emerald-400' : picked > target ? 'text-blue-400' : 'text-amber-500'}>
                                        {picked}
                                      </span>
                                      <span className="text-slate-550"> / {target} Pcs</span>
                                    </span>
                                    {isMatch ? (
                                      <span className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded text-[9px] font-black uppercase">
                                        Cukup
                                      </span>
                                    ) : (
                                      <span className="bg-amber-500/10 border border-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded text-[9px] font-black uppercase">
                                        Selisih
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
    
                          {/* SKU Confirmation Progress */}
                          <div className="bg-[#161B25] p-3.5 rounded-xl border border-slate-800/80 text-xs space-y-2">
                            <div className="flex justify-between font-bold text-[10px] text-slate-400">
                              <span className="uppercase">Progress Konfirmasi SKU OK:</span>
                              <span className="font-mono text-emerald-400 font-extrabold text-[11px]">
                                {pickingItems.filter(item => item.qty > 0 && confirmedPickingIds[item.id]).length} / {pickingItems.filter(item => item.qty > 0).length} baris lokasi
                              </span>
                            </div>
                            <div className="w-full bg-slate-850 h-1.5 rounded-full overflow-hidden">
                              <div 
                                className="bg-emerald-400 h-full transition-all duration-300"
                                style={{ 
                                  width: `${(pickingItems.filter(item => item.qty > 0).length > 0) 
                                    ? (pickingItems.filter(item => item.qty > 0 && confirmedPickingIds[item.id]).length / pickingItems.filter(item => item.qty > 0).length) * 100 
                                    : 0}%` 
                                }}
                              />
                            </div>
                          </div>
    
                          <button
                            disabled={savingPicking||startingSession}
                            onClick={confirmPickingCompleted}
                            className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-450 text-slate-950 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-500/10 font-black tracking-wider uppercase cursor-pointer"
                          >
                            <PackageCheck className="w-4 h-4" />
                            Selesaikan pengambilan · lanjut pengemasan
                          </button>
                        </div>
                      </div>
                    </div>
    
                    {/* MOBILE-ONLY STICKY BOTTOM BAR */}
                    <div className="fixed bottom-0 left-0 right-0 z-45 bg-[#11141B]/95 backdrop-blur-md border-t border-slate-800 p-4 block lg:hidden shadow-2xl">
                      <div className="flex items-center justify-between gap-3 max-w-xl mx-auto">
                        <div className="flex flex-col">
                          <span className="text-[9px] text-slate-400 uppercase font-black tracking-wider">Progress OK</span>
                          <span className="text-xs font-black text-amber-400 font-mono">
                            {pickingItems.filter(item => item.qty > 0 && confirmedPickingIds[item.id]).length} / {pickingItems.filter(item => item.qty > 0).length} baris lokasi
                          </span>
                        </div>
    
                        <div className="flex items-center gap-2 flex-1 justify-end">
                          <button
                            type="button"
                            onClick={() => setShowMobilePickingSummary(true)}
                            className="p-3 bg-slate-800 hover:bg-slate-750 text-slate-300 rounded-xl border border-slate-700 transition-colors flex items-center justify-center cursor-pointer active:scale-95 animate-pulse"
                            title="Tampilkan Ringkasan Detail"
                          >
                            <ClipboardList className="w-5 h-5" />
                          </button>
    
                          <button
                            type="button"
                            disabled={savingPicking||startingSession}
                            onClick={confirmPickingCompleted}
                            className="flex-1 max-w-[200px] py-3 bg-emerald-500 hover:bg-emerald-450 text-slate-950 font-black text-xs rounded-xl flex items-center justify-center gap-1.5 transition-all shadow-md active:scale-95 cursor-pointer uppercase tracking-wider font-black"
                          >
                            <PackageCheck className="w-4 h-4" />
                            <span>Kirim</span>
                          </button>
                        </div>
                      </div>
                    </div>
    
                    {/* MOBILE-ONLY DETAIL SUMMARY OVERLAY DIALOG */}
                    {showMobilePickingSummary && (
                      <>
                        <div
                          className="fixed inset-0 bg-black/60 z-50 cursor-pointer"
                          onClick={() => setShowMobilePickingSummary(false)}
                        />
                        <div
                          className="fixed bottom-0 left-0 right-0 max-h-[85vh] bg-[#11141B] border-t border-slate-800 rounded-t-3xl p-6 z-50 flex flex-col justify-between shadow-2xl overflow-hidden"
                        >
                          <div className="flex flex-col overflow-y-auto flex-1 pb-4">
                            <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
                              <div>
                                <h3 className="text-sm font-black text-white uppercase tracking-wider">
                                  Ringkasan Target vs Hasil Pick
                                </h3>
                                <p className="text-[10px] text-slate-550">Target vs Qty yang telah diambil</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setShowMobilePickingSummary(false)}
                                className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-850 cursor-pointer"
                              >
                                <X className="w-5 h-5" />
                              </button>
                            </div>
    
                            <div className="space-y-3 divide-y divide-slate-800/40">
                              {Object.keys(targetSkuQtys).map(sku => {
                                const target = targetSkuQtys[sku];
                                const picked = pickedSkuQtys[sku] || 0;
                                const isMatch = target === picked;
    
                                return (
                                  <div key={sku} className="pt-3 first:pt-0 flex items-center justify-between text-xs">
                                    <div>
                                      <span className="font-mono font-bold text-slate-200">{sku}</span>
                                    </div>
                                    <div className="flex items-center gap-2 text-right">
                                      <span className="font-mono font-bold">
                                        <span className={isMatch ? 'text-emerald-400' : picked > target ? 'text-blue-400' : 'text-amber-500'}>
                                          {picked}
                                        </span>
                                        <span className="text-slate-550"> / {target} Pcs</span>
                                      </span>
                                      {isMatch ? (
                                        <span className="bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded text-[9px] font-black uppercase">
                                          Cukup
                                        </span>
                                      ) : (
                                        <span className="bg-amber-500/10 border border-amber-500/20 text-amber-400 px-1.5 py-0.5 rounded text-[9px] font-black uppercase">
                                          Selisih
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
    
                            {/* SKU Confirmation Progress */}
                            <div className="bg-[#161B25] p-3.5 rounded-xl border border-slate-800/80 text-xs space-y-2 mt-6">
                              <div className="flex justify-between font-bold text-[10px] text-slate-400">
                                <span className="uppercase">Progress Konfirmasi SKU OK:</span>
                                <span className="font-mono text-emerald-400 font-extrabold text-[11px]">
                                  {pickingItems.filter(item => item.qty > 0 && confirmedPickingIds[item.id]).length} / {pickingItems.filter(item => item.qty > 0).length} baris lokasi
                                </span>
                              </div>
                              <div className="w-full bg-slate-850 h-1.5 rounded-full overflow-hidden">
                                <div 
                                  className="bg-emerald-400 h-full transition-all duration-300"
                                  style={{ 
                                    width: `${(pickingItems.filter(item => item.qty > 0).length > 0) 
                                      ? (pickingItems.filter(item => item.qty > 0 && confirmedPickingIds[item.id]).length / pickingItems.filter(item => item.qty > 0).length) * 100 
                                      : 0}%` 
                                  }}
                                />
                              </div>
                            </div>
                          </div>
    
                          <div className="pt-4 border-t border-slate-800 bg-[#11141B]">
                            <button
                              onClick={() => {
                                setShowMobilePickingSummary(false);
                                confirmPickingCompleted();
                              }}
                              className="w-full py-3.5 bg-emerald-500 hover:bg-emerald-450 text-slate-950 rounded-xl text-xs font-black flex items-center justify-center gap-2 transition-all uppercase tracking-wider cursor-pointer font-black"
                            >
                              <PackageCheck className="w-4 h-4" />
                              Selesaikan pengambilan · lanjut pengemasan
                            </button>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                );
              })()
              )}
            </div>
  );
}
