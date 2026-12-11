import * as XLSX from 'xlsx';
import type { CatalogItem, InboundReceiptItem } from '../types';
import { getGrnLetterhead, grnLetterheadDetailLines } from './grnLetterhead';

export const UNRECEIVED_REMARK = 'Sku Tidak kami Terima Actual Barangnya';

export const GRN_UOM_OPTIONS = ['PCS', 'BOX', 'CTN', 'PACK', 'BTL', 'TUBE', 'JAR', 'SET', 'UNIT'] as const;

export const GRN_VEHICLE_TYPES = [
  'Grand Max',
  'Blind Van',
  'L300',
  'Pick Up',
  'CDE (Engkel)',
  'CDD (Double)',
  'Fuso',
  'Wingbox',
  'Motor / Kurir',
] as const;

export interface GrnHeaderMetadata {
  grnNo: string;
  grnDate: string; // YYYY-MM-DD
  customerName: string;
  supplierName: string;
  dnNumber: string;
  batchNumber: string;
  vehicleNo: string;
  vehicleType: string;
  receivedBy: string;
  checkedBy: string;
  approvedBy: string;
  partialPartNumber?: number;
  isPartialReceipt?: boolean;
}

export interface GrnRowDraft {
  id: string;
  sourceItemId?: string;
  isSplitRow?: boolean;
  skuId: string;
  skuName: string;
  brand: string;
  barcode: string;
  uom: string;
  listQty: number;
  actualQty: number;
  damageQty: number;
  boxNumber: string;
  expIso: string;
  productionCode?: string;
  location: string;
  remarks: string;
}

export interface GrnRowMetrics {
  listQty: number;
  actualQty: number;
  discrepancy: number;
  damageQty: number;
  acceptedQty: number;
}

export interface GrnSummary {
  totalListQty: number;
  totalActualQty: number;
  totalDiscrepancy: number;
  totalDamageQty: number;
  totalAcceptedQty: number;
  rowCount: number;
  receivedRowCount: number;
  unreceivedRowCount: number;
}

export interface GrnDocument {
  key: string;
  header: GrnHeaderMetadata;
  rows: InboundReceiptItem[];
  summary: GrnSummary;
  status: 'OUTSTANDING' | 'RECEIVED' | 'PUTAWAY' | 'QC_HOLD' | 'MIXED';
  pendingPutawayCount: number;
  putawayDoneCount: number;
  qcHoldCount: number;
}

const INDONESIAN_MONTHS = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

export function formatGrnIndonesianDate(dateStr?: string): string {
  const clean = (dateStr || '').trim();
  if (!clean) {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')} ${INDONESIAN_MONTHS[now.getMonth()]} ${now.getFullYear()}`;
  }
  const iso = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const mIdx = Number(iso[2]) - 1;
    return `${iso[3]} ${INDONESIAN_MONTHS[mIdx] || iso[2]} ${iso[1]}`;
  }
  const dmy = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const mIdx = Number(dmy[2]) - 1;
    return `${dmy[1].padStart(2, '0')} ${INDONESIAN_MONTHS[mIdx] || dmy[2]} ${dmy[3]}`;
  }
  return clean;
}

export function normalizeCustomerShortLabel(rawCustomer?: string): string {
  const clean = (rawCustomer || '').trim();
  if (!clean) return 'BASKIT';
  if (/baskit/i.test(clean)) return 'BASKIT';
  const stripped = clean
    .replace(/^(?:PT|CV|UD|FA|PD)\.?\s+/i, '')
    .trim();
  return stripped || clean;
}

function customerCodeForGrnNo(customerName?: string): string {
  const short = normalizeCustomerShortLabel(customerName);
  const firstWord = short.split(/\s+/)[0] || 'CUST';
  return firstWord.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 12) || 'CUST';
}

export function generateGrnNumber(
  customerName: string,
  dateIso: string,
  existingGrnNos: string[] = [],
  warehouseCode = 'WH-TGR'
): string {
  const cleanIso = /^\d{4}-\d{2}-\d{2}$/.test(dateIso)
    ? dateIso
    : new Date().toISOString().slice(0, 10);
  const [yyyy, mm, dd] = cleanIso.split('-');
  const custCode = customerCodeForGrnNo(customerName);
  const cleanWh = (warehouseCode || 'WH-TGR').toUpperCase().replace(/[^A-Z0-9-]+/g, '') || 'WH-TGR';
  const prefix = `GRN/OD/${cleanWh}-${custCode}-${dd}-${mm}-${yyyy}/`;

  let maxSeq = 0;
  for (const existing of existingGrnNos) {
    if (!existing) continue;
    if (existing.toUpperCase().startsWith(prefix.toUpperCase())) {
      const tail = existing.slice(prefix.length).trim();
      const num = parseInt(tail, 10);
      if (Number.isFinite(num) && num > maxSeq) maxSeq = num;
    }
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`;
}

export function calcGrnRowMetrics(input: {
  listQty?: number;
  actualQty?: number;
  damageQty?: number;
}): GrnRowMetrics {
  const listQty = Math.max(0, Math.floor(Number(input.listQty) || 0));
  const rawActual = Math.max(0, Math.floor(Number(input.actualQty) || 0));
  const damageQty = Math.max(0, Math.floor(Number(input.damageQty) || 0));
  // Damaged items are still physically received, so Actual Qty is always at least Damage Qty
  const actualQty = Math.max(rawActual, damageQty);
  const acceptedQty = Math.max(0, actualQty - damageQty);
  const discrepancy = actualQty - listQty;
  return { listQty, actualQty, discrepancy, damageQty, acceptedQty };
}

export function calcGrnSummary(
  rows: Array<{ listQty?: number; actualQty?: number; damageQty?: number }>
): GrnSummary {
  let totalListQty = 0;
  let totalActualQty = 0;
  let totalDiscrepancy = 0;
  let totalDamageQty = 0;
  let totalAcceptedQty = 0;
  let receivedRowCount = 0;
  let unreceivedRowCount = 0;

  for (const row of rows) {
    const m = calcGrnRowMetrics(row);
    totalListQty += m.listQty;
    totalActualQty += m.actualQty;
    totalDiscrepancy += m.discrepancy;
    totalDamageQty += m.damageQty;
    totalAcceptedQty += m.acceptedQty;
    if (m.actualQty > 0) receivedRowCount++;
    else unreceivedRowCount++;
  }

  return {
    totalListQty,
    totalActualQty,
    totalDiscrepancy,
    totalDamageQty,
    totalAcceptedQty,
    rowCount: rows.length,
    receivedRowCount,
    unreceivedRowCount,
  };
}

export function extractReceiptRowMetrics(item: InboundReceiptItem): GrnRowMetrics {
  const listQty = Math.max(0, Math.floor(Number(item.expectedQty ?? item.receivedQty) || 0));
  if (item.status === 'OUTSTANDING') {
    return { listQty, actualQty: 0, discrepancy: -listQty, damageQty: 0, acceptedQty: 0 };
  }
  const damageQty = Math.max(0, Math.floor(Number(item.damageQty) || 0));
  const acceptedQty =
    item.acceptedQty !== undefined && Number.isFinite(item.acceptedQty)
      ? Math.max(0, Math.floor(item.acceptedQty))
      : Math.max(0, Math.floor(Number(item.receivedQty) || 0));
  const actualQty =
    item.actualQty !== undefined && Number.isFinite(item.actualQty)
      ? Math.max(0, Math.floor(item.actualQty))
      : acceptedQty + damageQty;
  const discrepancy =
    item.discrepancy !== undefined && Number.isFinite(item.discrepancy)
      ? Math.floor(item.discrepancy)
      : actualQty - listQty;
  return { listQty, actualQty, discrepancy, damageQty, acceptedQty };
}

export function nextBoxNumber(rows: Array<{ boxNumber?: string }>): string {
  let maxNum = 0;
  for (const r of rows) {
    const val = (r.boxNumber || '').trim();
    if (/^\d+$/.test(val)) {
      const n = Number(val);
      if (n > maxNum) maxNum = n;
    }
  }
  return String(maxNum + 1);
}

/**
 * Splits a single GRN SKU row into multiple box rows (e.g. Box 2, Box 3, Box 4...).
 * Automatically assigns sequential box numbers and carries remaining list qty cleanly.
 */
export function splitGrnRow(
  rows: GrnRowDraft[],
  targetRowId: string,
  newId: string
): GrnRowDraft[] {
  const idx = rows.findIndex(r => r.id === targetRowId);
  if (idx === -1) return rows;

  const parent = rows[idx];
  const updated = rows.map(r => ({ ...r }));

  // Ensure the parent row has a box number if currently empty or "0"
  const parentBox = (parent.boxNumber || '').trim();
  if (!parentBox || parentBox === '0') {
    updated[idx].boxNumber = nextBoxNumber(updated);
  }
  const childBox = nextBoxNumber(updated);

  // If operator already entered a partial actualQty on parent (< listQty), split the remainder into the new box row
  const parentMetrics = calcGrnRowMetrics(updated[idx]);
  let childListQty = 0;
  if (parentMetrics.actualQty > 0 && parentMetrics.actualQty < parentMetrics.listQty) {
    childListQty = parentMetrics.listQty - parentMetrics.actualQty;
    updated[idx].listQty = parentMetrics.actualQty;
  }

  const splitRow: GrnRowDraft = {
    id: newId,
    sourceItemId: parent.sourceItemId || parent.id,
    isSplitRow: true,
    skuId: parent.skuId,
    skuName: parent.skuName,
    brand: parent.brand,
    barcode: parent.barcode,
    uom: parent.uom || 'PCS',
    listQty: childListQty,
    actualQty: 0,
    damageQty: 0,
    boxNumber: childBox,
    expIso: parent.expIso,
    productionCode: parent.productionCode || '',
    location: parent.location,
    remarks: '',
  };

  updated.splice(idx + 1, 0, splitRow);
  return updated;
}

export function buildGrnDocumentsFromHistory(items: InboundReceiptItem[]): GrnDocument[] {
  const map = new Map<string, InboundReceiptItem[]>();
  for (const item of items) {
    const key = (item.grnNo || '').trim() || `PO::${item.poNumber}::${item.receivedDate}`;
    const list = map.get(key) || [];
    list.push(item);
    map.set(key, list);
  }

  const docs: GrnDocument[] = [];
  for (const [key, group] of map.entries()) {
    const sorted = [...group].sort((a, b) => {
      const loA = a.lineOrder ?? Number.MAX_SAFE_INTEGER;
      const loB = b.lineOrder ?? Number.MAX_SAFE_INTEGER;
      if (loA !== loB) return loA - loB;
      return a.id.localeCompare(b.id);
    });
    const first = sorted[0];
    const metricsList = sorted.map(extractReceiptRowMetrics);
    const summary: GrnSummary = {
      totalListQty: metricsList.reduce((s, m) => s + m.listQty, 0),
      totalActualQty: metricsList.reduce((s, m) => s + m.actualQty, 0),
      totalDiscrepancy: metricsList.reduce((s, m) => s + m.discrepancy, 0),
      totalDamageQty: metricsList.reduce((s, m) => s + m.damageQty, 0),
      totalAcceptedQty: metricsList.reduce((s, m) => s + m.acceptedQty, 0),
      rowCount: sorted.length,
      receivedRowCount: metricsList.filter(m => m.actualQty > 0).length,
      unreceivedRowCount: metricsList.filter(m => m.actualQty === 0).length,
    };

    const statuses = new Set(sorted.map(i => i.status));
    const status: GrnDocument['status'] =
      statuses.size === 1 ? sorted[0].status : 'MIXED';

    docs.push({
      key,
      header: {
        grnNo: first.grnNo || `GRN-${first.poNumber}`,
        grnDate: first.grnDate || first.receivedDate || new Date().toISOString().slice(0, 10),
        customerName: first.customerName || normalizeCustomerShortLabel(first.supplierName),
        supplierName: first.supplierName || '-',
        dnNumber: first.poNumber,
        batchNumber: first.batchNumber || '',
        vehicleNo: first.vehicleNo || '-',
        vehicleType: first.vehicleType || '-',
        receivedBy: first.receivedBy || first.operator || '-',
        checkedBy: first.checkedBy || '',
        approvedBy: first.approvedBy || '',
        partialPartNumber: first.partialPartNumber,
        isPartialReceipt: first.isPartialReceipt,
      },
      rows: sorted,
      summary,
      status,
      pendingPutawayCount: sorted.filter(i => i.status === 'RECEIVED').length,
      putawayDoneCount: sorted.filter(i => i.status === 'PUTAWAY').length,
      qcHoldCount: sorted.filter(i => i.status === 'QC_HOLD').length,
    });
  }

  docs.sort((a, b) => {
    const dateA = a.rows[0]?.checkedAt || a.header.grnDate || '';
    const dateB = b.rows[0]?.checkedAt || b.header.grnDate || '';
    return dateB.localeCompare(dateA);
  });

  return docs;
}

export function exportGrnToExcel(doc: GrnDocument): void {
  const letterhead = getGrnLetterhead();
  const aoa: Array<Array<string | number>> = [
    [letterhead.companyName],
    ...grnLetterheadDetailLines(letterhead).map(line => [line]),
    [],
    ['Date', formatGrnIndonesianDate(doc.header.grnDate), '', 'GRN No', doc.header.grnNo],
    ['Customer Name', doc.header.customerName || '-'],
    [
      'DN Number',
      `${doc.header.dnNumber || '-'}${
        doc.header.partialPartNumber && (doc.header.partialPartNumber > 1 || doc.header.isPartialReceipt)
          ? ` (Part ${doc.header.partialPartNumber})`
          : ''
      }`,
    ],
    ['Supplier', doc.header.supplierName || '-'],
    ['Vehicle No.', doc.header.vehicleNo || '-'],
    ['Vehicle Type', doc.header.vehicleType || '-'],
    [],
    [
      'No',
      'BRAND',
      'SKU / Item Name',
      'UOM',
      'List Quantity',
      'Actual Qty.',
      'Discrepancy',
      'Damage Qty.',
      'Accepted Qty.',
      'Box',
      'Remarks',
    ],
  ];

  doc.rows.forEach((item, index) => {
    const m = extractReceiptRowMetrics(item);
    const boxLabel =
      item.boxNumber !== undefined && item.boxNumber !== ''
        ? item.boxNumber
        : item.boxCount !== undefined
          ? String(item.boxCount)
          : '0';
    aoa.push([
      index + 1,
      item.brand || (item.skuName.split(/\s+/)[0] || '').toUpperCase(),
      item.skuName,
      item.uom || 'PCS',
      m.listQty,
      m.actualQty,
      m.discrepancy,
      m.damageQty,
      m.acceptedQty,
      boxLabel,
      item.remarks || (m.actualQty === 0 ? UNRECEIVED_REMARK : ''),
    ]);
  });

  aoa.push([
    '',
    '',
    'TOTAL',
    '',
    doc.summary.totalListQty,
    doc.summary.totalActualQty,
    doc.summary.totalDiscrepancy,
    doc.summary.totalDamageQty,
    doc.summary.totalAcceptedQty,
    '',
    '',
  ]);

  aoa.push([]);
  aoa.push(['Summary']);
  aoa.push(['Total List Qty', doc.summary.totalListQty]);
  aoa.push(['Total Items (Actual)', doc.summary.totalActualQty]);
  aoa.push(['Discrepancy', doc.summary.totalDiscrepancy]);
  aoa.push(['Total Accepted', doc.summary.totalAcceptedQty]);
  aoa.push(['Damaged Condition', doc.summary.totalDamageQty]);
  aoa.push([]);
  aoa.push([
    'Received By:',
    doc.header.receivedBy || '',
    '',
    'Checked By:',
    doc.header.checkedBy || '',
    '',
    'Approved By:',
    doc.header.approvedBy || '',
  ]);

  const worksheet = XLSX.utils.aoa_to_sheet(aoa);
  worksheet['!cols'] = [
    { wch: 5 },  // No
    { wch: 16 }, // BRAND
    { wch: 44 }, // SKU / Item Name
    { wch: 8 },  // UOM
    { wch: 14 }, // List Quantity
    { wch: 13 }, // Actual Qty.
    { wch: 13 }, // Discrepancy
    { wch: 13 }, // Damage Qty.
    { wch: 14 }, // Accepted Qty.
    { wch: 8 },  // Box
    { wch: 34 }, // Remarks
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'GRN');
  const safeGrn = (doc.header.grnNo || doc.header.dnNumber || 'GRN').replace(/[^A-Za-z0-9._-]+/g, '_');
  XLSX.writeFile(workbook, `${safeGrn}.xlsx`);
}

export function findCatalogBarcodeConflict(
  barcode: string | undefined,
  currentSkuId: string,
  catalog: CatalogItem[]
): CatalogItem | undefined {
  const cleanBarcode = (barcode || '').trim().toUpperCase();
  if (!cleanBarcode || cleanBarcode === '-') return undefined;
  const cleanSku = (currentSkuId || '').trim().toUpperCase();
  return catalog.find(item => {
    const itemBarcode = (item.barcode || '').trim().toUpperCase();
    const itemSku = (item.skuId || item.sku || '').trim().toUpperCase();
    return Boolean(itemBarcode) && itemBarcode === cleanBarcode && itemSku !== cleanSku;
  });
}

export function planCatalogBarcodeUpdates(
  receipts: Array<Pick<InboundReceiptItem, 'skuId' | 'barcode'>>,
  catalog: CatalogItem[],
  allowOverwriteExisting = false
): CatalogItem[] {
  const catalogBySku = new Map<string, CatalogItem>();
  const barcodeOwner = new Map<string, string>();
  for (const item of catalog) {
    const sku = (item.skuId || item.sku || '').trim().toUpperCase();
    if (!sku) continue;
    catalogBySku.set(sku, item);
    const bc = (item.barcode || '').trim().toUpperCase();
    if (bc && bc !== '-') barcodeOwner.set(bc, sku);
  }

  const planned = new Map<string, CatalogItem>();
  for (const receipt of receipts) {
    const sku = (receipt.skuId || '').trim().toUpperCase();
    const cleanBarcode = (receipt.barcode || '').trim();
    if (!sku || !cleanBarcode || cleanBarcode === '-') continue;

    const existing = catalogBySku.get(sku);
    if (!existing) continue;

    const upperBarcode = cleanBarcode.toUpperCase();
    const owner = barcodeOwner.get(upperBarcode);
    if (owner && owner !== sku) continue; // Never create duplicate barcode across two different SKUs

    const existingBarcode = (existing.barcode || '').trim();
    const hasExistingBarcode = Boolean(existingBarcode && existingBarcode !== '-');
    if (hasExistingBarcode && existingBarcode.toUpperCase() === upperBarcode) continue;
    if (hasExistingBarcode && !allowOverwriteExisting) continue;

    const updated: CatalogItem = { ...existing, barcode: cleanBarcode };
    planned.set(sku, updated);
    barcodeOwner.set(upperBarcode, sku);
  }

  return [...planned.values()];
}

export function extractIsoDate(raw?: string | null): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  const iso = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return '';
}

export function resolveInboundItemDateIso(
  item: Pick<InboundReceiptItem, 'grnDate' | 'receivedDate' | 'checkedAt' | 'putawayAt'>
): string {
  return (
    extractIsoDate(item.grnDate) ||
    extractIsoDate(item.receivedDate) ||
    extractIsoDate(item.checkedAt) ||
    extractIsoDate(item.putawayAt)
  );
}

export function isInboundDateInRange(
  dateStr?: string | null,
  startDate?: string | null,
  endDate?: string | null
): boolean {
  const start = extractIsoDate(startDate);
  const end = extractIsoDate(endDate);
  if (!start && !end) return true;
  const target = extractIsoDate(dateStr);
  if (!target) return false;
  if (start && target < start) return false;
  if (end && target > end) return false;
  return true;
}

export function selectInboundHistoryExportItems(
  filteredItems: InboundReceiptItem[],
  selectedIds?: Iterable<string>
): InboundReceiptItem[] {
  const selectedSet = selectedIds ? new Set(selectedIds) : null;
  if (selectedSet && selectedSet.size > 0) {
    const picked = filteredItems.filter(item => selectedSet.has(item.id));
    if (picked.length > 0) return picked;
  }
  return filteredItems;
}

export function buildInboundHistoryExportRows(
  items: InboundReceiptItem[]
): Array<Record<string, string | number>> {
  return items.map((item, idx) => {
    const m = extractReceiptRowMetrics(item);
    const resolvedLocation =
      m.acceptedQty > 0
        ? item.targetLocation || '-'
        : m.damageQty > 0
          ? item.damageLocation || 'KARANTINA'
          : '-';
    return {
      No: idx + 1,
      'GRN No': item.grnNo || '-',
      'DN Number / PO': item.poNumber,
      Part: item.partialPartNumber ? `Part ${item.partialPartNumber}` : '-',
      Tanggal: resolveInboundItemDateIso(item) || item.grnDate || item.receivedDate || '-',
      Customer: item.customerName || '-',
      Supplier: item.supplierName,
      Brand: item.brand || '-',
      'SKU ID': item.skuId,
      'SKU / Item Name': item.skuName,
      UOM: item.uom || 'PCS',
      'List Quantity': m.listQty,
      'Actual Qty': m.actualQty,
      Discrepancy: m.discrepancy,
      'Damage Qty': m.damageQty,
      'Accepted Qty': m.acceptedQty,
      Box: item.boxNumber || item.boxCount || 0,
      'Lokasi Rak': resolvedLocation,
      'Expired Date': item.expiredDate,
      'Kode Produksi': item.productionCode || '',
      'Vehicle No': item.vehicleNo || '-',
      'Vehicle Type': item.vehicleType || '-',
      Status:
        item.status === 'OUTSTANDING'
          ? 'Surat Jalan / ASN'
          : item.status === 'PUTAWAY'
            ? 'GRN Selesai (Putaway)'
            : item.status === 'RECEIVED'
              ? 'Siap Putaway'
              : 'QC Hold',
      'Received By': item.receivedBy || item.operator,
      'Checked By': item.checkedBy || '-',
      'Approved By': item.approvedBy || '-',
      Remarks: item.remarks || item.notes || '-',
    };
  });
}

export const INBOUND_HISTORY_EXPORT_COL_WIDTHS: Array<{ wch: number }> = [
  { wch: 5 },  // No
  { wch: 28 }, // GRN No
  { wch: 20 }, // DN Number / PO
  { wch: 9 },  // Part
  { wch: 13 }, // Tanggal
  { wch: 18 }, // Customer
  { wch: 24 }, // Supplier
  { wch: 16 }, // Brand
  { wch: 15 }, // SKU ID
  { wch: 36 }, // SKU / Item Name
  { wch: 8 },  // UOM
  { wch: 14 }, // List Quantity
  { wch: 12 }, // Actual Qty
  { wch: 12 }, // Discrepancy
  { wch: 12 }, // Damage Qty
  { wch: 13 }, // Accepted Qty
  { wch: 8 },  // Box
  { wch: 14 }, // Lokasi Rak
  { wch: 14 }, // Expired Date
  { wch: 16 }, // Kode Produksi
  { wch: 14 }, // Vehicle No
  { wch: 14 }, // Vehicle Type
  { wch: 22 }, // Status
  { wch: 18 }, // Received By
  { wch: 18 }, // Checked By
  { wch: 18 }, // Approved By
  { wch: 32 }, // Remarks
];

export function buildInboundHistoryExportFilename(
  startDate?: string | null,
  endDate?: string | null,
  fallbackDateIso?: string
): string {
  const start = extractIsoDate(startDate);
  const end = extractIsoDate(endDate);
  if (start && end) return `Laporan_Inbound_GRN_${start}_sd_${end}.xlsx`;
  if (start) return `Laporan_Inbound_GRN_mulai_${start}.xlsx`;
  if (end) return `Laporan_Inbound_GRN_sampai_${end}.xlsx`;
  const today = fallbackDateIso || new Date().toISOString().slice(0, 10);
  return `Laporan_Inbound_GRN_WMS_${today}.xlsx`;
}

export interface DnPartialPartSummary {
  partNumber: number;
  grnNo: string;
  grnDate: string;
  actualQty: number;
  acceptedQty: number;
  damageQty: number;
  status: GrnDocument['status'];
}

export interface DnPartialProgress {
  poNumber: string;
  nextPartNumber: number;
  priorParts: DnPartialPartSummary[];
  priorGrnCount: number;
  priorActualQty: number;
  priorAcceptedQty: number;
  priorDamageQty: number;
  remainingOutstandingQty: number;
  remainingRowCount: number;
  totalCombinedQty: number;
  progressPercent: number;
}

export function computeNextInboundPartNumber(
  poNumber: string,
  allHistory: InboundReceiptItem[]
): number {
  const targetPo = (poNumber || '').trim().toUpperCase();
  if (!targetPo) return 1;

  const samePo = allHistory.filter(i => (i.poNumber || '').trim().toUpperCase() === targetPo);
  const completedRows = samePo.filter(i => i.status !== 'OUTSTANDING');
  const priorDocs = buildGrnDocumentsFromHistory(completedRows);
  const maxPriorPart = priorDocs.reduce(
    (max, d) => Math.max(max, Number(d.header.partialPartNumber) || 0),
    0
  );
  const explicitOutstandingPart = samePo
    .filter(i => i.status === 'OUTSTANDING')
    .reduce((max, i) => Math.max(max, Number(i.partialPartNumber) || 0), 0);

  return Math.max(1, priorDocs.length + 1, maxPriorPart + 1, explicitOutstandingPart);
}

export function summarizeDnPartialProgress(
  poNumber: string,
  allHistory: InboundReceiptItem[]
): DnPartialProgress {
  const targetPo = (poNumber || '').trim().toUpperCase();
  const samePo = allHistory.filter(i => (i.poNumber || '').trim().toUpperCase() === targetPo);
  const outstandingRows = samePo.filter(i => i.status === 'OUTSTANDING');
  const priorRows = samePo.filter(i => i.status !== 'OUTSTANDING');
  const priorDocs = buildGrnDocumentsFromHistory(priorRows).sort((a, b) => {
    const pA = a.header.partialPartNumber || 0;
    const pB = b.header.partialPartNumber || 0;
    if (pA !== pB) return pA - pB;
    const tA = a.rows[0]?.checkedAt || a.header.grnDate || '';
    const tB = b.rows[0]?.checkedAt || b.header.grnDate || '';
    return tA.localeCompare(tB);
  });

  const priorParts: DnPartialPartSummary[] = priorDocs.map((d, idx) => ({
    partNumber: d.header.partialPartNumber || idx + 1,
    grnNo: d.header.grnNo,
    grnDate: d.header.grnDate,
    actualQty: d.summary.totalActualQty,
    acceptedQty: d.summary.totalAcceptedQty,
    damageQty: d.summary.totalDamageQty,
    status: d.status,
  }));

  const priorActualQty = priorParts.reduce((s, p) => s + p.actualQty, 0);
  const priorAcceptedQty = priorParts.reduce((s, p) => s + p.acceptedQty, 0);
  const priorDamageQty = priorParts.reduce((s, p) => s + p.damageQty, 0);
  const remainingOutstandingQty = outstandingRows.reduce(
    (s, r) => s + extractReceiptRowMetrics(r).listQty,
    0
  );
  const totalCombinedQty = priorActualQty + remainingOutstandingQty;
  const progressPercent =
    totalCombinedQty > 0 ? Math.min(100, Math.round((priorActualQty / totalCombinedQty) * 100)) : 0;

  return {
    poNumber,
    nextPartNumber: computeNextInboundPartNumber(poNumber, allHistory),
    priorParts,
    priorGrnCount: priorParts.length,
    priorActualQty,
    priorAcceptedQty,
    priorDamageQty,
    remainingOutstandingQty,
    remainingRowCount: outstandingRows.length,
    totalCombinedQty,
    progressPercent,
  };
}

export interface PlanPartialBackorderContext {
  poNumber: string;
  grnNo: string;
  currentPartNumber: number;
  supplierName: string;
  customerName: string;
  batchNumber?: string | null;
  docDate?: string;
  receivedDate: string;
  operator: string;
  sourceLookup?: Map<string, InboundReceiptItem>;
  idFactory?: () => string;
}

export interface PlannedPartialBackorder {
  items: InboundReceiptItem[];
  remainingRowCount: number;
  remainingTotalQty: number;
  nextPartNumber: number;
}

/**
 * Plans follow-up OUTSTANDING rows for Part N+1 of a Delivery Note / Surat Jalan.
 * Groups split-box rows back to their original ASN line (`sourceItemId || id`) so
 * multi-box splits and multi-ED Excel rows compute exact remaining quantities cleanly.
 */
export function planPartialInboundBackorder(
  grnRows: GrnRowDraft[],
  ctx: PlanPartialBackorderContext
): PlannedPartialBackorder {
  const nextPartNumber = Math.max(2, (ctx.currentPartNumber || 1) + 1);
  const byOriginalLine = new Map<
    string,
    { listQty: number; actualQty: number; sample: GrnRowDraft; base?: InboundReceiptItem }
  >();

  for (const row of grnRows) {
    const key = row.sourceItemId || row.id;
    const m = calcGrnRowMetrics(row);
    const existing = byOriginalLine.get(key);
    if (existing) {
      existing.listQty += m.listQty;
      existing.actualQty += m.actualQty;
    } else {
      const base = ctx.sourceLookup?.get(row.id) || ctx.sourceLookup?.get(row.sourceItemId || '');
      byOriginalLine.set(key, {
        listQty: m.listQty,
        actualQty: m.actualQty,
        sample: row,
        base,
      });
    }
  }

  const items: InboundReceiptItem[] = [];
  let seq = 1;
  let remainingTotalQty = 0;

  for (const entry of byOriginalLine.values()) {
    const remaining = Math.max(0, entry.listQty - entry.actualQty);
    if (remaining <= 0) continue;

    remainingTotalQty += remaining;
    const s = entry.sample;
    const base = entry.base;
    // Preserve explicit ED from Excel/ASN if it existed on the original ASN row; keep blank for PDF Surat Jalan
    const preservedEd =
      base?.expiredDate && base.expiredDate !== 'No Expired'
        ? base.expiredDate
        : '';

    items.push({
      id: ctx.idFactory ? ctx.idFactory() : `INB-${crypto.randomUUID()}`,
      poNumber: ctx.poNumber,
      supplierName: ctx.supplierName || base?.supplierName || '-',
      customerName: ctx.customerName || base?.customerName || 'BASKIT',
      skuId: s.skuId,
      skuName: s.skuName,
      brand: s.brand.trim().toUpperCase(),
      barcode: s.barcode.trim() || base?.barcode || undefined,
      uom: (s.uom || 'PCS').trim().toUpperCase(),
      expiredDate: preservedEd,
      productionCode: base?.productionCode || undefined,
      expectedQty: remaining,
      actualQty: 0,
      acceptedQty: 0,
      receivedQty: remaining,
      damageQty: 0,
      discrepancy: -remaining,
      boxCount: 0,
      boxNumber: '',
      remarks: `Sisa Part ${ctx.currentPartNumber} (${ctx.grnNo})`,
      targetLocation: '',
      status: 'OUTSTANDING',
      receivedDate: ctx.receivedDate,
      docDate: ctx.docDate || base?.docDate || ctx.receivedDate,
      operator: ctx.operator,
      notes: `Lanjutan Part ${nextPartNumber} dari ${ctx.grnNo}`,
      batchNumber: ctx.batchNumber || base?.batchNumber || null,
      lineOrder: seq++,
      partialPartNumber: nextPartNumber,
      parentGrnNo: ctx.grnNo,
    });
  }

  return {
    items,
    remainingRowCount: items.length,
    remainingTotalQty,
    nextPartNumber,
  };
}
