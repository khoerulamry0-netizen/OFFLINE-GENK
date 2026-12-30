import { formatNumber } from '../utils/calculations';
import { FileText, CheckCircle, AlertTriangle, X, ArrowRight, ClipboardList, Printer } from 'lucide-react';
import BoxReceiptButtons from './BoxReceiptButtons';
import type { WarehousePickingRouteConfig } from '../types';
import { comparePickingRoute } from '../utils/warehouseRouting';
import { getActiveBranch } from '../supabase';

const slipName = (skuId: string, name: string) => {
  const sku = String(skuId || '').trim();
  return sku && name?.startsWith(sku + ' ') ? name.slice(sku.length + 1).trim() || name : name;
};
const slipBoxes = (item: any): string[] => (item.packingBoxes || []).filter((b: any) => b?.boxNumber && b.qty > 0).map((b: any) => b.boxNumber + (item.packingBoxes.length > 1 ? ' (' + b.qty + ')' : ''));

/** Extracted from BulkOutbound.tsx: rendering only; state and handlers stay in the parent. */
export interface BulkLastPackedModalProps {
  activeRouteConfig?: WarehousePickingRouteConfig;
  copiedReceipt: boolean;
  currentUser: { username: string; role: string; fullName: string; };
  handleCopyReceipt: () => void;
  handleDownloadReceipt: () => void;
  isInIframe: boolean;
  lastPackedOrder: any;
  setLastPackedOrder: React.Dispatch<any>;
}

export default function BulkLastPackedModal({
  activeRouteConfig,
  copiedReceipt,
  currentUser,
  handleCopyReceipt,
  handleDownloadReceipt,
  isInIframe,
  lastPackedOrder,
  setLastPackedOrder,
}: BulkLastPackedModalProps) {
  return (
    <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
              <div className="bg-[#11141B] border border-slate-800 rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl animate-in zoom-in-95 duration-150 flex flex-col my-8">
                
                {/* Modal Header */}
                <div className="bg-[#151922] px-6 py-4 border-b border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2 text-emerald-400">
                    <CheckCircle className="w-5 h-5 stroke-[2.5]" />
                    <h3 className="font-extrabold text-white text-sm uppercase tracking-wider">Packing Berhasil Diselesaikan!</h3>
                  </div>
                  <button 
                    onClick={() => setLastPackedOrder(null)}
                    className="text-slate-400 hover:text-white transition-colors p-1 rounded-lg hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
    
                {/* Modal Body / Printable Container */}
                <div className="p-6 overflow-y-auto space-y-6 max-h-[70vh]">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Order <span className="font-mono font-bold text-white bg-slate-800 px-1.5 py-0.5 rounded">{lastPackedOrder.referenceNumber}</span> telah berhasil dipacking dengan kuantitas yang divalidasi penuh. Anda dapat langsung mencetak resi pengiriman / packing slip di bawah ini:
                  </p>
    
                  {isInIframe && (
                    <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3.5 text-xs text-amber-400 flex items-start gap-3">
                      <AlertTriangle className="w-5 h-5 shrink-0 text-amber-500 mt-0.5" />
                      <div className="space-y-1">
                        <p className="font-extrabold uppercase tracking-wide text-[10px]">Peringatan Keamanan Browser (Iframe):</p>
                        <p className="leading-relaxed text-[11px] text-slate-300">
                          Browser memblokir pemanggilan dialog printer (<code className="font-mono bg-amber-500/10 px-1 py-0.5 rounded text-amber-400">window.print()</code>) karena aplikasi sedang berjalan di dalam panel preview editor ini. 
                        </p>
                        <p className="leading-relaxed text-[11px] text-slate-350">
                          👉 <strong>Solusi:</strong> Silakan klik tombol <strong>"Buka di Tab Baru" (ikon di pojok kanan atas preview)</strong> agar printer fisik Anda dapat merespon, atau gunakan alternatif tombol <strong>"Salin Teks Resi"</strong> di bawah.
                        </p>
                      </div>
                    </div>
                  )}
    
                  {/* High fidelity thermal receipt / printable slip style container */}
                  <div 
                    id="printable-receipt"
                    className="bg-white text-slate-900 rounded-xl p-6 border-2 border-dashed border-slate-300 shadow-sm font-mono text-xs space-y-4"
                  >
                    {/* Print only CSS */}
                    <style dangerouslySetInnerHTML={{__html: `
                      @media print {
                        body:has(#printable-shipping-label-container) #printable-receipt-wrapper { display: none !important; }
                        /* Reset everything to allow proper multi-page flowing */
                        html, body, #root, #root > div {
                          overflow: visible !important;
                          height: auto !important;
                          min-height: auto !important;
                          max-height: none !important;
                          position: relative !important;
                          background: white !important;
                          color: black !important;
                          padding: 0 !important;
                          margin: 0 !important;
                        }
                        
                        /* Hide absolutely everything in body by default */
                        body {
                          background: white !important;
                          color: black !important;
                          visibility: hidden !important;
                        }
                        
                        /* But make sure the printable receipt wrapper and all its contents are visible */
                        #printable-receipt-wrapper,
                        #printable-receipt-wrapper * {
                          visibility: visible !important;
                        }
                        
                        /* Ensure all ancestor divs of the printable wrapper allow overflow and do not enforce fixed size */
                        div, section, main, header, footer {
                          overflow: visible !important;
                          max-height: none !important;
                          height: auto !important;
                        }
                        
                        /* Disable background dimmers and backdrop blurs during printing */
                        .fixed {
                          position: absolute !important;
                          background: transparent !important;
                          backdrop-filter: none !important;
                          box-shadow: none !important;
                          border: none !important;
                          left: 0 !important;
                          top: 0 !important;
                          width: 100% !important;
                          height: auto !important;
                          max-height: none !important;
                          padding: 0 !important;
                          margin: 0 !important;
                          overflow: visible !important;
                        }
                        
                        /* Position the printable wrapper perfectly at the top left of the print viewport */
                        #printable-receipt-wrapper {
                          position: absolute !important;
                          left: 0 !important;
                          top: 0 !important;
                          width: 100% !important;
                          height: auto !important;
                          overflow: visible !important;
                          background: white !important;
                          color: black !important;
                          margin: 0 !important;
                          padding: 0 !important;
                          display: block !important;
                        }
                        
                        /* Style the printable receipt box nicely for full-page standard or thermal prints */
                        @page { size: A4; margin: 12mm; }
                        #printable-receipt {
                          width: 100% !important;
                          max-width: 100% !important;
                          border: none !important;
                          box-shadow: none !important;
                          padding: 0 !important;
                          margin: 0 !important;
                          background: white !important;
                          color: black !important;
                        }
                      }
                    `}} />
    
                    <div id="printable-receipt-wrapper">
                      {/* Receipt Header */}
                      <div className="text-center border-b border-slate-300 pb-4 space-y-1">
                        <h2 className="text-lg font-black tracking-tight text-slate-950">RESI OUTBOUND / PACKING SLIP</h2>
                        <p className="text-[10px] font-bold text-slate-700">OFFLINE DIVISION WMS · Cabang {getActiveBranch()}</p>
                        <p className="text-[9px] text-slate-500">Dicetak {new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })} WIB</p>
                      </div>
    
                      {/* Metadata details */}
                      <div className="grid grid-cols-2 gap-y-2 gap-x-4 text-[11px] border-b border-slate-300 pb-4 mt-4">
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">No. Referensi:</span>
                          <strong className="text-slate-950 font-mono text-xs">{lastPackedOrder.referenceNumber}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">No. Order / Invoice:</span>
                          <strong className="text-slate-950 font-mono">{lastPackedOrder.orderNumber || '-'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">No. PO:</span>
                          <strong className="text-slate-950 font-mono">{lastPackedOrder.noPo || '-'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">Customer:</span>
                          <strong className="text-slate-950">{lastPackedOrder.customerName || '-'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">Packer / Validator:</span>
                          <strong className="text-slate-950">{currentUser?.fullName || 'Simulated Packer'}</strong>
                        </div>
                        <div>
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">Status Validasi:</span>
                          <strong className="text-emerald-700 uppercase">100% VERIFIED</strong>
                        </div>
                        {(() => { const boxes = [...new Set(lastPackedOrder.items.flatMap((item: any) => (item.packingBoxes || []).filter((b: any) => b?.boxNumber && b.qty > 0).map((b: any) => b.boxNumber)))].sort(); return boxes.length > 0 && <div className="col-span-2">
                          <span className="text-slate-500 uppercase block text-[9px] font-bold">Jumlah Box:</span>
                          <strong className="text-slate-950">{boxes.length} box · {boxes.join(', ')}</strong>
                        </div>; })()}
                      </div>
    
                      {/* Items Table */}
                      <div className="space-y-2 mt-4">
                        <span className="text-slate-500 uppercase text-[9px] font-bold block">Detail Item yang Dikemas:</span>
                        <table className="w-full text-left text-[11px] border-collapse">
                          <thead>
                            <tr className="border-b-2 border-slate-950 text-slate-950 font-bold">
                              <th className="py-1 text-left">SKU / Nama</th>
                              <th className="py-1 text-center">Rak</th>
                              <th className="py-1 text-center">Expired</th>
                              <th className="py-1 text-center">Kode Prod.</th>
                              <th className="py-1 text-center">Box</th>
                              <th className="py-1 text-right">Qty</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {[...lastPackedOrder.items].sort((a: any, b: any) => comparePickingRoute(a.location, b.location, activeRouteConfig)).map((item: any) => (
                              <tr key={item.id} className="text-slate-900">
                                <td className="py-2 pr-2">
                                  <span className="font-bold font-mono">{item.skuId}</span>
                                  <span className="block text-[10px] text-slate-600 line-clamp-2">{slipName(item.skuId, item.skuName)}</span>
                                </td>
                                <td className="py-2 text-center font-mono font-bold text-slate-800">{item.location}</td>
                                <td className="py-2 text-center text-slate-600 font-mono text-[10px]">{item.expiredDate}</td>
                                <td className="py-2 text-center font-mono text-[10px] text-slate-800">{item.productionCode || '-'}</td>
                                <td className="py-2 text-center font-mono text-[10px] text-slate-800">{slipBoxes(item).join(', ') || '-'}</td>
                                <td className="py-2 text-right font-bold text-slate-950 whitespace-nowrap">{formatNumber(item.qty)} pcs</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
    
                      {/* Summary Totals */}
                      <div className="border-t border-slate-300 pt-3 flex justify-between items-center text-xs mt-4">
                        <span className="font-bold text-slate-950">TOTAL BARANG:</span>
                        <strong className="text-sm font-black text-slate-950 font-mono">{formatNumber(lastPackedOrder.totalQty)} Pcs</strong>
                      </div>
    
                      {/* Signatures / Footers */}
                      <div className="border-t border-dashed border-slate-300 pt-4 flex justify-between items-center text-[10px] text-slate-600 mt-6">
                        <div className="text-center w-48">
                          <p className="mb-8">Penerima,</p>
                          <p className="border-t border-slate-400 pt-1 font-bold">( . . . . . . . . . )</p>
                        </div>
                        <div className="text-center w-48">
                          <p className="mb-8">Packer,</p>
                          <p className="border-t border-slate-400 pt-1 font-bold break-all">({currentUser?.fullName || 'Packer'})</p>
                        </div>
                      </div>
    
                      <div className="text-center text-[8px] text-slate-450 pt-4 border-t border-slate-200 mt-6">
                        Mohon periksa jumlah barang saat diterima. Selisih atau kerusakan harap dicatat pada dokumen ini sebelum ditandatangani.
                      </div>
                    </div>
                  </div>
                </div>
    
                <div className="px-6 py-2 print:hidden"><BoxReceiptButtons items={lastPackedOrder.items} currentUser={currentUser} /></div>
                {/* Modal Actions */}
                <div className="bg-[#151922] px-6 py-4 border-t border-slate-800 flex flex-col sm:flex-row gap-3">
                  <button
                    onClick={() => {
                      window.print();
                    }}
                    className="flex-1 py-3 bg-emerald-500 hover:bg-emerald-450 text-slate-950 text-xs font-black rounded-xl tracking-wider uppercase transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/10"
                  >
                    <Printer className="w-4 h-4" />
                    Cetak Resi / Print Packing Slip
                  </button>
    
                  <button
                    onClick={handleCopyReceipt}
                    className={`px-5 py-3 text-xs font-bold rounded-xl transition-all cursor-pointer flex items-center justify-center gap-2 border ${
                      copiedReceipt 
                        ? 'bg-emerald-500/15 border-emerald-500 text-emerald-400' 
                        : 'bg-[#1a202c] border-slate-800 text-slate-350 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    <ClipboardList className="w-4 h-4" />
                    {copiedReceipt ? 'Teks Resi Disalin!' : 'Salin Teks Resi'}
                  </button>
    
                  <button
                    onClick={handleDownloadReceipt}
                    className="px-5 py-3 text-xs font-bold rounded-xl bg-[#1a202c] border border-slate-800 text-slate-350 hover:text-white hover:bg-slate-800 transition-all cursor-pointer flex items-center justify-center gap-2"
                    title="Unduh resi sebagai file .txt"
                  >
                    <FileText className="w-4 h-4 text-emerald-450" />
                    Unduh File Resi (.txt)
                  </button>
                  
                  <button
                    onClick={() => setLastPackedOrder(null)}
                    className="px-6 py-3 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold rounded-xl transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                  >
                    Selesai & Lanjut Order Berikutnya
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
    
              </div>
            </div>
  );
}
