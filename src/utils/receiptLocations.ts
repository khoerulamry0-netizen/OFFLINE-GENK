import { getCanonicalStockId, isStockPickable } from './calculations';

type StockRow = { payload: any };
const clean = (value: unknown) => String(value ?? '').trim().toUpperCase();
/** Temporary areas and hold racks are never a good place to suggest for sellable stock. */
const UNSUITABLE = /TRANSIT|INBOUND|KARANTINA|QUARANTINE|DAMAGE|RUSAK|EXPIRED|HOLD/;

/** Racks in use at the destination, the one with the most stock lines first. Receipts always land in WH-CENTRAL. */
function usableRows(stocks: StockRow[]) {
  return stocks.map(s => s.payload).filter(p => p && Number(p.qty) > 0 && clean(p.location) && !UNSUITABLE.test(clean(p.location))
    && (!p.warehouseId || p.warehouseId === 'WH-CENTRAL')
    && isStockPickable({ expiredDate: p.expiredDate || '', status: p.status, location: p.location }));
}
const ranked = (rows: any[], weight: (row: any) => number) => {
  const total = new Map<string, number>();
  for (const row of rows) total.set(clean(row.location), (total.get(clean(row.location)) || 0) + weight(row));
  return [...total].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
export const receiptLocationOptions = (stocks: StockRow[]) => ranked(usableRows(stocks), () => 1).map(([location]) => location);

/**
 * One suggestion per received item: the rack with the same lot, else the rack holding most of that SKU,
 * else the branch's main location when at least half of its stock lines are there. '' = no basis to suggest.
 */
export function recommendReceiptLocations(items: Array<{ stock: any }>, stocks: StockRow[]): string[] {
  const rows = usableRows(stocks);
  const [main] = ranked(rows, () => 1);
  const fallback = main && main[1] * 2 >= rows.length ? main[0] : '';
  const lot = (p: any) => getCanonicalStockId(p.skuId, p.expiredDate, 'X', 'WH-CENTRAL', p.productionCode);
  return items.map(({ stock }) => {
    const same = rows.filter(p => clean(p.skuId) === clean(stock?.skuId));
    const sameLot = same.filter(p => lot(p) === lot(stock));
    return ranked(sameLot.length ? sameLot : same, p => Number(p.qty))[0]?.[0] || fallback;
  });
}
