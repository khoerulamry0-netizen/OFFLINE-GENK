import type { OutboundItem } from '../types';

export type BackorderOrder = OutboundItem & { backorderOf?: string; __wms_revision?: number };

export interface BackorderPlan {
  backorderRef: string;
  /** Existing order rows to overwrite (keep their revision for optimistic locking). */
  updates: BackorderOrder[];
  /** New Pending rows for the remaining qty. */
  creates: BackorderOrder[];
  shipTotal: number;
  backorderTotal: number;
}

const SESSION_AND_ISSUE_FIELDS = [
  'pickingBy',
  'pickingStartedAt',
  'packingBy',
  'packingStartedAt',
  'basketNumber',
  'masterBasketNumber',
  'packingBoxes',
  'invoiceNumber',
  'cartonTotal',
  'issueReportedAt',
  'issueReportedBy',
  'issueStage',
  'issueType',
  'issueNotes',
  'issueResolvedAt',
  'issueResolvedBy',
] as const;

/** Next free "<base>-BO<n>" reference; a backorder of a backorder keeps the original base. */
export function nextBackorderRef(reference: string, usedReferences: Iterable<string>): string {
  const base = reference.replace(/-BO\d+$/i, '');
  const used = new Set(Array.from(usedReferences, r => String(r || '').toUpperCase()));
  let n = 1;
  while (used.has(`${base}-BO${n}`.toUpperCase())) n++;
  return `${base}-BO${n}`;
}

/**
 * Splits a not-yet-picked Pending order: each line keeps `shipQty[id]` pcs on the original
 * reference and the rest moves to a new Pending backorder reference. No stock is touched,
 * because nothing in the order has been deducted yet.
 */
export function prepareBackorderSplit(
  orders: BackorderOrder[],
  reference: string,
  shipQty: Record<string, number>,
  opts: { actor: string; now: string; newId: () => string }
): BackorderPlan {
  const rows = orders.filter(o => o.referenceNumber === reference && o.status === 'Pending');
  if (!rows.length) throw new Error('Order tidak ditemukan atau sudah tidak berstatus Pending. Muat data terbaru.');
  if (rows.some(o => o.picked || o.isPicked || o.stockDeducted || o.shipped)) {
    throw new Error('Sebagian order sudah dipick atau stok sudah terpotong. Backorder hanya untuk order yang belum dipick.');
  }
  for (const id of Object.keys(shipQty)) {
    if (!rows.some(r => r.id === id)) throw new Error('Baris order berubah. Muat ulang lalu coba lagi.');
  }

  const backorderRef = nextBackorderRef(reference, orders.map(o => o.referenceNumber));
  const updates: BackorderOrder[] = [];
  const creates: BackorderOrder[] = [];
  let shipTotal = 0;
  let backorderTotal = 0;

  const toBackorder = (row: BackorderOrder, qty: number, id: string): BackorderOrder => {
    const next: BackorderOrder = {
      ...row,
      id,
      qty,
      referenceNumber: backorderRef,
      batchNumber: backorderRef,
      backorderOf: reference,
      status: 'Pending',
      picked: false,
      isPicked: false,
      scanned: false,
      stockDeducted: false,
      timestamp: opts.now,
    };
    for (const f of SESSION_AND_ISSUE_FIELDS) delete (next as any)[f];
    return next;
  };

  const resolveIssue = (row: BackorderOrder, qty: number): BackorderOrder => {
    const next: BackorderOrder = { ...row, qty };
    for (const f of ['pickingBy', 'pickingStartedAt'] as const) delete (next as any)[f];
    if (next.issueReportedAt && !next.issueResolvedAt) {
      next.issueResolvedAt = opts.now;
      next.issueResolvedBy = opts.actor;
    }
    return next;
  };

  for (const row of rows) {
    const requested = shipQty[row.id] ?? row.qty;
    if (!Number.isSafeInteger(requested) || requested < 0 || requested > row.qty) {
      throw new Error(`Qty kirim SKU ${row.skuId} harus bilangan bulat 0–${row.qty}.`);
    }
    const rest = row.qty - requested;
    shipTotal += requested;
    backorderTotal += rest;
    if (rest === 0) {
      updates.push(resolveIssue(row, row.qty));
    } else if (requested === 0) {
      // Order history cannot be deleted: move the whole line (same id/revision) to the backorder.
      updates.push(toBackorder(row, row.qty, row.id));
    } else {
      updates.push(resolveIssue(row, requested));
      const created = toBackorder(row, rest, opts.newId());
      delete created.__wms_revision;
      creates.push(created);
    }
  }

  if (backorderTotal === 0) throw new Error('Tidak ada qty yang dipindah ke backorder. Kurangi qty kirim pada SKU yang kurang.');
  if (shipTotal === 0) {
    throw new Error('Minimal satu SKU harus tetap dikirim. Jika seluruh order ditunda, biarkan order apa adanya atau batalkan.');
  }
  return { backorderRef, updates, creates, shipTotal, backorderTotal };
}

type BatchLike = {
  id: string;
  batchNumber: string;
  items?: Array<Record<string, any>>;
  shippingStatus?: string;
  centralWmsStatus?: string;
  __wms_revision?: number;
  [k: string]: any;
};

const stripRevision = (o: BackorderOrder) => {
  const { __wms_revision, ...rest } = o as any;
  return rest;
};

/**
 * Batch records to write with a backorder: existing batches that list the changed lines get
 * their items/totals corrected, and the backorder gets its own BELUM_TERKIRIM batch record.
 */
export function planBackorderBatchRecords(
  batches: BatchLike[],
  plan: BackorderPlan,
  opts: { actor: string; now: string }
): BatchLike[] {
  const out: BatchLike[] = [];
  const changed = new Map(plan.updates.map(u => [u.id, u]));
  const totals = (items: Array<Record<string, any>>) => ({
    totalPcs: items.reduce((n, i) => n + Number(i.qty || 0), 0),
    totalSkus: new Set(items.map(i => i.skuId)).size,
  });
  for (const b of batches) {
    if (b.batchNumber === plan.backorderRef) throw new Error(`Batch ${plan.backorderRef} sudah ada. Muat ulang lalu coba lagi.`);
    if (!Array.isArray(b.items) || !b.items.some(i => changed.has(i.id))) continue;
    const items = b.items.flatMap(i => {
      const u = changed.get(i.id);
      if (!u) return [i];
      if (u.referenceNumber === plan.backorderRef) return [];
      return [{ ...i, qty: u.qty }];
    });
    out.push({ ...b, items, updatedAt: opts.now, ...totals(items) });
  }
  const boItems = [...plan.updates.filter(u => u.referenceNumber === plan.backorderRef), ...plan.creates].map(stripRevision);
  out.push({
    id: 'BATCH-' + plan.backorderRef.replace(/[^A-Za-z0-9_-]/g, '_'),
    batchNumber: plan.backorderRef,
    createdAt: opts.now,
    updatedAt: opts.now,
    shippingStatus: 'BELUM_TERKIRIM',
    centralWmsStatus: 'BELUM_TERPOTONG',
    customerName: boItems[0]?.customerName || 'Customer Outbound',
    createdBy: opts.actor,
    sourceReference: plan.backorderRef,
    backorderOf: boItems[0]?.backorderOf,
    items: boItems,
    ...totals(boItems),
  });
  return out;
}
