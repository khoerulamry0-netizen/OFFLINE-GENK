import type { StockItem, OutboundItem } from '../types';
import { getAvailableStockPool, getExpiredStatus, normalizeDateToDmy, isNoExpiryDate } from './calculations';
import {
  type AvailableEdBucket,
  type CustomerEdProfile,
  type EdRule,
  DEFAULT_ED_RULE,
  allocateStockWithEdRule,
  findCustomerEdProfile,
  parseExcelEdSpec,
  profileToEdRule,
} from './outboundEdPolicy';

export type ImportLine = {
  row: number;
  orderNumber: string;
  skuId: string;
  qty: number;
  customerName: string;
  customerAddress: string;
  customerPhone: string;
  noPo: string;
  batchNumber: string;
  minEd?: string;
  requestEd?: string;
  excelEdRule?: EdRule;
  bundleSkuId?: string;
  bundleQty?: number;
  errors: string[];
};

export type PlannedImportEdSource = 'OVERRIDE' | 'EXCEL' | 'CUSTOMER_PROFILE' | 'ORDER_DEFAULT';

export interface PlanOrderImportOptions {
  defaultEdRule?: EdRule;
  customerProfiles?: CustomerEdProfile[];
  lineOverrides?: Record<number, EdRule>;
  now?: Date;
  /** Reserve what is available and report the rest as shortQty instead of rejecting the row. */
  allowPartial?: boolean;
  /** When given, a SKU outside this set is reported as unknown instead of as missing stock. */
  knownSkus?: Set<string>;
}

export const ORDER_IMPORT_TEMPLATE_HEADERS = [
  'No Order',
  'SKU',
  'Qty (pcs)',
  'Pelanggan',
  'Alamat Pelanggan',
  'Telepon Pelanggan',
  'No PO',
] as const;

export const ORDER_IMPORT_TEMPLATE_COL_WIDTHS = [
  { wch: 25 },
  { wch: 22 },
  { wch: 14 },
  { wch: 28 },
  { wch: 60 },
  { wch: 24 },
  { wch: 22 },
] as const;

export const ORDER_IMPORT_ED_TEMPLATE_HEADERS = [
  ...ORDER_IMPORT_TEMPLATE_HEADERS,
  'Min ED',
  'Request ED',
] as const;

export const ORDER_IMPORT_ED_TEMPLATE_COL_WIDTHS = [
  ...ORDER_IMPORT_TEMPLATE_COL_WIDTHS,
  { wch: 16 },
  { wch: 16 },
] as const;

const aliases: Record<string, string> = {
  noorder: 'orderNumber',
  nomororder: 'orderNumber',
  ordernumber: 'orderNumber',
  orderid: 'orderNumber',
  sku: 'skuId',
  skuid: 'skuId',
  kodebarang: 'skuId',
  qty: 'qty',
  jumlah: 'qty',
  qtypcs: 'qty',
  customer: 'customerName',
  pelanggan: 'customerName',
  namapelanggan: 'customerName',
  customername: 'customerName',
  alamat: 'customerAddress',
  alamatpelanggan: 'customerAddress',
  alamatpenerima: 'customerAddress',
  customeraddress: 'customerAddress',
  address: 'customerAddress',
  teleponpelanggan: 'customerPhone',
  telepon: 'customerPhone',
  nomortelepon: 'customerPhone',
  nohp: 'customerPhone',
  hp: 'customerPhone',
  customerphone: 'customerPhone',
  phone: 'customerPhone',
  nopo: 'noPo',
  nomorpo: 'noPo',
  po: 'noPo',
  ponumber: 'noPo',
  pono: 'noPo',
  purchaseorder: 'noPo',
  batch: 'batchNumber',
  nomorbatch: 'batchNumber',
  batchnumber: 'batchNumber',
  mined: 'minEd',
  minimaled: 'minEd',
  minexp: 'minEd',
  minshelflife: 'minEd',
  syarated: 'minEd',
  edminimal: 'minEd',
  requested: 'requestEd',
  requestexp: 'requestEd',
  edspesifik: 'requestEd',
  pilihed: 'requestEd',
  targeted: 'requestEd',
  expired: 'requestEd',
  expireddate: 'requestEd',
  ed: 'requestEd',
};

export function parseOrderTable(table: unknown[][]): ImportLine[] {
  if (table.length < 2) throw new Error('File harus memiliki header dan minimal satu baris order.');
  const headers = table[0].map(v => aliases[String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')] || '');
  for (const h of ['orderNumber', 'skuId', 'qty']) {
    if (!headers.includes(h)) throw new Error('Kolom wajib: No Order, SKU, Qty (pcs).');
  }
  if (headers.filter(Boolean).length !== new Set(headers.filter(Boolean)).size) {
    throw new Error('Ada kolom header yang berulang.');
  }

  const lines: ImportLine[] = [];
  table.slice(1).forEach((cells, i) => {
    if (cells.every(c => String(c ?? '').trim() === '')) return;
    const data: Record<string, string> = {};
    const rawValues: Record<string, unknown> = {};
    headers.forEach((h, j) => {
      if (h) {
        rawValues[h] = cells[j];
        data[h] = String(cells[j] ?? '').trim();
      }
    });

    const errors: string[] = [];
    if (!data.orderNumber || data.orderNumber.length > 128) errors.push('No Order wajib diisi, maksimal 128 karakter.');
    if (!data.skuId || data.skuId.length > 128) errors.push('SKU wajib diisi, maksimal 128 karakter.');
    if (!/^[1-9][0-9]*$/.test(data.qty || '') || !Number.isSafeInteger(Number(data.qty))) {
      errors.push('Qty harus bilangan bulat positif dalam pcs, tanpa pemisah ribuan.');
    }
    if ((data.customerName || '').length > 200 || (data.noPo || '').length > 128 || (data.batchNumber || '').length > 128) {
      errors.push('Pelanggan maksimal 200 karakter; PO dan batch maksimal 128.');
    }
    if ((data.customerAddress || '').length > 1000) errors.push('Alamat pelanggan maksimal 1.000 karakter.');
    if ((data.customerPhone || '').length > 40) errors.push('Telepon pelanggan maksimal 40 karakter.');

    const edSpec = parseExcelEdSpec(rawValues.minEd, rawValues.requestEd);
    if (edSpec.error) errors.push(edSpec.error);

    lines.push({
      row: i + 2,
      orderNumber: data.orderNumber || '',
      skuId: (data.skuId || '').toUpperCase(),
      qty: Number(data.qty) || 0,
      customerName: data.customerName || '',
      customerAddress: data.customerAddress || '',
      customerPhone: data.customerPhone || '',
      noPo: data.noPo || '',
      batchNumber: data.batchNumber || '',
      minEd: data.minEd || '',
      requestEd: data.requestEd || '',
      excelEdRule: edSpec.rule,
      errors,
    });
  });

  if (!lines.length || lines.length > 2000) throw new Error('File harus berisi 1–2.000 baris order.');
  const seen = new Set<string>();
  const groups = new Map<string, string>();
  const edKeyForLine = (line: ImportLine) => {
    if (!line.excelEdRule) return 'DEFAULT';
    if (line.excelEdRule.exactExpDmy) return `EXACT:${line.excelEdRule.exactExpDmy}`;
    if (line.excelEdRule.strategy === 'MIN_DATE' && line.excelEdRule.minDateIso) {
      return `MINDATE:${line.excelEdRule.minDateIso}`;
    }
    if (line.excelEdRule.strategy === 'MIN_MONTHS' && line.excelEdRule.minMonths) {
      return `MINMONTHS:${line.excelEdRule.minMonths}`;
    }
    return line.excelEdRule.strategy;
  };
  return lines.map(line => {
    const errors = [...line.errors];
    const orderKey = line.orderNumber.toUpperCase();
    const key = JSON.stringify([orderKey, line.skuId, edKeyForLine(line)]);
    if (seen.has(key)) {
      errors.push('SKU dengan syarat ED yang sama berulang pada nomor order yang sama. Gabungkan Qty atau bedakan Request ED / Min ED.');
    }
    seen.add(key);
    const meta = JSON.stringify([
      line.orderNumber,
      line.customerName,
      line.noPo,
      line.batchNumber,
      line.customerAddress,
      line.customerPhone,
    ]);
    if (groups.has(orderKey) && groups.get(orderKey) !== meta) {
      errors.push('Data pelanggan/alamat/telepon/PO/batch atau penulisan nomor order tidak konsisten dalam satu order.');
    }
    groups.set(orderKey, meta);
    return { ...line, errors };
  });
}

export function planOrderImport(
  lines: ImportLine[],
  stock: StockItem[],
  history: OutboundItem[],
  warehouseId: string,
  options?: PlanOrderImportOptions
) {
  const validEd = (v: string | undefined | null) => {
    if (isNoExpiryDate(v)) return true;
    const norm = normalizeDateToDmy(v);
    if (norm === 'No Expired' || norm === '--') return true;
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(norm)) return false;
    const [d, m, y] = norm.split('/').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  };

  const pool = getAvailableStockPool(stock, history)
    .filter(
      s =>
        (s.warehouseId || 'WH-CENTRAL') === warehouseId &&
        validEd(s.expiredDate) &&
        !['Expired', 'Damage'].includes(getExpiredStatus(s.expiredDate)) &&
        !['Expired', 'Damage'].includes(s.status)
    )
    .map(s => ({ ...s }));

  const existing = new Set(
    history
      .filter(o => o.status !== 'Cancelled')
      .flatMap(o => [o.orderNumber, o.referenceNumber])
      .filter(Boolean)
      .map(n => n!.trim().toUpperCase())
  );

  const defaultRule = options?.defaultEdRule || DEFAULT_ED_RULE;
  const profiles = options?.customerProfiles || [];
  const lineOverrides = options?.lineOverrides || {};
  const now = options?.now ?? new Date();

  return lines.map(line => {
    const errors = [...line.errors];
    let allocations: { stock: StockItem; qty: number }[] = [];
    let availableEds: AvailableEdBucket[] = [];
    let shortQty = 0;

    // Resolve ED rule precedence: inline override > Excel Min/Request ED > Customer Profile > Import Default
    let appliedEdRule: EdRule = defaultRule;
    let appliedEdSource: PlannedImportEdSource = 'ORDER_DEFAULT';

    if (lineOverrides[line.row]) {
      appliedEdRule = lineOverrides[line.row];
      appliedEdSource = 'OVERRIDE';
    } else if (line.excelEdRule) {
      appliedEdRule = line.excelEdRule;
      appliedEdSource = 'EXCEL';
    } else {
      const custProfile = findCustomerEdProfile(line.customerName, profiles);
      if (custProfile) {
        appliedEdRule = profileToEdRule(custProfile);
        appliedEdSource = 'CUSTOMER_PROFILE';
      }
    }

    if (existing.has(line.orderNumber.toUpperCase())) {
      errors.push('Nomor order sudah terdaftar (aktif/selesai) di cabang ini.');
    }

    if (line.skuId && options?.knownSkus && !options.knownSkus.has(line.skuId)) {
      errors.push('SKU tidak ada di Katalog SKU. Periksa penulisannya.');
    }

    const matches = pool.filter(s => s.skuId.toUpperCase() === line.skuId && s.qty > 0);
    const result = allocateStockWithEdRule(matches, line.qty, appliedEdRule, {
      now,
      mutatePool: errors.length === 0,
    });
    availableEds = result.alternativeEds;

    if (!errors.length) {
      if (!result.ok) {
        shortQty = line.qty - result.matchingAvailable;
        if (!options?.allowPartial) errors.push(result.reason || 'Stok bebas tidak mencukupi.');
        else if (result.matchingAvailable > 0) {
          allocations = allocateStockWithEdRule(matches, result.matchingAvailable, appliedEdRule, { now, mutatePool: true }).allocated;
        }
      } else {
        allocations = result.allocated;
      }
    }

    const reuseCancelled = history.some(
      o =>
        o.status === 'Cancelled' &&
        [o.orderNumber, o.referenceNumber].some(n => n?.trim().toUpperCase() === line.orderNumber.toUpperCase())
    );

    return {
      ...line,
      errors,
      allocations,
      shortQty,
      reuseCancelled,
      appliedEdRule,
      appliedEdSource,
      availableEds,
    };
  });
}

export function createImportReferences(lines: ImportLine[], history: OutboundItem[], requestId: string): Map<string, string> {
  const refs = new Map<string, string>();
  for (const line of lines) {
    const key = line.orderNumber.trim().toUpperCase();
    if (refs.has(key)) continue;
    const cancelled = history.some(
      o =>
        o.status === 'Cancelled' &&
        [o.orderNumber, o.referenceNumber].some(n => n?.trim().toUpperCase() === key)
    );
    refs.set(key, cancelled ? 'REIMP_' + requestId.replace(/-/g, '') + '_' + refs.size : line.orderNumber);
  }
  return refs;
}
