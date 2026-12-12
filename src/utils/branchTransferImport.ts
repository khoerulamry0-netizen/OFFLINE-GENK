import { normalizeDateToDmy, normalizeProductionCode } from './calculations';

export interface BranchStockRow { document_id: string; payload: any }
export interface BranchTransferLine { stock_id: string; qty: number }
export interface BranchImportRow { rowNo: number; sku: string; location: string; ed: string; pc: string; qty: number | null }

/** Server accepts at most this many lines per branch transfer. */
export const BRANCH_TRANSFER_MAX_LINES = 100;

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES = {
  sku: ['skuid', 'sku', 'kodesku', 'kodebarang', 'kodeproduk', 'itemcode'],
  qty: ['qty', 'qtypcs', 'jumlah', 'jumlahpcs', 'qtytransfer', 'quantity'],
  location: ['lokasi', 'lokasiasal', 'lokasiasalopsional', 'lokasiopsional', 'location', 'rak', 'lokasirak'],
  ed: ['ed', 'expired', 'expireddate', 'tanggalexpired', 'edopsional', 'kedaluwarsa'],
  pc: ['kodeproduksi', 'kodeproduksiopsional', 'productioncode', 'pc'],
};

/** Finds the header row (first 15 rows) and turns the rows under it into import rows. */
export function parseBranchTransferSheet(matrix: unknown[][]): { rows: BranchImportRow[]; error?: string } {
  for (let h = 0; h < Math.min(15, matrix.length); h++) {
    const header = (matrix[h] || []).map(norm);
    const col = (names: string[]) => header.findIndex(c => names.includes(c));
    const sku = col(ALIASES.sku), qty = col(ALIASES.qty);
    if (sku < 0 || qty < 0) continue;
    const location = col(ALIASES.location), ed = col(ALIASES.ed), pc = col(ALIASES.pc);
    const cell = (row: unknown[], i: number) => (i < 0 ? '' : String(row[i] ?? '').trim());
    const rows: BranchImportRow[] = [];
    for (let r = h + 1; r < matrix.length; r++) {
      const row = matrix[r] || [];
      const skuText = cell(row, sku);
      if (!skuText) continue;
      const qtyText = cell(row, qty).replace(/[.,](?=\d{3}\b)/g, '');
      rows.push({
        rowNo: r + 1,
        sku: skuText.toUpperCase(),
        location: cell(row, location).toUpperCase(),
        ed: cell(row, ed),
        pc: normalizeProductionCode(cell(row, pc)),
        qty: /^\d+$/.test(qtyText) ? Number(qtyText) : null,
      });
    }
    return { rows };
  }
  return { rows: [], error: 'Judul kolom tidak ditemukan. Minimal harus ada kolom "SKU ID" dan "Qty".' };
}

/**
 * Text copied from Excel / Google Sheets (tab separated; ";" or "," also accepted). A header row is optional:
 * without one the columns are read as SKU ID, Qty, Lokasi Asal, ED, Kode Produksi.
 */
export function parseBranchTransferPaste(text: string): { rows: BranchImportRow[]; error?: string } {
  const matrix = text.split(/\r?\n/).filter(line => line.trim()).map(line =>
    (line.includes('\t') ? line.split('\t') : line.includes(';') ? line.split(';') : line.split(',')).map(cell => cell.trim()));
  if (!matrix.length) return { rows: [], error: 'Belum ada data yang ditempel.' };
  const withHeader = parseBranchTransferSheet(matrix);
  if (!withHeader.error) return withHeader;
  const parsed = parseBranchTransferSheet([['SKU ID', 'Qty', 'Lokasi Asal', 'ED', 'Kode Produksi'], ...matrix]);
  return { rows: parsed.rows.map(r => ({ ...r, rowNo: r.rowNo - 1 })) };
}

const edSortKey = (ed: string) => {
  const dmy = normalizeDateToDmy(ed);
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dmy || '');
  return m ? Number(m[3] + m[2] + m[1]) : 99999999; // no expiry last
};

/**
 * Turns import rows into transfer lines against this branch's stock. A row with a location/ED/kode produksi
 * uses only matching lots; otherwise it is allocated earliest-expiry first across lots. A row that does not
 * fit the remaining stock is rejected whole (never half-filled). Existing lines in the form are respected.
 */
export function planBranchTransferLines(
  rows: BranchImportRow[],
  stocks: BranchStockRow[],
  existing: BranchTransferLine[]
): { lines: BranchTransferLine[]; errors: string[]; addedRows: number } {
  const used = new Map<string, number>();
  for (const l of existing) used.set(l.stock_id, (used.get(l.stock_id) || 0) + l.qty);
  const errors: string[] = [];
  let addedRows = 0;
  for (const row of rows) {
    const label = 'Baris ' + row.rowNo + ' (' + row.sku + ')';
    if (row.qty === null || row.qty <= 0) { errors.push(label + ': Qty harus bilangan bulat lebih dari 0.'); continue; }
    const wantEd = row.ed ? normalizeDateToDmy(row.ed) : '';
    const candidates = stocks.filter(s => {
      const p = s.payload || {};
      if (String(p.skuId || '').trim().toUpperCase() !== row.sku) return false;
      if (row.location && String(p.location || '').trim().toUpperCase() !== row.location) return false;
      if (wantEd && normalizeDateToDmy(p.expiredDate) !== wantEd) return false;
      if (row.pc && normalizeProductionCode(p.productionCode) !== row.pc) return false;
      return true;
    }).sort((a, b) => edSortKey(a.payload.expiredDate) - edSortKey(b.payload.expiredDate) || String(a.payload.location).localeCompare(String(b.payload.location)));
    if (!candidates.length) { errors.push(label + ': stok tidak ditemukan di cabang ini' + (row.location ? ' pada lokasi ' + row.location : '') + '.'); continue; }
    const free = (s: BranchStockRow) => Math.max(0, Number(s.payload.qty) - (used.get(s.document_id) || 0));
    const available = candidates.reduce((n, s) => n + free(s), 0);
    if (available < row.qty) { errors.push(label + ': diminta ' + row.qty + ' pcs, tersedia ' + available + ' pcs.'); continue; }
    let rest = row.qty;
    for (const s of candidates) {
      if (rest <= 0) break;
      const take = Math.min(rest, free(s));
      if (take <= 0) continue;
      used.set(s.document_id, (used.get(s.document_id) || 0) + take);
      rest -= take;
    }
    addedRows += 1;
  }
  const lines = [...used.entries()].filter(([, qty]) => qty > 0).map(([stock_id, qty]) => ({ stock_id, qty }));
  if (lines.length > BRANCH_TRANSFER_MAX_LINES) errors.push('Satu transfer cabang maksimal ' + BRANCH_TRANSFER_MAX_LINES + ' baris lot (hasil impor: ' + lines.length + '). Pecah file menjadi beberapa transfer.');
  return { lines, errors, addedRows };
}
