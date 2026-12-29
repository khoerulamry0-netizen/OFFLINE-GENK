import { normalizeDateToDmy } from './calculations';

/** Placeholder for an empty cell in the inbound text lines (the parser drops empty cells). */
export const EMPTY_CELL = '?';
const filled = (value: string) => (value.trim() === EMPTY_CELL ? '' : value.trim());

/**
 * Expiry date of an import row. An empty cell uses the default the admin typed, otherwise it stays
 * empty: a date is never made up. "No Expired" or "-" means the item really has none.
 */
export function resolveImportExpiry(raw: string, defaultExpiry = ''): { expiredDate: string; error?: string } {
  const text = filled(raw) || defaultExpiry.trim();
  if (!text) return { expiredDate: '' };
  const expiredDate = normalizeDateToDmy(text);
  if (expiredDate === 'No Expired') return { expiredDate };
  const match = expiredDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (match) {
    const [, d, m, y] = match.map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCMonth() === m - 1 && date.getUTCDate() === d) return { expiredDate };
  }
  return { expiredDate: text, error: `ED "${text}" tidak terbaca. Pakai DD/MM/YYYY, atau "No Expired".` };
}

export const resolveImportLocation = (raw: string, defaultLocation = '') =>
  (filled(raw) || defaultLocation.trim()).toUpperCase();

/** Changes only the rack (column 8) of a "TKS" line, so condition, barcode, box and ED are kept. */
export function withImportLocation(line: string, location: string): string {
  const parts = line.split('\t');
  if (parts[0] !== 'TKS' || parts.length < 9) return line;
  parts[7] = location.trim().toUpperCase() || EMPTY_CELL;
  return parts.join('\t');
}
