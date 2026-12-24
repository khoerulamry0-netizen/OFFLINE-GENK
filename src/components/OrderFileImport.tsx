import { useMasterPartners } from '../hooks/useMasterPartners';
import { findDistributor, pickingBlock } from '../utils/masterPartners';
import { combineBaDocuments, readBaDocx, shortageTable } from '../utils/baImport';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { Upload, Download, CheckCircle, Calendar, FileText } from 'lucide-react';
import type { CatalogItem, ChannelOperationType, StockItem, OutboundItem } from '../types';
import { buildBundleMap, expandBundleRows } from '../utils/bundles';
import { collection, db, doc, getDocs, getActiveBranch, supabase, writeBatch } from '../supabase';
import {
  parseOrderTable,
  planOrderImport,
  createImportReferences,
  ORDER_IMPORT_TEMPLATE_HEADERS,
  ORDER_IMPORT_TEMPLATE_COL_WIDTHS,
  ORDER_IMPORT_ED_TEMPLATE_HEADERS,
  ORDER_IMPORT_ED_TEMPLATE_COL_WIDTHS,
  type ImportLine,
} from '../utils/orderImport';
import {
  type CustomerEdProfile,
  type EdRule,
  type EdStrategy,
  DEFAULT_ED_RULE,
  SHELF_LIFE_PRESETS,
  dmyToIsoDate,
  formatEdRuleBadge,
  formatRemainingMonthsLabel,
} from '../utils/outboundEdPolicy';
import { normalizeStockBatch } from '../utils/stockNormalization';
import { isNoExpiryDate } from '../utils/calculations';

export default function OrderFileImport({
  stock,
  orderHistory,
  warehouseId,
  defaultOrderType,
  customerProfiles = [],
  onOpenCustomerEdProfiles,
  onCompleteImportedDirect,
  catalog = [],
}: {
  stock: StockItem[];
  orderHistory: OutboundItem[];
  warehouseId: string;
  defaultOrderType?: ChannelOperationType;
  customerProfiles?: CustomerEdProfile[];
  onOpenCustomerEdProfiles?: () => void;
  /** Completes freshly imported Pending orders at once (stock deducted, no picking/packing). */
  onCompleteImportedDirect?: (referenceNumbers: string[]) => Promise<boolean>;
  /** Used to expand virtual bundle SKUs into their components. */
  catalog?: CatalogItem[];
}) {
  // Same meaning as the manual form's Draft checkbox; remembered per browser.
  const [importAsDraft, setImportAsDraftState] = useState<boolean>(() => {
    try { return localStorage.getItem('wms_import_require_packing') !== 'false'; } catch { return true; }
  });
  const setImportAsDraft = (next: boolean) => {
    setImportAsDraftState(next);
    try { localStorage.setItem('wms_import_require_packing', String(next)); } catch {}
  };
  const directAvailable = Boolean(onCompleteImportedDirect);
  // BA (Word) orders always go through picking and packing.
  const [isBa, setIsBa] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [allowPartial, setAllowPartial] = useState(false);
  const [shortage, setShortage] = useState<unknown[][] | null>(null);
  const draftMode = importAsDraft || !directAvailable || isBa;
  const [readLines, setLines] = useState<ImportLine[]>([]);
  const { distributors } = useMasterPartners();
  // A BA has no address or phone: take them from Master Distributor, otherwise from the customer's latest order.
  const lines = useMemo(() => {
    if (!isBa) return readLines;
    const contacts = new Map<string, { address: string; phone: string }>();
    const contactOf = (name: string) => {
      const known = contacts.get(name);
      if (known) return known;
      const master = findDistributor(name, distributors);
      const key = name.trim().toLowerCase();
      const past = orderHistory
        .filter(o => o.customerName?.trim().toLowerCase() === key && (o.customerAddress || o.customerPhone))
        .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))[0];
      const contact = { address: master?.address || past?.customerAddress || '', phone: master?.phone || past?.customerPhone || '' };
      contacts.set(name, contact);
      return contact;
    };
    return readLines.map(line => {
      const contact = contactOf(line.customerName);
      return { ...line, customerAddress: contact.address, customerPhone: contact.phone };
    });
  }, [isBa, readLines, distributors, orderHistory]);
  const unknownDistributors = useMemo(
    () => (isBa ? [...new Set(lines.map(l => l.customerName))].filter(name => name && !findDistributor(name, distributors)) : []),
    [isBa, lines, distributors]
  );
  const knownSkus = useMemo(
    () => (isBa && catalog.length ? new Set(catalog.map(c => String(c.skuId || '').trim().toUpperCase())) : undefined),
    [isBa, catalog]
  );
  const [filename, setFilename] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [defaultEdRule, setDefaultEdRule] = useState<EdRule>(DEFAULT_ED_RULE);
  const [lineOverrides, setLineOverrides] = useState<Record<number, EdRule>>({});
  const [attempt, setAttempt] = useState<{
    p_request_id: string;
    p_branch_id: string;
    p_warehouse_id: string;
    p_items: OutboundItem[];
  } | null>(null);
  const lock = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const baInput = useRef<HTMLInputElement>(null);
  const branch = getActiveBranch();

  const plan = useMemo(
    () =>
      planOrderImport(lines, stock, orderHistory, warehouseId, {
        defaultEdRule,
        customerProfiles,
        lineOverrides,
        allowPartial: isBa && allowPartial,
        knownSkus,
      }),
    [lines, stock, orderHistory, warehouseId, defaultEdRule, customerProfiles, lineOverrides, isBa, allowPartial, knownSkus]
  );

  const blocked = useMemo(() => {
    const names = { HOLD: new Set<string>(), TERMINATE: new Set<string>() };
    for (const line of lines) {
      const status = pickingBlock(line, distributors);
      if (status) names[status].add(line.customerName);
    }
    return { hold: [...names.HOLD], terminate: [...names.TERMINATE] };
  }, [lines, distributors]);
  const invalid = plan.filter(l => l.errors.length);
  const shortLines = plan.filter(l => l.shortQty > 0);
  const shortTotal = shortLines.reduce((sum, l) => sum + l.shortQty, 0);
  const partial = isBa && allowPartial && shortLines.length > 0;
  const orderCount = new Set((partial ? plan.filter(l => l.allocations.length) : lines).map(l => l.orderNumber.toUpperCase())).size;
  const button =
    'inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#161B25] text-slate-200 hover:bg-slate-800 px-3 py-2 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed';

  const reset = () => {
    setLines([]);
    setFilename('');
    setError('');
    setSuccess('');
    setAttempt(null);
    setLineOverrides({});
    setIsBa(false);
    setWarnings([]);
    setAllowPartial(false);
    setShortage(null);
    if (fileInput.current) fileInput.current.value = '';
    if (baInput.current) baInput.current.value = '';
  };

  const updateDefaultEdRule = (next: EdRule) => {
    setDefaultEdRule(next);
    setAttempt(null);
  };

  const updateLineOverride = (rowNum: number, rule: EdRule | null) => {
    setLineOverrides(prev => {
      const next = { ...prev };
      if (!rule) delete next[rowNum];
      else next[rowNum] = rule;
      return next;
    });
    setAttempt(null);
  };

  const template = () => {
    const sheet = XLSX.utils.aoa_to_sheet([[...ORDER_IMPORT_TEMPLATE_HEADERS]]);
    sheet['!cols'] = ORDER_IMPORT_TEMPLATE_COL_WIDTHS.map(col => ({ ...col }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Order');
    XLSX.writeFile(book, 'Template_Import_Order_OD.xlsx');
  };

  const templateWithEd = () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      [...ORDER_IMPORT_ED_TEMPLATE_HEADERS],
      ['ORD-CONTOH-01', 'BTR012', 60, 'BASKIT', 'Jl. Contoh', '08123456789', 'PO-001', '', '15/06/2028'],
      ['ORD-CONTOH-01', 'BTR012', 40, 'BASKIT', 'Jl. Contoh', '08123456789', 'PO-001', '', '20/12/2029'],
      ['ORD-CONTOH-02', 'BTR013', 20, 'BASKIT', 'Jl. Contoh', '08123456789', 'PO-002', '12M', ''],
    ]);
    sheet['!cols'] = ORDER_IMPORT_ED_TEMPLATE_COL_WIDTHS.map(col => ({ ...col }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Order');
    XLSX.writeFile(book, 'Template_Import_Order_ED_OD.xlsx');
  };

  const downloadShortage = (table: unknown[][]) => {
    const sheet = XLSX.utils.aoa_to_sheet(table);
    sheet['!cols'] = ORDER_IMPORT_ED_TEMPLATE_COL_WIDTHS.map(col => ({ ...col }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Order');
    XLSX.writeFile(book, `Kekurangan_BA_${new Date().toLocaleDateString('en-CA')}.xlsx`);
  };
  const usedNumbers = (orders: OutboundItem[]) => orders.flatMap(o => [o.orderNumber || '', o.referenceNumber || '']);

  async function readBa(files: File[]) {
    if (!files.length) return;
    reset();
    lock.current = true;
    setBusy(true);
    try {
      const docs = [];
      for (const file of files) {
        if (/\.doc$/i.test(file.name)) throw new Error(`${file.name}: format .doc lama. Buka di Word, lalu Save As → Word Document (.docx).`);
        if (!/\.docx$/i.test(file.name)) throw new Error(`${file.name}: pilih file BA berformat Word .docx.`);
        if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name}: ukuran file maksimal 10 MB.`);
        try {
          docs.push({ name: file.name, doc: readBaDocx(await file.arrayBuffer()) });
        } catch (e: any) {
          throw new Error(`${file.name}: ${e.message}`);
        }
      }
      const { table, warnings: found } = combineBaDocuments(docs);
      setLines(expandBundleRows(parseOrderTable(table), buildBundleMap(catalog)));
      setIsBa(true);
      setWarnings(found);
      setFilename(files.map(f => f.name).join(', '));
    } catch (e: any) {
      setError(e.message || 'File BA tidak dapat dibaca.');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  async function read(file?: File) {
    reset();
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('Ukuran file maksimal 10 MB.');
      return;
    }
    if (!/\.(xlsx|csv)$/i.test(file.name)) {
      setError('Pilih file .xlsx atau .csv.');
      return;
    }
    lock.current = true;
    setBusy(true);
    try {
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: true, cellFormula: true, sheetRows: 2003 });
      if (book.SheetNames.length !== 1) {
        throw new Error('Gunakan file dengan satu sheet Order agar tidak ada data yang terlewat.');
      }
      const sheet = book.Sheets[book.SheetNames[0]];
      if (sheet['!fullref'] && XLSX.utils.decode_range(sheet['!fullref']).e.r > 2000) {
        throw new Error('Maksimal 2.000 baris order per file.');
      }
      if (Object.values(sheet).some((c: any) => c && typeof c === 'object' && c.f)) {
        throw new Error('File mengandung formula. Salin sebagai nilai terlebih dahulu.');
      }
      const table = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true });
      // Bundle SKUs are replaced by their components before stock allocation.
      setLines(expandBundleRows(parseOrderTable(table), buildBundleMap(catalog)));
      setFilename(file.name);
    } catch (e: any) {
      setError(e.message || 'File tidak dapat dibaca.');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  async function save() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setSuccess('');
    const draftAtStart = draftMode;
    try {
      if (!supabase) throw new Error('Koneksi database belum tersedia.');
      if (blocked.terminate.length) throw new Error(`Distributor berstatus Terminate: ${blocked.terminate.join(', ')}. Hapus ordernya dari file lalu unggah ulang.`);
      if (blocked.hold.length && !draftAtStart) throw new Error(`Distributor berstatus Hold: ${blocked.hold.join(', ')}. Impor sebagai draft; stok belum boleh keluar.`);
      if (!draftAtStart && !attempt && !window.confirm('Order impor akan LANGSUNG diselesaikan (Completed) dan stok langsung dipotong tanpa picking & packing. Lanjutkan?')) return;
      let payload = attempt;
      if (!payload) {
        if (!lines.length || invalid.length) throw new Error('Perbaiki semua baris bermasalah sebelum menyimpan.');
        const branchAtStart = branch;
        const whAtStart = warehouseId;
        const [s, o] = await Promise.all([getDocs(collection(db, 'stock')), getDocs(collection(db, 'orders'))]);
        if (branchAtStart !== getActiveBranch()) throw new Error('Cabang berubah. Unggah ulang file pada cabang tujuan.');
        const freshOrders = o.docs.map(d => d.data() as unknown as OutboundItem);
        const rawStockRecords = s.docs
          .filter(d => d.id !== 'SYSTEM_EMPTY_FLAG' && d.id !== 'SYSTEM_DEFAULTS_CONFIG')
          .map(d => d.data());
        const freshStock = normalizeStockBatch(rawStockRecords);
        const fresh = planOrderImport(lines, freshStock, freshOrders, whAtStart, {
          defaultEdRule,
          customerProfiles,
          lineOverrides,
          allowPartial: partial,
          knownSkus,
        });
        const shortKey = (rows: typeof fresh) => rows.map(l => l.shortQty).join();
        if (partial && !fresh.some(l => l.errors.length) && shortKey(fresh) !== shortKey(plan)) {
          throw new Error('Stok berubah sejak pratinjau. Periksa daftar kekurangan terbaru, lalu simpan lagi.');
        }
        if (fresh.some(l => l.errors.length)) {
          throw new Error('Stok tidak cukup, syarat ED tidak terpenuhi, atau nomor order sudah terdaftar. Periksa pratinjau terbaru.');
        }
        const requiredTotal = fresh.reduce((sum, l) => sum + l.qty - l.shortQty, 0);
        const allocatedTotal = fresh.reduce((sum, l) => sum + l.allocations.reduce((s2, a) => s2 + a.qty, 0), 0);
        if (allocatedTotal < requiredTotal) {
          throw new Error('Stok bebas tidak mencukupi untuk memenuhi seluruh kuantitas order.');
        }

        const allocatedStocks = fresh.flatMap(l => l.allocations.map(a => a.stock));
        const staleStockDocs = s.docs.filter(d => {
          const data = d.data() as any;
          if (!isNoExpiryDate(data?.expiredDate) || data?.expiredDate === 'No Expired') return false;
          return allocatedStocks.some(
            stk =>
              d.id === stk.id ||
              (String(data?.skuId || '').trim().toUpperCase() === stk.skuId.toUpperCase() &&
                String(data?.location || '').trim().toUpperCase() === stk.location.toUpperCase())
          );
        });

        if (staleStockDocs.length > 0) {
          try {
            const healBatch = writeBatch(db);
            for (const d of staleStockDocs) {
              const data = d.data() as any;
              healBatch.set(doc(db, 'stock', d.id), { ...data, expiredDate: 'No Expired' });
            }
            await healBatch.commit();
          } catch (healErr) {
            console.warn('Auto-heal non-expiry stock marker warning:', healErr);
          }
        }

        const requestId = crypto.randomUUID();
        const timestamp = new Date().toISOString();
        const references = createImportReferences(lines, freshOrders, requestId);
        let index = 0;
        const items: OutboundItem[] = fresh.flatMap(l =>
          l.allocations.map(a => ({
            id: 'IMP_' + requestId.replace(/-/g, '') + '_' + index++,
            timestamp,
            referenceNumber: references.get(l.orderNumber.toUpperCase())!,
            orderNumber: l.orderNumber,
            customerName: l.customerName,
            customerAddress: l.customerAddress,
            customerPhone: l.customerPhone,
            noPo: l.noPo,
            batchNumber: l.batchNumber || (l.reuseCancelled ? references.get(l.orderNumber.toUpperCase())! : l.orderNumber),
            skuId: l.skuId,
            ...(l.bundleSkuId ? { bundleSkuId: l.bundleSkuId, bundleQty: l.bundleQty } : {}),
            skuName: a.stock.skuName,
            expiredDate: a.stock.expiredDate,
            productionCode: a.stock.productionCode || undefined,
            location: a.stock.location,
            qty: a.qty,
            warehouseId: whAtStart,
            warehouseName: a.stock.warehouseName,
            status: 'Pending' as const,
            scanned: false,
            picked: false,
            stockDeducted: false,
            ...(defaultOrderType
              ? {
                  orderType: defaultOrderType,
                  orderSource: defaultOrderType === 'ONLINE' ? 'IMPORT_ONLINE' : 'IMPORT_B2B',
                }
              : {}),
          }))
        );
        if (!items.length) throw new Error('Tidak ada stok yang bisa diproses untuk BA ini.');
        if (items.length > 5000) throw new Error('Alokasi melebihi 5.000 baris. Pecah file menjadi beberapa bagian.');
        payload = { p_request_id: requestId, p_branch_id: branchAtStart, p_warehouse_id: whAtStart, p_items: items };
        setAttempt(payload);
      }
      if (payload.p_branch_id !== getActiveBranch() || payload.p_warehouse_id !== warehouseId) {
        throw new Error('Cabang/gudang berubah. Kembali ke cabang/gudang impor semula sebelum mencoba lagi.');
      }
      const { error: saveError } = await supabase.rpc('import_wms_orders', payload);
      if (saveError) throw saveError;
      const count = new Set(payload.p_items.map(i => i.orderNumber)).size;
      const total = payload.p_items.reduce((a, i) => a + i.qty, 0);
      const savedPayload = payload;
      const rest = partial ? shortageTable(plan, usedNumbers(orderHistory)) : null;
      const resetForm = () => {
        setLines([]);
        setFilename('');
        setAttempt(null);
        setLineOverrides({});
        setIsBa(false);
        setWarnings([]);
        setAllowPartial(false);
        if (fileInput.current) fileInput.current.value = '';
        if (baInput.current) baInput.current.value = '';
      };
      if (!draftAtStart && onCompleteImportedDirect) {
        const refs = Array.from(new Set(savedPayload.p_items.map(i => i.referenceNumber)));
        resetForm();
        const done = await onCompleteImportedDirect(refs);
        if (done) {
          setSuccess(count + ' order di cabang ' + savedPayload.p_branch_id + ' (' + total.toLocaleString('id-ID') + ' pcs) LANGSUNG diselesaikan (Completed) & stok terpotong.');
        } else {
          setError(count + ' order sudah tersimpan sebagai Draft (Pending), tetapi belum bisa langsung diselesaikan. Stok belum terpotong; lanjutkan lewat Picking B2B.');
        }
        return;
      }
      setSuccess(
        count +
          ' order di cabang ' +
          payload.p_branch_id +
          ' (' +
          total.toLocaleString('id-ID') +
          ' pcs) berhasil disimpan sebagai Pending. Lanjutkan di tab Pengambilan Barang.'
      );
      resetForm();
      if (rest) {
        setShortage(rest);
        downloadShortage(rest);
      }
    } catch (e: any) {
      if (e?.message && /stok bebas|tidak cukup|berubah/i.test(e.message)) {
        setAttempt(null);
      }
      setError(e.message || 'Penyimpanan belum terkonfirmasi. Coba lagi dengan tombol yang sama.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    reset();
  }, [branch, warehouseId]);

  const edSourceLabel = (src: 'OVERRIDE' | 'EXCEL' | 'CUSTOMER_PROFILE' | 'ORDER_DEFAULT') => {
    if (src === 'OVERRIDE') return 'Pilih Manual';
    if (src === 'EXCEL') return isBa ? 'Dari BA' : 'Dari Excel';
    if (src === 'CUSTOMER_PROFILE') return 'Profil Customer';
    return 'Default';
  };

  const serializeOverrideSelectValue = (rule?: EdRule) => {
    if (!rule) return '';
    if (rule.exactExpDmy) return `EXACT::${rule.exactExpDmy}`;
    if (rule.strategy === 'MIN_DATE' && rule.minDateIso) return `MINDATE::${rule.minDateIso}`;
    if (rule.strategy === 'LEFO') return 'LEFO';
    if (rule.strategy === 'FEFO') return 'FEFO';
    return '';
  };

  return (
    <section aria-label="Import massal order" className="rounded-xl border border-slate-700 bg-[#11141B] p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-bold text-lg flex gap-2 items-center">
            <Upload className="w-5 h-5" />
            Import Massal Order{' '}
            {defaultOrderType && (
              <span
                className={`px-2 py-0.5 text-[11px] font-black rounded-full border ${
                  defaultOrderType === 'B2B'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                }`}
              >
                {defaultOrderType}
              </span>
            )}
          </h3>
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-xs font-bold text-amber-300">
            {draftMode
              ? 'Import Excel masuk Draft (picking & packing) · stok belum terpotong.'
              : 'Import Excel LANGSUNG Completed · stok langsung terpotong tanpa picking & packing.'}
          </p>
          <p className="text-sm text-slate-400 mt-1">
            Banyak nomor order dalam satu file Excel/CSV. Cabang <strong>{branch}</strong> · Gudang{' '}
            <strong>{warehouseId || 'WH-CENTRAL'}</strong>
            {defaultOrderType ? ` · Jalur ${defaultOrderType}` : ''}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={template} className={button}>
            <Download className="w-4 h-4" />
            Unduh Template Order
          </button>
          <button type="button" onClick={templateWithEd} className={button + ' border-emerald-500/40 text-emerald-300'}>
            <Calendar className="w-4 h-4" />
            Template + Kolom ED
          </button>
        </div>
      </div>

      <p className="text-sm text-slate-400">
        Kolom wajib: <strong>No Order, SKU, Qty (pcs)</strong>. Satu baris per SKU per order (atau bisa beberapa baris untuk SKU yang sama jika <strong>Request ED / Min ED</strong> berbeda). Pelanggan, Alamat Pelanggan,
        Telepon Pelanggan, Batch Number, dan No PO opsional — plus kolom opsional <strong>Min ED</strong> (mis.{' '}
        <code className="text-emerald-400">12M</code>, <code className="text-emerald-400">01/06/2028</code>,{' '}
        <code className="text-emerald-400">LEFO</code>) dan <strong>Request ED</strong> (mis.{' '}
        <code className="text-emerald-400">15/08/2028</code>). Gunakan satu sheet, maksimal 2.000 baris / 10 MB.
      </p>

      {/* Smart FEFO Default ED Rule for Import */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-bold text-slate-300 inline-flex items-center gap-1 mr-1">
            <Calendar className="w-3.5 h-3.5 text-emerald-400" />
            Aturan ED Default Import:
          </span>
          <button
            type="button"
            onClick={() => updateDefaultEdRule({ strategy: 'FEFO' })}
            className={`px-2 py-1 rounded-md font-bold border cursor-pointer ${
              defaultEdRule.strategy === 'FEFO'
                ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                : 'bg-slate-900 text-slate-300 border-slate-700'
            }`}
          >
            FEFO Standar
          </button>
          {SHELF_LIFE_PRESETS.map(m => (
            <button
              key={m}
              type="button"
              onClick={() => updateDefaultEdRule({ strategy: 'MIN_MONTHS', minMonths: m })}
              className={`px-2 py-1 rounded-md font-bold border cursor-pointer ${
                defaultEdRule.strategy === 'MIN_MONTHS' && defaultEdRule.minMonths === m
                  ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                  : 'bg-slate-900 text-slate-300 border-slate-700'
              }`}
            >
              ≥ {m} Bln
            </button>
          ))}
          <button
            type="button"
            onClick={() => updateDefaultEdRule({ strategy: 'LEFO' })}
            className={`px-2 py-1 rounded-md font-bold border cursor-pointer ${
              defaultEdRule.strategy === 'LEFO'
                ? 'bg-sky-500 text-slate-950 border-sky-400'
                : 'bg-slate-900 text-slate-300 border-slate-700'
            }`}
          >
            ED Terpanjang
          </button>
          <input
            type="date"
            aria-label="Minimal tanggal ED default import"
            value={defaultEdRule.strategy === 'MIN_DATE' ? defaultEdRule.minDateIso || '' : ''}
            onChange={e => {
              const val = e.target.value;
              if (!val) updateDefaultEdRule({ strategy: 'FEFO' });
              else updateDefaultEdRule({ strategy: 'MIN_DATE', minDateIso: val });
            }}
            className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-mono text-emerald-300"
            title="Atau pilih tanggal Minimal ED"
          />
        </div>
        {onOpenCustomerEdProfiles && (
          <button
            type="button"
            onClick={onOpenCustomerEdProfiles}
            className="px-2.5 py-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-[11px] font-bold cursor-pointer"
          >
            Profil ED Customer ({customerProfiles.length})
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <label className={button + ' cursor-pointer'}>
          <Upload className="w-4 h-4" />
          {busy ? 'Memproses…' : 'Pilih Excel / CSV'}
          <input
            ref={fileInput}
            aria-label="Pilih file import order"
            type="file"
            accept=".xlsx,.csv"
            className="sr-only"
            disabled={busy || !!attempt}
            onChange={e => void read(e.target.files?.[0])}
          />
        </label>
        {defaultOrderType !== 'ONLINE' && (
          <label className={button + ' cursor-pointer'}>
            <FileText className="w-4 h-4" />
            {busy ? 'Memproses…' : 'Pilih BA (Word)'}
            <input
              ref={baInput}
              aria-label="Pilih file Berita Acara"
              type="file"
              accept=".docx,.doc"
              multiple
              className="sr-only"
              disabled={busy || !!attempt}
              onChange={e => void readBa(Array.from(e.target.files || []))}
            />
          </label>
        )}
        {filename && <span className="text-sm break-all">{filename}</span>}
        {lines.length > 0 && (
          <button type="button" disabled={busy} onClick={reset} className={button}>
            Batalkan pratinjau
          </button>
        )}
      </div>

      {defaultOrderType !== 'ONLINE' && !lines.length && (
        <p className="text-xs text-slate-400">
          BA (Word .docx) bisa dipilih beberapa sekaligus. No Order, No PO, customer, SKU, Qty, dan syarat ED dibaca otomatis; ordernya selalu lewat picking dan packing.
        </p>
      )}
      {isBa && (warnings.length > 0 || unknownDistributors.length > 0) && (
        <ul role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 pl-7 text-xs font-semibold text-amber-400 list-disc space-y-1">
          {warnings.map(w => <li key={w}>{w}</li>)}
          {unknownDistributors.length > 0 && (
            <li>Belum ada di Master Distributor: {unknownDistributors.join(', ')}. Status Kirim/Hold/Terminate dan logistiknya tidak bisa dicek.</li>
          )}
        </ul>
      )}
      {plan.some(l => l.reuseCancelled) && (
        <p className="wms-info-panel rounded-lg border border-blue-500/30 bg-blue-500/10 p-3 text-xs font-semibold text-blue-300">
          Nomor order yang dibatalkan akan dibuat sebagai transaksi baru. Riwayat pembatalan lama tetap tersimpan.
        </p>
      )}
      {blocked.hold.length > 0 && (
        <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs font-semibold text-amber-400">
          Distributor berstatus Hold: {blocked.hold.join(', ')}. Ordernya bisa diimpor sebagai draft, tetapi belum bisa dipicking.
        </p>
      )}
      {blocked.terminate.length > 0 && (
        <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs font-semibold text-red-400">
          Distributor berstatus Terminate: {blocked.terminate.join(', ')}. Hapus ordernya dari file lalu unggah ulang.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-lg border border-rose-400 p-3 text-rose-400">
          {error}
          {attempt && ' Jika koneksi terputus, klik Coba Simpan Lagi; permintaan yang sama tidak menggandakan order.'}
        </p>
      )}
      {success && (
        <p role="status" className="rounded-lg border border-emerald-400 p-3 text-emerald-400 flex gap-2">
          <CheckCircle className="w-5 h-5 shrink-0" />
          {success}
        </p>
      )}
      {shortage && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs font-semibold text-amber-400 flex flex-wrap items-center gap-3">
          <span>{shortage.length - 1} SKU kurang stok dan belum menjadi order. Simpan daftarnya; unggah lewat Pilih Excel / CSV setelah stok masuk.</span>
          <button type="button" className={button} onClick={() => downloadShortage(shortage)}>
            <Download className="w-4 h-4" />
            Unduh Daftar Kekurangan
          </button>
        </div>
      )}

      {lines.length > 0 && (
        <>
          <div className="text-sm rounded-lg bg-slate-800 p-3">
            {orderCount} order · {lines.length} baris · {lines.reduce((a, l) => a + l.qty, 0).toLocaleString('id-ID')}{' '}
            pcs · <strong>{invalid.length} baris bermasalah</strong>
            <p className="mt-1 text-slate-400">
              Alokasi otomatis mengikuti <strong>Override baris → Kolom ED Excel → Profil ED Customer → Default Import ({formatEdRuleBadge(defaultEdRule)})</strong>. Anda juga bisa ganti ED langsung per baris di kolom Hasil pemeriksaan.
            </p>
          </div>
          <div className="max-h-96 overflow-auto rounded-lg border border-slate-700">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-800">
                <tr>
                  {['Baris','No Order','No PO','SKU','Qty pcs','Pelanggan','Alamat / Telepon','Hasil pemeriksaan'].map(
                    h => (
                      <th key={h} className="p-2 whitespace-nowrap">
                        {h}
                      </th>
                    )
                  )}
                </tr>
              </thead>
              <tbody>
                {plan.map(l => (
                  <tr key={`${l.row}-${l.skuId}`} className="border-t border-slate-800 align-top">
                    <td className="p-2">{isBa ? l.row - 1 : l.row}</td>
                    <td className="p-2">{l.orderNumber}</td>
                    <td className="p-2 whitespace-nowrap font-mono">{l.noPo || '—'}</td>
                    <td className="p-2 whitespace-nowrap font-mono">{l.skuId}{l.bundleSkuId && <span className="ml-1 rounded bg-violet-100 px-1 py-0.5 text-[9px] font-bold text-violet-700" title={`Komponen dari bundle ${l.bundleSkuId} × ${l.bundleQty}`}>📦 {l.bundleSkuId} ×{l.bundleQty}</span>}</td>
                    <td className="p-2">{l.qty}</td>
                    <td className="p-2">{l.customerName || '—'}</td>
                    <td className="p-2 min-w-[200px] whitespace-pre-wrap">
                      {l.customerAddress || '—'}
                      <div className="mt-1 font-mono">{l.customerPhone || '—'}</div>
                    </td>
                    <td className="p-2 min-w-[260px] space-y-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                          {edSourceLabel(l.appliedEdSource)}: {formatEdRuleBadge(l.appliedEdRule)}
                        </span>
                        {l.availableEds.length > 0 && (
                          <select
                            aria-label={`Ubah pilihan ED baris ${l.row}`}
                            value={serializeOverrideSelectValue(lineOverrides[l.row])}
                            onChange={e => {
                              const v = e.target.value;
                              if (!v) updateLineOverride(l.row, null);
                              else if (v === 'FEFO') updateLineOverride(l.row, { strategy: 'FEFO' });
                              else if (v === 'LEFO') updateLineOverride(l.row, { strategy: 'LEFO' });
                              else if (v.startsWith('EXACT::')) {
                                updateLineOverride(l.row, { strategy: 'FEFO', exactExpDmy: v.slice(7) });
                              } else if (v.startsWith('MINDATE::')) {
                                updateLineOverride(l.row, { strategy: 'MIN_DATE', minDateIso: v.slice(9) });
                              }
                            }}
                            className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-200 max-w-[210px]"
                          >
                            <option value="">↳ Otomatis (Default/Excel/Profil)</option>
                            <option value="FEFO">Semua ED (FEFO Standar)</option>
                            <option value="LEFO">ED Terpanjang (LEFO)</option>
                            {l.availableEds.map(ed => (
                              <option key={`ex-${ed.expiredDate}`} value={`EXACT::${ed.expiredDate}`}>
                                Khusus ED: {ed.expiredDate} ({formatRemainingMonthsLabel(ed.expiredDate)}) · {ed.availableQty} pcs
                              </option>
                            ))}
                            {l.availableEds
                              .filter(ed => !isNoExpiryDate(ed.expiredDate) && dmyToIsoDate(ed.expiredDate))
                              .map(ed => (
                                <option key={`min-${ed.expiredDate}`} value={`MINDATE::${dmyToIsoDate(ed.expiredDate)}`}>
                                  Min. ED ≥ {ed.expiredDate} ({formatRemainingMonthsLabel(ed.expiredDate)})
                                </option>
                              ))}
                          </select>
                        )}
                      </div>
                      {l.errors.length ? (
                        <div className="text-xs text-rose-400">{l.errors.join(' ')}</div>
                      ) : (
                        <>
                        {l.shortQty > 0 && (
                          <div className="text-xs font-bold text-amber-400">
                            Kurang {l.shortQty.toLocaleString('id-ID')} pcs dari {l.qty.toLocaleString('id-ID')} pcs
                          </div>
                        )}
                        <div className="text-xs text-emerald-400">
                          {l.allocations
                            .map(
                              a =>
                                `${a.stock.location} · ${a.stock.expiredDate} (${formatRemainingMonthsLabel(a.stock.expiredDate)})${a.stock.productionCode ? ` · PC ${a.stock.productionCode}` : ''} · ${a.qty} pcs`
                            )
                            .join('; ')}
                        </div>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isBa && shortLines.length > 0 && (
            <label className="flex items-start gap-2 cursor-pointer select-none rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <input
                type="checkbox"
                checked={allowPartial}
                disabled={busy || Boolean(attempt)}
                onChange={e => setAllowPartial(e.target.checked)}
                className="mt-0.5 w-4 h-4 cursor-pointer"
              />
              <span className="text-xs text-amber-400">
                <strong>Proses stok yang ada saja.</strong> {shortLines.length} SKU kurang, total {shortTotal.toLocaleString('id-ID')} pcs. Kekurangannya tidak menjadi order; daftarnya otomatis diunduh sebagai Excel untuk diunggah lagi saat stok masuk.
              </span>
            </label>
          )}
          {directAvailable && !isBa && (
            <label className="flex items-center gap-2 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={importAsDraft}
                disabled={busy || Boolean(attempt)}
                onChange={e => setImportAsDraft(e.target.checked)}
                className="rounded border-slate-800 text-emerald-500 focus:ring-emerald-500 bg-[#161B25] w-4 h-4 cursor-pointer"
              />
              <div>
                <span className="text-xs font-bold text-slate-300">Draft · menunggu pengambilan (picking) dan pengemasan (packing)</span>
                <p className="text-[10px] text-slate-400 leading-none mt-0.5">
                  {importAsDraft
                    ? 'Stok belum terpotong. Stok akan terpotong setelah Picker menyelesaikan proses picking.'
                    : 'Tidak dicentang: order impor langsung Completed dan stok langsung terpotong.'}
                </p>
              </div>
            </label>
          )}
          <button
            type="button"
            disabled={busy || (!attempt && invalid.length > 0)}
            onClick={() => void save()}
            className={button + ' bg-emerald-500 text-slate-950'}
          >
            {busy ? 'Menyimpan…' : attempt ? 'Coba Simpan Lagi' : 'Simpan ' + orderCount + (draftMode ? ' Order Pending' : ' Order & Potong Stok')}
          </button>
        </>
      )}
    </section>
  );
}
