import type { StockItem } from '../types';
import { isNoExpiryDate, normalizeDateToDmy } from './calculations';

export type EdStrategy = 'FEFO' | 'MIN_MONTHS' | 'MIN_DATE' | 'LEFO';

export interface EdRule {
  strategy: EdStrategy;
  minMonths?: number; // e.g. 6, 12, 18, 24 when strategy === 'MIN_MONTHS'
  minDateIso?: string; // YYYY-MM-DD when strategy === 'MIN_DATE'
  exactExpDmy?: string; // DD/MM/YYYY or 'No Expired' for exact batch selection
}

export interface CustomerEdProfile {
  id: string;
  type: 'CUSTOMER_ED_PROFILE';
  customerName: string;
  strategy: EdStrategy;
  minMonths?: number;
  minDateIso?: string;
  notes?: string;
  updatedAt: string;
  updatedBy?: string;
}

export interface AvailableEdBucket {
  expiredDate: string; // Normalized DD/MM/YYYY or 'No Expired'
  remainingMonths: number | null;
  availableQty: number;
  locationsCount: number;
}

export interface EdAllocationResult {
  ok: boolean;
  allocated: Array<{ stock: StockItem; qty: number }>;
  matchingAvailable: number;
  totalAvailableAllEd: number;
  alternativeEds: AvailableEdBucket[];
  reason?: string;
}

export const DEFAULT_ED_RULE: EdRule = { strategy: 'FEFO' };

export const SHELF_LIFE_PRESETS = [6, 12, 18, 24] as const;

export function isCustomerEdProfile(value: unknown): value is CustomerEdProfile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  return (
    r.type === 'CUSTOMER_ED_PROFILE' &&
    typeof r.id === 'string' &&
    typeof r.customerName === 'string' &&
    r.customerName.trim().length > 0 &&
    (r.strategy === 'FEFO' || r.strategy === 'MIN_MONTHS' || r.strategy === 'MIN_DATE' || r.strategy === 'LEFO')
  );
}

export function normalizeCustomerKey(name?: string): string {
  return (name || '')
    .trim()
    .toLowerCase()
    .replace(/^(?:pt|cv|ud|fa|pd)\.?\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function buildCustomerEdProfileDocId(customerName: string): string {
  const slug = normalizeCustomerKey(customerName)
    .replace(/\s+/g, '-')
    .slice(0, 48);
  let hash = 0;
  for (let i = 0; i < customerName.trim().toLowerCase().length; i++) {
    hash = ((hash << 5) - hash + customerName.trim().toLowerCase().charCodeAt(i)) | 0;
  }
  const suffix = Math.abs(hash).toString(36).slice(0, 5);
  return `cust_ed_${slug || 'customer'}_${suffix}`;
}

export function findCustomerEdProfile(
  customerName: string | undefined,
  profiles: CustomerEdProfile[]
): CustomerEdProfile | undefined {
  const raw = (customerName || '').trim().toLowerCase();
  if (!raw || profiles.length === 0) return undefined;

  // 1. Exact case-insensitive match
  const exact = profiles.find(p => p.customerName.trim().toLowerCase() === raw);
  if (exact) return exact;

  // 2. Normalized match (ignoring PT./CV. prefix and punctuation)
  const norm = normalizeCustomerKey(customerName);
  if (!norm) return undefined;
  return profiles.find(p => normalizeCustomerKey(p.customerName) === norm);
}

export function profileToEdRule(profile: CustomerEdProfile): EdRule {
  return {
    strategy: profile.strategy,
    minMonths: profile.strategy === 'MIN_MONTHS' ? profile.minMonths || 12 : undefined,
    minDateIso: profile.strategy === 'MIN_DATE' ? profile.minDateIso || undefined : undefined,
  };
}

/**
 * Parses DD/MM/YYYY or YYYY-MM-DD into UTC midnight timestamp (ms).
 * Returns null for 'No Expired' / blank / non-expiring items.
 */
export function parseExpiredDateToMs(expDate?: string | null): number | null {
  if (!expDate || isNoExpiryDate(expDate)) return null;
  const norm = normalizeDateToDmy(expDate);
  if (!norm || isNoExpiryDate(norm) || norm === 'No Expired' || norm === '--') return null;

  const dmy = norm.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    const y = Number(dmy[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return dt.getTime();
    }
    return null;
  }

  const iso = norm.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) {
    const y = Number(iso[1]);
    const m = Number(iso[2]);
    const d = Number(iso[3]);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return dt.getTime();
    }
  }
  return null;
}

export function dmyToIsoDate(dmy?: string): string {
  const norm = normalizeDateToDmy(dmy || '');
  const m = norm.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

export function isoToDmyDate(iso?: string): string {
  const m = (iso || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : (iso || '').trim();
}

export function getRemainingShelfMonths(expDate?: string | null, now: Date = new Date()): number | null {
  const ms = parseExpiredDateToMs(expDate);
  if (ms === null) return null;
  const exp = new Date(ms);
  const yearDiff = exp.getUTCFullYear() - now.getFullYear();
  const monthDiff = exp.getUTCMonth() - now.getMonth();
  const dayDiff = exp.getUTCDate() - now.getDate();
  let totalMonths = yearDiff * 12 + monthDiff;
  if (dayDiff < 0) totalMonths -= 1;
  return totalMonths;
}

export function formatRemainingMonthsLabel(expDate?: string | null, now: Date = new Date()): string {
  if (!expDate || isNoExpiryDate(expDate)) return 'Tanpa ED';
  const months = getRemainingShelfMonths(expDate, now);
  if (months === null) return '';
  if (months <= 0) return '< 1 bln';
  return `${months} bln`;
}

export function computeMinDateCutoffMs(rule: EdRule, now: Date = new Date()): number | null {
  if (rule.strategy === 'MIN_MONTHS' && rule.minMonths && rule.minMonths > 0) {
    const target = new Date(Date.UTC(now.getFullYear(), now.getMonth() + Math.floor(rule.minMonths), now.getDate()));
    return target.getTime();
  }
  if (rule.strategy === 'MIN_DATE' && rule.minDateIso) {
    return parseExpiredDateToMs(rule.minDateIso);
  }
  return null;
}

export function matchesEdRule(expDate: string | undefined | null, rule: EdRule, now: Date = new Date()): boolean {
  if (rule.exactExpDmy && rule.exactExpDmy.trim()) {
    const req = rule.exactExpDmy.trim();
    if (isNoExpiryDate(req)) return isNoExpiryDate(expDate);
    return normalizeDateToDmy(expDate || '') === normalizeDateToDmy(req);
  }

  const cutoffMs = computeMinDateCutoffMs(rule, now);
  if (cutoffMs === null) return true;

  // Non-expiring stock satisfies any minimum shelf-life requirement
  if (isNoExpiryDate(expDate)) return true;

  const expMs = parseExpiredDateToMs(expDate);
  if (expMs === null) return false;
  return expMs >= cutoffMs;
}

export function formatEdRuleBadge(rule: EdRule): string {
  if (rule.exactExpDmy && rule.exactExpDmy.trim()) {
    return isNoExpiryDate(rule.exactExpDmy)
      ? 'Khusus: Tanpa ED'
      : `Khusus ED: ${normalizeDateToDmy(rule.exactExpDmy)}`;
  }
  if (rule.strategy === 'MIN_MONTHS' && rule.minMonths) {
    return `FEFO ≥ ${rule.minMonths} Bln`;
  }
  if (rule.strategy === 'MIN_DATE' && rule.minDateIso) {
    return `FEFO ≥ ${isoToDmyDate(rule.minDateIso)}`;
  }
  if (rule.strategy === 'LEFO') {
    return 'ED Terpanjang (LEFO)';
  }
  return 'FEFO Standar';
}

export function sortStockByEdRule(
  stocks: StockItem[],
  rule: EdRule,
  getLocationRank?: (location: string) => number
): StockItem[] {
  const rankLoc = (a: StockItem, b: StockItem) => {
    if (getLocationRank) {
      const diff = getLocationRank(a.location) - getLocationRank(b.location);
      if (diff !== 0) return diff;
    }
    return (
      a.location.localeCompare(b.location, undefined, { numeric: true }) ||
      a.id.localeCompare(b.id)
    );
  };

  return [...stocks].sort((a, b) => {
    const msA = parseExpiredDateToMs(a.expiredDate);
    const msB = parseExpiredDateToMs(b.expiredDate);

    if (rule.strategy === 'LEFO' && !rule.exactExpDmy) {
      // Longest shelf life first: No Expired first, then largest timestamp descending
      const valA = msA === null ? Number.MAX_SAFE_INTEGER : msA;
      const valB = msB === null ? Number.MAX_SAFE_INTEGER : msB;
      if (valA !== valB) return valB - valA;
      return rankLoc(a, b);
    }

    // FEFO (also used after filtering MIN_MONTHS / MIN_DATE): earliest qualifying ED first, No Expired last
    const valA = msA === null ? Number.MAX_SAFE_INTEGER : msA;
    const valB = msB === null ? Number.MAX_SAFE_INTEGER : msB;
    if (valA !== valB) return valA - valB;
    return rankLoc(a, b);
  });
}

export function summarizeAvailableEds(
  candidates: StockItem[],
  now: Date = new Date()
): AvailableEdBucket[] {
  const map = new Map<string, { qty: number; locs: Set<string> }>();
  for (const item of candidates) {
    if (item.qty <= 0) continue;
    const key = isNoExpiryDate(item.expiredDate)
      ? 'No Expired'
      : normalizeDateToDmy(item.expiredDate) || item.expiredDate;
    const existing = map.get(key) || { qty: 0, locs: new Set<string>() };
    existing.qty += item.qty;
    existing.locs.add(item.location);
    map.set(key, existing);
  }

  return [...map.entries()]
    .map(([expiredDate, info]) => ({
      expiredDate,
      remainingMonths: getRemainingShelfMonths(expiredDate, now),
      availableQty: info.qty,
      locationsCount: info.locs.size,
    }))
    .sort((a, b) => {
      const msA = parseExpiredDateToMs(a.expiredDate) ?? Number.MAX_SAFE_INTEGER;
      const msB = parseExpiredDateToMs(b.expiredDate) ?? Number.MAX_SAFE_INTEGER;
      return msA - msB;
    });
}

/**
 * Allocates requested qty from pickable candidates honoring an EdRule.
 * Does NOT mutate input candidate objects (returns allocated entries pointing to original stocks;
 * caller can deduct quantities if allocating across multiple order lines).
 */
export function allocateStockWithEdRule(
  candidates: StockItem[],
  qty: number,
  rule: EdRule,
  options?: {
    now?: Date;
    getLocationRank?: (location: string) => number;
    mutatePool?: boolean;
  }
): EdAllocationResult {
  const now = options?.now ?? new Date();
  const nonEmpty = candidates.filter(s => s.qty > 0);
  const totalAvailableAllEd = nonEmpty.reduce((sum, s) => sum + s.qty, 0);
  const alternativeEds = summarizeAvailableEds(nonEmpty, now);

  const qualifying = sortStockByEdRule(
    nonEmpty.filter(s => matchesEdRule(s.expiredDate, rule, now)),
    rule,
    options?.getLocationRank
  );
  const matchingAvailable = qualifying.reduce((sum, s) => sum + s.qty, 0);

  if (matchingAvailable < qty) {
    const ruleLabel = formatEdRuleBadge(rule);
    const altSummary = alternativeEds
      .slice(0, 4)
      .map(
        b =>
          `${b.expiredDate}${b.remainingMonths !== null ? ` (${b.remainingMonths} bln)` : ''}: ${b.availableQty} pcs`
      )
      .join(', ');

    const reason =
      totalAvailableAllEd >= qty
        ? `Stok yang memenuhi syarat [${ruleLabel}] kurang: tersedia ${matchingAvailable} pcs, diminta ${qty} pcs. Total semua ED: ${totalAvailableAllEd} pcs (${altSummary}).`
        : `Stok bebas rak aktif kurang: tersedia ${totalAvailableAllEd} pcs${matchingAvailable !== totalAvailableAllEd ? ` (${matchingAvailable} pcs sesuai [${ruleLabel}])` : ''}, diminta ${qty} pcs.`;

    return {
      ok: false,
      allocated: [],
      matchingAvailable,
      totalAvailableAllEd,
      alternativeEds,
      reason,
    };
  }

  let left = qty;
  const allocated: Array<{ stock: StockItem; qty: number }> = [];
  for (const item of qualifying) {
    if (left <= 0) break;
    const take = Math.min(left, item.qty);
    allocated.push({ stock: { ...item }, qty: take });
    if (options?.mutatePool) {
      item.qty -= take;
    }
    left -= take;
  }

  return {
    ok: true,
    allocated,
    matchingAvailable,
    totalAvailableAllEd,
    alternativeEds,
  };
}

function excelSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 90000) return null;
  const epoch = Date.UTC(1899, 11, 30);
  const dt = new Date(epoch + Math.round(serial) * 86400000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses optional Excel columns "Min ED" (e.g. "12M", "18 bln", "01/06/2028", "LEFO")
 * and "Request ED" (e.g. "15/08/2028", "2028-08-15", "No Expired").
 */
export function parseExcelEdSpec(
  rawMinEd?: unknown,
  rawRequestEd?: unknown
): { rule?: EdRule; error?: string } {
  const reqStr =
    typeof rawRequestEd === 'number'
      ? excelSerialToIso(rawRequestEd) || String(rawRequestEd)
      : String(rawRequestEd ?? '').trim();

  if (reqStr) {
    if (isNoExpiryDate(reqStr)) {
      return { rule: { strategy: 'FEFO', exactExpDmy: 'No Expired' } };
    }
    const ms = parseExpiredDateToMs(reqStr);
    if (ms === null) {
      return {
        error: `Format Request ED "${reqStr}" tidak valid. Gunakan DD/MM/YYYY (mis. 15/08/2028) atau No Expired.`,
      };
    }
    return {
      rule: {
        strategy: 'FEFO',
        exactExpDmy: normalizeDateToDmy(reqStr),
      },
    };
  }

  const minStr =
    typeof rawMinEd === 'number'
      ? excelSerialToIso(rawMinEd) || String(rawMinEd)
      : String(rawMinEd ?? '').trim();

  if (!minStr) return {};

  if (/^(?:lefo|terpanjang|terbaru|longest|max)$/i.test(minStr)) {
    return { rule: { strategy: 'LEFO' } };
  }
  if (/^fefo$/i.test(minStr)) {
    return { rule: { strategy: 'FEFO' } };
  }

  const monthMatch = minStr.match(/^(?:>=?|≥)?\s*(\d{1,2})\s*(?:m|mo|mos|month|months|bln|bulan)$/i);
  if (monthMatch) {
    const months = Number(monthMatch[1]);
    if (months >= 1 && months <= 60) {
      return { rule: { strategy: 'MIN_MONTHS', minMonths: months } };
    }
  }

  const cleanDate = minStr.replace(/^(?:>=?|≥)\s*/, '').trim();
  const ms = parseExpiredDateToMs(cleanDate);
  if (ms !== null) {
    const dt = new Date(ms);
    const iso = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    return { rule: { strategy: 'MIN_DATE', minDateIso: iso } };
  }

  return {
    error: `Format Min ED "${minStr}" tidak valid. Gunakan mis. "12M", "18 bln", "01/06/2028", atau "LEFO".`,
  };
}
