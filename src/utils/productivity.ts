import type { OutboundItem } from '../types';

export interface ProductivityRow {
  key: string;
  name: string;
  pickOrders: number;
  pickLines: number;
  pickPcs: number;
  packOrders: number;
  packLines: number;
  packPcs: number;
  directOrders: number;
  firstAt: string | null;
  lastAt: string | null;
  /** Sum over days of (last - first activity) in minutes; a rough "time on the floor". */
  activeMinutes: number;
  /** Picked + packed pcs per active hour; null when active time is under 15 minutes. */
  pcsPerHour: number | null;
}

export interface ProductivityReport {
  rows: ProductivityRow[];
  totals: { pickOrders: number; pickPcs: number; packOrders: number; packPcs: number; directOrders: number };
}

const DIRECT_WINDOW_MS = 5000;

const ms = (v?: string) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : NaN;
};

const isQuick = (o: OutboundItem) =>
  Boolean(o.isQuickOutbound) || o.outboundType === 'quick' || (o.referenceNumber || '').startsWith('OUT-QUICK-');

/** Local calendar day key (browser time zone, i.e. WIB on the warehouse PCs). */
const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/**
 * Picker / packer output per person in [fromMs, toMs), from the server-stamped
 * pickedBy/pickedAt and packedBy/packedAt on each order line.
 * Orders completed directly (picked and packed in the same instant, no picking/packing flow)
 * are counted as "directOrders" for the person, not as picking/packing work.
 */
export function computeOutboundProductivity(
  orders: OutboundItem[],
  opts: { fromMs: number; toMs: number; include?: (o: OutboundItem) => boolean }
): ProductivityReport {
  type Acc = ProductivityRow & { pickRefs: Set<string>; packRefs: Set<string>; directRefs: Set<string>; days: Map<string, [number, number]> };
  const people = new Map<string, Acc>();
  const inRange = (t: number) => Number.isFinite(t) && t >= opts.fromMs && t < opts.toMs;

  const person = (id: string | undefined, name: string | undefined): Acc | null => {
    const label = (name || '').trim();
    const key = (id || '').trim() || label.toLowerCase();
    if (!key) return null;
    let acc = people.get(key);
    if (!acc) {
      acc = {
        key, name: label || key, pickOrders: 0, pickLines: 0, pickPcs: 0, packOrders: 0, packLines: 0, packPcs: 0,
        directOrders: 0, firstAt: null, lastAt: null, activeMinutes: 0, pcsPerHour: null,
        pickRefs: new Set(), packRefs: new Set(), directRefs: new Set(), days: new Map(),
      };
      people.set(key, acc);
    }
    if (label && acc.name === key) acc.name = label;
    return acc;
  };
  const touch = (acc: Acc, t: number) => {
    const k = dayKey(t);
    const span = acc.days.get(k);
    acc.days.set(k, span ? [Math.min(span[0], t), Math.max(span[1], t)] : [t, t]);
  };

  for (const o of orders) {
    if (o.status === 'Cancelled' || isQuick(o)) continue;
    if (opts.include && !opts.include(o)) continue;
    const ref = (o.referenceNumber || '').trim().toUpperCase();
    const qty = Number(o.qty) || 0;
    const pickT = ms(o.pickedAt);
    const packT = o.status === 'Completed' ? ms(o.packedAt) : NaN;
    const direct = Number.isFinite(pickT) && Number.isFinite(packT) && Math.abs(packT - pickT) <= DIRECT_WINDOW_MS;

    if (direct) {
      if (inRange(packT)) {
        const acc = person(o.packedById, o.packedBy);
        if (acc) acc.directRefs.add(ref);
      }
      continue;
    }
    if (inRange(pickT)) {
      const acc = person(o.pickedById, o.pickedBy);
      if (acc) {
        acc.pickRefs.add(ref);
        acc.pickLines++;
        acc.pickPcs += qty;
        touch(acc, pickT);
      }
    }
    if (inRange(packT)) {
      const acc = person(o.packedById, o.packedBy);
      if (acc) {
        acc.packRefs.add(ref);
        acc.packLines++;
        acc.packPcs += qty;
        touch(acc, packT);
      }
    }
  }

  const rows: ProductivityRow[] = [];
  for (const acc of people.values()) {
    let first = Infinity;
    let last = -Infinity;
    let minutes = 0;
    for (const [a, b] of acc.days.values()) {
      first = Math.min(first, a);
      last = Math.max(last, b);
      minutes += (b - a) / 60000;
    }
    const pcs = acc.pickPcs + acc.packPcs;
    const { pickRefs, packRefs, directRefs, days, ...rest } = acc;
    rows.push({
      ...rest,
      pickOrders: pickRefs.size,
      packOrders: packRefs.size,
      directOrders: directRefs.size,
      firstAt: Number.isFinite(first) ? new Date(first).toISOString() : null,
      lastAt: Number.isFinite(last) ? new Date(last).toISOString() : null,
      activeMinutes: Math.round(minutes),
      pcsPerHour: minutes >= 15 ? Math.round(pcs / (minutes / 60)) : null,
    });
  }
  rows.sort((a, b) => b.pickPcs + b.packPcs - (a.pickPcs + a.packPcs) || a.name.localeCompare(b.name));
  const totals = rows.reduce(
    (t, r) => ({
      pickOrders: t.pickOrders + r.pickOrders,
      pickPcs: t.pickPcs + r.pickPcs,
      packOrders: t.packOrders + r.packOrders,
      packPcs: t.packPcs + r.packPcs,
      directOrders: t.directOrders + r.directOrders,
    }),
    { pickOrders: 0, pickPcs: 0, packOrders: 0, packPcs: 0, directOrders: 0 }
  );
  return { rows, totals };
}
