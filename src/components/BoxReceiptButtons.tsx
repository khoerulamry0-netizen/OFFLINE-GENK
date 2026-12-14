import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { PackageCheck } from 'lucide-react';
import type { OutboundItem, UserAccount } from '../types';
import { buildBoxReceipts } from '../utils/orderReceipt';
import { getActiveBranch } from '../supabase';
import ShippingReceiptModal, { type ShippingOrderData } from './ShippingReceiptModal';

export default function BoxReceiptButtons({ items, currentUser, activeBox, onPrintActiveBox, blockedReason }: {
  items: OutboundItem[];
  /** When set, closing/printing the active box is disabled with this hint (e.g. invoice not filled). */
  blockedReason?: string;
  currentUser?: UserAccount | null;
  activeBox?: string;
  onPrintActiveBox?: (boxNumber: string) => void;
}) {
  const branch = getActiveBranch();
  const receipts = useMemo(() => buildBoxReceipts(items, branch, activeBox), [items, branch, activeBox]);
  // While packing, every box already filled in this order (for reprinting a closed box).
  const packedBoxes = useMemo(() => {
    if (!activeBox) return [];
    const names = [...new Set(items.flatMap(item => (item.packingBoxes || []).filter(b => b.qty > 0).map(b => b.boxNumber?.trim()).filter(Boolean) as string[]))];
    return names.sort().flatMap(name => buildBoxReceipts(items, branch, name));
  }, [items, branch, activeBox]);
  const [receipt, setReceipt] = useState<ShippingOrderData | null>(null);
  const [closing, setClosing] = useState(false);
  const activeQty = receipts[0]?.totalQty ?? 0;

  if (!activeBox && !receipts.length) return null;

  return <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Resi per box">
    {activeBox ? <>
      <button type="button" disabled={!receipts.length || Boolean(blockedReason)}
        title={blockedReason ? blockedReason + ' sebelum mencetak label box.' : receipts.length ? 'Cetak label ' + activeBox + ' lalu lanjut ke box berikutnya' : 'Box ini masih kosong. Scan barang ke ' + activeBox + ' dulu.'}
        className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40"
        onClick={() => { setClosing(true); setReceipt(receipts[0]); }}>
        <PackageCheck size={14} aria-hidden="true" /> Tutup Box & Cetak {activeBox}{receipts.length ? ` (${activeQty} pcs)` : ''}
      </button>
      {blockedReason && receipts.length > 0 && <span className="text-xs font-bold text-amber-400">{blockedReason} sebelum cetak label.</span>}
      {packedBoxes.length > 0 && <select aria-label="Cetak ulang box"
        className="max-w-full rounded-lg border border-indigo-500/40 bg-transparent px-2 py-1.5 text-xs font-bold"
        value="" onChange={event => { setClosing(false); setReceipt(packedBoxes[Number(event.target.value)]); }}>
        <option value="" disabled>Cetak ulang box ({packedBoxes.length})</option>
        {packedBoxes.map((box, index) => <option key={JSON.stringify([box.referenceNumber, box.boxNumber])} value={index}>
          {box.boxNumber} ({box.totalQty} pcs)
        </option>)}
      </select>}
    </> : <select aria-label="Pilih box yang mau dicetak"
      className="max-w-full rounded-lg border border-indigo-500/40 bg-transparent px-2 py-1.5 text-xs font-bold"
      value="" onChange={event => setReceipt(receipts[Number(event.target.value)])}>
      <option value="" disabled>Cetak Resi Box ({receipts.length})</option>
      {receipts.map((box, index) => <option key={JSON.stringify([box.referenceNumber, box.boxNumber])} value={index}>
        {box.boxNumber} ({box.totalQty} pcs)
      </option>)}
    </select>}
    {receipt && createPortal(
      <div className="theme-citrus fixed inset-0 z-[210]">
        <ShippingReceiptModal isOpen onClose={() => { setReceipt(null); setClosing(false); }} order={receipt} currentUser={currentUser} autoPrint={closing}
          onPrintDispatched={closing && onPrintActiveBox && receipt.boxNumber ? () => {
            // Closing: the box is printed, move the packer on to the next box number.
            onPrintActiveBox(receipt.boxNumber!);
            setReceipt(null);
            setClosing(false);
          } : undefined} />
      </div>, document.body
    )}
  </div>;
}
