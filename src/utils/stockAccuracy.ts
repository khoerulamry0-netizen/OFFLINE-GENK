import type { CatalogItem, PhysicalAuditItem, StockItem } from '../types';

/**
 * Stock (inventory record) accuracy from count results.
 *
 * A count line compares what the system said (systemQty) with what was found (physicalQty)
 * for one SKU + location + ED. Only final results count: approved DCC/opname lines and
 * legacy audits without a workflow. Item counts ("Count Barang") and lines still waiting
 * for approval or a recount are reported separately, not in the accuracy figures.
 */

export type CountMode = 'ALL' | 'DCC' | 'OPNAME';

export interface StockAccuracyOptions {
  fromMs: number;
  toMs: number;
  /** null = all warehouses */
  warehouseId?: string | null;
  mode?: CountMode;
  /** A line within this % of its system qty still counts as accurate. 0 = exact match only. */
  tolerancePct?: number;
  catalog?: Array<Pick<CatalogItem, 'skuId' | 'sellingPrice' | 'brand'>>;
  stock?: Array<Pick<StockItem, 'skuId' | 'location' | 'qty' | 'warehouseId'>>;
}

export interface AccuracyGroup {
  key: string;
  lines: number;
  accurate: number;
  systemQty: number;
  physicalQty: number;
  netVariance: number;
  absVariance: number;
  valueVariance: number | null;
}

export interface AccuracyLine {
  id: string;
  timestamp: string;
  skuId: string;
  skuName: string;
  brand: string;
  location: string;
  expiredDate: string;
  warehouseId: string;
  systemQty: number;
  physicalQty: number;
  difference: number;
  accurate: boolean;
  kind: 'MATCH' | 'PLUS' | 'MINUS' | 'FOUND' | 'MISSING';
  operator: string;
  mode: string;
  value: number | null;
}

export interface StockAccuracyReport {
  lines: AccuracyLine[];
  totals: AccuracyGroup & {
    /** accurate lines / lines, 0–100 */
    lineAccuracyPct: number | null;
    /** 1 − Σ|variance| / Σ system qty, 0–100 */
    unitAccuracyPct: number | null;
    found: number;
    missing: number;
    plus: number;
    minus: number;
  };
  coverage: { skuCounted: number; skuWithStock: number; locationsCounted: number; locationsWithStock: number };
  pending: { awaitingApproval: number; recount: number };
  byDay: Array<AccuracyGroup & { lineAccuracyPct: number | null }>;
  bySku: AccuracyGroup[];
  byBrand: AccuracyGroup[];
  byZone: AccuracyGroup[];
  byOperator: AccuracyGroup[];
}

const up = (v: unknown) => String(v ?? '').trim().toUpperCase();
const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/** Zone = the location code up to its first separator (A-01-02 → A). */
export const locationZone = (location: string) => {
  const loc = up(location);
  if (!loc) return '-';
  const head = loc.split(/[-_.\s/]/)[0];
  return head || loc;
};

const localDayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const emptyGroup = (key: string): AccuracyGroup => ({
  key, lines: 0, accurate: 0, systemQty: 0, physicalQty: 0, netVariance: 0, absVariance: 0, valueVariance: null,
});

function addTo(map: Map<string, AccuracyGroup>, key: string, line: AccuracyLine) {
  const g = map.get(key) || emptyGroup(key);
  g.lines += 1;
  if (line.accurate) g.accurate += 1;
  g.systemQty += line.systemQty;
  g.physicalQty += line.physicalQty;
  g.netVariance += line.difference;
  g.absVariance += Math.abs(line.difference);
  if (line.value != null) g.valueVariance = (g.valueVariance ?? 0) + line.value;
  map.set(key, g);
}

export function isWithinTolerance(systemQty: number, physicalQty: number, tolerancePct = 0) {
  const diff = Math.abs(physicalQty - systemQty);
  if (diff === 0) return true;
  if (tolerancePct <= 0 || systemQty <= 0) return false;
  return diff <= (systemQty * tolerancePct) / 100;
}

export function computeStockAccuracy(audits: PhysicalAuditItem[], options: StockAccuracyOptions): StockAccuracyReport {
  const mode = options.mode ?? 'ALL';
  const tolerance = Math.max(0, num(options.tolerancePct));
  const wh = options.warehouseId ? up(options.warehouseId) : null;
  const priceBySku = new Map<string, number>();
  const brandBySku = new Map<string, string>();
  for (const c of options.catalog || []) {
    const sku = up(c.skuId);
    if (c.sellingPrice != null && Number.isFinite(Number(c.sellingPrice))) priceBySku.set(sku, Number(c.sellingPrice));
    if (c.brand) brandBySku.set(sku, String(c.brand));
  }

  const pending = { awaitingApproval: 0, recount: 0 };
  // Keep the newest result per session + SKU + location + ED (a recount supersedes the first count).
  const latest = new Map<string, PhysicalAuditItem>();
  for (const a of audits || []) {
    if (!a || a.itemCount) continue;
    const ts = Date.parse(a.timestamp);
    if (!Number.isFinite(ts) || ts < options.fromMs || ts >= options.toMs) continue;
    const auditWh = up(a.stockCount?.warehouseId || 'WH-CENTRAL');
    if (wh && auditWh !== wh) continue;
    const auditMode = a.stockCount?.mode || 'OPNAME';
    if (mode !== 'ALL' && auditMode !== mode) continue;
    const key = [a.stockCount?.sessionId || a.id, up(a.skuId), up(a.location), String(a.expiredDate ?? '').trim(), up(a.productionCode || ''), auditWh].join('|');
    const prev = latest.get(key);
    if (!prev || Date.parse(prev.timestamp) <= ts) latest.set(key, a);
  }

  const lines: AccuracyLine[] = [];
  for (const a of latest.values()) {
    // Judged on the newest result: a line recounted and then approved is final, not pending.
    const state = a.stockCount?.state;
    if (state === 'PENDING') { pending.awaitingApproval += 1; continue; }
    if (state === 'RECOUNT') { pending.recount += 1; continue; }
    const systemQty = num(a.systemQty);
    const physicalQty = num(a.physicalQty);
    const difference = physicalQty - systemQty;
    const sku = up(a.skuId);
    const price = priceBySku.get(sku);
    lines.push({
      id: a.id,
      timestamp: a.timestamp,
      skuId: sku,
      skuName: a.skuName || sku,
      brand: a.brand || brandBySku.get(sku) || '-',
      location: up(a.location) || '-',
      expiredDate: a.expiredDate || '-',
      warehouseId: up(a.stockCount?.warehouseId || 'WH-CENTRAL'),
      systemQty,
      physicalQty,
      difference,
      accurate: isWithinTolerance(systemQty, physicalQty, tolerance),
      kind: difference === 0 ? 'MATCH' : systemQty === 0 ? 'FOUND' : physicalQty === 0 ? 'MISSING' : difference > 0 ? 'PLUS' : 'MINUS',
      operator: a.operator || '-',
      mode: a.stockCount?.mode || 'OPNAME',
      value: price == null ? null : difference * price,
    });
  }
  lines.sort((x, y) => Date.parse(y.timestamp) - Date.parse(x.timestamp));

  const total = emptyGroup('TOTAL');
  const byDay = new Map<string, AccuracyGroup>();
  const bySku = new Map<string, AccuracyGroup>();
  const byBrand = new Map<string, AccuracyGroup>();
  const byZone = new Map<string, AccuracyGroup>();
  const byOperator = new Map<string, AccuracyGroup>();
  const counts = { found: 0, missing: 0, plus: 0, minus: 0 };
  for (const line of lines) {
    total.lines += 1;
    if (line.accurate) total.accurate += 1;
    total.systemQty += line.systemQty;
    total.physicalQty += line.physicalQty;
    total.netVariance += line.difference;
    total.absVariance += Math.abs(line.difference);
    if (line.value != null) total.valueVariance = (total.valueVariance ?? 0) + line.value;
    if (line.kind === 'FOUND') counts.found += 1;
    else if (line.kind === 'MISSING') counts.missing += 1;
    else if (line.kind === 'PLUS') counts.plus += 1;
    else if (line.kind === 'MINUS') counts.minus += 1;
    addTo(byDay, localDayKey(Date.parse(line.timestamp)), line);
    addTo(bySku, line.skuId, line);
    addTo(byBrand, line.brand, line);
    addTo(byZone, locationZone(line.location), line);
    addTo(byOperator, line.operator, line);
  }

  // Unit accuracy: share of system units confirmed. Lines found with no system stock add to
  // the variance but not the base, so a count made only of finds still reads as 0%.
  const unitBase = total.systemQty;
  const unitAccuracyPct = unitBase > 0
    ? Math.max(0, Math.round((1 - total.absVariance / unitBase) * 1000) / 10)
    : total.lines > 0 ? (total.absVariance === 0 ? 100 : 0) : null;

  const countedSku = new Set(lines.map(l => l.skuId));
  const countedLoc = new Set(lines.map(l => `${l.warehouseId}|${l.location}`));
  const stockSku = new Set<string>();
  const stockLoc = new Set<string>();
  for (const s of options.stock || []) {
    if (num(s.qty) <= 0) continue;
    const sWh = up(s.warehouseId || 'WH-CENTRAL');
    if (wh && sWh !== wh) continue;
    stockSku.add(up(s.skuId));
    stockLoc.add(`${sWh}|${up(s.location)}`);
  }

  const byVariance = (a: AccuracyGroup, b: AccuracyGroup) =>
    b.absVariance - a.absVariance || Math.abs(b.valueVariance ?? 0) - Math.abs(a.valueVariance ?? 0) || a.key.localeCompare(b.key);
  const byAccuracy = (a: AccuracyGroup, b: AccuracyGroup) =>
    a.accurate / a.lines - b.accurate / b.lines || b.lines - a.lines || a.key.localeCompare(b.key);

  return {
    lines,
    totals: {
      ...total,
      lineAccuracyPct: pct(total.accurate, total.lines),
      unitAccuracyPct,
      ...counts,
    },
    coverage: {
      skuCounted: countedSku.size,
      skuWithStock: stockSku.size,
      locationsCounted: countedLoc.size,
      locationsWithStock: stockLoc.size,
    },
    pending,
    byDay: Array.from(byDay.values())
      .sort((a, b) => a.key.localeCompare(b.key))
      .map(g => ({ ...g, lineAccuracyPct: pct(g.accurate, g.lines) })),
    bySku: Array.from(bySku.values()).filter(g => g.absVariance > 0).sort(byVariance),
    byBrand: Array.from(byBrand.values()).sort(byAccuracy),
    byZone: Array.from(byZone.values()).sort(byAccuracy),
    byOperator: Array.from(byOperator.values()).sort((a, b) => b.lines - a.lines || a.key.localeCompare(b.key)),
  };
}
