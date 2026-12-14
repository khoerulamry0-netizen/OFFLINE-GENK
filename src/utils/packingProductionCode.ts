import type { OutboundItem } from '../types';
import { normalizeProductionCode } from './calculations';

/** Input the packer types/scans for a lot that has no production code. */
export const NO_PRODUCTION_CODE_INPUT = '-';

/** True when at least one of these order rows carries a production code, so packing must verify it. */
export function needsProductionCode(items: Pick<OutboundItem, 'productionCode'>[]): boolean {
  return items.some(item => normalizeProductionCode(item.productionCode) !== '');
}

/**
 * Rows whose production code equals the scanned/typed code (case and spacing ignored).
 * "-" selects the rows without a production code.
 */
export function rowsForProductionCode<T extends Pick<OutboundItem, 'productionCode'>>(items: T[], scanned: string): T[] {
  const input = normalizeProductionCode(scanned);
  if (!input) return [];
  const wanted = input === NO_PRODUCTION_CODE_INPUT ? '' : input;
  return items.filter(item => normalizeProductionCode(item.productionCode) === wanted);
}

/** Distinct production codes among the rows (empty string = rows without a code). */
export function productionCodeGroups<T extends Pick<OutboundItem, 'productionCode'>>(items: T[]): { code: string; items: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const code = normalizeProductionCode(item.productionCode);
    groups.set(code, [...(groups.get(code) || []), item]);
  }
  return Array.from(groups, ([code, rows]) => ({ code, items: rows }));
}

/**
 * Manual qty / "validate all" shortcut: the packer types every production code of the SKU found on the
 * packaging (comma separated). Passes only when the typed set equals the order's codes exactly.
 */
export function checkTypedProductionCodes(items: Pick<OutboundItem, 'productionCode'>[], typed: string): { ok: boolean; missing: number; extra: string[] } {
  const required = new Set(items.map(item => normalizeProductionCode(item.productionCode)).filter(Boolean));
  const given = new Set(String(typed || '').split(/[,;\n]/).map(code => normalizeProductionCode(code)).filter(code => code && code !== NO_PRODUCTION_CODE_INPUT));
  const missing = [...required].filter(code => !given.has(code)).length;
  const extra = [...given].filter(code => !required.has(code));
  return { ok: required.size > 0 && missing === 0 && extra.length === 0, missing, extra };
}
