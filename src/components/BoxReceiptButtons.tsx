import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import type { OutboundItem, UserAccount } from '../types';
import { buildBoxReceipts } from '../utils/orderReceipt';
import { getActiveBranch } from '../supabase';
import ShippingReceiptModal, { type ShippingOrderData } from './ShippingReceiptModal';

export default function BoxReceiptButtons({ items, currentUser, activeBox, onPrintActiveBox }: {
  items: OutboundItem[];
  currentUser?: UserAccount | null;
  activeBox?: string;
  onPrintActiveBox?: (boxNumber: string) => void;
}) {
  const branch = getActiveBranch();
  const receipts = useMemo(() => buildBoxReceipts(items, branch, activeBox), [items, branch, activeBox]);
  const [receipt, setReceipt] = useState<ShippingOrderData | null>(null);
  if (!receipts.length) return null;

  return <div className="flex flex-wrap gap-2" role="group" aria-label="Resi per box">
    {activeBox ? <button type="button"
      className="inline-flex items-center gap-1 rounded-lg border border-indigo-500/40 px-2.5 py-1.5 text-xs font-bold"
      onClick={() => setReceipt(receipts[0])}>
      <Printer size={14} aria-hidden="true" /> Cetak {activeBox}
    </button> : <select aria-label="Pilih box yang mau dicetak"
      className="max-w-full rounded-lg border border-indigo-500/40 bg-transparent px-2 py-1.5 text-xs font-bold"
      value="" onChange={event => setReceipt(receipts[Number(event.target.value)])}>
      <option value="" disabled>Cetak Resi Box ({receipts.length})</option>
      {receipts.map((box, index) => <option key={JSON.stringify([box.referenceNumber, box.boxNumber])} value={index}>
        {box.boxNumber} ({box.totalQty} pcs)
      </option>)}
    </select>}
    {receipt && createPortal(
      <div className="theme-citrus fixed inset-0 z-[210]">
        <ShippingReceiptModal isOpen onClose={() => setReceipt(null)} order={receipt} currentUser={currentUser} autoPrint={false}
          onPrintDispatched={onPrintActiveBox && receipt.boxNumber ? () => {
            onPrintActiveBox(receipt.boxNumber!);
            setReceipt(null);
          } : undefined} />
      </div>, document.body
    )}
  </div>;
}
