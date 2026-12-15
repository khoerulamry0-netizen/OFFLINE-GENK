/**
 * Bulk copy for Inbound: rows pasted from Excel / Google Sheets (tab separated).
 * Returns header-keyed rows that go through the same column matching as the Excel upload.
 * - With a header row (any column names the upload understands): columns are matched by name.
 * - Without a header: 6+ columns follow the template order; fewer columns mean
 *   SKU ID, Qty, ED Barang, Kode Produksi, Lokasi Rak.
 */
export const INBOUND_TEMPLATE_COLUMNS = ['No PO / Surat Jalan', 'Supplier', 'Barcode', 'SKU ID', 'Nama Barang', 'Qty', 'Kondisi Barang', 'ED Barang', 'Kode Produksi', 'Jumlah Box', 'Lokasi Rak'];
export const INBOUND_SHORT_COLUMNS = ['SKU ID', 'Qty', 'ED Barang', 'Kode Produksi', 'Lokasi Rak'];

const clean = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const QTY_HEADERS = ['qty', 'quantity', 'jumlah', 'pcs', 'kuantitas', 'qtyditerima', 'qtyditerimapcs', 'totalqty', 'listquantity', 'stokmasuk'];
const ITEM_HEADERS = ['sku', 'skuid', 'barcode', 'namabarang', 'nama', 'kodebarang', 'kodesku', 'itemcode', 'productname', 'itemname'];

/** Header names people use for the production code ("Code Produksi", "Batch Code", "Lot"...) -> "Kode Produksi". */
export function isProductionCodeHeader(name: string): boolean {
  const key = clean(name);
  return /produksi|production|prodcode|kodeprod|codeprod|batch|^lot|nolot|lotno|lotnumber/.test(key) || key === 'pc';
}

function isHeaderRow(cells: string[]): boolean {
  const keys = cells.map(clean);
  return keys.some(k => QTY_HEADERS.includes(k)) && keys.some(k => ITEM_HEADERS.includes(k));
}

export function parseInboundPaste(text: string): Record<string, string>[] {
  const lines = String(text || '').replace(/\r/g, '').split('\n').filter(line => line.trim());
  if (!lines.length) return [];
  const separator = lines.some(line => line.includes('\t')) ? '\t' : lines.some(line => line.includes(';')) ? ';' : ',';
  const rows = lines.map(line => line.split(separator).map(cell => cell.trim()));
  const header = isHeaderRow(rows[0])
    ? rows.shift()!.map(name => (isProductionCodeHeader(name) ? 'Kode Produksi' : name))
    : rows[0].length >= 6 ? INBOUND_TEMPLATE_COLUMNS : INBOUND_SHORT_COLUMNS;
  return rows
    .filter(cells => cells.some(Boolean))
    .map(cells => Object.fromEntries(header.map((name, index) => [name || `Kolom ${index + 1}`, cells[index] ?? ''])));
}
