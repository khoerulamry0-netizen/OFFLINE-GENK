import type { Distributor, Logistic } from '../utils/masterPartners';
import type { CustomerEdProfile, EdRule } from '../utils/outboundEdPolicy';
import type { Language } from '../i18n/LanguageContext';
import type { LockedStockSummary } from '../utils/calculations';
import type { CatalogItem } from '../types';
import type { ChannelOperationType } from '../types';
import type { OutboundItem } from '../types';
import type { ParsedRow } from './BulkOutbound';
import type { StockItem } from '../types';
import { SHELF_LIFE_PRESETS, dmyToIsoDate, formatEdRuleBadge, formatRemainingMonthsLabel } from '../utils/outboundEdPolicy';
import UnassignedOrdersBanner from './UnassignedOrdersBanner';
import { getExpiredStatus, isNearExpiryStatus, getItemStockBreakdown, isStockPickable } from '../utils/calculations';
import { FileText, HelpCircle, CheckCircle, AlertTriangle, Trash2, X, Layers, Sparkles, Barcode, Scan, Plus, Calendar } from 'lucide-react';
import OrderFileImport from './OrderFileImport';

/** Extracted from BulkOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface BulkCreateViewProps {
  branchTransferMode?: { destinations: Array<{ id: string; name: string }> };
  setCustomerName?: (value: string) => void;
  appliedProfileNotice: string;
  barcodeSearchInput: string;
  bulkProcessError: string;
  bulkProcessSuccess: string;
  catalog: CatalogItem[];
  channelMode: ChannelOperationType;
  currentUser: { username: string; role: string; fullName: string; };
  customerAddress: string;
  customerEdProfiles: CustomerEdProfile[];
  customerName: string;
  customerNameSuggestions: string[];
  distributor?: Distributor;
  /** Distributor whose Hold/Terminate status applies; also found when the name has extra words. */
  payer?: Distributor;
  logisticId: string;
  logistics: Logistic[];
  setLogisticId: (id: string) => void;
  customerPhone: string;
  handleAddAllocationLine: (rowIndex: number) => void;
  handleBarcodeScan: (scannedValue: string) => void;
  handleChangeOrderEdRule: (nextRule: EdRule) => void;
  handleChangeSkuEdOverride: (skuId: string, nextRule: EdRule | null) => void;
  handleClear: () => void;
  handleCustomerNameChange: (nextName: string) => void;
  handleParseData: (text: string, whOverride?: string) => void;
  handleProcessBulk: () => void;
  handleQuickSaveCurrentCustomerProfile: () => Promise<void>;
  handleRemoveAllocationLine: (rowIndex: number, lineIndex: number) => void;
  handleRemoveScannedItem: (skuId: string) => void;
  handleUpdateAllocation: (rowIndex: number, lineIndex: number, newLocation: string, newExpiredDate: string, newProductionCode?: string) => void;
  handleUpdateQty: (rowIndex: number, lineIndex: number, newQty: number) => void;
  handleUpdateScannedQty: (skuId: string, newQty: number) => void;
  inputText: string;
  invalidCount: number;
  language: Language;
  lockedStockSummary: LockedStockSummary;
  noPo: string;
  onAssignOrderType: (assignments: Array<{ id?: string; referenceNumber?: string; orderType: ChannelOperationType; }>) => Promise<boolean>;
  onCompleteImportedDirect: (referenceNumbers: string[]) => Promise<boolean>;
  orderEdRule: EdRule;
  orderHistory: OutboundItem[];
  orderInputMode: "scan" | "bulk";
  orderNumber: string;
  parsedRows: ParsedRow[];
  refNumber: string;
  requirePacking: boolean;
  scanInputRef: React.RefObject<HTMLInputElement>;
  scannedItems: { skuId: string; skuName: string; qty: number; }[];
  scannedItemsError: string;
  scannedItemsSuccess: string;
  selectedWarehouseId: string;
  setBarcodeSearchInput: React.Dispatch<React.SetStateAction<string>>;
  setCustomerAddress: React.Dispatch<React.SetStateAction<string>>;
  setCustomerPhone: React.Dispatch<React.SetStateAction<string>>;
  setEdProfilesModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setInputText: React.Dispatch<React.SetStateAction<string>>;
  setNoPo: React.Dispatch<React.SetStateAction<string>>;
  setOrderInputMode: React.Dispatch<React.SetStateAction<"scan" | "bulk">>;
  setOrderNumber: React.Dispatch<React.SetStateAction<string>>;
  setParsedRows: React.Dispatch<React.SetStateAction<ParsedRow[]>>;
  setRequirePacking: (next: boolean) => void;
  setShowInstructions: React.Dispatch<React.SetStateAction<boolean>>;
  showInstructions: boolean;
  skuEdOverrides: Record<string, EdRule>;
  stock: StockItem[];
  totalRowsParsed: number;
  validCount: number;
}

export default function BulkCreateView({
  appliedProfileNotice,
  barcodeSearchInput,
  bulkProcessError,
  bulkProcessSuccess,
  branchTransferMode,
  setCustomerName,
  catalog,
  channelMode,
  currentUser,
  customerAddress,
  customerEdProfiles,
  customerName,
  customerNameSuggestions,
  distributor,
  payer,
  logisticId,
  logistics,
  setLogisticId,
  customerPhone,
  handleAddAllocationLine,
  handleBarcodeScan,
  handleChangeOrderEdRule,
  handleChangeSkuEdOverride,
  handleClear,
  handleCustomerNameChange,
  handleParseData,
  handleProcessBulk,
  handleQuickSaveCurrentCustomerProfile,
  handleRemoveAllocationLine,
  handleRemoveScannedItem,
  handleUpdateAllocation,
  handleUpdateQty,
  handleUpdateScannedQty,
  inputText,
  invalidCount,
  language,
  lockedStockSummary,
  noPo,
  onAssignOrderType,
  onCompleteImportedDirect,
  orderEdRule,
  orderHistory,
  orderInputMode,
  orderNumber,
  parsedRows,
  refNumber,
  requirePacking,
  scanInputRef,
  scannedItems,
  scannedItemsError,
  scannedItemsSuccess,
  selectedWarehouseId,
  setBarcodeSearchInput,
  setCustomerAddress,
  setCustomerPhone,
  setEdProfilesModalOpen,
  setInputText,
  setNoPo,
  setOrderInputMode,
  setOrderNumber,
  setParsedRows,
  setRequirePacking,
  setShowInstructions,
  showInstructions,
  skuEdOverrides,
  stock,
  totalRowsParsed,
  validCount,
}: BulkCreateViewProps) {
  return (
    <div className="space-y-6">
              {/* Dynamic Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-extrabold text-white tracking-tight">{branchTransferMode ? 'Input Transfer Cabang' : language === 'en' ? 'Bulk Outbound Input' : 'Penginputan Outbound Massal'}</h2>
              <p className="text-xs text-slate-400 mt-1">
                Salin & tempel baris dari Microsoft Excel/Google Sheets untuk penulisan data outbound dan otomatisasi alokasi lokasi rute picker.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-slate-400 font-semibold uppercase">No. Dokumen:</span>
              <span className="font-mono font-bold text-xs bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg text-emerald-400">
                {branchTransferMode ? 'TC-… (otomatis)' : refNumber}
              </span>
            </div>
          </div>
    
          {!branchTransferMode && ['Administrator', 'Admin'].includes(currentUser?.role || '') && onAssignOrderType && (
            <UnassignedOrdersBanner
              orderHistory={orderHistory}
              currentUser={currentUser || null}
              onAssignOrderType={onAssignOrderType}
            />
          )}
    
          {!branchTransferMode && ['Administrator', 'Admin'].includes(currentUser?.role || '') && (
            <OrderFileImport
              stock={stock}
              orderHistory={orderHistory}
              warehouseId={selectedWarehouseId || 'WH-CENTRAL'}
              defaultOrderType={channelMode}
              customerProfiles={customerEdProfiles}
              onOpenCustomerEdProfiles={() => setEdProfilesModalOpen(true)}
              onCompleteImportedDirect={onCompleteImportedDirect}
              catalog={catalog}
            />
          )}
    
          {/* Instructions Panel */}
          {showInstructions && (
            <div className="bg-[#161B25] border border-slate-800/80 rounded-xl p-4 relative">
              <button 
                onClick={() => setShowInstructions(false)}
                className="absolute top-3 right-3 text-slate-500 hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <h4 className="font-bold text-emerald-400 text-xs flex items-center gap-1">
                <HelpCircle className="w-4 h-4" />
                Panduan Format Copy-Paste Excel/Sheets
              </h4>
              <p className="text-xs text-slate-350 mt-1.5 leading-relaxed">
                Gunakan format kolom dari Excel atau Google Sheets berupa: <strong>SKU_ID [TAB] KUANTITAS</strong> (pisahkan antar baris dengan Enter). Sistem akan otomatis mengalokasikan stok berdasarkan rute picker.
              </p>
            </div>
          )}
    
          {/* Bulk Board Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Input Board */}
            <div className="lg:col-span-5 space-y-4">
              {/* Metadata Outbound */}
              <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800/60 shadow-md space-y-4">
                <h3 className="text-xs font-bold text-slate-300 uppercase flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  Parameter Dokumen & Outbound
                </h3>
                
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Order Number</label>
                      <input
                        type="text"
                        placeholder="Contoh: ORD-10029"
                        value={orderNumber}
                        onChange={(e) => setOrderNumber(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">No PO</label>
                      <input
                        type="text"
                        placeholder="Contoh: PO-9876"
                        value={noPo}
                        onChange={(e) => setNoPo(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      />
                    </div>
                  </div>
    
                  {branchTransferMode ? (
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Cabang Tujuan</label>
                      <select
                        aria-label="Cabang tujuan transfer"
                        value={customerName}
                        onChange={(e) => setCustomerName?.(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      >
                        <option value="">Pilih cabang tujuan</option>
                        {branchTransferMode.destinations.map(b => <option key={b.id} value={b.id}>{b.id} — {b.name}</option>)}
                      </select>
                      {branchTransferMode.destinations.length === 0 && <p className="mt-1 text-[10px] text-amber-400">Tambahkan cabang tujuan di Master Cabang terlebih dahulu.</p>}
                    </div>
                  ) : (<>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Customer Name</label>
                      <input
                        type="text"
                        list="bulk-outbound-customer-profiles"
                        placeholder="Contoh: BASKIT / PT. Pelanggan"
                        value={customerName}
                        onChange={(e) => handleCustomerNameChange(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      />
                      <datalist id="bulk-outbound-customer-profiles">
                        {customerNameSuggestions.map(name => (
                          <option key={name} value={name} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">No. HP / Telepon</label>
                      <input
                        type="tel"
                        placeholder="Contoh: 0812-3456-7890"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                      />
                    </div>
                  </div>
    
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Alamat Pelanggan</label>
                    <textarea
                      rows={2}
                      placeholder="Contoh: Jl. Sudirman No. 10, Jakarta Selatan"
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none resize-y"
                    />
                  </div>
    
                  {payer && payer.payment_status !== 'KIRIM' && (
                    <p role="alert" className={`rounded-lg border px-3 py-2 text-xs font-semibold ${payer.payment_status === 'TERMINATE' ? 'border-red-500/40 bg-red-500/10 text-red-400' : 'border-amber-500/40 bg-amber-500/10 text-amber-400'}`}>
                      {payer.payment_status === 'TERMINATE'
                        ? `${payer.name} berstatus Terminate. Order baru tidak bisa dibuat.`
                        : `${payer.name} berstatus Hold. Order boleh dibuat, tetapi belum bisa dipicking sampai Finance mengubahnya ke Kirim.`}
                      {payer.status_reason && ` Alasan: ${payer.status_reason}`}
                    </p>
                  )}
                  {!distributor && !payer && customerName.trim() && <p className="text-[10px] text-slate-400">Customer ini belum terdaftar di Master Distributor, jadi status pembayaran tidak diperiksa.</p>}
                  <div>
                    <label htmlFor="bulk-outbound-logistic" className="block text-[10px] font-bold text-slate-400 uppercase mb-1">Logistik</label>
                    <select
                      id="bulk-outbound-logistic"
                      value={logisticId}
                      onChange={(e) => setLogisticId(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs bg-[#161B25] border border-slate-800 text-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    >
                      {!logistics.some(l => l.is_active && l.id === distributor?.logistic_id) && <option value="">Belum ditentukan</option>}
                      {logistics.filter(l => l.is_active).map(l => <option key={l.id} value={l.id}>{l.name} (SLA {l.sla_days} hari)</option>)}
                    </select>
                  </div>
                  </>)}
                  {/* Smart FEFO / Order ED Policy Selector */}
                  <div className="pt-2.5 border-t border-slate-800/60 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[10px] font-bold text-emerald-400 uppercase flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5" />
                        Aturan ED Order ({formatEdRuleBadge(orderEdRule)})
                      </span>
                      <div className="flex items-center gap-1.5">
                        {!branchTransferMode && customerName.trim() && (
                          <button
                            type="button"
                            onClick={() => void handleQuickSaveCurrentCustomerProfile()}
                            className="text-[10px] font-bold text-sky-400 hover:text-sky-300 cursor-pointer"
                            title="Simpan aturan ED ini sebagai default untuk customer tersebut"
                          >
                            Simpan Profil
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEdProfilesModalOpen(true)}
                          className="text-[10px] font-bold text-emerald-400 hover:text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 px-2 py-0.5 rounded cursor-pointer"
                        >
                          Profil Customer ({customerEdProfiles.length})
                        </button>
                      </div>
                    </div>
    
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleChangeOrderEdRule({ strategy: 'FEFO' })}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold border cursor-pointer ${
                          orderEdRule.strategy === 'FEFO'
                            ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                            : 'bg-[#161B25] text-slate-300 border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        FEFO Standar
                      </button>
                      {SHELF_LIFE_PRESETS.map(m => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => handleChangeOrderEdRule({ strategy: 'MIN_MONTHS', minMonths: m })}
                          className={`px-2 py-1 rounded-md text-[10px] font-bold border cursor-pointer ${
                            orderEdRule.strategy === 'MIN_MONTHS' && orderEdRule.minMonths === m
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-[#161B25] text-slate-300 border-slate-700 hover:border-slate-500'
                          }`}
                        >
                          ≥ {m} Bln
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleChangeOrderEdRule({ strategy: 'LEFO' })}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold border cursor-pointer ${
                          orderEdRule.strategy === 'LEFO'
                            ? 'bg-sky-500 text-slate-950 border-sky-400'
                            : 'bg-[#161B25] text-slate-300 border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        ED Terpanjang
                      </button>
                      <input
                        type="date"
                        aria-label="Pilih minimal tanggal ED order"
                        value={orderEdRule.strategy === 'MIN_DATE' ? orderEdRule.minDateIso || '' : ''}
                        onChange={e => {
                          const val = e.target.value;
                          if (!val) handleChangeOrderEdRule({ strategy: 'FEFO' });
                          else handleChangeOrderEdRule({ strategy: 'MIN_DATE', minDateIso: val });
                        }}
                        className="rounded-md border border-slate-700 bg-[#161B25] px-2 py-0.5 text-[10px] font-mono text-emerald-300"
                        title="Atau pilih tanggal Minimal ED"
                      />
                    </div>
    
                    {appliedProfileNotice && (
                      <div className="text-[10px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-md px-2 py-1">
                        {appliedProfileNotice}
                      </div>
                    )}
                  </div>
    
                  {/* Require Packing Validation toggle */}
                  {branchTransferMode ? (
                    <p className="pt-2 border-t border-slate-800/45 text-[11px] font-semibold text-violet-300">Transfer cabang selalu lewat Picking B2B → Validasi Packing B2B, ditandai TRANSFER CABANG (bukan penjualan). Stok terpotong saat picking.</p>
                  ) : (
                  <div className="pt-2 border-t border-slate-800/45">
                    <label className="flex items-center gap-2 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={requirePacking}
                        onChange={(e) => setRequirePacking(e.target.checked)}
                        className="rounded border-slate-800 text-emerald-500 focus:ring-emerald-500 bg-[#161B25] w-4 h-4 cursor-pointer"
                      />
                      <div>
                        <span className="text-xs font-bold text-slate-300">{language === 'en' ? 'Draft · waiting for picking and packing' : 'Draft · menunggu pengambilan (picking) dan pengemasan (packing)'}</span>
                        <p className="text-[10px] text-slate-400 leading-none mt-0.5">{language === 'en' ? 'Stock is not deducted yet. It will be deducted after the Picker completes picking.' : 'Stok belum terpotong. Stok akan terpotong setelah Picker menyelesaikan proses picking.'}</p>
                      </div>
                    </label>
                  </div>
                  )}
                </div>
              </div>
    
              {/* Input Box (Bulk Copy-Paste Excel/Sheets OR Scan Barcode Mode) */}
              <div className="bg-[#11141B] rounded-xl p-5 border border-slate-800/60 shadow-md space-y-4">
                <div className="flex flex-wrap justify-between items-center gap-2">
                  <div className="flex items-center gap-1.5 bg-[#161B25] p-1 rounded-xl border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setOrderInputMode('bulk')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                        orderInputMode === 'bulk'
                          ? 'bg-emerald-500 text-slate-950 shadow-sm'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      Bulk Copy-Paste
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setOrderInputMode('scan');
                        setTimeout(() => scanInputRef.current?.focus(), 50);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                        orderInputMode === 'scan'
                          ? 'bg-emerald-500 text-slate-950 shadow-sm'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      <Scan className="w-3.5 h-3.5" />
                      Scan Barcode / SKU
                    </button>
                  </div>
                  {(inputText || scannedItems.length > 0) && (
                    <button
                      onClick={handleClear}
                      className="text-xs font-bold text-rose-450 hover:text-rose-400 flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Hapus Semua
                    </button>
                  )}
                </div>
    
                {orderInputMode === 'bulk' ? (
                  <textarea
                    value={inputText}
                    onChange={(e) => handleParseData(e.target.value)}
                    rows={12}
                    placeholder="Paste data Excel atau ketik di sini...&#10;Contoh:&#10;1019&#9;20&#10;9144-01&#9;15&#10;HC001&#9;40"
                    className="w-full px-4 py-3 text-sm bg-[#161B25] border border-slate-805 rounded-xl font-mono focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 text-slate-100 outline-none resize-none placeholder:text-slate-500"
                  />
                ) : (
                  <div className="space-y-3">
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleBarcodeScan(barcodeSearchInput);
                      }}
                      className="flex gap-2"
                    >
                      <div className="relative flex-1">
                        <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          ref={scanInputRef} data-wms-scan="submit"
                          type="text"
                          value={barcodeSearchInput}
                          onChange={(e) => setBarcodeSearchInput(e.target.value)}
                          placeholder="Scan barcode atau ketik SKU lalu Enter..."
                          className="w-full pl-9 pr-3 py-2.5 text-sm bg-[#161B25] border border-slate-800 rounded-xl font-mono focus:ring-2 focus:ring-emerald-500 text-white outline-none uppercase"
                        />
                      </div>
                      <button
                        type="submit"
                        className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-450 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Tambah
                      </button>
                    </form>
    
                    {scannedItemsError && (
                      <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-400 text-xs font-semibold flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{scannedItemsError}</span>
                      </div>
                    )}
                    {scannedItemsSuccess && (
                      <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold flex items-start gap-2">
                        <CheckCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{scannedItemsSuccess}</span>
                      </div>
                    )}
    
                    <div className="max-h-[220px] overflow-y-auto divide-y divide-slate-800/60 border border-slate-800 rounded-xl bg-[#161B25] p-2">
                      {scannedItems.length === 0 ? (
                        <p className="text-xs text-slate-500 text-center py-8">
                          Belum ada SKU yang di-scan. Arahkan scanner ke kotak input di atas.
                        </p>
                      ) : (
                        scannedItems.map((item) => (
                          <div key={item.skuId} className="py-2 px-2 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0 flex-1">
                              <span className="font-mono font-bold text-emerald-400">{item.skuId}</span>
                              <p className="text-slate-300 truncate text-[11px]">{item.skuName}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <input
                                type="number"
                                min={1}
                                value={item.qty}
                                onChange={(e) => handleUpdateScannedQty(item.skuId, parseInt(e.target.value, 10) || 0)}
                                className="w-16 px-2 py-1 text-center font-mono font-bold bg-[#11141B] border border-slate-700 rounded-lg text-white text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleRemoveScannedItem(item.skuId)}
                                className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                                title="Hapus item"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
    
                {/* Validation Counts Summary */}
                {totalRowsParsed > 0 && (
                  <div className="grid grid-cols-3 gap-2 pt-2 text-center">
                    <div className="bg-[#161B25] p-2 rounded-lg border border-slate-800">
                      <p className="text-[10px] text-slate-400 font-semibold uppercase">Total Baris</p>
                      <p className="text-base font-bold text-white">{totalRowsParsed}</p>
                    </div>
                    <div className="bg-emerald-500/10 p-2 rounded-lg border border-emerald-500/20 text-emerald-400">
                      <p className="text-[10px] text-emerald-400 font-semibold uppercase">Valid</p>
                      <p className="text-base font-bold">{validCount}</p>
                    </div>
                    <div className="bg-rose-500/10 p-2 rounded-lg border border-rose-500/20 text-rose-400">
                      <p className="text-[10px] text-rose-450 font-semibold uppercase">Error</p>
                      <p className="text-base font-bold">{invalidCount}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
    
            {/* Right Allocation Results Preview */}
            <div className="lg:col-span-7">
              <div className="bg-[#11141B] rounded-xl border border-slate-800/60 shadow-md h-full flex flex-col min-h-[380px]">
                <div className="p-4 border-b border-slate-800/60 bg-slate-950/40 rounded-t-xl flex justify-between items-center">
                  <h3 className="font-bold text-white text-sm flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-emerald-400" />
                    Hasil Alokasi Rute Picker Real-Time
                  </h3>
                  <span className="text-[11px] text-slate-400 font-medium">Validasi Stok Bersih Otomatis</span>
                </div>
    
                {/* Allocation rows list */}
                <div className="p-4 flex-1 overflow-y-auto max-h-[360px] divide-y divide-slate-800/60">
                  {parsedRows.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center py-20 text-slate-500 h-full">
                      <Layers className="w-12 h-12 stroke-1 mb-2 text-slate-600" />
                      <p className="text-sm font-bold text-slate-400">Belum Ada Data Di-input</p>
                      <p className="text-xs text-slate-500 mt-1 max-w-[280px]">
                        Ketik atau tempel SKU ID dan Kuantitas di area input untuk melihat visualisasi alokasi lokasi secara instan.
                      </p>
                    </div>
                  ) : (
                    parsedRows.map((row, idx) => {
                      const hasUnder24 = row.allocatedLines.some(line => {
                        const status = getExpiredStatus(line.expiredDate);
                        return isNearExpiryStatus(status);
                      });
                      return (
                        <div key={idx} className="py-3.5 space-y-2">
                          {/* Header Row Status */}
                          <div className="flex justify-between items-start text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`font-mono font-bold px-2 py-0.5 rounded text-xs ${row.isValid ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'}`}>
                                {row.skuId}
                              </span>
                              <span className="text-slate-400 font-mono">Diminta: <strong className="text-white">{row.qty}</strong> pcs</span>
                              {row.bundleSkuId && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-violet-500/10 text-violet-300 border border-violet-500/30" title="Baris ini komponen dari paket/bundle">
                                  📦 dari {row.bundleSkuId} × {row.bundleQty}
                                </span>
                              )}
                              {row.isValid && hasUnder24 && (
                                <span className="flex items-center gap-1 text-[10px] bg-amber-500/10 text-amber-400 border border-amber-500/20 font-extrabold px-1.5 py-0.5 rounded-md animate-pulse">
                                  <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                                  ED Dekat (&lt;24M)
                                </span>
                              )}
                            </div>
    
                            <div className="flex items-center gap-2.5">
                              {row.isValid ? (
                                <div className="flex items-center gap-2">
                                  {hasUnder24 && (
                                    <span className="text-[10px] text-amber-400 font-bold font-mono">ED Dekat!</span>
                                  )}
                                  <span className="flex items-center gap-1 text-emerald-400 font-bold text-[11px]">
                                    <CheckCircle className="w-3.5 h-3.5" />
                                    Alokasi Lolos
                                  </span>
                                </div>
                              ) : (
                                <span className="flex items-center gap-1 text-rose-400 font-bold text-[11px]" title={row.error}>
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  Error Validasi
                                </span>
                              )}
    
                              <button
                                type="button"
                                onClick={() => {
                                  const updated = parsedRows.filter((_, rIdx) => rIdx !== idx);
                                  setParsedRows(updated);
                                  const newText = updated.map(r => `${r.skuId}\t${r.qty}`).join('\n');
                                  setInputText(newText);
                                }}
                                className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 rounded-md transition-colors cursor-pointer"
                                title="Hapus SKU ini dari daftar"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
    
                          {/* Per-SKU ED Rule Override Selector */}
                          {row.alternativeEds && row.alternativeEds.length > 0 && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-2.5 py-1.5 text-[11px]">
                              <span className="text-slate-400 font-semibold flex items-center gap-1.5">
                                <Calendar className="w-3 h-3 text-sky-400 shrink-0" />
                                <span>Syarat ED SKU:</span>
                                <strong className={row.hasSkuOverride ? 'text-sky-300' : 'text-emerald-300'}>
                                  {formatEdRuleBadge(row.appliedEdRule || orderEdRule)}
                                </strong>
                                {row.hasSkuOverride && (
                                  <span className="px-1 py-0.2 rounded bg-sky-500/20 text-sky-300 text-[9px] font-bold">
                                    KHUSUS SKU
                                  </span>
                                )}
                              </span>
                              <select
                                aria-label={`Syarat ED khusus untuk ${row.skuId}`}
                                value={(() => {
                                  const ov = skuEdOverrides[row.skuId.toUpperCase()];
                                  if (!ov) return '';
                                  if (ov.exactExpDmy) return `EXACT::${ov.exactExpDmy}`;
                                  if (ov.strategy === 'MIN_DATE' && ov.minDateIso) return `MINDATE::${ov.minDateIso}`;
                                  if (ov.strategy === 'LEFO') return 'LEFO';
                                  if (ov.strategy === 'FEFO') return 'FEFO';
                                  return '';
                                })()}
                                onChange={e => {
                                  const v = e.target.value;
                                  if (!v) handleChangeSkuEdOverride(row.skuId, null);
                                  else if (v === 'FEFO') handleChangeSkuEdOverride(row.skuId, { strategy: 'FEFO' });
                                  else if (v === 'LEFO') handleChangeSkuEdOverride(row.skuId, { strategy: 'LEFO' });
                                  else if (v.startsWith('EXACT::')) {
                                    handleChangeSkuEdOverride(row.skuId, { strategy: 'FEFO', exactExpDmy: v.slice(7) });
                                  } else if (v.startsWith('MINDATE::')) {
                                    handleChangeSkuEdOverride(row.skuId, { strategy: 'MIN_DATE', minDateIso: v.slice(9) });
                                  }
                                }}
                                className="rounded border border-slate-700 bg-[#161B25] px-2 py-0.5 text-[11px] text-slate-200 max-w-[260px]"
                              >
                                <option value="">↳ Ikuti Aturan Order ({formatEdRuleBadge(orderEdRule)})</option>
                                <option value="FEFO">Semua ED (FEFO Standar)</option>
                                <option value="LEFO">ED Terpanjang (LEFO)</option>
                                {row.alternativeEds.map(ed => (
                                  <option key={`ex-${ed.expiredDate}`} value={`EXACT::${ed.expiredDate}`}>
                                    Khusus ED: {ed.expiredDate} ({formatRemainingMonthsLabel(ed.expiredDate)}) · Bebas {ed.availableQty} pcs
                                  </option>
                                ))}
                                {row.alternativeEds
                                  .filter(ed => dmyToIsoDate(ed.expiredDate))
                                  .map(ed => (
                                    <option key={`min-${ed.expiredDate}`} value={`MINDATE::${dmyToIsoDate(ed.expiredDate)}`}>
                                      Min. ED ≥ {ed.expiredDate} ({formatRemainingMonthsLabel(ed.expiredDate)})
                                    </option>
                                  ))}
                              </select>
                            </div>
                          )}
    
                          {/* Allocated locations display or Error line */}
                          {row.isValid ? (
                            <div className="bg-[#161B25] rounded-xl p-3 border border-slate-800 space-y-3">
                              <div className="flex justify-between items-center pb-1.5 border-b border-slate-800/60">
                                <p className="text-[10px] text-slate-400 uppercase font-bold tracking-wider">Lokasi Pengambilan Terpilih (Rute Picker):</p>
                                <button
                                  type="button"
                                  onClick={() => handleAddAllocationLine(idx)}
                                  className="text-[10px] text-emerald-400 hover:text-emerald-300 font-extrabold flex items-center gap-1 bg-emerald-500/10 hover:bg-emerald-500/20 px-2 py-0.5 rounded cursor-pointer transition-colors"
                                >
                                  + Tambah Lokasi / ED
                                </button>
                              </div>
    
                              <div className="space-y-2.5">
                                {row.allocatedLines.map((alloc, aidx) => {
                                  const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
                                  const skuStockOptions = stock.filter(item => 
                                    (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh &&
                                    item.skuId.toLowerCase() === row.skuId.toLowerCase() && item.qty > 0
                                  );
                                  const allocStatus = getExpiredStatus(alloc.expiredDate);
                                  const isLineUnder24 = isNearExpiryStatus(allocStatus);
    
                                  return (
                                    <div key={aidx} className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-2.5 rounded-lg border transition-colors ${isLineUnder24 ? 'bg-amber-950/15 border-amber-500/30' : 'bg-slate-950/40 border-slate-800'}`}>
                                      {/* Dropdown Selector */}
                                      <div className="flex-1 min-w-0">
                                        <label className="block text-[9px] text-slate-500 font-bold uppercase mb-0.5">Pilih Lokasi & Exp:</label>
                                        <select
                                          value={`${alloc.location}||${alloc.expiredDate}||${alloc.productionCode || ''}`}
                                          onChange={(e) => {
                                            const [loc, exp, pc] = e.target.value.split('||');
                                            handleUpdateAllocation(idx, aidx, loc, exp, pc || undefined);
                                          }}
                                          className="w-full bg-[#161B25] border border-slate-800 text-slate-200 text-xs rounded-lg px-2 py-1.5 focus:ring-1 focus:ring-emerald-500 outline-none cursor-pointer font-medium"
                                        >
                                          {!skuStockOptions.some(opt => opt.location === alloc.location && opt.expiredDate === alloc.expiredDate && (opt.productionCode || '') === (alloc.productionCode || '')) && (
                                            <option value={`${alloc.location}||${alloc.expiredDate}||${alloc.productionCode || ''}`}>
                                              {alloc.location} (Exp: {alloc.expiredDate}{alloc.productionCode ? ` · PC ${alloc.productionCode}` : ''}) - Aktif
                                            </option>
                                          )}
                                          {skuStockOptions.map((opt, oidx) => {
                                            const isUnpickable = !isStockPickable(opt);
                                            const isDamageExp = opt.status === 'Damage' || opt.status === 'Expired';
                                            const breakdown = getItemStockBreakdown(opt, lockedStockSummary);
                                            const lockLabel = breakdown.lockedQty > 0 ? ` (Tersedia: ${breakdown.availableQty} pcs, 🔒 Terkunci: ${breakdown.lockedQty} pcs)` : ` (Stok: ${opt.qty} pcs)`;
                                            return (
                                              <option 
                                                key={oidx} 
                                                value={`${opt.location}||${opt.expiredDate}||${opt.productionCode || ''}`}
                                                disabled={isUnpickable}
                                                className={isUnpickable ? 'text-rose-450 bg-slate-900 font-bold' : ''}
                                              >
                                                {opt.location} (Exp: {opt.expiredDate} · {formatRemainingMonthsLabel(opt.expiredDate)}{opt.productionCode ? ` · PC ${opt.productionCode}` : ''}){isDamageExp ? ` ⛔ [${opt.status}]` : isUnpickable ? ' ⛔ [Non-Pickable/Karantina]' : ''}{lockLabel}
                                              </option>
                                            );
                                          })}
                                        </select>
                                        {isLineUnder24 && (
                                          <div className="mt-1 flex items-center gap-1 text-[10px] text-amber-400 font-extrabold bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-md w-fit">
                                            <AlertTriangle className="w-3 h-3 text-amber-400 shrink-0" />
                                            <span>ED di bawah 24 bulan! ({alloc.expiredDate})</span>
                                          </div>
                                        )}
                                      </div>
    
                                      {/* Qty and Action */}
                                      <div className="flex items-end gap-2.5 shrink-0">
                                        <div>
                                          <label className="block text-[9px] text-slate-500 font-bold uppercase mb-0.5 text-right">Qty Ambil:</label>
                                          <div className="flex items-center gap-1.5">
                                            <input
                                              type="number"
                                              min="1"
                                              value={alloc.qtyAllocated}
                                              onChange={(e) => {
                                                const val = parseInt(e.target.value, 10);
                                                if (!isNaN(val)) {
                                                  handleUpdateQty(idx, aidx, val);
                                                }
                                              }}
                                              className="w-16 bg-[#161B25] border border-slate-800 text-white font-extrabold text-xs text-center rounded-lg py-1 focus:ring-1 focus:ring-emerald-500 outline-none"
                                            />
                                            <span className="text-slate-500 text-xs">pcs</span>
                                          </div>
                                        </div>
    
                                        {row.allocatedLines.length > 1 && (
                                          <button
                                            type="button"
                                            onClick={() => handleRemoveAllocationLine(idx, aidx)}
                                            className="p-1.5 text-rose-450 hover:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 rounded-lg transition-colors cursor-pointer"
                                            title="Hapus baris alokasi"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
    
                              {/* Qty Allocation Warning Banner */}
                              {(() => {
                                const totalAllocated = row.allocatedLines.reduce((sum, l) => sum + l.qtyAllocated, 0);
                                if (totalAllocated !== row.qty) {
                                  return (
                                    <div className="flex items-center gap-1.5 bg-rose-500/10 border border-rose-500/20 text-rose-400 text-[10px] font-bold px-2.5 py-1.5 rounded-lg">
                                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                      <span>Alokasi ({totalAllocated} pcs) tidak sama dengan permintaan ({row.qty} pcs)!</span>
                                    </div>
                                  );
                                }
                                return null;
                              })()}
                            </div>
                          ) : (
                            <div className="bg-rose-500/10 p-2.5 rounded-lg border border-rose-500/20 space-y-2">
                              <p className="text-xs text-rose-400 font-medium">{row.error}</p>
                              {row.alternativeEds && row.alternativeEds.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-rose-500/15">
                                  <span className="text-[10px] font-bold text-slate-300">Ganti cepat ED SKU ini:</span>
                                  <button
                                    type="button"
                                    onClick={() => handleChangeSkuEdOverride(row.skuId, { strategy: 'FEFO' })}
                                    className="px-2 py-0.5 rounded bg-slate-800 hover:bg-emerald-500/20 border border-slate-700 text-[10px] font-bold text-emerald-300 cursor-pointer"
                                  >
                                    Semua ED (FEFO)
                                  </button>
                                  {row.alternativeEds.slice(0, 4).map(ed => (
                                    <button
                                      key={ed.expiredDate}
                                      type="button"
                                      onClick={() =>
                                        handleChangeSkuEdOverride(row.skuId, { strategy: 'FEFO', exactExpDmy: ed.expiredDate })
                                      }
                                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-sky-500/20 border border-slate-700 text-[10px] font-mono text-sky-300 cursor-pointer"
                                    >
                                      {ed.expiredDate} ({formatRemainingMonthsLabel(ed.expiredDate)}): {ed.availableQty} pcs
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
    
                {/* Summary Actions */}
                {(() => {
                  const overallMismatch = parsedRows.some(row => {
                    if (!row.isValid) return false;
                    const totalAllocated = row.allocatedLines.reduce((sum, line) => sum + line.qtyAllocated, 0);
                    return totalAllocated !== row.qty;
                  });
    
                  const isButtonDisabled = parsedRows.length === 0 || validCount === 0;
    
                  return (
                    <div className="p-4 border-t border-slate-800/60 bg-slate-950/40 rounded-b-xl space-y-2">
                      {overallMismatch && (
                        <p className="text-[11px] text-rose-450 font-semibold text-center bg-rose-500/5 py-1 rounded border border-rose-500/10">
                          ⚠ Ada ketidakcocokan jumlah alokasi SKU dengan kuantitas diminta. Sistem akan memproses sesuai kuantitas alokasi aktual.
                        </p>
                      )}
                      {invalidCount > 0 && (
                        <p className="text-[11px] text-amber-450 font-semibold text-center bg-amber-500/5 py-1 rounded border border-amber-500/10">
                          ⚠ Ada {invalidCount} SKU bermasalah yang akan otomatis diabaikan saat pengiriman.
                        </p>
                      )}
                      {bulkProcessError && (
                        <p className="text-[11px] text-rose-450 font-semibold text-center bg-rose-500/10 py-1.5 px-3 rounded-lg border border-rose-500/20">
                          ⚠ {bulkProcessError}
                        </p>
                      )}
                      {bulkProcessSuccess && (
                        <p className="text-[11px] text-emerald-450 font-semibold text-center bg-emerald-500/10 py-1.5 px-3 rounded-lg border border-emerald-500/20 animate-pulse">
                          {bulkProcessSuccess}
                        </p>
                      )}
                      <button
                        disabled={isButtonDisabled}
                        onClick={handleProcessBulk}
                        className={`w-full py-3 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 transition-all shadow-md cursor-pointer ${isButtonDisabled ? 'bg-slate-800/50 text-slate-600 shadow-none cursor-not-allowed' : 'bg-emerald-500 hover:bg-emerald-450 text-slate-950 shadow-emerald-500/10'}`}
                      >
                        <CheckCircle className="w-4 h-4" />
                        {overallMismatch 
                          ? (branchTransferMode ? `PROSES TRANSFER CABANG (${validCount} SKU) - GUNAKAN STOK AKTUAL` : `PROSES MASSAL OUTBOUND (${validCount} SKU) - GUNAKAN STOK AKTUAL`) 
                          : (branchTransferMode ? `PROSES TRANSFER CABANG (${validCount} SKU)` : `PROSES MASSAL OUTBOUND (${validCount} SKU)`)}
                      </button>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>
  );
}
