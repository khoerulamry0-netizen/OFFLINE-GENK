import ModalFrame from './ModalFrame';
import GrnPrintModal from './GrnPrintModal';
import BarcodeScannerModal from './BarcodeScannerModal';
import { useLanguage } from '../i18n/LanguageContext';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { collection, onSnapshot, doc, deleteDoc, writeBatch } from '../supabase';
import { db, handleSupabaseError, OperationType } from '../supabase';
import { StockItem, DccLog, CatalogItem, InboundReceiptItem, isInboundReceiptItem, Warehouse } from '../types';
import {
  getProductPackSizes,
  calculatePackQuantities,
  formatNumber,
  getExpiredStatus,
  normalizeDateToDmy,
  getCanonicalStockId,
  findStockIndex,
  getStockStatus,
  isNoExpiryDate,
  updateDynamicCatalogRegistry,
  normalizeProductionCode,
} from '../utils/calculations';
import { resolvePreferredSkuName } from '../utils/catalogSync';
import { ensureCentralWarehouse } from '../utils/warehouseRouting';
import { findSkuId, updateDynamicBarcodeRegistry } from '../data/barcodeMap';
import {
  extractPdfLinesFromFile,
  parseInboundPdfLines,
  fallbackSkuFromName,
  type PdfInboundMode,
  type PdfInboundDocType,
} from '../utils/inboundPdfParser';
import {
  type GrnHeaderMetadata,
  type GrnRowDraft,
  type GrnDocument,
  GRN_UOM_OPTIONS,
  GRN_VEHICLE_TYPES,
  UNRECEIVED_REMARK,
  calcGrnRowMetrics,
  calcGrnSummary,
  extractReceiptRowMetrics,
  formatGrnIndonesianDate,
  generateGrnNumber,
  normalizeCustomerShortLabel,
  splitGrnRow,
  buildGrnDocumentsFromHistory,
  exportGrnToExcel,
  findCatalogBarcodeConflict,
  planCatalogBarcodeUpdates,
  resolveInboundItemDateIso,
  isInboundDateInRange,
  selectInboundHistoryExportItems,
  buildInboundHistoryExportRows,
  buildInboundHistoryExportFilename,
  INBOUND_HISTORY_EXPORT_COL_WIDTHS,
  computeNextInboundPartNumber,
  summarizeDnPartialProgress,
  planPartialInboundBackorder,
} from '../utils/inboundGrn';
import * as XLSX from 'xlsx';
import {
  Truck,
  PackageCheck,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Search,
  ShieldCheck,
  ArrowRight,
  Sparkles,
  ClipboardList,
  Building2,
  MapPin,
  Trash2,
  X,
  FileText,
  Upload,
  Download,
  Send,
  Layers,
  FileSpreadsheet,
  Boxes,
  FileCheck2,
  Printer,
  CopyPlus,
  Ban,
  CheckCheck,
  RotateCcw,
  ChevronDown,
  ChevronUp,
  ScanBarcode,
  Calendar,
} from 'lucide-react';

interface InboundManagerProps {
  stock: StockItem[];
  catalog: CatalogItem[];
  onUpdateStock: (updatedStock: StockItem[]) => void;
  onAddLog: (log: Omit<DccLog, 'id' | 'timestamp'>) => void;
  onAddBatchLogs?: (logs: Omit<DccLog, 'id' | 'timestamp'>[]) => void;
  currentUser: any;
  warehouses?: Warehouse[];
}

interface ParsedInboundRow {
  id: string;
  lineIndex: number;
  skuId: string;
  skuName: string;
  brand?: string;
  uom?: string;
  qty: number;
  location: string;
  expiredDate: string;
  productionCode?: string;
  poNumber?: string;
  supplierName?: string;
  notes?: string;
  barcode?: string;
  condition?: 'GOOD' | 'DAMAGE';
  boxCount?: string;
  originalText: string;
  isValid: boolean;
  isNewCatalogSku?: boolean;
  error?: string;
}

interface PdfDraftRow {
  id: string;
  brand: string;
  skuId: string;
  skuName: string;
  barcode: string;
  uom: string;
  listQty: number;
  matchedCatalog: boolean;
}

const parseWholeNumberInput = (raw: string): number => {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
};

const dmyToDateInput = (dmy?: string) => {
  const clean = (dmy || '').trim();
  if (!clean || /^no\s*exp/i.test(clean)) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const m = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
};

const dateInputToDmy = (iso: string) => {
  const clean = (iso || '').trim();
  if (!clean) return 'No Expired';
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : clean;
};

export default function InboundManager({
  stock,
  catalog,
  currentUser,
  warehouses = [],
}: InboundManagerProps) {
  const { t } = useLanguage();

  const isAdmin = currentUser?.role === 'Admin' || currentUser?.role === 'Administrator';
  const isOperatorInbound = currentUser?.role === 'Operator Inbound';
  const isViewer = currentUser?.role === 'Viewer';

  // Inbound History State (live from Supabase)
  const [inboundHistory, setInboundHistory] = useState<InboundReceiptItem[]>([]);

  // Warehouse context
  const availableWarehouses = useMemo(() => ensureCentralWarehouse(warehouses), [warehouses]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(
    () => availableWarehouses[0]?.id || 'WH-CENTRAL'
  );

  useEffect(() => {
    if (
      availableWarehouses.length > 0 &&
      (!selectedWarehouseId || !availableWarehouses.some(w => w.id === selectedWarehouseId))
    ) {
      setSelectedWarehouseId(availableWarehouses[0]?.id || 'WH-CENTRAL');
    }
  }, [availableWarehouses, selectedWarehouseId]);

  // Supabase Realtime Listener
  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'inbound'),
      (snapshot) => {
        const list: InboundReceiptItem[] = [];
        let invalidRecordCount = 0;
        snapshot.forEach(d => {
          const item = d.data();
          if (!isInboundReceiptItem(item)) {
            invalidRecordCount++;
            return;
          }
          list.push(item);
        });
        if (invalidRecordCount > 0) {
          handleSupabaseError(
            new Error(
              `${invalidRecordCount} dokumen inbound memiliki format tidak valid; riwayat yang sedang ditampilkan dipertahankan.`
            ),
            OperationType.GET,
            'inbound'
          );
          return;
        }
        list.sort((a, b) => new Date(b.receivedDate).getTime() - new Date(a.receivedDate).getTime());
        setInboundHistory(list);
      },
      (err) => {
        console.warn('Inbound Supabase listener failed:', err);
        handleSupabaseError(err, OperationType.GET, 'inbound');
      }
    );
    return () => unsub();
  }, []);

  const inboundLock = useRef(false);
  const commitInbound = async (
    updatedStock: StockItem[] | null,
    logItems: Omit<DccLog, 'id' | 'timestamp'>[],
    receipts: InboundReceiptItem[]
  ) => {
    if (isViewer) {
      throw new Error('Mode Akses Viewer hanya dapat melihat data dan export Excel di Riwayat Inbound.');
    }
    if (updatedStock) {
      for (const row of updatedStock) {
        const before = stock.find(s => s.id === row.id);
        if (
          before &&
          (['Damage', 'Expired'].includes(getStockStatus(before)) ||
            /karantina|quarantine|qc[ _-]*hold/i.test(before.location)) &&
          getStockStatus(before) !== getStockStatus(row)
        ) {
          throw new Error(
            `Inbound tidak boleh mengubah kondisi stok rusak atau ditahan pada rak [${row.location}]. Pilih rak tujuan lain.`
          );
        }
      }
    }

    const batch = writeBatch(db);
    if (updatedStock) {
      const skuTotals: Record<string, number> = {};
      for (const row of updatedStock) {
        const k = row.skuId.trim().toUpperCase();
        skuTotals[k] = (skuTotals[k] || 0) + row.qty;
      }
      for (const row of updatedStock) {
        const before = stock.find(s => s.id === row.id);
        if (!before || before.qty !== row.qty) {
          batch.set(doc(db, 'stock', row.id), {
            ...row,
            totalQtySku: skuTotals[row.skuId.trim().toUpperCase()] ?? row.qty,
          });
        }
      }
    }

    for (const log of logItems) {
      const id = 'inbound_log_' + crypto.randomUUID();
      batch.set(doc(db, 'logs', id), { ...log, id, timestamp: new Date().toISOString() });
    }
    for (const row of receipts) {
      batch.set(doc(db, 'inbound', row.id), row);
    }

    // Auto-register any new SKU outside catalog into Master Catalog (Admin only)
    const newCatalogItems: CatalogItem[] = [];
    if (isAdmin) {
      const knownSkus = new Set(catalog.map(c => c.skuId.trim().toUpperCase()));
      for (const row of receipts) {
        const cleanSku = (row.skuId || '').trim().toUpperCase();
        if (!cleanSku || knownSkus.has(cleanSku)) continue;
        knownSkus.add(cleanSku);
        const packSpec = getProductPackSizes(cleanSku);
        const newCat: CatalogItem = {
          id: cleanSku,
          skuId: cleanSku,
          skuName: (row.skuName || '').trim() || `${cleanSku} Product`,
          sku: cleanSku,
          name: (row.skuName || '').trim() || `${cleanSku} Product`,
          brand: (row.brand || '').trim() || undefined,
          barcode: (row.barcode || '').trim() || undefined,
          qtyCtnSize: packSpec.qtyCtnSize,
          qtyInnerSize: packSpec.qtyInnerSize,
        };
        newCatalogItems.push(newCat);
        batch.set(doc(db, 'catalog', cleanSku), newCat);
      }
    }

    // Sync physical barcodes entered during Inbound/GRN back into existing Master Catalog items
    // (Operator Inbound can fill empty barcodes; Admin can fill or update barcodes; never duplicates across SKUs)
    const updatedCatalogBarcodes = planCatalogBarcodeUpdates(receipts, catalog, isAdmin);
    for (const updatedCat of updatedCatalogBarcodes) {
      const docId = updatedCat.id || updatedCat.skuId;
      batch.set(doc(db, 'catalog', docId), updatedCat);
    }

    await batch.commit();
    if (newCatalogItems.length > 0 || updatedCatalogBarcodes.length > 0) {
      const updatedMap = new Map<string, CatalogItem>(
        catalog.map(c => [(c.skuId || c.sku || c.id).trim().toUpperCase(), c])
      );
      for (const c of newCatalogItems) updatedMap.set(c.skuId.trim().toUpperCase(), c);
      for (const c of updatedCatalogBarcodes) updatedMap.set(c.skuId.trim().toUpperCase(), c);
      const mergedCatalog = [...updatedMap.values()];
      updateDynamicCatalogRegistry(mergedCatalog);
      updateDynamicBarcodeRegistry(mergedCatalog);
    }
  };

  // =========================================================================
  // 4-STAGE FULFILLMENT PIPELINE STATE
  // =========================================================================
  const [fulfillmentStage, setFulfillmentStage] = useState<'OUTSTANDING' | 'RECEIVING' | 'PUTAWAY' | 'HISTORY'>(
    isViewer ? 'HISTORY' : 'OUTSTANDING'
  );
  const [activeReceivingPo, setActiveReceivingPo] = useState<string>('');
  const [grnHeader, setGrnHeader] = useState<GrnHeaderMetadata>({
    grnNo: '',
    grnDate: new Date().toISOString().slice(0, 10),
    customerName: 'BASKIT',
    supplierName: '',
    dnNumber: '',
    batchNumber: '',
    vehicleNo: '-',
    vehicleType: 'Grand Max',
    receivedBy: currentUser?.fullName || '',
    checkedBy: '',
    approvedBy: '',
  });
  const [grnRows, setGrnRows] = useState<GrnRowDraft[]>([]);
  const [grnSearch, setGrnSearch] = useState('');
  const [createBackorderOnShortfall, setCreateBackorderOnShortfall] = useState(true);
  const [expandedAsnPos, setExpandedAsnPos] = useState<Record<string, boolean>>({});
  const [expandedGrnKeys, setExpandedGrnKeys] = useState<Record<string, boolean>>({});
  const [historyViewMode, setHistoryViewMode] = useState<'GRN_DOCS' | 'SKU_ROWS'>('GRN_DOCS');
  const [historyStartDate, setHistoryStartDate] = useState('');
  const [historyEndDate, setHistoryEndDate] = useState('');
  const [selectedHistoryIds, setSelectedHistoryIds] = useState<string[]>([]);
  const [putawayLocationOverrides, setPutawayLocationOverrides] = useState<Record<string, string>>({});

  // GRN Print / PDF Preview Modal & Barcode Camera Scanner
  const [printPreviewDoc, setPrintPreviewDoc] = useState<GrnDocument | null>(null);
  const [scanningBarcodeRowId, setScanningBarcodeRowId] = useState<string | null>(null);

  const catalogBySkuMap = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    for (const c of catalog) {
      const key = (c.skuId || c.sku || c.id || '').trim().toUpperCase();
      if (key) map.set(key, c);
    }
    return map;
  }, [catalog]);

  // =========================================================================
  // ADMIN UPLOAD / IMPORT MODAL STATE
  // =========================================================================
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeImportTab, setActiveImportTab] = useState<'pdf' | 'excel' | 'text' | 'manual'>('pdf');

  // Dedicated PDF Surat Jalan Upload State
  const [pdfParsing, setPdfParsing] = useState(false);
  const [pdfFileName, setPdfFileName] = useState('');
  const [pdfDocType, setPdfDocType] = useState<PdfInboundDocType>('DELIVERY_NOTE');
  const [pdfMode, setPdfMode] = useState<PdfInboundMode>('OUTSTANDING_REMAINING');
  const [pdfPoNumber, setPdfPoNumber] = useState('');
  const [pdfBatchNumber, setPdfBatchNumber] = useState('');
  const [pdfSupplierName, setPdfSupplierName] = useState('');
  const [pdfCustomerName, setPdfCustomerName] = useState('BASKIT');
  const [pdfDocDate, setPdfDocDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [pdfNotes, setPdfNotes] = useState('');
  const [pdfDraftRows, setPdfDraftRows] = useState<PdfDraftRow[]>([]);
  const [pdfRawLinesCache, setPdfRawLinesCache] = useState<string[]>([]);
  const pdfFileInputRef = useRef<HTMLInputElement>(null);

  // Legacy Excel / Text / Manual Import State
  const [executionMode, setExecutionMode] = useState<'INSTANT_PUTAWAY' | 'INBOUND_QUEUE'>('INBOUND_QUEUE');
  const [poNumber, setPoNumber] = useState(() => {
    const today = new Date();
    const yyyymm = today.toISOString().slice(0, 7).replace('-', '');
    return `PO-${yyyymm}-${Math.floor(100 + Math.random() * 900)}`;
  });
  const [supplierName, setSupplierName] = useState('Supplier Contoh');
  const [customerName, setCustomerName] = useState('BASKIT');
  const [defaultLocation, setDefaultLocation] = useState('RAK-A01');
  const [defaultExpDate, setDefaultExpDate] = useState(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 2);
    return d.toISOString().slice(0, 10);
  });
  const [qcStatus, setQcStatus] = useState<'OUTSTANDING' | 'RECEIVED' | 'QC_HOLD'>('OUTSTANDING');
  const [notes, setNotes] = useState('ASN / Outstanding Inbound');
  const [inputText, setInputText] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedSku, setSelectedSku] = useState('');
  const [manualQty, setManualQty] = useState('');
  const [manualLoc, setManualLoc] = useState('');
  const [manualExp, setManualExp] = useState('');
  const [manualPc, setManualPc] = useState('');
  const [parsedRows, setParsedRows] = useState<ParsedInboundRow[]>([]);

  // Search & Filters for Putaway / History
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');

  // Smart Rack Suggestion Helper
  const suggestPutawayLocation = (sku: string) => {
    const existing = stock.filter(
      s =>
        s.skuId.toUpperCase() === sku.toUpperCase() &&
        s.location !== 'TRANSIT' &&
        s.location.toUpperCase() !== 'KARANTINA' &&
        !['Damage', 'Expired', 'Karantina'].includes(getStockStatus(s))
    );
    if (existing.length > 0) {
      return existing[0].location;
    }
    return defaultLocation || 'RAK-A01';
  };

  // =========================================================================
  // PARSE EXCEL / TEXT / MANUAL LINES
  // =========================================================================
  useEffect(() => {
    if (!inputText.trim()) {
      setParsedRows([]);
      return;
    }

    const lines = inputText.split('\n');
    const results: ParsedInboundRow[] = [];
    let detectedPoInText = '';
    let detectedSupplierInText = '';

    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return;

      let parts: string[];
      if (trimmed.includes('\t')) {
        parts = trimmed.split('\t').map(p => p.trim());
      } else if (trimmed.includes('|')) {
        parts = trimmed.split('|').map(p => p.trim());
      } else if (trimmed.includes(';')) {
        parts = trimmed.split(';').map(p => p.trim());
      } else if (trimmed.includes(',')) {
        parts = trimmed.split(',').map(p => p.trim());
      } else {
        parts = trimmed.split(/\s+/).map(p => p.trim());
      }
      parts = parts.filter(p => p.length > 0);
      if (parts.length === 0) return;

      const firstCellNorm = (parts[0] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const secondCellNorm = (parts[1] || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      const isHeaderFirst = /^(sku|skuid|kodesku|kodebarang|kode|itemcode|nopo|nomorpo|supplier|principal|no)$/.test(firstCellNorm);
      const isHeaderSecond = /^(qty|quantity|jumlah|pcs|supplier|principal|namabarang|itemname|deskripsi|nama)$/.test(secondCellNorm);
      if (isHeaderFirst && isHeaderSecond) return;

      let rowSku = '';
      let rowName = '';
      let rowQtyStr = '';
      let rowLoc = '';
      let rowExp = '';
      let rowPo = '';
      let rowSupplier = '';
      let rowNotes = '';
      let rowBarcode = '';
      let rowCondition: 'GOOD' | 'DAMAGE' = 'GOOD';
      let rowBoxCount = '';
      let rowPc = '';

      if (parts[0] === 'TKS' && parts.length >= 6) {
        rowBarcode = parts[1] === '-' ? '' : parts[1] || '';
        rowSku = parts[2] || '';
        rowQtyStr = parts[3] || '';
        const rawCond = (parts[4] || 'GOOD').toUpperCase();
        rowCondition = /DAMAGE|RUSAK|KARANTINA|BAD/.test(rawCond) ? 'DAMAGE' : 'GOOD';
        rowExp = parts[5] || '';
        rowBoxCount = parts[6] === '-' ? '' : parts[6] || '';
        rowLoc = rowCondition === 'DAMAGE' ? 'KARANTINA' : parts[7] || defaultLocation || 'RAK-A01';
        rowName = parts[8] || '';
        rowPc = parts[9] || '';
        rowNotes = [rowCondition === 'DAMAGE' ? 'Kondisi: Damage' : 'Kondisi: Good', rowBoxCount ? `Box: ${rowBoxCount}` : '']
          .filter(Boolean)
          .join(' · ');
      } else if (
        parts.length >= 6 &&
        (parts[0].toUpperCase().startsWith('PO') || parts[0].includes('/') || isNaN(Number(parts[1].replace(/[^\d]/g, ''))))
      ) {
        rowPo = parts[0] || '';
        rowSupplier = parts[1] || '';
        rowSku = parts[2] || '';
        rowName = parts[3] || '';
        rowQtyStr = parts[4] || '';
        rowLoc = parts[5] || '';
        rowExp = parts[6] || '';
        rowNotes = parts[7] || '';
        rowPc = parts[8] || '';
      } else if (parts.length >= 5 && !/^\d+$/.test((parts[1] || '').trim())) {
        rowSku = parts[0] || '';
        rowName = parts[1] || '';
        rowQtyStr = parts[2] || '';
        rowLoc = parts[3] || '';
        rowExp = parts[4] || '';
        rowPc = parts[5] || '';
      } else {
        rowSku = parts[0] || '';
        rowQtyStr = parts[1] || '';
        rowLoc = parts[2] || '';
        rowExp = parts[3] || '';
        rowPc = parts[4] || '';
      }

      if (rowPo && !detectedPoInText) detectedPoInText = rowPo;
      if (rowSupplier && !detectedSupplierInText) detectedSupplierInText = rowSupplier;

      if (!rowSku) {
        results.push({
          id: `line-${idx}`,
          lineIndex: idx,
          skuId: 'UNKNOWN',
          skuName: 'Unknown Item',
          qty: 0,
          location: defaultLocation || 'RAK-A01',
          expiredDate: normalizeDateToDmy(defaultExpDate) || '31/12/2028',
          originalText: trimmed,
          isValid: false,
          error: 'Format baris tidak valid. SKU ID tidak ditemukan.',
        });
        return;
      }

      const cleanSkuId = findSkuId(rowSku).toUpperCase();
      const sanitizedQty = /^\d+$/.test(rowQtyStr.trim()) ? Number(rowQtyStr) : NaN;
      const lineLoc = (rowLoc || defaultLocation || 'RAK-A01').toUpperCase();
      const lineExpDate = normalizeDateToDmy(rowExp) || normalizeDateToDmy(defaultExpDate) || '31/12/2028';

      if (!Number.isSafeInteger(sanitizedQty) || sanitizedQty <= 0) {
        results.push({
          id: `line-${idx}`,
          lineIndex: idx,
          skuId: cleanSkuId,
          skuName: 'Item Belum Terdeteksi',
          qty: 0,
          location: lineLoc,
          expiredDate: lineExpDate,
          originalText: trimmed,
          isValid: false,
          error: `Kuantitas "${rowQtyStr || '0'}" harus berupa angka bulat positif.`,
        });
        return;
      }

      const catalogMatch = catalog.find(
        c => c.skuId.toUpperCase() === cleanSkuId || c.skuId.toUpperCase() === rowSku.toUpperCase()
      );
      const stockMatch = stock.find(
        s => s.skuId.toUpperCase() === cleanSkuId || s.skuId.toUpperCase() === rowSku.toUpperCase()
      );
      const skuName = resolvePreferredSkuName(cleanSkuId, catalogMatch?.skuName, rowName, stockMatch?.skuName);

      results.push({
        id: `line-${idx}`,
        lineIndex: idx,
        skuId: cleanSkuId,
        skuName,
        brand: catalogMatch?.brand || (skuName.split(/\s+/)[0] || '').toUpperCase(),
        uom: 'PCS',
        qty: sanitizedQty,
        location: lineLoc,
        expiredDate: lineExpDate,
        productionCode: normalizeProductionCode(rowPc) || undefined,
        poNumber: rowPo,
        supplierName: rowSupplier,
        notes: rowNotes,
        barcode: rowBarcode || catalogMatch?.barcode || undefined,
        condition: rowCondition,
        boxCount: rowBoxCount || undefined,
        originalText: trimmed,
        isValid: true,
        isNewCatalogSku: !catalogMatch,
      });
    });

    if (detectedPoInText && (!poNumber || poNumber.startsWith('PO-'))) {
      setPoNumber(detectedPoInText);
    }
    if (detectedSupplierInText && (!supplierName || supplierName === 'Supplier Contoh')) {
      setSupplierName(detectedSupplierInText);
    }

    setParsedRows(results);
  }, [inputText, defaultLocation, defaultExpDate, catalog, stock]);

  // =========================================================================
  // ADMIN PDF SURAT JALAN PARSER & PUBLISHER
  // =========================================================================
  const hydratePdfDraftFromLines = (lines: string[], mode: PdfInboundMode, filename: string) => {
    let result = parseInboundPdfLines(lines, catalog, mode);
    if (result.items.length === 0 && mode === 'OUTSTANDING_REMAINING' && result.rawRows.length > 0) {
      result = parseInboundPdfLines(lines, catalog, 'OUTSTANDING_LIST');
    }
    if (result.items.length === 0) {
      alert(
        'Tidak ada baris barang yang terdeteksi dari PDF ini. Pastikan PDF berupa teks digital (seperti Delivery Note Baskit atau GRN, bukan hasil foto scan).'
      );
      return;
    }

    setPdfFileName(filename);
    setPdfDocType(result.docType);
    setPdfPoNumber(result.poNumber || `DN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`);
    setPdfBatchNumber(result.batchNumber || '');
    setPdfSupplierName(result.supplierName || 'Supplier');
    setPdfCustomerName(normalizeCustomerShortLabel(result.customerName || result.supplierName));
    setPdfDocDate(dmyToDateInput(result.docDate) || new Date().toISOString().slice(0, 10));
    setPdfNotes(
      result.docType === 'DELIVERY_NOTE'
        ? `Surat Jalan PDF: ${filename}${result.batchNumber ? ` · ${result.batchNumber}` : ''}`
        : `Upload PDF GRN/Outstanding: ${filename}${result.grnNo ? ` · ${result.grnNo}` : ''}`
    );

    const rows: PdfDraftRow[] = result.items.map((item, idx) => ({
      id: `pdf-row-${idx}-${crypto.randomUUID().slice(0, 8)}`,
      brand: item.brand || (item.itemName.split(/\s+/)[0] || '').toUpperCase(),
      skuId: item.skuId,
      skuName: item.itemName,
      barcode: item.barcode || '',
      uom: item.uom || 'PCS',
      listQty: item.qty,
      matchedCatalog: item.matchedCatalog,
    }));
    setPdfDraftRows(rows);
  };

  const processSuratJalanPdfFile = async (file: File) => {
    setPdfParsing(true);
    try {
      const pdfLines = await extractPdfLinesFromFile(file);
      setPdfRawLinesCache(pdfLines);
      hydratePdfDraftFromLines(pdfLines, pdfMode, file.name);
    } catch (err) {
      console.error('Error reading PDF:', err);
      alert('Gagal membaca file PDF. Pastikan file tidak terenkripsi dan berupa PDF teks digital.');
    } finally {
      setPdfParsing(false);
    }
  };

  const handlePublishSuratJalan = async () => {
    if (!isAdmin) {
      alert('Hanya Admin / Administrator yang dapat mengunggah Surat Jalan.');
      return;
    }
    if (inboundLock.current) return;
    const cleanPo = pdfPoNumber.trim();
    if (!cleanPo) {
      alert('Nomor DN / Purchase ID wajib diisi.');
      return;
    }
    const validRows = pdfDraftRows.filter(r => r.skuName.trim() && Number.isSafeInteger(r.listQty) && r.listQty > 0);
    if (validRows.length === 0) {
      alert('Belum ada baris barang valid dari PDF Surat Jalan.');
      return;
    }

    inboundLock.current = true;
    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      const operatorName = currentUser?.fullName || 'Admin WMS';
      const newItems: InboundReceiptItem[] = validRows.map((row, idx) => {
        const cleanSku = (row.skuId.trim() || fallbackSkuFromName(row.skuName)).toUpperCase();
        return {
          id: `INB-${crypto.randomUUID()}`,
          poNumber: cleanPo,
          supplierName: pdfSupplierName.trim() || 'Supplier',
          customerName: pdfCustomerName.trim() || 'BASKIT',
          skuId: cleanSku,
          skuName: row.skuName.trim(),
          brand: (row.brand || (row.skuName.split(/\s+/)[0] || '')).trim().toUpperCase(),
          barcode: row.barcode.trim() || undefined,
          uom: (row.uom || 'PCS').trim().toUpperCase(),
          expiredDate: '',
          expectedQty: row.listQty,
          actualQty: 0,
          acceptedQty: 0,
          receivedQty: row.listQty,
          damageQty: 0,
          discrepancy: -row.listQty,
          boxCount: 0,
          boxNumber: '',
          remarks: '',
          targetLocation: '',
          status: 'OUTSTANDING',
          receivedDate: todayIso,
          docDate: pdfDocDate || todayIso,
          operator: operatorName,
          notes: (pdfNotes || `Surat Jalan ${cleanPo}`).trim(),
          batchNumber: pdfBatchNumber.trim() || null,
          lineOrder: idx + 1,
        };
      });

      await commitInbound(null, [], newItems);

      const totalList = validRows.reduce((s, r) => s + r.listQty, 0);
      setPdfDraftRows([]);
      setPdfRawLinesCache([]);
      setPdfFileName('');
      setPdfPoNumber('');
      setPdfBatchNumber('');
      setIsModalOpen(false);
      setFulfillmentStage('OUTSTANDING');
      alert(
        `✓ SURAT JALAN DITERBITKAN KE ANTREAN OPERATOR INBOUND\n\nDN / PO: ${cleanPo}\nCustomer: ${pdfCustomerName || 'BASKIT'}\nTotal Item: ${validRows.length} SKU (${formatNumber(totalList)} Pcs)\n\nOperator Inbound kini dapat membuka dokumen ini untuk cek fisik dan mengisi GRN.`
      );
    } catch (e: any) {
      alert(e?.message || 'Gagal menerbitkan Surat Jalan. Pastikan migrasi SQL terbaru sudah diterapkan.');
    } finally {
      inboundLock.current = false;
    }
  };

  // =========================================================================
  // EXCEL / CSV / MANUAL HANDLERS (ADMIN)
  // =========================================================================
  const handleDownloadTemplateExcel = () => {
    const templateData = [
      { Barcode: '8991234560001', 'SKU ID': 'SKU-001', Qty: 120, 'Kondisi Barang': 'Good', 'ED Barang': '15/08/2028', 'Kode Produksi': 'P2608A', 'Jumlah Box': 5 },
      { Barcode: '8991234560002', 'SKU ID': 'SKU-002', Qty: 24, 'Kondisi Barang': 'Damage', 'ED Barang': '31/12/2027', 'Kode Produksi': '', 'Jumlah Box': 1 },
    ];
    const worksheet = XLSX.utils.json_to_sheet(templateData);
    worksheet['!cols'] = [{ wch: 20 }, { wch: 18 }, { wch: 12 }, { wch: 18 }, { wch: 16 }, { wch: 16 }, { wch: 14 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'TEMPLATE_INBOUND');
    XLSX.writeFile(workbook, 'Template_Inbound_Upload_OD.xlsx');
  };

  const handleDownloadTemplateCsv = () => {
    const csvContent =
      'data:text/csv;charset=utf-8,' +
      'No PO,Supplier,SKU ID,Nama Barang,Qty Diterima,Lokasi Target,Expired Date,Catatan,Kode Produksi\n' +
      'PO-2026/09/001,Supplier Contoh,SKU-001,Barang Contoh 1,240,RAK-A01,15/08/2028,Penerimaan Inbound,P2608A\n';
    const link = document.createElement('a');
    link.setAttribute('href', encodeURI(csvContent));
    link.setAttribute('download', 'Template_Import_Inbound_Massal.csv');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const processExcelFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const worksheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows: any[] = XLSX.utils.sheet_to_json(worksheet);
        if (rows.length === 0) {
          alert('File Excel/CSV tidak memiliki data baris untuk diproses.');
          return;
        }
        const lines: string[] = [];
        let detectedPo = '';
        let detectedSupplier = '';

        rows.forEach(row => {
          const keys = Object.keys(row);
          const isProductionCodeKey = (k: string) => /produksi|production|^lot|nolot|lotno|lotnumber/.test(k.toLowerCase().replace(/[^a-z0-9]/g, ''));
          const findKeyVal = (candidates: string[], allowProductionCode = false) => {
            const matchedKey = keys.find(k => {
              if (!allowProductionCode && isProductionCodeKey(k)) return false;
              const cleanKey = k.toLowerCase().replace(/[^a-z0-9]/g, '');
              return candidates.some(c => {
                const cleanC = c.toLowerCase().replace(/[^a-z0-9]/g, '');
                return cleanKey === cleanC || cleanKey.includes(cleanC);
              });
            });
            const val = matchedKey !== undefined ? row[matchedKey] : '';
            return val !== undefined && val !== null ? String(val).trim() : '';
          };

          const rawBarcode = findKeyVal(['barcode', 'ean', 'upc', 'kodebarcode']);
          const rawSkuId = findKeyVal(['skuid', 'sku', 'kodesku', 'kodebarang', 'kode', 'itemcode', 'itemno', 'kodeproduk', 'productcode', 'idbarang', 'id']);
          const rawName = findKeyVal(['namabarang', 'namaproduk', 'productname', 'itemname', 'nama', 'deskripsi', 'description']);
          const rawQty = findKeyVal(['qtyditerimapcs', 'qtyditerima', 'listquantity', 'qty', 'quantity', 'jumlah', 'pcs', 'kuantitas', 'totalqty', 'stokmasuk']);
          const rawCondition = findKeyVal(['kondisibarang', 'kondisi', 'condition', 'statusbarang']);
          const rawExpiredDate = findKeyVal(['edbarang', 'expireddate', 'expdate', 'ed', 'tanggalexp', 'tanggaled', 'expired', 'kadaluarsa']);
          const rawProductionCode = normalizeProductionCode(findKeyVal(['kodeproduksi', 'productioncode', 'prodcode', 'lotnumber', 'lotno', 'nolot'], true));
          const rawBoxCount = findKeyVal(['jumlahbox', 'box', 'jmlbox', 'totalbox', 'karton', 'ctn']);
          const rawLocation = findKeyVal(['lokasitarget', 'targetlocation', 'lokasi', 'rak', 'bin', 'raktarget']);
          const po = findKeyVal(['noposuratjalan', 'dnnumber', 'purchaseid', 'nopo', 'ponumber', 'suratjalan', 'nosj', 'po']);
          const supplier = findKeyVal(['supplierprincipal', 'supplier', 'principal', 'penjual', 'vendor']);

          if (po && !detectedPo) detectedPo = po;
          if (supplier && !detectedSupplier) detectedSupplier = supplier;

          let skuId = rawSkuId;
          if (!skuId && rawBarcode) {
            const matchedByBarcode = stock.find(s => (s.barcode || '').trim().toUpperCase() === rawBarcode.toUpperCase());
            skuId = matchedByBarcode ? matchedByBarcode.skuId : findSkuId(rawBarcode);
          }
          if (!skuId && rawName) {
            const catMatch = catalog.find(
              c => c.skuName.toLowerCase().includes(rawName.toLowerCase()) || rawName.toLowerCase().includes(c.skuName.toLowerCase())
            );
            skuId = catMatch ? catMatch.skuId : fallbackSkuFromName(rawName);
          }

          const cleanQty = /^\d+$/.test(String(rawQty).trim()) ? Number(rawQty) : NaN;
          if (skuId) {
            const exp = normalizeDateToDmy(rawExpiredDate) || normalizeDateToDmy(defaultExpDate) || '31/12/2028';
            const qtyStr = Number.isSafeInteger(cleanQty) && cleanQty > 0 ? String(cleanQty) : `INVALID:${rawQty}`;
            const isDamage = /damage|rusak|karantina|bad/i.test(rawCondition);
            const cleanName = rawName ? rawName.replace(/\t/g, ' ').trim() : '';
            if (rawBarcode || rawCondition || rawBoxCount || rawProductionCode) {
              lines.push(`TKS\t${rawBarcode || '-'}\t${skuId}\t${qtyStr}\t${isDamage ? 'DAMAGE' : 'GOOD'}\t${exp}\t${rawBoxCount || '-'}\t${rawLocation || defaultLocation}\t${cleanName.replace(/\t/g, ' ')}${rawProductionCode ? `\t${rawProductionCode}` : ''}`);
            } else {
              const loc = rawLocation || defaultLocation || 'RAK-A01';
              lines.push(cleanName ? `${skuId}\t${cleanName}\t${qtyStr}\t${loc}\t${exp}` : `${skuId}\t${qtyStr}\t${loc}\t${exp}`);
            }
          }
        });

        if (detectedPo && (!poNumber || poNumber.startsWith('PO-'))) setPoNumber(detectedPo);
        if (detectedSupplier && (!supplierName || supplierName === 'Supplier Contoh')) setSupplierName(detectedSupplier);
        if (lines.length > 0) {
          setInputText(prev => (prev ? `${prev}\n${lines.join('\n')}` : lines.join('\n')));
          alert(`✓ ${lines.length} baris SKU dimuat dari file "${file.name}"!`);
        } else {
          alert('Format kolom tidak terdeteksi. Pastikan file memuat minimal kolom SKU ID / Nama Barang dan Qty.');
        }
      } catch (err) {
        console.error('Error reading file:', err);
        alert('Gagal membaca file. Pastikan file berformat Excel (.xlsx, .xls) atau .csv');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleExcelFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf') {
      setActiveImportTab('pdf');
      void processSuratJalanPdfFile(file);
    } else {
      processExcelFile(file);
    }
    if (event.target) event.target.value = '';
  };

  const handleAddManualRow = () => {
    if (!selectedSku || !manualQty) {
      alert('Pilih SKU ID dan masukkan Jumlah.');
      return;
    }
    const qtyNum = /^\d+$/.test(manualQty.trim()) ? Number(manualQty) : NaN;
    if (!Number.isSafeInteger(qtyNum) || qtyNum <= 0) {
      alert('Jumlah harus berupa bilangan bulat positif.');
      return;
    }
    const loc = manualLoc.trim() ? manualLoc.trim().toUpperCase() : defaultLocation || 'RAK-A01';
    const exp = manualExp.trim() ? normalizeDateToDmy(manualExp.trim()) : normalizeDateToDmy(defaultExpDate) || '31/12/2028';
    const pc = normalizeProductionCode(manualPc);
    const newLine = `${selectedSku}\t${qtyNum}\t${loc}\t${exp}${pc ? `\t${pc}` : ''}`;
    setInputText(prev => (prev ? `${prev}\n${newLine}` : newLine));
    setSelectedSku('');
    setManualQty('');
    setManualLoc('');
    setManualExp('');
    setManualPc('');
  };

  const handleRemoveParsedRow = (index: number) => {
    const targetRow = parsedRows[index];
    if (!targetRow) return;
    const rawLines = inputText.split('\n');
    rawLines.splice(targetRow.lineIndex, 1);
    setInputText(rawLines.join('\n'));
  };

  const handleUpdateRowLocation = (index: number, newLoc: string) => {
    const targetRow = parsedRows[index];
    if (!targetRow) return;
    const rawLines = inputText.split('\n');
    if (rawLines[targetRow.lineIndex] !== undefined) {
      const cleanLoc = newLoc.toUpperCase();
      if (targetRow.poNumber || targetRow.supplierName) {
        rawLines[targetRow.lineIndex] = `${targetRow.poNumber || poNumber}\t${targetRow.supplierName || supplierName}\t${targetRow.skuId}\t${targetRow.skuName}\t${targetRow.qty}\t${cleanLoc}\t${targetRow.expiredDate}\t${targetRow.notes || ''}${targetRow.productionCode ? `\t${targetRow.productionCode}` : ''}`;
      } else if (targetRow.skuName && targetRow.skuName !== `${targetRow.skuId} Product`) {
        rawLines[targetRow.lineIndex] = `${targetRow.skuId}\t${targetRow.skuName}\t${targetRow.qty}\t${cleanLoc}\t${targetRow.expiredDate}${targetRow.productionCode ? `\t${targetRow.productionCode}` : ''}`;
      } else {
        rawLines[targetRow.lineIndex] = `${targetRow.skuId}\t${targetRow.qty}\t${cleanLoc}\t${targetRow.expiredDate}${targetRow.productionCode ? `\t${targetRow.productionCode}` : ''}`;
      }
      setInputText(rawLines.join('\n'));
    }
  };

  const handleExecuteInboundBatch = async (e?: React.FormEvent | React.MouseEvent) => {
    if (!isAdmin) return;
    if (inboundLock.current) return;
    inboundLock.current = true;
    try {
      if (e && e.preventDefault) e.preventDefault();
      const activePo =
        poNumber.trim() || `PO-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(100 + Math.random() * 900)}`;
      const activeSupplier = supplierName.trim() || 'Supplier Contoh';
      const activeCustomer = customerName.trim() || 'BASKIT';

      if (parsedRows.some(r => !r.isValid || !Number.isSafeInteger(r.qty) || r.qty <= 0)) {
        alert('Masih ada baris inbound tidak valid. Perbaiki atau hapus baris tersebut sebelum menyimpan.');
        return;
      }
      if (executionMode === 'INSTANT_PUTAWAY' && qcStatus === 'QC_HOLD') {
        alert('QC Hold tidak boleh langsung masuk stok. Pilih Simpan ke Antrean Inbound.');
        return;
      }
      const validRows = parsedRows.filter(r => r.isValid);
      if (validRows.length === 0) {
        alert('Belum ada SKU valid yang diinput.');
        return;
      }

      const timestampStr = new Date().toISOString().split('T')[0];
      const operatorName = currentUser?.fullName || 'WMS Inbound Officer';

      if (executionMode === 'INSTANT_PUTAWAY') {
        const activeWh = availableWarehouses.find(w => w.id === selectedWarehouseId) || availableWarehouses[0];
        const activeWhId = activeWh?.id || 'WH-CENTRAL';
        for (const row of validRows) {
          if (row.condition !== 'DAMAGE' && /karantina|quarantine|qc[ _-]*hold|damage|rusak/i.test(row.location)) {
            alert(`Rak tujuan [${row.location}] merupakan lokasi karantina/rusak. Ubah ke rak normal.`);
            return;
          }
          const normEd = normalizeDateToDmy(row.expiredDate);
          const targetId = getCanonicalStockId(row.skuId, normEd, row.location, activeWhId, row.productionCode);
          const index = findStockIndex(stock, row.skuId, normEd, row.location, targetId, activeWhId, row.productionCode);
          if (index !== -1) {
            const existingStatus = getStockStatus(stock[index]);
            if (row.condition !== 'DAMAGE' && ['Damage', 'Expired'].includes(existingStatus)) {
              alert(`Rak tujuan [${row.location}] berisi stok "${existingStatus}" untuk SKU [${row.skuId}]. Pilih rak lain.`);
              return;
            }
          }
        }
        const updatedStock = [...stock];
        const batchLogs: Omit<DccLog, 'id' | 'timestamp'>[] = [];

        validRows.forEach(row => {
          const normEd = normalizeDateToDmy(row.expiredDate);
          const targetId = getCanonicalStockId(row.skuId, normEd, row.location, activeWhId, row.productionCode);
          const existingIndex = findStockIndex(updatedStock, row.skuId, normEd, row.location, targetId, activeWhId, row.productionCode);
          const packSpec = getProductPackSizes(row.skuId);
          const nextStatus = row.condition === 'DAMAGE' ? 'Damage' : getExpiredStatus(normEd);

          if (existingIndex !== -1) {
            const currentItem = updatedStock[existingIndex];
            const newQty = currentItem.qty + row.qty;
            const packs = calculatePackQuantities(newQty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            updatedStock[existingIndex] = {
              ...currentItem,
              barcode: row.barcode || currentItem.barcode,
              qty: newQty,
              qtyCtn: packs.qtyCtn,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: nextStatus,
            };
          } else {
            const packs = calculatePackQuantities(row.qty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            const activeWh = availableWarehouses.find(w => w.id === selectedWarehouseId) || availableWarehouses[0];
            updatedStock.push({
              id: targetId,
              skuId: row.skuId,
              skuName: row.skuName,
              brand: row.brand,
              barcode: row.barcode,
              expiredDate: normEd,
              productionCode: row.productionCode || undefined,
              location: row.location,
              qty: row.qty,
              totalQtySku: row.qty,
              qtyCtnSize: packSpec.qtyCtnSize,
              qtyCtn: packs.qtyCtn,
              qtyInnerSize: packSpec.qtyInnerSize,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: nextStatus,
              warehouseId: activeWh?.id || 'WH-CENTRAL',
              warehouseName: activeWh?.name || 'Gudang Pusat',
            });
          }

          batchLogs.push({
            type: 'INBOUND',
            skuId: row.skuId,
            skuName: row.skuName,
            locationFrom: `PO: ${activePo}`,
            locationTo: row.location,
            qty: row.qty,
            description: `Inbound Upload PO: ${activePo} [${row.condition || 'GOOD'}]${row.boxCount ? ` · Box: ${row.boxCount}` : ''}`,
            user: operatorName,
            expiredDate: normEd,
            productionCode: row.productionCode || undefined,
            warehouseId: selectedWarehouseId || 'WH-CENTRAL',
          });
        });

        const newItems: InboundReceiptItem[] = validRows.map((row, idx) => ({
          id: `INB-${crypto.randomUUID()}`,
          poNumber: activePo,
          supplierName: activeSupplier,
          customerName: activeCustomer,
          skuId: row.skuId,
          skuName: row.skuName,
          brand: row.brand,
          barcode: row.barcode,
          uom: row.uom || 'PCS',
          expiredDate: normalizeDateToDmy(row.expiredDate),
          productionCode: row.productionCode || undefined,
          expectedQty: row.qty,
          actualQty: row.qty,
          acceptedQty: row.condition === 'DAMAGE' ? 0 : row.qty,
          receivedQty: row.qty,
          damageQty: row.condition === 'DAMAGE' ? row.qty : 0,
          discrepancy: 0,
          boxCount: row.boxCount ? Number(row.boxCount) || 0 : 0,
          boxNumber: row.boxCount || '1',
          targetLocation: row.location,
          status: 'PUTAWAY',
          receivedDate: timestampStr,
          operator: operatorName,
          notes: (notes || 'Penerimaan Inbound Massal').trim(),
          lineOrder: idx + 1,
        }));

        await commitInbound(updatedStock, batchLogs, newItems);
        const totalPcs = validRows.reduce((sum, r) => sum + r.qty, 0);
        alert(`✓ SUKSES INBOUND MASSAL (DIRECT PUTAWAY)\n\nDN / PO: ${activePo}\nTotal: ${validRows.length} SKU (${formatNumber(totalPcs)} Pcs)`);
      } else {
        const newItems: InboundReceiptItem[] = validRows.map((row, idx) => ({
          id: `INB-${crypto.randomUUID()}`,
          poNumber: activePo,
          supplierName: activeSupplier,
          customerName: activeCustomer,
          skuId: row.skuId,
          skuName: row.skuName,
          brand: row.brand,
          barcode: row.barcode,
          uom: row.uom || 'PCS',
          expiredDate: normalizeDateToDmy(row.expiredDate) || '',
          productionCode: row.productionCode || undefined,
          expectedQty: row.qty,
          actualQty: qcStatus === 'OUTSTANDING' ? 0 : row.qty,
          acceptedQty: qcStatus === 'OUTSTANDING' ? 0 : row.qty,
          receivedQty: row.qty,
          damageQty: 0,
          discrepancy: qcStatus === 'OUTSTANDING' ? -row.qty : 0,
          boxCount: row.boxCount ? Number(row.boxCount) || 0 : 0,
          boxNumber: row.boxCount || '',
          targetLocation: qcStatus === 'OUTSTANDING' ? '' : row.location,
          status: qcStatus,
          receivedDate: timestampStr,
          operator: operatorName,
          notes: (notes || 'ASN / Outstanding Inbound').trim(),
          lineOrder: idx + 1,
        }));

        await commitInbound(null, [], newItems);
        setFulfillmentStage(qcStatus === 'OUTSTANDING' ? 'OUTSTANDING' : 'PUTAWAY');
        const totalPcs = validRows.reduce((sum, r) => sum + r.qty, 0);
        alert(`✓ SUKSES MENYIMPAN SURAT JALAN / ANTREAN INBOUND\n\nDN / PO: ${activePo}\nTotal: ${validRows.length} SKU (${formatNumber(totalPcs)} Pcs)`);
      }

      setInputText('');
      setPoNumber(`PO-${new Date().toISOString().slice(0, 7).replace('-', '')}-${Math.floor(100 + Math.random() * 900)}`);
      setNotes('ASN / Outstanding Inbound');
      setIsModalOpen(false);
    } catch (err: any) {
      alert(err?.message || 'Inbound gagal disimpan.');
    } finally {
      inboundLock.current = false;
    }
  };

  // =========================================================================
  // STAGE 1 & STAGE 2: SURAT JALAN -> OPERATOR GRN FORM
  // =========================================================================
  const outstandingItems = useMemo(
    () => inboundHistory.filter(i => i.status === 'OUTSTANDING'),
    [inboundHistory]
  );

  const outstandingByPo = useMemo(() => {
    const map = new Map<string, InboundReceiptItem[]>();
    for (const item of outstandingItems) {
      const list = map.get(item.poNumber) || [];
      list.push(item);
      map.set(item.poNumber, list);
    }
    return [...map.entries()].map(([po, items]) => {
      const sorted = [...items].sort((a, b) => (a.lineOrder ?? 9999) - (b.lineOrder ?? 9999));
      const partialProgress = summarizeDnPartialProgress(po, inboundHistory);
      return {
        poNumber: po,
        supplierName: sorted[0]?.supplierName || '-',
        customerName: sorted[0]?.customerName || normalizeCustomerShortLabel(sorted[0]?.supplierName),
        batchNumber: sorted[0]?.batchNumber || '',
        docDate: sorted[0]?.docDate || sorted[0]?.receivedDate || '-',
        receivedDate: sorted[0]?.receivedDate || '-',
        skuCount: sorted.length,
        totalExpected: sorted.reduce((sum, i) => sum + (i.expectedQty ?? i.receivedQty), 0),
        items: sorted,
        partialProgress,
      };
    });
  }, [outstandingItems, inboundHistory]);

  const existingGrnNos = useMemo(
    () => inboundHistory.map(i => i.grnNo || '').filter(Boolean),
    [inboundHistory]
  );

  const handleStartReceivingPo = (po: string) => {
    if (!po) {
      setActiveReceivingPo('');
      setGrnRows([]);
      return;
    }
    const group = outstandingByPo.find(g => g.poNumber === po);
    if (!group) return;

    const todayIso = new Date().toISOString().slice(0, 10);
    const activeWh = availableWarehouses.find(w => w.id === selectedWarehouseId);
    const whCode = (activeWh?.code || 'WH-TGR').replace(/^WH-CENTRAL$/i, 'WH-TGR');
    const custName = group.customerName || 'BASKIT';
    const nextGrnNo = generateGrnNumber(custName, todayIso, existingGrnNos, whCode);
    const nextPartNumber = computeNextInboundPartNumber(group.poNumber, inboundHistory);

    setGrnHeader({
      grnNo: nextGrnNo,
      grnDate: todayIso,
      customerName: custName,
      supplierName: group.supplierName,
      dnNumber: group.poNumber,
      batchNumber: group.batchNumber,
      vehicleNo: '-',
      vehicleType: 'Grand Max',
      receivedBy: currentUser?.fullName || '',
      checkedBy: '',
      approvedBy: '',
      partialPartNumber: nextPartNumber,
    });

    const initialRows: GrnRowDraft[] = group.items.map((item) => {
      const expected = item.expectedQty ?? item.receivedQty;
      const catMatch = catalogBySkuMap.get((item.skuId || '').trim().toUpperCase());
      const catBarcode = (catMatch?.barcode || '').trim();
      const resolvedBarcode = (item.barcode || '').trim() || (catBarcode && catBarcode !== '-' ? catBarcode : '');
      return {
        id: item.id,
        sourceItemId: item.id,
        isSplitRow: false,
        skuId: item.skuId,
        skuName: item.skuName,
        brand: (item.brand || catMatch?.brand || (item.skuName.split(/\s+/)[0] || '')).toUpperCase(),
        barcode: resolvedBarcode,
        uom: (item.uom || 'PCS').toUpperCase(),
        listQty: expected,
        actualQty: 0,
        damageQty: 0,
        boxNumber: item.boxNumber || '',
        expIso: dmyToDateInput(item.expiredDate),
        productionCode: item.productionCode || '',
        location: item.targetLocation || '',
        remarks: item.remarks || '',
      };
    });

    setActiveReceivingPo(po);
    setGrnRows(initialRows);
    setGrnSearch('');
    setCreateBackorderOnShortfall(true);
    setFulfillmentStage('RECEIVING');
  };

  const updateGrnRow = (rowId: string, patch: Partial<GrnRowDraft>) => {
    setGrnRows(prev => {
      const targetRow = prev.find(r => r.id === rowId);
      const targetSkuKey = targetRow ? targetRow.skuId.trim().toUpperCase() : '';
      return prev.map(row => {
        // Propagate physical barcode across split-box sibling rows of the same SKU
        if (row.id !== rowId) {
          if (patch.barcode !== undefined && targetSkuKey && row.skuId.trim().toUpperCase() === targetSkuKey) {
            return { ...row, barcode: patch.barcode };
          }
          return row;
        }
        const next = { ...row, ...patch };
        if (next.actualQty < 0) next.actualQty = 0;
        if (next.listQty < 0) next.listQty = 0;
        if (next.damageQty < 0) next.damageQty = 0;
        if (patch.damageQty !== undefined && next.damageQty > next.actualQty) {
          // Damage is still physically received -> automatically raise Actual Qty to match Damage Qty
          next.actualQty = next.damageQty;
        } else if (patch.actualQty !== undefined && next.damageQty > next.actualQty) {
          next.damageQty = next.actualQty;
        }
        // Auto-clear unreceived remark when operator enters actualQty > 0 or damageQty > 0
        if ((patch.actualQty !== undefined || patch.damageQty !== undefined) && next.actualQty > 0 && next.remarks === UNRECEIVED_REMARK) {
          next.remarks = '';
        }
        return next;
      });
    });
  };

  const handleSplitGrnRow = (rowId: string) => {
    const newId = `INB-${crypto.randomUUID()}`;
    setGrnRows(prev => splitGrnRow(prev, rowId, newId));
  };

  const handleRemoveSplitRow = (rowId: string) => {
    setGrnRows(prev => prev.filter(r => !(r.id === rowId && r.isSplitRow)));
  };

  const handleMarkRowUnreceived = (rowId: string) => {
    updateGrnRow(rowId, {
      actualQty: 0,
      damageQty: 0,
      boxNumber: '0',
      remarks: UNRECEIVED_REMARK,
    });
  };

  const handleFillAllMatchList = () => {
    setGrnRows(prev =>
      prev.map((row, idx) => ({
        ...row,
        actualQty: row.listQty,
        damageQty: 0,
        boxNumber: row.boxNumber && row.boxNumber !== '0' ? row.boxNumber : String(idx + 1),
        remarks: row.remarks === UNRECEIVED_REMARK ? '' : row.remarks,
      }))
    );
  };

  const handleResetAllActualZero = () => {
    setGrnRows(prev =>
      prev.map(row => ({
        ...row,
        actualQty: 0,
        damageQty: 0,
        boxNumber: '0',
        remarks: '',
      }))
    );
  };

  const activeReceivingGroup = useMemo(
    () => outstandingByPo.find(g => g.poNumber === activeReceivingPo) || null,
    [outstandingByPo, activeReceivingPo]
  );

  const activePartNumber =
    grnHeader.partialPartNumber || activeReceivingGroup?.partialProgress.nextPartNumber || 1;

  const plannedPartialBackorder = useMemo(() => {
    if (!activeReceivingGroup || grnRows.length === 0) {
      return { items: [], remainingRowCount: 0, remainingTotalQty: 0, nextPartNumber: activePartNumber + 1 };
    }
    const sourceLookup = new Map<string, InboundReceiptItem>(
      activeReceivingGroup.items.map(i => [i.id, i])
    );
    return planPartialInboundBackorder(grnRows, {
      poNumber: grnHeader.dnNumber || activeReceivingGroup.poNumber,
      grnNo: grnHeader.grnNo.trim() || 'DRAFT-GRN',
      currentPartNumber: activePartNumber,
      supplierName: grnHeader.supplierName || activeReceivingGroup.supplierName,
      customerName: grnHeader.customerName || activeReceivingGroup.customerName,
      batchNumber: grnHeader.batchNumber || activeReceivingGroup.batchNumber,
      docDate: activeReceivingGroup.docDate,
      receivedDate: grnHeader.grnDate || new Date().toISOString().slice(0, 10),
      operator: currentUser?.fullName || grnHeader.receivedBy || 'Operator Inbound',
      sourceLookup,
      idFactory: () => 'PREVIEW',
    });
  }, [activeReceivingGroup, grnRows, grnHeader, activePartNumber, currentUser?.fullName]);

  const buildDraftGrnDocumentForPreview = (): GrnDocument => {
    const nowIso = new Date().toISOString();
    const willBePartial = createBackorderOnShortfall && plannedPartialBackorder.remainingRowCount > 0;
    const previewItems: InboundReceiptItem[] = grnRows.map((row, idx) => {
      const m = calcGrnRowMetrics(row);
      return {
        id: row.id,
        poNumber: grnHeader.dnNumber,
        supplierName: grnHeader.supplierName || '-',
        customerName: grnHeader.customerName || 'BASKIT',
        skuId: row.skuId,
        skuName: row.skuName,
        brand: row.brand,
        barcode: row.barcode || undefined,
        uom: row.uom || 'PCS',
        expiredDate: row.expIso.trim() ? dateInputToDmy(row.expIso) : 'No Expired',
        productionCode: normalizeProductionCode(row.productionCode) || undefined,
        expectedQty: m.listQty,
        actualQty: m.actualQty,
        acceptedQty: m.acceptedQty,
        receivedQty: m.acceptedQty > 0 ? m.acceptedQty : (m.actualQty > 0 ? m.actualQty : Math.max(1, m.listQty)),
        damageQty: m.damageQty,
        discrepancy: m.discrepancy,
        boxCount: m.actualQty > 0 ? 1 : 0,
        boxNumber: row.boxNumber || (m.actualQty === 0 ? '0' : String(idx + 1)),
        remarks: row.remarks.trim() || (m.actualQty === 0 ? UNRECEIVED_REMARK : ''),
        targetLocation: m.acceptedQty > 0 ? row.location.trim().toUpperCase() : '',
        damageLocation: m.damageQty > 0 ? (m.acceptedQty === 0 && row.location.trim() ? row.location.trim().toUpperCase() : 'KARANTINA') : undefined,
        status: 'RECEIVED',
        receivedDate: grnHeader.grnDate || nowIso.slice(0, 10),
        operator: currentUser?.fullName || 'Operator Inbound',
        grnNo: grnHeader.grnNo,
        grnDate: grnHeader.grnDate,
        vehicleNo: grnHeader.vehicleNo || '-',
        vehicleType: grnHeader.vehicleType || '-',
        receivedBy: grnHeader.receivedBy || currentUser?.fullName || '',
        checkedBy: grnHeader.checkedBy || '',
        approvedBy: grnHeader.approvedBy || '',
        lineOrder: idx + 1,
        partialPartNumber: activePartNumber > 1 || willBePartial ? activePartNumber : undefined,
        isPartialReceipt: willBePartial || undefined,
      };
    });

    return {
      key: grnHeader.grnNo || grnHeader.dnNumber,
      header: {
        ...grnHeader,
        partialPartNumber: activePartNumber > 1 || willBePartial ? activePartNumber : undefined,
        isPartialReceipt: willBePartial || undefined,
      },
      rows: previewItems,
      summary: calcGrnSummary(grnRows),
      status: 'RECEIVED',
      pendingPutawayCount: previewItems.length,
      putawayDoneCount: 0,
      qcHoldCount: 0,
    };
  };

  const handleCompleteReceivingDock = async () => {
    if (inboundLock.current) return;
    const group = outstandingByPo.find(g => g.poNumber === activeReceivingPo);
    if (!group || grnRows.length === 0) return;

    const cleanGrnNo = grnHeader.grnNo.trim();
    if (!cleanGrnNo) {
      alert('Nomor GRN wajib diisi.');
      return;
    }

    for (let i = 0; i < grnRows.length; i++) {
      const r = grnRows[i];
      const m = calcGrnRowMetrics(r);
      if (m.listQty === 0 && m.actualQty === 0) {
        alert(`Baris #${i + 1} (${r.skuName}): List Qty dan Actual Qty sama-sama 0. Isi nilai atau hapus baris split tersebut.`);
        return;
      }
      if (r.damageQty > r.actualQty) {
        alert(`Baris #${i + 1} (${r.skuName}): Damage Qty tidak boleh melebihi Actual Qty.`);
        return;
      }
      if (m.acceptedQty > 0 && r.location.trim() && /karantina|quarantine|qc[ _-]*hold|damage|rusak/i.test(r.location)) {
        alert(
          `Baris #${i + 1} (${r.skuName}): Rak Putaway [${r.location}] adalah area karantina/rusak. Isi rak penyimpanan normal untuk Accepted Qty (${m.acceptedQty} pcs). Damage Qty akan otomatis diarahkan ke KARANTINA.`
        );
        return;
      }
    }

    const summary = calcGrnSummary(grnRows);
    const currentPartNumber = grnHeader.partialPartNumber || group.partialProgress.nextPartNumber || 1;
    const sourceLookup = new Map<string, InboundReceiptItem>(group.items.map(i => [i.id, i]));
    const checkedAt = new Date().toISOString();
    const operatorName = currentUser?.fullName || grnHeader.receivedBy || 'Operator Inbound';

    const backorderPlan = createBackorderOnShortfall
      ? planPartialInboundBackorder(grnRows, {
          poNumber: grnHeader.dnNumber,
          grnNo: cleanGrnNo,
          currentPartNumber,
          supplierName: grnHeader.supplierName || group.supplierName,
          customerName: grnHeader.customerName.trim() || group.customerName,
          batchNumber: grnHeader.batchNumber || group.batchNumber || null,
          docDate: group.docDate,
          receivedDate: grnHeader.grnDate || checkedAt.slice(0, 10),
          operator: operatorName,
          sourceLookup,
        })
      : { items: [], remainingRowCount: 0, remainingTotalQty: 0, nextPartNumber: currentPartNumber + 1 };

    const willCreateBackorder = backorderPlan.items.length > 0;
    const isMultiPartContext = currentPartNumber > 1 || willCreateBackorder;

    if (summary.totalActualQty === 0 && willCreateBackorder) {
      alert('Belum ada barang yang diterima pada tahap ini (Total Actual = 0). Isi Actual Qty barang yang datang sekarang, atau klik Kembali jika pengiriman belum tiba.');
      return;
    }

    const confirmText =
      `Simpan Dokumen GRN${isMultiPartContext ? ` (Part ${currentPartNumber})` : ''} ke Tahap Siap Putaway?\n\n` +
      `GRN No: ${cleanGrnNo}\n` +
      `DN Number: ${grnHeader.dnNumber}${isMultiPartContext ? ` · Part ${currentPartNumber}` : ''}\n` +
      `Total List Qty: ${formatNumber(summary.totalListQty)} Pcs\n` +
      `Total Actual: ${formatNumber(summary.totalActualQty)} Pcs (Discrepancy: ${summary.totalDiscrepancy})\n` +
      `Total Accepted (Good): ${formatNumber(summary.totalAcceptedQty)} Pcs\n` +
      `Damaged Condition: ${formatNumber(summary.totalDamageQty)} Pcs` +
      (willCreateBackorder
        ? `\n\n↪ SISA PARSIAL (PART ${backorderPlan.nextPartNumber}): ${backorderPlan.remainingRowCount} baris (${formatNumber(backorderPlan.remainingTotalQty)} Pcs) akan otomatis masuk ke antrean Surat Jalan untuk dilanjutkan pada Part ${backorderPlan.nextPartNumber}.`
        : '');
    if (!confirm(confirmText)) return;

    inboundLock.current = true;
    try {
      const receiptsToSave: InboundReceiptItem[] = grnRows.map((row, idx) => {
        const base = sourceLookup.get(row.id) || sourceLookup.get(row.sourceItemId || '');
        const m = calcGrnRowMetrics(row);
        const boxNum = row.boxNumber.trim() || (m.actualQty === 0 ? '0' : String(idx + 1));
        const finalRemarks = row.remarks.trim() || (m.actualQty === 0 ? UNRECEIVED_REMARK : '');

        return {
          ...(row.isSplitRow ? {} : base || {}),
          id: row.id,
          poNumber: grnHeader.dnNumber,
          supplierName: grnHeader.supplierName || base?.supplierName || '-',
          customerName: grnHeader.customerName.trim() || base?.customerName || 'BASKIT',
          skuId: row.skuId,
          skuName: row.skuName,
          brand: row.brand.trim().toUpperCase(),
          barcode: row.barcode.trim() || base?.barcode || undefined,
          uom: (row.uom || 'PCS').trim().toUpperCase(),
          expiredDate: row.expIso.trim() ? dateInputToDmy(row.expIso) : 'No Expired',
          productionCode: normalizeProductionCode(row.productionCode) || undefined,
          expectedQty: m.listQty,
          actualQty: m.actualQty,
          acceptedQty: m.acceptedQty,
          receivedQty: m.acceptedQty > 0 ? m.acceptedQty : (m.actualQty > 0 ? m.actualQty : Math.max(1, m.listQty)),
          damageQty: m.damageQty,
          discrepancy: m.discrepancy,
          boxCount: m.actualQty > 0 ? (/^\d+$/.test(boxNum) ? 1 : Number(boxNum) || 1) : 0,
          boxNumber: boxNum,
          remarks: finalRemarks,
          targetLocation: m.acceptedQty > 0 ? row.location.trim().toUpperCase() : '',
          damageLocation: m.damageQty > 0 ? (m.acceptedQty === 0 && row.location.trim() ? row.location.trim().toUpperCase() : 'KARANTINA') : undefined,
          status: 'RECEIVED',
          receivedDate: grnHeader.grnDate || checkedAt.slice(0, 10),
          docDate: base?.docDate || grnHeader.grnDate,
          operator: operatorName,
          notes: `GRN ${cleanGrnNo}${isMultiPartContext ? ` [Part ${currentPartNumber}]` : ''} · List:${m.listQty} Actual:${m.actualQty} Dmg:${m.damageQty} Acc:${m.acceptedQty}`,
          batchNumber: grnHeader.batchNumber || base?.batchNumber || null,
          grnNo: cleanGrnNo,
          grnDate: grnHeader.grnDate || checkedAt.slice(0, 10),
          vehicleNo: grnHeader.vehicleNo.trim() || '-',
          vehicleType: grnHeader.vehicleType.trim() || '-',
          receivedBy: grnHeader.receivedBy.trim() || operatorName,
          checkedBy: grnHeader.checkedBy.trim(),
          approvedBy: grnHeader.approvedBy.trim(),
          checkedAt,
          lineOrder: idx + 1,
          sourceItemId: row.isSplitRow ? row.sourceItemId : undefined,
          partialPartNumber: isMultiPartContext ? currentPartNumber : undefined,
          isPartialReceipt: willCreateBackorder || undefined,
        };
      });

      // Automatically create follow-up OUTSTANDING rows for Part N+1 when partial receiving is selected
      if (willCreateBackorder) {
        receiptsToSave.push(...backorderPlan.items);
      }

      await commitInbound(null, [], receiptsToSave);

      const savedGrnOnly = receiptsToSave.filter(r => r.status === 'RECEIVED');
      const savedDoc = buildGrnDocumentsFromHistory(savedGrnOnly)[0] || null;

      setActiveReceivingPo('');
      setGrnRows([]);
      setFulfillmentStage('PUTAWAY');
      setFilterStatus('RECEIVED');
      if (savedDoc) {
        setPrintPreviewDoc(savedDoc);
      }
      if (willCreateBackorder) {
        alert(
          `✓ GRN PART ${currentPartNumber} TERSIMPAN & SIAP PUTAWAY\n\n` +
            `Sisa ${backorderPlan.remainingRowCount} baris (${formatNumber(backorderPlan.remainingTotalQty)} Pcs) dari Surat Jalan ${grnHeader.dnNumber} otomatis dibuatkan antrean Lanjutan Part ${backorderPlan.nextPartNumber} di tab "1. Surat Jalan / ASN".`
        );
      }
    } catch (e: any) {
      alert(e?.message || 'Gagal menyimpan GRN.');
    } finally {
      inboundLock.current = false;
    }
  };

  // =========================================================================
  // STAGE 3: PUTAWAY (ACCEPTED -> TARGET RACK, DAMAGE -> KARANTINA)
  // =========================================================================
  const applyReceiptsPutaway = async (receipts: InboundReceiptItem[], label: string) => {
    if (inboundLock.current) return;
    if (receipts.length === 0) return;

    // Resolve any edited target locations before validating
    const resolvedReceipts = receipts.map(r => {
      const m = extractReceiptRowMetrics(r);
      const override = putawayLocationOverrides[r.id];
      if (m.acceptedQty > 0) {
        return {
          ...r,
          targetLocation: (override ?? r.targetLocation ?? '').trim().toUpperCase(),
        };
      }
      if (m.damageQty > 0) {
        return {
          ...r,
          targetLocation: '',
          damageLocation: (override ?? r.damageLocation ?? 'KARANTINA').trim().toUpperCase() || 'KARANTINA',
        };
      }
      return { ...r, targetLocation: '' };
    });

    for (const receipt of resolvedReceipts) {
      if (receipt.status === 'QC_HOLD') {
        alert(`SKU [${receipt.skuId}] masih ditahan QC. Loloskan QC terlebih dahulu sebelum putaway.`);
        return;
      }
      const m = extractReceiptRowMetrics(receipt);
      if (m.acceptedQty > 0) {
        if (!receipt.targetLocation) {
          alert(`Lokasi Rak belum diisi untuk SKU [${receipt.skuId}] (${receipt.skuName}). Isi kolom Rak Putaway terlebih dahulu.`);
          return;
        }
        if (/karantina|quarantine|qc[ _-]*hold|damage|rusak/i.test(receipt.targetLocation)) {
          alert(
            `SKU [${receipt.skuId}] tidak dapat di-putaway: Rak tujuan [${receipt.targetLocation}] adalah area karantina/rusak. Ubah rak ke lokasi normal.`
          );
          return;
        }
        const activeWhId = (availableWarehouses.find(w => w.id === selectedWarehouseId) || availableWarehouses[0])?.id || 'WH-CENTRAL';
        const normEd = normalizeDateToDmy(receipt.expiredDate);
        const targetId = getCanonicalStockId(receipt.skuId, normEd, receipt.targetLocation, activeWhId, receipt.productionCode);
        const existingIndex = findStockIndex(stock, receipt.skuId, normEd, receipt.targetLocation, targetId, activeWhId, receipt.productionCode);
        if (existingIndex !== -1) {
          const existingStatus = getStockStatus(stock[existingIndex]);
          if (['Damage', 'Expired'].includes(existingStatus)) {
            alert(
              `Rak tujuan [${receipt.targetLocation}] berisi stok "${existingStatus}" untuk SKU [${receipt.skuId}]. Ubah rak tujuan terlebih dahulu.`
            );
            return;
          }
        }
      }
    }

    const totalAccepted = resolvedReceipts.reduce((s, r) => s + extractReceiptRowMetrics(r).acceptedQty, 0);
    const totalDamage = resolvedReceipts.reduce((s, r) => s + extractReceiptRowMetrics(r).damageQty, 0);
    const confirmMsg =
      `Proses Putaway ${label}:\n\n` +
      `• ${resolvedReceipts.length} baris GRN\n` +
      `• Accepted (Good) masuk rak penyimpanan: ${formatNumber(totalAccepted)} Pcs\n` +
      (totalDamage > 0 ? `• Damage masuk rak KARANTINA: ${formatNumber(totalDamage)} Pcs\n` : '') +
      `\nLanjutkan masukkan ke stok gudang?`;
    if (!confirm(confirmMsg)) return;

    inboundLock.current = true;
    try {
      const updatedStock = [...stock];
      const batchLogs: Omit<DccLog, 'id' | 'timestamp'>[] = [];
      const activeWh = availableWarehouses.find(w => w.id === selectedWarehouseId) || availableWarehouses[0];
      const activeWhId = activeWh?.id || 'WH-CENTRAL';
      const actorName = currentUser?.fullName || 'Operator Inbound';
      const nowIso = new Date().toISOString();

      let mutatedStock = false;

      for (const receipt of resolvedReceipts) {
        const m = extractReceiptRowMetrics(receipt);
        const normEd = normalizeDateToDmy(receipt.expiredDate);
        const packSpec = getProductPackSizes(receipt.skuId);
        const docRef = receipt.grnNo ? `${receipt.grnNo} (${receipt.poNumber})` : receipt.poNumber;

        // 1. Accepted Good Qty -> normal targetLocation
        if (m.acceptedQty > 0) {
          mutatedStock = true;
          const targetId = getCanonicalStockId(receipt.skuId, normEd, receipt.targetLocation, activeWhId, receipt.productionCode);
          const existingIndex = findStockIndex(updatedStock, receipt.skuId, normEd, receipt.targetLocation, targetId, activeWhId, receipt.productionCode);
          if (existingIndex !== -1) {
            const currentItem = updatedStock[existingIndex];
            const newQty = currentItem.qty + m.acceptedQty;
            const packs = calculatePackQuantities(newQty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            updatedStock[existingIndex] = {
              ...currentItem,
              barcode: receipt.barcode || currentItem.barcode,
              qty: newQty,
              qtyCtn: packs.qtyCtn,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: getExpiredStatus(normEd),
            };
          } else {
            const packs = calculatePackQuantities(m.acceptedQty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            updatedStock.push({
              id: targetId,
              skuId: receipt.skuId,
              skuName: receipt.skuName,
              brand: receipt.brand,
              barcode: receipt.barcode,
              expiredDate: normEd,
              productionCode: receipt.productionCode || undefined,
              location: receipt.targetLocation,
              qty: m.acceptedQty,
              totalQtySku: m.acceptedQty,
              qtyCtnSize: packSpec.qtyCtnSize,
              qtyCtn: packs.qtyCtn,
              qtyInnerSize: packSpec.qtyInnerSize,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: getExpiredStatus(normEd),
              warehouseId: activeWh?.id || 'WH-CENTRAL',
              warehouseName: activeWh?.name || 'Gudang Pusat',
            });
          }

          batchLogs.push({
            type: 'INBOUND',
            skuId: receipt.skuId,
            skuName: receipt.skuName,
            locationFrom: `GRN ${docRef}`,
            locationTo: receipt.targetLocation,
            qty: m.acceptedQty,
            description: `Putaway Accepted GRN: ${docRef}${receipt.boxNumber ? ` · Box ${receipt.boxNumber}` : ''}`,
            user: actorName,
            expiredDate: normEd,
            productionCode: receipt.productionCode || undefined,
            warehouseId: activeWh?.id || 'WH-CENTRAL',
          });
        }

        // 2. Damage Qty -> damageLocation (default KARANTINA) with status 'Damage'
        if (m.damageQty > 0) {
          mutatedStock = true;
          const quarantineLoc = (receipt.damageLocation || 'KARANTINA').trim().toUpperCase() || 'KARANTINA';
          const dmgId = getCanonicalStockId(receipt.skuId, normEd, quarantineLoc, activeWhId, receipt.productionCode);
          const existingDmgIdx = findStockIndex(updatedStock, receipt.skuId, normEd, quarantineLoc, dmgId, activeWhId, receipt.productionCode);
          if (existingDmgIdx !== -1) {
            const currentItem = updatedStock[existingDmgIdx];
            const newQty = currentItem.qty + m.damageQty;
            const packs = calculatePackQuantities(newQty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            updatedStock[existingDmgIdx] = {
              ...currentItem,
              barcode: receipt.barcode || currentItem.barcode,
              qty: newQty,
              qtyCtn: packs.qtyCtn,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: 'Damage',
            };
          } else {
            const packs = calculatePackQuantities(m.damageQty, packSpec.qtyCtnSize, packSpec.qtyInnerSize);
            updatedStock.push({
              id: dmgId,
              skuId: receipt.skuId,
              skuName: receipt.skuName,
              brand: receipt.brand,
              barcode: receipt.barcode,
              expiredDate: normEd,
              productionCode: receipt.productionCode || undefined,
              location: quarantineLoc,
              qty: m.damageQty,
              totalQtySku: m.damageQty,
              qtyCtnSize: packSpec.qtyCtnSize,
              qtyCtn: packs.qtyCtn,
              qtyInnerSize: packSpec.qtyInnerSize,
              qtyInner: packs.qtyInner,
              qtyLoose: packs.qtyLoose,
              status: 'Damage',
              warehouseId: activeWh?.id || 'WH-CENTRAL',
              warehouseName: activeWh?.name || 'Gudang Pusat',
            });
          }

          batchLogs.push({
            type: 'INBOUND',
            skuId: receipt.skuId,
            skuName: receipt.skuName,
            locationFrom: `GRN ${docRef}`,
            locationTo: quarantineLoc,
            qty: m.damageQty,
            description: `Putaway Damage GRN -> KARANTINA: ${docRef}${receipt.boxNumber ? ` · Box ${receipt.boxNumber}` : ''}`,
            user: actorName,
            expiredDate: normEd,
            productionCode: receipt.productionCode || undefined,
            warehouseId: activeWh?.id || 'WH-CENTRAL',
          });
        }
      }

      const updatedReceipts: InboundReceiptItem[] = resolvedReceipts.map(r => ({
        ...r,
        status: 'PUTAWAY',
        putawayAt: nowIso,
        putawayBy: actorName,
        damagePutawayDone: (r.damageQty ?? 0) > 0 ? true : r.damagePutawayDone,
      }));

      await commitInbound(mutatedStock ? updatedStock : null, batchLogs, updatedReceipts);

      setPutawayLocationOverrides(prev => {
        const next = { ...prev };
        resolvedReceipts.forEach(r => delete next[r.id]);
        return next;
      });

      alert(
        `✓ Putaway selesai untuk ${label}!\nAccepted masuk rak: ${formatNumber(totalAccepted)} Pcs` +
          (totalDamage > 0 ? `\nDamage masuk KARANTINA: ${formatNumber(totalDamage)} Pcs` : '')
      );
    } catch (e: any) {
      alert(e?.message || 'Gagal memproses Putaway.');
    } finally {
      inboundLock.current = false;
    }
  };

  const handleReleaseQcHold = async (receipt: InboundReceiptItem) => {
    if (inboundLock.current) return;
    inboundLock.current = true;
    try {
      if (receipt.status !== 'QC_HOLD') return;
      if (!confirm(`Loloskan QC untuk SKU [${receipt.skuId}] (${formatNumber(receipt.receivedQty)} Pcs) ke "Siap Putaway"?`)) {
        return;
      }
      await commitInbound(null, [], [{ ...receipt, status: 'RECEIVED' }]);
    } catch (e: any) {
      alert(e?.message || 'Gagal memperbarui status QC.');
    } finally {
      inboundLock.current = false;
    }
  };

  // =========================================================================
  // ADMIN DELETE HANDLERS
  // =========================================================================
  const handleDeleteInbound = async (id: string) => {
    if (!isAdmin) return;
    if (!confirm('Hapus baris inbound ini secara permanen?')) return;
    try {
      await deleteDoc(doc(db, 'inbound', id));
    } catch (err) {
      handleSupabaseError(err, OperationType.DELETE, `inbound/${id}`);
    }
  };

  const handleDeleteInboundGroup = async (items: InboundReceiptItem[], label: string) => {
    if (!isAdmin || items.length === 0) return;
    if (!confirm(`Hapus dokumen ${label} (${items.length} baris) secara permanen?`)) return;
    try {
      const batch = writeBatch(db);
      for (const item of items) {
        batch.delete(doc(db, 'inbound', item.id));
      }
      await batch.commit();
    } catch (err) {
      handleSupabaseError(err, OperationType.DELETE, 'inbound');
    }
  };

  const handleClearAllInbound = async () => {
    if (!isAdmin || inboundHistory.length === 0) return;
    if (!confirm(`Hapus SEMUA (${inboundHistory.length}) riwayat inbound secara permanen?`)) return;
    try {
      const batch = writeBatch(db);
      for (const item of inboundHistory) {
        batch.delete(doc(db, 'inbound', item.id));
      }
      await batch.commit();
    } catch (err) {
      handleSupabaseError(err, OperationType.DELETE, 'inbound');
    }
  };

  // =========================================================================
  // DERIVED DOCUMENTS & METRICS
  // =========================================================================
  const putawayQueueItems = useMemo(
    () => inboundHistory.filter(i => i.status === 'RECEIVED' || i.status === 'QC_HOLD'),
    [inboundHistory]
  );
  const putawayDoneItems = useMemo(
    () => inboundHistory.filter(i => i.status === 'PUTAWAY'),
    [inboundHistory]
  );

  const putawayGrnDocs = useMemo(
    () => buildGrnDocumentsFromHistory(putawayQueueItems),
    [putawayQueueItems]
  );
  const historyGrnDocs = useMemo(
    () => buildGrnDocumentsFromHistory(putawayDoneItems),
    [putawayDoneItems]
  );

  const matchesDocSearch = (docObj: GrnDocument) => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    const h = docObj.header;
    if (
      [h.grnNo, h.dnNumber, h.customerName, h.supplierName, h.vehicleNo, h.vehicleType, h.receivedBy, h.checkedBy, h.approvedBy]
        .some(v => (v || '').toLowerCase().includes(q))
    ) {
      return true;
    }
    return docObj.rows.some(r =>
      [r.skuId, r.skuName, r.brand || '', r.targetLocation, r.remarks || ''].some(v => v.toLowerCase().includes(q))
    );
  };

  const filteredPutawayDocs = useMemo(() => putawayGrnDocs.filter(matchesDocSearch), [putawayGrnDocs, searchTerm]);
  const filteredHistoryDocs = useMemo(
    () =>
      historyGrnDocs.filter(docObj => {
        if (!matchesDocSearch(docObj)) return false;
        const docDateIso = docObj.rows[0]
          ? resolveInboundItemDateIso(docObj.rows[0]) || docObj.header.grnDate
          : docObj.header.grnDate;
        return isInboundDateInRange(docDateIso, historyStartDate, historyEndDate);
      }),
    [historyGrnDocs, searchTerm, historyStartDate, historyEndDate]
  );

  const filteredHistoryRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return inboundHistory.filter(item => {
      const matchesSearch =
        !q ||
        item.poNumber.toLowerCase().includes(q) ||
        (item.grnNo || '').toLowerCase().includes(q) ||
        item.supplierName.toLowerCase().includes(q) ||
        (item.customerName || '').toLowerCase().includes(q) ||
        item.skuId.toLowerCase().includes(q) ||
        item.skuName.toLowerCase().includes(q) ||
        (item.brand || '').toLowerCase().includes(q) ||
        item.targetLocation.toLowerCase().includes(q) ||
        (item.vehicleNo || '').toLowerCase().includes(q) ||
        (item.receivedBy || '').toLowerCase().includes(q) ||
        (item.checkedBy || '').toLowerCase().includes(q) ||
        (item.remarks || '').toLowerCase().includes(q);
      const matchesStatus =
        fulfillmentStage === 'PUTAWAY'
          ? item.status === 'RECEIVED' || item.status === 'QC_HOLD'
          : fulfillmentStage === 'HISTORY'
            ? item.status === 'PUTAWAY'
            : filterStatus === 'ALL' || item.status === filterStatus;
      const matchesDate =
        fulfillmentStage !== 'HISTORY' ||
        isInboundDateInRange(resolveInboundItemDateIso(item), historyStartDate, historyEndDate);
      return matchesSearch && matchesStatus && matchesDate;
    });
  }, [inboundHistory, searchTerm, fulfillmentStage, filterStatus, historyStartDate, historyEndDate]);

  const exportableHistoryRows = useMemo(
    () => (historyViewMode === 'GRN_DOCS' ? filteredHistoryDocs.flatMap(docObj => docObj.rows) : filteredHistoryRows),
    [historyViewMode, filteredHistoryDocs, filteredHistoryRows]
  );

  const selectedHistoryIdSet = useMemo(() => new Set(selectedHistoryIds), [selectedHistoryIds]);

  useEffect(() => {
    if (selectedHistoryIds.length === 0) return;
    const visibleIds = new Set(exportableHistoryRows.map(item => item.id));
    setSelectedHistoryIds(prev => {
      const next = prev.filter(id => visibleIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [exportableHistoryRows, selectedHistoryIds.length]);

  const { selectedHistoryCount, selectedHistoryDocCount, isAllHistorySelected, isSomeHistorySelected } = useMemo(() => {
    if (exportableHistoryRows.length === 0 || selectedHistoryIdSet.size === 0) {
      return {
        selectedHistoryCount: 0,
        selectedHistoryDocCount: 0,
        isAllHistorySelected: false,
        isSomeHistorySelected: false,
      };
    }
    let count = 0;
    for (const row of exportableHistoryRows) {
      if (selectedHistoryIdSet.has(row.id)) count++;
    }
    let docCount = 0;
    for (const grnDoc of filteredHistoryDocs) {
      if (grnDoc.rows.some(r => selectedHistoryIdSet.has(r.id))) docCount++;
    }
    const all = count === exportableHistoryRows.length;
    return {
      selectedHistoryCount: count,
      selectedHistoryDocCount: docCount,
      isAllHistorySelected: all,
      isSomeHistorySelected: count > 0 && !all,
    };
  }, [exportableHistoryRows, filteredHistoryDocs, selectedHistoryIdSet]);

  const handleToggleSelectHistoryRow = (id: string) => {
    setSelectedHistoryIds(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  };

  const handleToggleSelectHistoryGroup = (rows: InboundReceiptItem[]) => {
    const ids = rows.map(r => r.id);
    if (ids.length === 0) return;
    const allSelected = ids.every(id => selectedHistoryIdSet.has(id));
    if (allSelected) {
      const removeSet = new Set(ids);
      setSelectedHistoryIds(prev => prev.filter(id => !removeSet.has(id)));
    } else {
      setSelectedHistoryIds(prev => Array.from(new Set([...prev, ...ids])));
    }
  };

  const handleToggleSelectAllHistory = () => {
    const allIds = exportableHistoryRows.map(r => r.id);
    if (allIds.length === 0) return;
    if (isAllHistorySelected) {
      setSelectedHistoryIds([]);
    } else {
      setSelectedHistoryIds(allIds);
    }
  };

  const handleExportInboundHistory = () => {
    const itemsToExport = selectInboundHistoryExportItems(exportableHistoryRows, selectedHistoryIdSet);
    if (itemsToExport.length === 0) {
      alert('Tidak ada data riwayat inbound yang cocok untuk diekspor.');
      return;
    }
    const exportData = buildInboundHistoryExportRows(itemsToExport);
    const worksheet = XLSX.utils.json_to_sheet(exportData);
    worksheet['!cols'] = INBOUND_HISTORY_EXPORT_COL_WIDTHS;
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'RIWAYAT_INBOUND_GRN');
    XLSX.writeFile(workbook, buildInboundHistoryExportFilename(historyStartDate, historyEndDate));
  };

  const outstandingCount = outstandingItems.length;
  const pendingPutawayCount = inboundHistory.filter(i => i.status === 'RECEIVED').length;
  const putawayDoneCount = putawayDoneItems.length;
  const qcHoldCount = inboundHistory.filter(i => i.status === 'QC_HOLD').length;
  const totalReceivedQty = inboundHistory.reduce(
    (sum, i) => sum + extractReceiptRowMetrics(i).acceptedQty,
    0
  );

  const grnSummary = useMemo(() => calcGrnSummary(grnRows), [grnRows]);
  const visibleGrnRows = useMemo(() => {
    const q = grnSearch.trim().toLowerCase();
    if (!q) return grnRows.map((row, idx) => ({ row, idx }));
    return grnRows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) =>
        [row.skuId, row.skuName, row.brand, row.barcode, row.boxNumber, row.remarks].some(v =>
          (v || '').toLowerCase().includes(q)
        )
      );
  }, [grnRows, grnSearch]);

  const validRowsCount = parsedRows.filter(r => r.isValid).length;
  const validTotalPcs = parsedRows.filter(r => r.isValid).reduce((sum, r) => sum + r.qty, 0);
  const pdfValidTotalPcs = pdfDraftRows.reduce((s, r) => s + (Number(r.listQty) || 0), 0);

  return (
    <div className="blues-inbound space-y-6">
      {/* Top Banner Header */}
      <div className="blues-inbound-summary bg-slate-900 border border-slate-800 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5 relative z-10">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-xs font-semibold mb-2">
              <Truck className="w-3.5 h-3.5" />
              <span>{isOperatorInbound ? 'OPERATOR INBOUND · GRN CHECK' : t('inbound.badge')}</span>
            </div>
            <h2 className="text-xl md:text-2xl font-black text-slate-100 tracking-tight flex items-center gap-2">
              {isOperatorInbound ? 'Penerimaan & Cek Fisik GRN' : t('inbound.title')}
            </h2>
            <p className="text-slate-400 text-xs md:text-sm mt-1 max-w-2xl leading-relaxed">
              {isOperatorInbound
                ? 'Pilih Surat Jalan yang diunggah Admin, cek fisik per barang / per box, input GRN, cetak PDF GRN, dan lakukan Putaway ke rak.'
                : 'Admin unggah PDF Surat Jalan (Delivery Note) → Operator Inbound cek fisik & isi GRN → Cetak PDF/Excel GRN → Putaway stok ke rak.'}
            </p>
          </div>

          {/* Action Buttons Toolbar */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setActiveImportTab('pdf');
                    setIsModalOpen(true);
                  }}
                  className="px-4 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs md:text-sm rounded-xl shadow-lg shadow-emerald-500/20 transition-all cursor-pointer flex items-center gap-2"
                >
                  <Upload className="w-4 h-4 stroke-[3]" />
                  <span>Upload PDF Surat Jalan</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveImportTab('excel');
                    setExecutionMode('INBOUND_QUEUE');
                    setQcStatus('OUTSTANDING');
                    setIsModalOpen(true);
                  }}
                  className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 font-bold text-xs rounded-xl transition-all cursor-pointer flex items-center gap-2"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Import Excel / Manual</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTemplateExcel}
                  className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30 font-bold text-xs rounded-xl transition-all cursor-pointer flex items-center gap-1.5"
                  title="Download Template Excel (.xlsx)"
                >
                  <Download className="w-3.5 h-3.5 text-amber-400" />
                  <span>Template</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Metric Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-800/80">
          <div className="bg-slate-950/60 border border-slate-800/60 p-3.5 rounded-xl">
            <span className="text-[11px] font-medium text-slate-400 block">1. Antrean Surat Jalan</span>
            <span className="text-lg font-bold text-sky-400 mt-1 block font-mono">
              {outstandingByPo.length}{' '}
              <span className="text-xs text-slate-400 font-normal">DN ({outstandingCount} SKU)</span>
            </span>
          </div>

          <div className="bg-slate-950/60 border border-slate-800/60 p-3.5 rounded-xl">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-slate-400 block">GRN Siap Putaway</span>
              {pendingPutawayCount > 0 && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300">
                  {t('inbound.actionNeeded')}
                </span>
              )}
            </div>
            <span className="text-lg font-bold text-amber-400 mt-1 block font-mono">
              {putawayGrnDocs.length}{' '}
              <span className="text-xs text-slate-400 font-normal">GRN ({pendingPutawayCount} baris)</span>
            </span>
          </div>

          <div className="bg-slate-950/60 border border-slate-800/60 p-3.5 rounded-xl">
            <span className="text-[11px] font-medium text-slate-400 block">GRN Selesai (Putaway)</span>
            <span className="text-lg font-bold text-teal-400 mt-1 block font-mono">
              {historyGrnDocs.length}{' '}
              <span className="text-xs text-slate-400 font-normal">GRN ({putawayDoneCount} baris)</span>
            </span>
          </div>

          <div className="bg-slate-950/60 border border-slate-800/60 p-3.5 rounded-xl">
            <span className="text-[11px] font-medium text-slate-400 block">Total Accepted Qty</span>
            <span className="text-lg font-bold text-emerald-400 mt-1 block font-mono">
              {formatNumber(totalReceivedQty)}{' '}
              <span className="text-xs text-slate-400 font-normal">{t('inbound.pcs')}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Fulfillment 4-Stage Pipeline Stepper */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {(
          [
            { id: 'OUTSTANDING', step: '1', title: 'Surat Jalan / ASN', count: `${outstandingByPo.length} DN · ${outstandingCount} SKU` },
            { id: 'RECEIVING', step: '2', title: 'Cek Fisik & Input GRN', count: activeReceivingPo || 'Pilih Surat Jalan' },
            { id: 'PUTAWAY', step: '3', title: 'Putaway ke Rak', count: `${putawayGrnDocs.length} GRN · ${pendingPutawayCount + qcHoldCount} baris` },
            { id: 'HISTORY', step: '4', title: 'Riwayat & Cetak GRN', count: `${historyGrnDocs.length} GRN selesai` },
          ] as const
        ).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setFulfillmentStage(tab.id)}
            className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
              fulfillmentStage === tab.id
                ? 'bg-emerald-500/15 border-emerald-400 text-white shadow-md'
                : 'bg-slate-900/60 border-slate-800 text-slate-300 hover:border-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-black ${
                  fulfillmentStage === tab.id ? 'bg-emerald-400 text-slate-950' : 'bg-slate-800 text-slate-400'
                }`}
              >
                {tab.step}
              </span>
              <span className="text-[11px] font-mono text-slate-400 truncate">{tab.count}</span>
            </div>
            <div className="text-xs sm:text-sm font-bold mt-2">{tab.title}</div>
          </button>
        ))}
      </div>

      {/* =================================================================== */}
      {/* STAGE 1: SURAT JALAN / ASN (UPLOADED BY ADMIN)                      */}
      {/* =================================================================== */}
      {fulfillmentStage === 'OUTSTANDING' && (
        <div className="space-y-4">
          {outstandingByPo.length === 0 ? (
            <div className="bg-slate-900/60 border border-dashed border-slate-700 rounded-2xl p-8 text-center space-y-3">
              <p className="text-sm font-bold text-slate-200">Belum ada Surat Jalan / ASN yang menunggu cek fisik</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {isAdmin
                  ? 'Unggah file PDF Surat Jalan (seperti Delivery Note Baskit) agar Operator Inbound bisa langsung mengecek fisik dan mengisi GRN.'
                  : 'Tunggu Admin mengunggah PDF Surat Jalan (Delivery Note). Begitu diunggah, dokumen akan langsung muncul di sini secara realtime.'}
              </p>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveImportTab('pdf');
                    setIsModalOpen(true);
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black cursor-pointer"
                >
                  <Upload className="w-4 h-4" />
                  <span>+ Upload PDF Surat Jalan</span>
                </button>
              )}
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {outstandingByPo.map(group => {
                const isExpanded = Boolean(expandedAsnPos[group.poNumber]);
                const pp = group.partialProgress;
                const isContinuation = pp.priorGrnCount > 0 || pp.nextPartNumber > 1;
                return (
                  <div
                    key={group.poNumber}
                    className={`bg-slate-900/80 border rounded-2xl p-4 flex flex-col justify-between gap-3 ${
                      isContinuation ? 'border-amber-500/45 shadow-md shadow-amber-500/5' : 'border-slate-800'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono text-sm font-black text-sky-400">{group.poNumber}</span>
                            {isContinuation && (
                              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px] font-black uppercase">
                                Part {pp.nextPartNumber} · Lanjutan
                              </span>
                            )}
                            {group.batchNumber && (
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-[10px] font-mono font-bold text-slate-300 border border-slate-700">
                                {group.batchNumber}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-300 font-semibold mt-1">
                            Customer: <span className="text-white">{group.customerName}</span> · Supplier:{' '}
                            <span className="text-slate-200">{group.supplierName}</span>
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            Tanggal Dokumen: {formatGrnIndonesianDate(group.docDate)}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${
                            isContinuation
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                          }`}
                        >
                          {isContinuation ? `Menunggu Part ${pp.nextPartNumber}` : 'Menunggu Cek Fisik'}
                        </span>
                      </div>

                      {isContinuation && pp.priorGrnCount > 0 && (
                        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-2.5 space-y-1.5">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-amber-300">
                              Progres Surat Jalan: {pp.progressPercent}% diterima
                            </span>
                            <span className="font-mono text-slate-300">
                              {formatNumber(pp.priorActualQty)} / {formatNumber(pp.totalCombinedQty)} Pcs
                            </span>
                          </div>
                          <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className="h-full bg-emerald-400 rounded-full transition-all"
                              style={{ width: `${pp.progressPercent}%` }}
                            />
                          </div>
                          <div className="flex flex-wrap gap-1.5 pt-0.5">
                            {pp.priorParts.map(p => (
                              <span
                                key={`${p.partNumber}-${p.grnNo}`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-[10px] font-mono text-slate-300"
                              >
                                <strong className="text-emerald-400">Part {p.partNumber}:</strong>
                                <span>{p.grnNo}</span>
                                <span className="text-slate-400">({formatNumber(p.actualQty)} pcs)</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between text-xs text-slate-400 pt-1">
                        <div>
                          {isContinuation ? 'Sisa Antrean:' : 'Total:'}{' '}
                          <strong className="text-white">{group.skuCount} baris</strong> · List Qty:{' '}
                          <strong className="text-emerald-400 font-mono">{formatNumber(group.totalExpected)} Pcs</strong>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedAsnPos(prev => ({ ...prev, [group.poNumber]: !prev[group.poNumber] }))
                          }
                          className="text-[11px] text-sky-400 hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          <span>{isExpanded ? 'Sembunyikan' : 'Lihat Daftar Barang'}</span>
                        </button>
                      </div>

                      {isExpanded && (
                        <div className="mt-2 rounded-xl border border-slate-800 bg-slate-950/70 overflow-hidden max-h-56 overflow-y-auto">
                          <table className="w-full text-[11px] text-left">
                            <thead className="bg-slate-900 text-slate-400">
                              <tr>
                                <th className="px-2.5 py-1.5">#</th>
                                <th className="px-2.5 py-1.5">Brand / Item Name</th>
                                <th className="px-2.5 py-1.5 text-right">{isContinuation ? 'Sisa Qty' : 'List Qty'}</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/70 text-slate-300">
                              {group.items.map((it, idx) => (
                                <tr key={it.id}>
                                  <td className="px-2.5 py-1 font-mono text-slate-500">{idx + 1}</td>
                                  <td className="px-2.5 py-1">
                                    <span className="font-bold text-slate-200">{it.skuName}</span>
                                    <span className="ml-1.5 text-[10px] font-mono text-slate-500">({it.skuId})</span>
                                  </td>
                                  <td className="px-2.5 py-1 text-right font-mono font-bold text-emerald-400">
                                    {formatNumber(it.expectedQty ?? it.receivedQty)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2.5 border-t border-slate-800/80">
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteInboundGroup(
                              group.items,
                              isContinuation
                                ? `Sisa Part ${pp.nextPartNumber} Surat Jalan ${group.poNumber} (GRN Part sebelumnya tetap aman)`
                                : `Surat Jalan ${group.poNumber}`
                            )
                          }
                          className="px-2.5 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10 cursor-pointer inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isContinuation ? `Tutup Sisa Part ${pp.nextPartNumber}` : 'Hapus DN'}</span>
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-500">Siap dicek operator</span>
                      )}
                      {isViewer ? (
                        <span className="px-3 py-1.5 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-cyan-300 text-[11px] font-bold">
                          Mode Lihat
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleStartReceivingPo(group.poNumber)}
                          className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black cursor-pointer inline-flex items-center gap-1.5 shadow-md shadow-emerald-500/15"
                        >
                          <ArrowRight className="w-3.5 h-3.5 stroke-[3]" />
                          <span>{isContinuation ? `Lanjutkan Cek Fisik (Part ${pp.nextPartNumber})` : 'Cek Fisik & Isi GRN'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* STAGE 2: FORM CEK FISIK & INPUT GRN (PT. TIRTA KUMALA SARI FORMAT)  */}
      {/* =================================================================== */}
      {fulfillmentStage === 'RECEIVING' && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-5">
          {/* Top Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-800">
            <div>
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <ClipboardList className="w-4 h-4 text-emerald-400" />
                <span>Form Cek Fisik &amp; Goods Receipt Note (GRN)</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Input sesuai hasil cek fisik gudang. Gunakan <strong className="text-emerald-300">+ Box</strong> untuk memecah 1 SKU per nomor box, atau{' '}
                <strong className="text-rose-300">0 / Tdk Terima</strong> jika barang tidak datang.
              </p>
            </div>
            <select
              aria-label="Pilih Surat Jalan untuk Cek Fisik GRN"
              value={activeReceivingPo}
              onChange={e => handleStartReceivingPo(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-bold text-slate-200"
            >
              <option value="">-- Pilih Surat Jalan / DN --</option>
              {outstandingByPo.map(g => (
                <option key={g.poNumber} value={g.poNumber}>
                  {g.poNumber}
                  {g.partialProgress.priorGrnCount > 0 ? ` [Part ${g.partialProgress.nextPartNumber}]` : ''} — {g.customerName} / {g.supplierName} ({g.skuCount} baris)
                </option>
              ))}
            </select>
          </div>

          {!activeReceivingPo || !outstandingByPo.some(g => g.poNumber === activeReceivingPo) ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-xs text-slate-400">
                Pilih Surat Jalan pada dropdown di atas, atau klik <strong>"Cek Fisik &amp; Isi GRN"</strong> pada tab{' '}
                <strong>1. Surat Jalan / ASN</strong>.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* GRN HEADER METADATA (6 fields matching PDF GRN) */}
              <div className="rounded-2xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-black uppercase tracking-wider text-amber-300">
                      Header Dokumen GRN (PT. TIRTA KUMALA SARI)
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase border ${
                        activePartNumber > 1
                          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                          : 'bg-sky-500/15 text-sky-300 border-sky-500/30'
                      }`}
                    >
                      Penerimaan Part {activePartNumber}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono">
                    Supplier: <strong className="text-slate-200">{grnHeader.supplierName}</strong>
                    {grnHeader.batchNumber ? ` · Batch: ${grnHeader.batchNumber}` : ''}
                  </span>
                </div>

                {activeReceivingGroup && activeReceivingGroup.partialProgress.priorGrnCount > 0 && (
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Lanjutan Part {activePartNumber}:</strong> Surat Jalan <span className="font-mono font-bold">{grnHeader.dnNumber}</span> sudah menerima{' '}
                      <strong className="font-mono text-emerald-300">{formatNumber(activeReceivingGroup.partialProgress.priorActualQty)} Pcs</strong> pada{' '}
                      {activeReceivingGroup.partialProgress.priorGrnCount} GRN sebelumnya. Daftar di bawah hanya memuat sisa yang belum datang.
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">
                      Date ({formatGrnIndonesianDate(grnHeader.grnDate)})
                    </label>
                    <input
                      type="date"
                      value={grnHeader.grnDate}
                      onChange={e => setGrnHeader(prev => ({ ...prev, grnDate: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">GRN No *</label>
                    <input
                      type="text"
                      value={grnHeader.grnNo}
                      onChange={e => setGrnHeader(prev => ({ ...prev, grnNo: e.target.value }))}
                      placeholder="GRN/OD/WH-TGR-BASKIT-..."
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-emerald-300 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">Customer Name</label>
                    <input
                      type="text"
                      value={grnHeader.customerName}
                      onChange={e => setGrnHeader(prev => ({ ...prev, customerName: e.target.value }))}
                      placeholder="BASKIT"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 font-semibold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">DN Number (Surat Jalan)</label>
                    <input
                      type="text"
                      value={grnHeader.dnNumber}
                      readOnly
                      className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-sky-300 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">Vehicle No. (Plat Nomor)</label>
                    <input
                      type="text"
                      value={grnHeader.vehicleNo}
                      onChange={e => setGrnHeader(prev => ({ ...prev, vehicleNo: e.target.value.toUpperCase() }))}
                      placeholder="B 1234 XYZ atau -"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-400 mb-1">Vehicle Type</label>
                    <input
                      type="text"
                      list="grn-vehicle-types"
                      value={grnHeader.vehicleType}
                      onChange={e => setGrnHeader(prev => ({ ...prev, vehicleType: e.target.value }))}
                      placeholder="Grand Max"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100"
                    />
                    <datalist id="grn-vehicle-types">
                      {GRN_VEHICLE_TYPES.map(v => (
                        <option key={v} value={v} />
                      ))}
                    </datalist>
                  </div>
                </div>
              </div>

              {/* OPERATOR PRODUCTIVITY TOOLBAR */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-1.5 w-full sm:w-80">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={grnSearch}
                      onChange={e => setGrnSearch(e.target.value)}
                      placeholder="Cari nama barang / SKU / Brand / Barcode..."
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 pl-8 pr-3 py-2 text-xs text-slate-200"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setScanningBarcodeRowId('__SEARCH__')}
                    title="Scan barcode untuk cari item di GRN"
                    className="px-2.5 py-2 rounded-xl border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <ScanBarcode className="w-4 h-4" />
                    <span className="hidden sm:inline">Scan</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleFillAllMatchList}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span>Semua Sesuai Surat Jalan</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleResetAllActualZero}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Actual = 0</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrintPreviewDoc(buildDraftGrnDocumentForPreview())}
                    className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>Preview / Cetak Draft GRN</span>
                  </button>
                </div>
              </div>

              {/* MAIN GRN INPUT TABLE */}
              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950/60">
                <table className="w-full text-left text-xs border-collapse min-w-[1160px]">
                  <thead>
                    <tr className="bg-slate-950 text-slate-300 border-b border-slate-800 text-[11px] uppercase">
                      <th className="p-2 text-center w-9">No</th>
                      <th className="p-2 w-28">BRAND</th>
                      <th className="p-2 min-w-[230px]">SKU / Item Name</th>
                      <th className="p-2 min-w-[84px] text-center">UOM</th>
                      <th className="p-2 min-w-[78px] text-right">List Qty</th>
                      <th className="p-2 min-w-[106px] text-right">Actual Qty</th>
                      <th className="p-2 min-w-[78px] text-right">Discrepancy</th>
                      <th className="p-2 min-w-[80px] text-right">Damage</th>
                      <th className="p-2 min-w-[76px] text-right">Accepted</th>
                      <th className="p-2 min-w-[64px] text-center">Box</th>
                      <th className="p-2 min-w-[185px]">ED, Kode Produksi &amp; Rak</th>
                      <th className="p-2 min-w-[190px]">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {visibleGrnRows.map(({ row, idx }) => {
                      const m = calcGrnRowMetrics(row);
                      return (
                        <tr
                          key={row.id}
                          className={`text-slate-200 ${
                            row.isSplitRow ? 'bg-sky-950/15' : m.actualQty === 0 && row.remarks === UNRECEIVED_REMARK ? 'bg-rose-950/15' : ''
                          }`}
                        >
                          <td className="p-2 text-center font-mono text-slate-400 align-top pt-3">{idx + 1}</td>

                          <td className="p-2 align-top">
                            <input
                              type="text"
                              value={row.brand}
                              onChange={e => updateGrnRow(row.id, { brand: e.target.value.toUpperCase() })}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-bold uppercase text-slate-200"
                            />
                          </td>

                          <td className="p-2 align-top">
                            <div className="font-semibold text-slate-100 leading-snug">{row.skuName}</div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                              <span className="font-mono text-[10px] text-emerald-400">{row.skuId}</span>
                              {row.isSplitRow && (
                                <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 text-[9px] font-bold">
                                  SPLIT BOX
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => handleSplitGrnRow(row.id)}
                                title="Pecah baris SKU ini ke nomor box berikutnya"
                                className="px-1.5 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/30 border border-sky-500/30 text-[10px] font-bold text-sky-300 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <CopyPlus className="w-3 h-3" />
                                <span>+ Box</span>
                              </button>
                              {row.isSplitRow && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSplitRow(row.id)}
                                  title="Hapus baris split box ini"
                                  className="px-1.5 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 text-[10px] font-bold text-rose-300 cursor-pointer"
                                >
                                  Hapus
                                </button>
                              )}
                            </div>
                            {/* Physical Barcode Input + Camera Scan */}
                            {(() => {
                              const catEntry = catalogBySkuMap.get(row.skuId.trim().toUpperCase());
                              const catBarcode = (catEntry?.barcode || '').trim();
                              const hasCatBarcode = Boolean(catBarcode && catBarcode !== '-');
                              const cleanBarcode = row.barcode.trim();
                              const conflict = cleanBarcode ? findCatalogBarcodeConflict(cleanBarcode, row.skuId, catalog) : undefined;
                              return (
                                <div className="mt-1.5 space-y-1">
                                  <div className="flex items-center gap-1">
                                    <input
                                      type="text"
                                      aria-label={`Barcode fisik baris ${idx + 1}`}
                                      value={row.barcode}
                                      onChange={e => updateGrnRow(row.id, { barcode: e.target.value.trim() })}
                                      onKeyDown={e => {
                                        if (e.key === 'Enter') e.preventDefault();
                                      }}
                                      placeholder="Scan / isi barcode fisik..."
                                      className={`w-full rounded border bg-slate-900 px-2 py-0.5 text-[11px] font-mono ${
                                        conflict
                                          ? 'border-rose-500 text-rose-300'
                                          : !hasCatBarcode && cleanBarcode
                                            ? 'border-emerald-500/60 text-emerald-300'
                                            : !hasCatBarcode
                                              ? 'border-sky-500/40 text-slate-200 placeholder-sky-400/70'
                                              : 'border-slate-700 text-slate-200'
                                      }`}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setScanningBarcodeRowId(row.id)}
                                      title="Scan barcode fisik via kamera"
                                      className="p-1 rounded border border-slate-700 bg-slate-800 hover:bg-emerald-500/20 text-emerald-400 cursor-pointer shrink-0"
                                    >
                                      <ScanBarcode className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  {conflict ? (
                                    <div className="text-[10px] font-semibold text-rose-400">
                                      ⚠ Barcode ini sudah terdaftar di SKU <span className="font-mono">{conflict.skuId}</span> ({conflict.skuName})
                                    </div>
                                  ) : !hasCatBarcode && cleanBarcode ? (
                                    <div className="text-[10px] font-semibold text-emerald-400">
                                      ✓ Barcode baru akan otomatis tersimpan ke Master Katalog
                                    </div>
                                  ) : hasCatBarcode && cleanBarcode.toUpperCase() === catBarcode.toUpperCase() ? (
                                    <div className="text-[10px] text-slate-400">
                                      ✓ Cocok dengan barcode Master Katalog
                                    </div>
                                  ) : !hasCatBarcode ? (
                                    <div className="text-[10px] text-sky-400">
                                      SKU belum ada barcode — scan/isi sesuai fisik kemasan
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })()}
                          </td>

                          <td className="p-2 align-top">
                            <select
                              aria-label={`UOM baris ${idx + 1}`}
                              value={row.uom}
                              onChange={e => updateGrnRow(row.id, { uom: e.target.value })}
                              className="w-full min-w-[76px] rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-mono font-bold text-slate-200"
                            >
                              {GRN_UOM_OPTIONS.map(u => (
                                <option key={u} value={u}>
                                  {u}
                                </option>
                              ))}
                            </select>
                          </td>

                          <td className="p-2 align-top">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`List Qty baris ${idx + 1}`}
                              value={String(row.listQty)}
                              onFocus={e => e.currentTarget.select()}
                              onChange={e => updateGrnRow(row.id, { listQty: parseWholeNumberInput(e.target.value) })}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-right font-mono font-bold text-slate-100"
                            />
                          </td>

                          <td className="p-2 align-top">
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                inputMode="numeric"
                                aria-label={`Actual Qty baris ${idx + 1}`}
                                value={String(row.actualQty)}
                                onFocus={e => e.currentTarget.select()}
                                onChange={e => updateGrnRow(row.id, { actualQty: parseWholeNumberInput(e.target.value) })}
                                className="w-full rounded border border-emerald-500/40 bg-slate-900 px-2 py-1 text-right font-mono font-bold text-emerald-300"
                              />
                              <button
                                type="button"
                                title="Set Actual = List Qty"
                                onClick={() => updateGrnRow(row.id, { actualQty: row.listQty })}
                                className="px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/30 text-[11px] font-mono font-black text-emerald-400 cursor-pointer shrink-0"
                              >
                                =
                              </button>
                            </div>
                          </td>

                          <td
                            className={`p-2 text-right font-mono font-bold align-top pt-3 ${
                              m.discrepancy === 0
                                ? 'text-emerald-400'
                                : m.discrepancy > 0
                                  ? 'text-sky-400'
                                  : 'text-rose-400'
                            }`}
                          >
                            {m.discrepancy > 0 ? `+${m.discrepancy}` : m.discrepancy}
                          </td>

                          <td className="p-2 align-top">
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label={`Damage Qty baris ${idx + 1}`}
                              value={String(row.damageQty)}
                              onFocus={e => e.currentTarget.select()}
                              onChange={e => updateGrnRow(row.id, { damageQty: parseWholeNumberInput(e.target.value) })}
                              className="w-full rounded border border-rose-500/30 bg-slate-900 px-2 py-1 text-right font-mono font-bold text-rose-300"
                            />
                          </td>

                          <td className="p-2 text-right font-mono font-black text-emerald-400 align-top pt-3">
                            {formatNumber(m.acceptedQty)}
                          </td>

                          <td className="p-2 align-top">
                            <input
                              type="text"
                              aria-label={`Nomor Box baris ${idx + 1}`}
                              value={row.boxNumber}
                              onChange={e => updateGrnRow(row.id, { boxNumber: e.target.value })}
                              placeholder={String(idx + 1)}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-center font-mono text-slate-100"
                            />
                          </td>

                          <td className="p-2 align-top space-y-1">
                            <input
                              type="date"
                              aria-label={`Expired Date baris ${idx + 1}`}
                              value={row.expIso}
                              onChange={e => updateGrnRow(row.id, { expIso: e.target.value })}
                              className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] font-mono text-slate-200"
                            />
                            <input
                              type="text"
                              aria-label={`Kode Produksi baris ${idx + 1}`}
                              value={row.productionCode || ''}
                              maxLength={64}
                              onChange={e => updateGrnRow(row.id, { productionCode: e.target.value.toUpperCase() })}
                              placeholder="Kode Produksi (opsional)"
                              className="w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-1 text-[11px] font-mono uppercase text-sky-200 placeholder-slate-500"
                            />
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                aria-label={`Rak Putaway baris ${idx + 1}`}
                                value={row.location}
                                onChange={e => updateGrnRow(row.id, { location: e.target.value.toUpperCase() })}
                                placeholder={m.acceptedQty === 0 && m.damageQty > 0 ? 'KARANTINA' : 'Isi Rak (A01)'}
                                className={`w-full rounded border bg-slate-900 px-2 py-1 text-[11px] font-mono font-bold uppercase ${
                                  m.acceptedQty > 0 && !row.location.trim()
                                    ? 'border-amber-400 text-amber-200 placeholder-amber-400/70'
                                    : 'border-slate-700 text-amber-300'
                                }`}
                              />
                              <button
                                type="button"
                                title="Saran rak dari stok yang ada"
                                onClick={() => updateGrnRow(row.id, { location: suggestPutawayLocation(row.skuId) })}
                                className="p-1 rounded bg-slate-800 hover:bg-emerald-500/20 text-emerald-400 cursor-pointer shrink-0"
                              >
                                <Sparkles className="w-3 h-3" />
                              </button>
                            </div>
                          </td>

                          <td className="p-2 align-top space-y-1">
                            <input
                              type="text"
                              aria-label={`Remarks baris ${idx + 1}`}
                              value={row.remarks}
                              onChange={e => updateGrnRow(row.id, { remarks: e.target.value })}
                              placeholder="Catatan / keterangan..."
                              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-200"
                            />
                            <button
                              type="button"
                              onClick={() => handleMarkRowUnreceived(row.id)}
                              className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-[10px] font-bold text-rose-300 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3 h-3" />
                              <span>0 / Tdk Terima</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-amber-400/20 border-t-2 border-amber-400/50 text-amber-200 font-black font-mono">
                      <td colSpan={4} className="p-2.5 text-center uppercase tracking-wider">
                        TOTAL ({grnSummary.rowCount} Baris)
                      </td>
                      <td className="p-2.5 text-right">{formatNumber(grnSummary.totalListQty)}</td>
                      <td className="p-2.5 text-right text-emerald-300">{formatNumber(grnSummary.totalActualQty)}</td>
                      <td className={`p-2.5 text-right ${grnSummary.totalDiscrepancy < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {grnSummary.totalDiscrepancy > 0 ? `+${grnSummary.totalDiscrepancy}` : grnSummary.totalDiscrepancy}
                      </td>
                      <td className="p-2.5 text-right text-rose-300">{formatNumber(grnSummary.totalDamageQty)}</td>
                      <td className="p-2.5 text-right text-emerald-300">{formatNumber(grnSummary.totalAcceptedQty)}</td>
                      <td colSpan={3} className="p-2.5 text-right text-[11px] font-sans font-semibold text-slate-300">
                        Diterima: {grnSummary.receivedRowCount} · Tidak Diterima: {grnSummary.unreceivedRowCount}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* LIVE GRN SUMMARY + SIGN-OFF (MATCHING PDF GRN) */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-xl border border-amber-500/30 bg-slate-950/70 overflow-hidden">
                  <div className="bg-amber-500/20 border-b border-amber-500/30 px-4 py-2 text-xs font-black text-amber-300 uppercase tracking-wider">
                    Summary GRN
                  </div>
                  <div className="p-4 space-y-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-slate-400 font-semibold">Total List Qty</span>
                      <span className="font-mono font-bold text-slate-100">{formatNumber(grnSummary.totalListQty)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400 font-semibold">Total Items (Actual)</span>
                      <span className="font-mono font-bold text-sky-300">{formatNumber(grnSummary.totalActualQty)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400 font-semibold">Discrepancy</span>
                      <span
                        className={`font-mono font-bold ${
                          grnSummary.totalDiscrepancy === 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {grnSummary.totalDiscrepancy > 0 ? `+${grnSummary.totalDiscrepancy}` : grnSummary.totalDiscrepancy}
                      </span>
                    </div>
                    <div className="flex justify-between pt-1 border-t border-slate-800">
                      <span className="text-slate-200 font-bold">Total Accepted (Masuk Rak Good)</span>
                      <span className="font-mono font-black text-emerald-400 text-sm">
                        {formatNumber(grnSummary.totalAcceptedQty)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400 font-semibold">Damaged Condition (Masuk KARANTINA)</span>
                      <span className="font-mono font-bold text-rose-400">{formatNumber(grnSummary.totalDamageQty)}</span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
                  <div className="text-xs font-black text-slate-200 uppercase tracking-wider">
                    Tanda Tangan / Penanggung Jawab GRN
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-400 mb-1">Received By</label>
                      <input
                        type="text"
                        value={grnHeader.receivedBy}
                        onChange={e => setGrnHeader(prev => ({ ...prev, receivedBy: e.target.value }))}
                        placeholder="Nama Penerima"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-400 mb-1">Checked By</label>
                      <input
                        type="text"
                        value={grnHeader.checkedBy}
                        onChange={e => setGrnHeader(prev => ({ ...prev, checkedBy: e.target.value }))}
                        placeholder="Nama Pemeriksa"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-400 mb-1">Approved By</label>
                      <input
                        type="text"
                        value={grnHeader.approvedBy}
                        onChange={e => setGrnHeader(prev => ({ ...prev, approvedBy: e.target.value }))}
                        placeholder="Nama Supervisor"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100"
                      />
                    </div>
                  </div>

                  {plannedPartialBackorder.remainingRowCount > 0 && (
                    <div className="mt-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-black uppercase tracking-wide text-amber-300">
                          Penerimaan Parsial · Sisa {plannedPartialBackorder.remainingRowCount} Baris ({formatNumber(plannedPartialBackorder.remainingTotalQty)} Pcs)
                        </span>
                        <span className="text-[10px] font-mono text-slate-300">
                          Part {activePartNumber} → Part {plannedPartialBackorder.nextPartNumber}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <label
                          className={`flex items-start gap-2 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                            createBackorderOnShortfall
                              ? 'border-emerald-400 bg-emerald-500/15 text-slate-100'
                              : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-600'
                          }`}
                        >
                          <input
                            type="radio"
                            name="inbound-partial-mode"
                            checked={createBackorderOnShortfall}
                            onChange={() => setCreateBackorderOnShortfall(true)}
                            className="mt-0.5 accent-emerald-500"
                          />
                          <span>
                            <strong className="block text-emerald-300">
                              Lanjutkan Sisa ke Part {plannedPartialBackorder.nextPartNumber}
                            </strong>
                            <span className="text-[11px] text-slate-300">
                              Sisa {formatNumber(plannedPartialBackorder.remainingTotalQty)} pcs otomatis tetap di antrean Surat Jalan.
                            </span>
                          </span>
                        </label>

                        <label
                          className={`flex items-start gap-2 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                            !createBackorderOnShortfall
                              ? 'border-amber-400 bg-amber-500/15 text-slate-100'
                              : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-600'
                          }`}
                        >
                          <input
                            type="radio"
                            name="inbound-partial-mode"
                            checked={!createBackorderOnShortfall}
                            onChange={() => setCreateBackorderOnShortfall(false)}
                            className="mt-0.5 accent-amber-500"
                          />
                          <span>
                            <strong className="block text-amber-300">Tutup Surat Jalan Final</strong>
                            <span className="text-[11px] text-slate-300">
                              Tidak ada susulan Part {plannedPartialBackorder.nextPartNumber}; selisih dianggap final.
                            </span>
                          </span>
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* SUBMIT ACTIONS */}
              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() => setFulfillmentStage('OUTSTANDING')}
                  className="px-4 py-2 rounded-xl border border-slate-700 text-xs font-bold text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Kembali
                </button>
                <button
                  type="button"
                  onClick={() => void handleCompleteReceivingDock()}
                  className="px-5 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black cursor-pointer inline-flex items-center gap-2 shadow-lg shadow-emerald-500/20"
                >
                  <CheckCircle2 className="w-4 h-4 stroke-[3]" />
                  <span>
                    {createBackorderOnShortfall && plannedPartialBackorder.remainingRowCount > 0
                      ? `Simpan GRN Part ${activePartNumber} & Buat Sisa Part ${plannedPartialBackorder.nextPartNumber}`
                      : activePartNumber > 1
                        ? `Simpan GRN Part ${activePartNumber} (Selesai) → Siap Putaway`
                        : 'Simpan GRN → Siap Putaway'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* STAGE 3: PUTAWAY KE RAK (GROUPED BY GRN DOCUMENT)                   */}
      {/* =================================================================== */}
      {fulfillmentStage === 'PUTAWAY' && (
        <div className="space-y-4">
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 flex flex-col md:flex-row gap-3 items-center justify-between">
            <div className="relative w-full md:w-80">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Cari GRN No, DN Number, Customer, SKU..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200"
              />
            </div>

            {pendingPutawayCount > 0 && (
              <button
                type="button"
                onClick={() =>
                  void applyReceiptsPutaway(
                    inboundHistory.filter(i => i.status === 'RECEIVED'),
                    `Semua ${pendingPutawayCount} Baris Siap Putaway`
                  )
                }
                className="w-full md:w-auto px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-lg shadow-amber-500/20 cursor-pointer inline-flex items-center justify-center gap-2"
              >
                <Boxes className="w-4 h-4" />
                <span>Putaway Semua ({pendingPutawayCount} baris)</span>
              </button>
            )}
          </div>

          {filteredPutawayDocs.length === 0 ? (
            <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-10 text-center space-y-2">
              <PackageCheck className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-sm font-bold text-slate-300">Tidak ada GRN menunggu Putaway</p>
              <p className="text-xs text-slate-500">
                Setelah Operator Inbound menyimpan form GRN di tahap 2, dokumen akan muncul di sini siap cetak &amp; putaway ke rak.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredPutawayDocs.map(grnDoc => {
                const readyRows = grnDoc.rows.filter(r => r.status === 'RECEIVED');
                return (
                  <div
                    key={grnDoc.key}
                    className="bg-slate-900/80 border border-amber-500/30 rounded-2xl overflow-hidden shadow-lg"
                  >
                    {/* GRN Card Header */}
                    <div className="p-4 bg-slate-950/70 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-sm font-black text-amber-300">{grnDoc.header.grnNo}</span>
                          <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-mono text-[10px] font-bold">
                            DN: {grnDoc.header.dnNumber}
                          </span>
                          {grnDoc.header.partialPartNumber && (grnDoc.header.partialPartNumber > 1 || grnDoc.header.isPartialReceipt) && (
                            <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 text-[10px] font-black uppercase">
                              Part {grnDoc.header.partialPartNumber}{grnDoc.header.isPartialReceipt ? ' · Parsial' : ''}
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold">
                            Siap Putaway ({readyRows.length} baris)
                          </span>
                        </div>
                        <div className="text-xs text-slate-300">
                          <strong>{grnDoc.header.customerName}</strong> · {grnDoc.header.supplierName} ·{' '}
                          {formatGrnIndonesianDate(grnDoc.header.grnDate)} · Kendaraan: {grnDoc.header.vehicleType} ({grnDoc.header.vehicleNo})
                        </div>
                        <div className="flex flex-wrap gap-3 text-[11px] font-mono text-slate-400">
                          <span>List: <strong className="text-slate-200">{formatNumber(grnDoc.summary.totalListQty)}</strong></span>
                          <span>Actual: <strong className="text-sky-300">{formatNumber(grnDoc.summary.totalActualQty)}</strong></span>
                          <span>Diff: <strong className={grnDoc.summary.totalDiscrepancy < 0 ? 'text-rose-400' : 'text-emerald-400'}>{grnDoc.summary.totalDiscrepancy}</strong></span>
                          <span>Accepted: <strong className="text-emerald-400">{formatNumber(grnDoc.summary.totalAcceptedQty)}</strong></span>
                          <span>Damage: <strong className="text-rose-400">{formatNumber(grnDoc.summary.totalDamageQty)}</strong></span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPrintPreviewDoc(grnDoc)}
                          className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-slate-100 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Printer className="w-3.5 h-3.5 text-amber-400" />
                          <span>Cetak PDF GRN</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => exportGrnToExcel(grnDoc)}
                          className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5" />
                          <span>Excel GRN</span>
                        </button>
                        {!isViewer && readyRows.length > 0 && (
                          <button
                            type="button"
                            onClick={() => void applyReceiptsPutaway(readyRows, `GRN ${grnDoc.header.grnNo}`)}
                            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer shadow-md shadow-emerald-500/20"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 stroke-[3]" />
                            <span>Putaway GRN Ini</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* GRN Rows Table */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-950/60 text-slate-400 text-[11px] uppercase border-b border-slate-800">
                          <tr>
                            <th className="p-2.5 text-center w-8">No</th>
                            <th className="p-2.5">Brand &amp; SKU / Item Name</th>
                            <th className="p-2.5 text-right">List</th>
                            <th className="p-2.5 text-right">Actual</th>
                            <th className="p-2.5 text-right">Diff</th>
                            <th className="p-2.5 text-right">Damage</th>
                            <th className="p-2.5 text-right">Accepted</th>
                            <th className="p-2.5 text-center">Box</th>
                            <th className="p-2.5 text-center">ED</th>
                            <th className="p-2.5 text-center">Rak Putaway</th>
                            <th className="p-2.5">Remarks</th>
                            <th className="p-2.5 text-right">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60 text-slate-300">
                          {grnDoc.rows.map((item, idx) => {
                            const m = extractReceiptRowMetrics(item);
                            const currentRack = putawayLocationOverrides[item.id] ?? item.targetLocation;
                            return (
                              <tr key={item.id} className="hover:bg-slate-800/25">
                                <td className="p-2.5 text-center font-mono text-slate-500">{idx + 1}</td>
                                <td className="p-2.5">
                                  <div className="font-semibold text-slate-100">{item.skuName}</div>
                                  <div className="text-[10px] font-mono text-slate-400">
                                    {item.brand ? `${item.brand} · ` : ''}
                                    <span className="text-emerald-400">{item.skuId}</span>
                                  </div>
                                </td>
                                <td className="p-2.5 text-right font-mono">{formatNumber(m.listQty)}</td>
                                <td className="p-2.5 text-right font-mono">{formatNumber(m.actualQty)}</td>
                                <td className={`p-2.5 text-right font-mono font-bold ${m.discrepancy < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                                  {m.discrepancy > 0 ? `+${m.discrepancy}` : m.discrepancy}
                                </td>
                                <td className="p-2.5 text-right font-mono text-rose-300">
                                  {m.damageQty > 0 ? (
                                    <span title="Masuk ke rak KARANTINA saat Putaway">{formatNumber(m.damageQty)}</span>
                                  ) : (
                                    '0'
                                  )}
                                </td>
                                <td className="p-2.5 text-right font-mono font-black text-emerald-400">
                                  {formatNumber(m.acceptedQty)}
                                </td>
                                <td className="p-2.5 text-center font-mono">{item.boxNumber || item.boxCount || '0'}</td>
                                <td className="p-2.5 text-center font-mono text-[11px]">
                                  {isNoExpiryDate(item.expiredDate) || item.expiredDate === 'No Expired' ? 'Tanpa ED' : item.expiredDate}
{item.productionCode && <div className="text-[10px] font-mono font-bold text-sky-300">PC {item.productionCode}</div>}
                                </td>
                                <td className="p-2.5 text-center">
                                  {m.acceptedQty > 0 ? (
                                    <input
                                      type="text"
                                      value={currentRack}
                                      placeholder="Wajib isi Rak"
                                      onChange={e =>
                                        setPutawayLocationOverrides(prev => ({
                                          ...prev,
                                          [item.id]: e.target.value.toUpperCase(),
                                        }))
                                      }
                                      className={`w-28 rounded border bg-slate-950 px-2 py-1 text-center font-mono font-bold uppercase text-[11px] ${
                                        !currentRack.trim()
                                          ? 'border-amber-400 text-amber-200 placeholder-amber-400/80'
                                          : 'border-slate-700 text-amber-300'
                                      }`}
                                    />
                                  ) : m.damageQty > 0 ? (
                                    <input
                                      type="text"
                                      value={putawayLocationOverrides[item.id] ?? item.damageLocation ?? 'KARANTINA'}
                                      placeholder="KARANTINA"
                                      onChange={e =>
                                        setPutawayLocationOverrides(prev => ({
                                          ...prev,
                                          [item.id]: e.target.value.toUpperCase(),
                                        }))
                                      }
                                      className="w-28 rounded border border-rose-500/40 bg-slate-950 px-2 py-1 text-center font-mono font-bold uppercase text-[11px] text-rose-300"
                                    />
                                  ) : (
                                    <span className="text-[10px] text-slate-500">—</span>
                                  )}
                                </td>
                                <td className="p-2.5 text-[11px] text-slate-400 max-w-[180px] truncate" title={item.remarks || ''}>
                                  {item.remarks || (m.actualQty === 0 ? UNRECEIVED_REMARK : '-')}
                                </td>
                                <td className="p-2.5 text-right whitespace-nowrap space-x-1.5">
                                  {!isViewer && item.status === 'QC_HOLD' && (
                                    <button
                                      type="button"
                                      onClick={() => void handleReleaseQcHold(item)}
                                      className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] rounded-lg cursor-pointer inline-flex items-center gap-1"
                                    >
                                      <ShieldCheck className="w-3 h-3" />
                                      <span>Lolos QC</span>
                                    </button>
                                  )}
                                  {!isViewer && item.status === 'RECEIVED' && (
                                    <button
                                      type="button"
                                      onClick={() => void applyReceiptsPutaway([item], `SKU ${item.skuId}`)}
                                      className="px-2.5 py-1 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px] rounded-lg cursor-pointer inline-flex items-center gap-1"
                                    >
                                      <ArrowRight className="w-3 h-3 stroke-[3]" />
                                      <span>{m.acceptedQty === 0 && m.damageQty === 0 ? 'Tutup' : 'Putaway'}</span>
                                    </button>
                                  )}
                                  {isAdmin && (
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteInbound(item.id)}
                                      className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                                      title="Hapus Baris"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* STAGE 4: RIWAYAT & CETAK GRN                                        */}
      {/* =================================================================== */}
      {fulfillmentStage === 'HISTORY' && (
        <div className="space-y-4">
          {/* Toolbar: Search, Date Filter, Selection & Export */}
          <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
              <div className="sm:col-span-2 lg:col-span-5">
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">
                  Cari Riwayat Inbound
                </label>
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="Cari GRN No, DN Number, Customer, Brand, SKU..."
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200 focus:ring-1 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>

              <div className="lg:col-span-3">
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">
                  Tanggal Mulai
                </label>
                <div className="relative">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="date"
                    aria-label="Tanggal mulai riwayat inbound"
                    value={historyStartDate}
                    onChange={e => setHistoryStartDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200 focus:ring-1 focus:ring-emerald-500 outline-none cursor-pointer"
                  />
                </div>
              </div>

              <div className="lg:col-span-3">
                <label className="block text-[10px] font-bold text-slate-400 uppercase mb-1">
                  Tanggal Selesai
                </label>
                <div className="relative">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="date"
                    aria-label="Tanggal selesai riwayat inbound"
                    value={historyEndDate}
                    onChange={e => setHistoryEndDate(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-slate-200 focus:ring-1 focus:ring-emerald-500 outline-none cursor-pointer"
                  />
                </div>
              </div>

              <div className="lg:col-span-1 flex justify-end">
                {(searchTerm || historyStartDate || historyEndDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchTerm('');
                      setHistoryStartDate('');
                      setHistoryEndDate('');
                    }}
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-[11px] font-bold text-emerald-400 inline-flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                    title="Reset pencarian & filter tanggal"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>
            </div>

            <div className="pt-2.5 border-t border-slate-800/60 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {exportableHistoryRows.length > 0 && (
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-800 bg-slate-950 hover:bg-slate-800/70 text-xs font-bold text-slate-200 cursor-pointer select-none transition-colors">
                    <input
                      type="checkbox"
                      checked={isAllHistorySelected}
                      ref={el => {
                        if (el) el.indeterminate = isSomeHistorySelected;
                      }}
                      onChange={handleToggleSelectAllHistory}
                      className="w-4 h-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                    />
                    <span>
                      {isAllHistorySelected
                        ? 'Batal Pilih Semua'
                        : `Pilih Semua (${exportableHistoryRows.length} baris)`}
                    </span>
                  </label>
                )}

                {selectedHistoryCount > 0 && (
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
                    <span>
                      {selectedHistoryCount} baris ({selectedHistoryDocCount} GRN) dipilih
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedHistoryIds([])}
                      className="text-slate-300 hover:text-white cursor-pointer"
                      title="Kosongkan pilihan"
                      aria-label="Kosongkan pilihan ekspor"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 justify-end">
                <div className="inline-flex rounded-xl border border-slate-800 bg-slate-950 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setHistoryViewMode('GRN_DOCS')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      historyViewMode === 'GRN_DOCS' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Per Dokumen GRN ({filteredHistoryDocs.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setHistoryViewMode('SKU_ROWS')}
                    className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                      historyViewMode === 'SKU_ROWS' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Semua Baris SKU ({filteredHistoryRows.length})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleExportInboundHistory}
                  className={`px-3.5 py-1.5 text-xs rounded-lg border cursor-pointer inline-flex items-center gap-1.5 transition-colors ${
                    selectedHistoryCount > 0
                      ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold border-emerald-400 shadow-sm'
                      : 'bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold border-slate-700'
                  }`}
                  title={
                    selectedHistoryCount > 0
                      ? `Ekspor ${selectedHistoryCount} baris terpilih (${selectedHistoryDocCount} GRN) ke Excel`
                      : `Ekspor ${exportableHistoryRows.length} baris yang tampil ke Excel`
                  }
                >
                  <FileSpreadsheet className={`w-3.5 h-3.5 ${selectedHistoryCount > 0 ? 'text-slate-950' : 'text-emerald-400'}`} />
                  <span>
                    {selectedHistoryCount > 0
                      ? `Ekspor Excel (${selectedHistoryCount} Terpilih)`
                      : t('inbound.exportHistory')}
                  </span>
                </button>

                {isAdmin && inboundHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearAllInbound()}
                    className="px-3 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 font-semibold text-xs rounded-lg border border-rose-500/30 cursor-pointer inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{t('inbound.clearHistory')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {historyViewMode === 'GRN_DOCS' ? (
            filteredHistoryDocs.length === 0 ? (
              <div className="bg-slate-900/60 border border-dashed border-slate-800 rounded-2xl p-10 text-center space-y-2">
                <Truck className="w-8 h-8 text-slate-600 mx-auto" />
                <p className="text-sm font-bold text-slate-300">
                  {historyStartDate || historyEndDate || searchTerm
                    ? 'Tidak ada dokumen GRN yang cocok dengan filter tanggal / pencarian'
                    : 'Belum ada dokumen GRN selesai'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {filteredHistoryDocs.map(grnDoc => {
                  const isOpen = Boolean(expandedGrnKeys[grnDoc.key]);
                  const docRowIds = grnDoc.rows.map(r => r.id);
                  const allDocSelected = docRowIds.length > 0 && docRowIds.every(id => selectedHistoryIdSet.has(id));
                  const someDocSelected = docRowIds.some(id => selectedHistoryIdSet.has(id)) && !allDocSelected;
                  return (
                    <div
                      key={grnDoc.key}
                      className={`bg-slate-900/70 border rounded-2xl overflow-hidden transition-colors ${
                        allDocSelected || someDocSelected
                          ? 'border-emerald-500/60 ring-1 ring-emerald-500/20'
                          : 'border-slate-800'
                      }`}
                    >
                      <div className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            checked={allDocSelected}
                            ref={el => {
                              if (el) el.indeterminate = someDocSelected;
                            }}
                            onChange={() => handleToggleSelectHistoryGroup(grnDoc.rows)}
                            className="w-4 h-4 mt-1 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer shrink-0"
                            title={`Pilih GRN ${grnDoc.header.grnNo} untuk ekspor Excel`}
                            aria-label={`Pilih GRN ${grnDoc.header.grnNo} untuk ekspor Excel`}
                          />
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-sm font-black text-emerald-400">{grnDoc.header.grnNo}</span>
                              <span className="px-2 py-0.5 rounded bg-slate-800 text-sky-300 font-mono text-[10px] font-bold">
                                DN: {grnDoc.header.dnNumber}
                              </span>
                              {grnDoc.header.partialPartNumber && (grnDoc.header.partialPartNumber > 1 || grnDoc.header.isPartialReceipt) && (
                                <span className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30 text-[10px] font-black uppercase">
                                  Part {grnDoc.header.partialPartNumber}{grnDoc.header.isPartialReceipt ? ' · Parsial' : ''}
                                </span>
                              )}
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3 h-3" />
                                Putaway Selesai
                              </span>
                            </div>
                            <div className="text-xs text-slate-300">
                              <strong>{grnDoc.header.customerName}</strong> · {grnDoc.header.supplierName} ·{' '}
                              {formatGrnIndonesianDate(grnDoc.header.grnDate)} · {grnDoc.header.vehicleType} ({grnDoc.header.vehicleNo})
                            </div>
                            <div className="flex flex-wrap gap-3 text-[11px] font-mono text-slate-400">
                              <span>Baris: <strong className="text-slate-200">{grnDoc.summary.rowCount}</strong></span>
                              <span>List: <strong className="text-slate-200">{formatNumber(grnDoc.summary.totalListQty)}</strong></span>
                              <span>Actual: <strong className="text-sky-300">{formatNumber(grnDoc.summary.totalActualQty)}</strong></span>
                              <span>Diff: <strong className={grnDoc.summary.totalDiscrepancy < 0 ? 'text-rose-400' : 'text-emerald-400'}>{grnDoc.summary.totalDiscrepancy}</strong></span>
                              <span>Accepted: <strong className="text-emerald-400">{formatNumber(grnDoc.summary.totalAcceptedQty)}</strong></span>
                              <span>Damage: <strong className="text-rose-400">{formatNumber(grnDoc.summary.totalDamageQty)}</strong></span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedGrnKeys(prev => ({ ...prev, [grnDoc.key]: !prev[grnDoc.key] }))
                            }
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 inline-flex items-center gap-1 cursor-pointer"
                          >
                            {isOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            <span>{isOpen ? 'Tutup Detail' : 'Detail'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintPreviewDoc(grnDoc)}
                            className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>Cetak / PDF GRN</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => exportGrnToExcel(grnDoc)}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-bold text-emerald-300 inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Excel</span>
                          </button>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteInboundGroup(grnDoc.rows, `GRN ${grnDoc.header.grnNo}`)}
                              className="p-1.5 rounded-lg text-slate-500 hover:text-rose-400 cursor-pointer"
                              title="Hapus Dokumen GRN"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div className="border-t border-slate-800 overflow-x-auto bg-slate-950/50">
                          <table className="w-full text-left text-[11px]">
                            <thead className="bg-slate-950 text-slate-400 uppercase">
                              <tr>
                                <th className="p-2 text-center w-9"></th>
                                <th className="p-2 text-center">No</th>
                                <th className="p-2">Brand</th>
                                <th className="p-2">SKU / Item Name</th>
                                <th className="p-2 text-right">List</th>
                                <th className="p-2 text-right">Actual</th>
                                <th className="p-2 text-right">Diff</th>
                                <th className="p-2 text-right">Damage</th>
                                <th className="p-2 text-right">Accepted</th>
                                <th className="p-2 text-center">Box</th>
                                <th className="p-2 text-center">Rak</th>
                                <th className="p-2">Remarks</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-800/60 text-slate-300">
                              {grnDoc.rows.map((r, idx) => {
                                const m = extractReceiptRowMetrics(r);
                                const isRowChecked = selectedHistoryIdSet.has(r.id);
                                return (
                                  <tr key={r.id} className={isRowChecked ? 'bg-emerald-500/10' : ''}>
                                    <td className="p-2 text-center">
                                      <input
                                        type="checkbox"
                                        checked={isRowChecked}
                                        onChange={() => handleToggleSelectHistoryRow(r.id)}
                                        className="w-3.5 h-3.5 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                                        aria-label={`Pilih baris ${r.skuId} untuk ekspor Excel`}
                                      />
                                    </td>
                                    <td className="p-2 text-center font-mono text-slate-500">{idx + 1}</td>
                                    <td className="p-2 font-bold">{r.brand || '-'}</td>
                                    <td className="p-2">
                                      <div className="font-semibold text-slate-200">{r.skuName}</div>
                                      <div className="font-mono text-[10px] text-slate-500">{r.skuId}</div>
                                    </td>
                                    <td className="p-2 text-right font-mono">{m.listQty}</td>
                                    <td className="p-2 text-right font-mono">{m.actualQty}</td>
                                    <td className={`p-2 text-right font-mono font-bold ${m.discrepancy < 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                                      {m.discrepancy}
                                    </td>
                                    <td className="p-2 text-right font-mono text-rose-300">{m.damageQty}</td>
                                    <td className="p-2 text-right font-mono font-bold text-emerald-400">{m.acceptedQty}</td>
                                    <td className="p-2 text-center font-mono">{r.boxNumber || r.boxCount || '0'}</td>
                                    <td className="p-2 text-center font-mono text-amber-300">
                                      {m.acceptedQty > 0 ? r.targetLocation : m.damageQty > 0 ? (r.damageLocation || 'KARANTINA') : '-'}
                                    </td>
                                    <td className="p-2 text-slate-400">{r.remarks || (m.actualQty === 0 ? UNRECEIVED_REMARK : '-')}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl overflow-hidden shadow-xl">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/80 text-slate-400 uppercase tracking-wider font-semibold border-b border-slate-800/80">
                    <tr>
                      <th className="p-3 text-center w-10">
                        <input
                          type="checkbox"
                          checked={isAllHistorySelected}
                          ref={el => {
                            if (el) el.indeterminate = isSomeHistorySelected;
                          }}
                          onChange={handleToggleSelectAllHistory}
                          className="w-4 h-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                          title="Pilih semua baris tampil untuk ekspor Excel"
                          aria-label="Pilih semua baris riwayat inbound"
                        />
                      </th>
                      <th className="p-3">GRN / DN / Tanggal</th>
                      <th className="p-3">Customer / Supplier</th>
                      <th className="p-3">SKU &amp; Nama Barang</th>
                      <th className="p-3 text-right">List / Actual</th>
                      <th className="p-3 text-right">Accepted / Dmg</th>
                      <th className="p-3 text-center">Rak</th>
                      <th className="p-3 text-center">ED</th>
                      {isAdmin && <th className="p-3 text-right">Aksi</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/50 text-slate-300">
                    {filteredHistoryRows.length === 0 ? (
                      <tr>
                        <td colSpan={isAdmin ? 9 : 8} className="p-10 text-center text-slate-500">
                          Tidak ada data inbound ditemukan.
                        </td>
                      </tr>
                    ) : (
                      filteredHistoryRows.map(item => {
                        const m = extractReceiptRowMetrics(item);
                        const isRowChecked = selectedHistoryIdSet.has(item.id);
                        return (
                          <tr
                            key={item.id}
                            className={`hover:bg-slate-800/30 transition-colors ${isRowChecked ? 'bg-emerald-500/10 hover:bg-emerald-500/15' : ''}`}
                          >
                            <td className="p-3 text-center">
                              <input
                                type="checkbox"
                                checked={isRowChecked}
                                onChange={() => handleToggleSelectHistoryRow(item.id)}
                                className="w-4 h-4 rounded border-slate-700 bg-slate-950 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                                aria-label={`Pilih baris ${item.skuId} untuk ekspor Excel`}
                              />
                            </td>
                            <td className="p-3 font-mono">
                              <div className="font-bold text-emerald-400">{item.grnNo || item.poNumber}</div>
                              <div className="text-[11px] text-slate-400">{item.poNumber} · {formatGrnIndonesianDate(item.grnDate || item.receivedDate)}</div>
                            </td>
                            <td className="p-3">
                              <div className="font-semibold text-slate-200 flex items-center gap-1.5">
                                <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>{item.customerName || item.supplierName}</span>
                              </div>
                              <div className="text-[11px] text-slate-500">{item.supplierName}</div>
                            </td>
                            <td className="p-3">
                              <div className="font-bold text-slate-100">{item.skuName}</div>
                              <div className="text-[11px] font-mono text-slate-400">{item.skuId}</div>
                            </td>
                            <td className="p-3 text-right font-mono">
                              <div>{formatNumber(m.listQty)} / <strong className="text-sky-300">{formatNumber(m.actualQty)}</strong></div>
                            </td>
                            <td className="p-3 text-right font-mono">
                              <span className="font-bold text-emerald-400">{formatNumber(m.acceptedQty)}</span>
                              {m.damageQty > 0 && <span className="ml-1.5 text-rose-400">({m.damageQty} dmg)</span>}
                            </td>
                            <td className="p-3 text-center">
                              <span className="inline-flex items-center gap-1 font-mono font-bold px-2 py-0.5 rounded bg-slate-800 text-amber-300 border border-slate-700">
                                <MapPin className="w-3 h-3" />
                                {m.acceptedQty > 0 ? item.targetLocation : m.damageQty > 0 ? (item.damageLocation || 'KARANTINA') : '-'}
                              </span>
                            </td>
                            <td className="p-3 text-center font-mono text-slate-300">
                              {isNoExpiryDate(item.expiredDate) || item.expiredDate === 'No Expired' ? 'Tanpa ED' : item.expiredDate}
{item.productionCode && <div className="text-[10px] font-mono font-bold text-sky-300">PC {item.productionCode}</div>}
                            </td>
                            {isAdmin && (
                              <td className="p-3 text-right">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteInbound(item.id)}
                                  className="p-1.5 text-slate-500 hover:text-rose-400 cursor-pointer"
                                  title="Hapus Record"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* ADMIN MODAL: UPLOAD PDF SURAT JALAN + EXCEL / TEXT / MANUAL         */}
      {/* =================================================================== */}
      {isAdmin && isModalOpen && (
        <ModalFrame titleId="inbound-import-title" onClose={() => setIsModalOpen(false)} className="blues-inbound-dialog">
          <div className="blues-inbound-modal-header">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-emerald-500/15 text-emerald-400 rounded-xl border border-emerald-500/30">
                <Upload className="w-5 h-5" />
              </div>
              <div>
                <h3 id="inbound-import-title" className="text-base font-semibold text-slate-100 flex flex-wrap items-center gap-2">
                  <span>{activeImportTab === 'pdf' ? 'Upload PDF Surat Jalan (Delivery Note)' : 'Impor Inbound Massal'}</span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                    Khusus Admin
                  </span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {activeImportTab === 'pdf'
                    ? 'Unggah PDF Surat Jalan (mis. Baskit Delivery Note) → otomatis masuk antrean cek fisik Operator Inbound.'
                    : 'Unggah Excel/CSV, paste teks SKU, atau input manual dari katalog.'}
                </p>
              </div>
            </div>
            <button
              data-modal-close
              aria-label="Tutup modal upload inbound"
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="p-1.5 text-slate-400 hover:text-slate-100 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="blues-inbound-modal-body space-y-4">
            {/* Mode Switcher Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveImportTab('pdf')}
                  className={`px-3 py-1.5 text-xs font-black rounded-lg cursor-pointer inline-flex items-center gap-1.5 ${
                    activeImportTab === 'pdf'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-400 hover:text-slate-200 bg-slate-900'
                  }`}
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  <span>PDF Surat Jalan (DN)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveImportTab('excel')}
                  className={`px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer inline-flex items-center gap-1.5 ${
                    activeImportTab === 'excel'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Excel / CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveImportTab('text')}
                  className={`px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer inline-flex items-center gap-1.5 ${
                    activeImportTab === 'text'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Copy-Paste Teks</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveImportTab('manual')}
                  className={`px-3 py-1.5 text-xs font-bold rounded-lg cursor-pointer inline-flex items-center gap-1.5 ${
                    activeImportTab === 'manual'
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Manual Katalog</span>
                </button>
              </div>
              {activeImportTab !== 'pdf' && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleDownloadTemplateExcel}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold text-[11px] rounded-lg border border-amber-500/30 cursor-pointer"
                  >
                    Template .xlsx
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTemplateCsv}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] rounded-lg border border-slate-700 cursor-pointer"
                  >
                    Template .csv
                  </button>
                </div>
              )}
            </div>

            {/* TAB 1: DEDICATED PDF SURAT JALAN UPLOAD */}
            {activeImportTab === 'pdf' && (
              <div className="space-y-4">
                <input
                  type="file"
                  ref={pdfFileInputRef}
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) void processSuratJalanPdfFile(f);
                    if (e.target) e.target.value = '';
                  }}
                />
                <div
                  onDragOver={e => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={e => {
                    e.preventDefault();
                    setIsDragging(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) void processSuratJalanPdfFile(f);
                  }}
                  onClick={() => !pdfParsing && pdfFileInputRef.current?.click()}
                  className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
                    isDragging
                      ? 'border-emerald-400 bg-emerald-500/10'
                      : 'border-slate-700 hover:border-emerald-500/60 bg-slate-950/60'
                  }`}
                >
                  <div className="w-11 h-11 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto mb-2.5">
                    <Upload className="w-5 h-5" />
                  </div>
                  <h4 className="text-sm font-bold text-slate-100">
                    {pdfParsing
                      ? 'Membaca isi PDF Surat Jalan...'
                      : pdfFileName
                        ? `File dimuat: ${pdfFileName} (Klik untuk ganti PDF)`
                        : 'Klik atau Tarik (Drag & Drop) File PDF Surat Jalan ke Sini'}
                  </h4>
                  <p className="text-xs text-slate-400 mt-1">
                    Mendukung PDF <strong className="text-emerald-400">Delivery Note / Surat Jalan</strong> (seperti Baskit) maupun PDF GRN Outstanding.
                  </p>
                </div>

                {pdfDocType === 'GRN' && pdfRawLinesCache.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs">
                    <span className="font-semibold text-slate-300">Terdeteksi format PDF GRN — Pilih sumber Qty:</span>
                    <select
                      aria-label="Mode baca PDF GRN"
                      value={pdfMode}
                      onChange={e => {
                        const nextMode = e.target.value as PdfInboundMode;
                        setPdfMode(nextMode);
                        hydratePdfDraftFromLines(pdfRawLinesCache, nextMode, pdfFileName);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-emerald-300"
                    >
                      <option value="OUTSTANDING_REMAINING">Sisa Belum Diterima (Discrepancy)</option>
                      <option value="OUTSTANDING_LIST">Semua List Quantity</option>
                      <option value="GRN_ACTUAL">GRN Aktual (Accepted + Damage)</option>
                    </select>
                  </div>
                )}

                {pdfDraftRows.length > 0 && (
                  <>
                    {/* Editable Surat Jalan Metadata */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">DN Number / Purchase ID *</label>
                        <input
                          type="text"
                          value={pdfPoNumber}
                          onChange={e => setPdfPoNumber(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono font-bold text-sky-300"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Customer (Pembeli)</label>
                        <input
                          type="text"
                          value={pdfCustomerName}
                          onChange={e => setPdfCustomerName(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Supplier (Penjual)</label>
                        <input
                          type="text"
                          value={pdfSupplierName}
                          onChange={e => setPdfSupplierName(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Batch / Ref</label>
                        <input
                          type="text"
                          value={pdfBatchNumber}
                          onChange={e => setPdfBatchNumber(e.target.value)}
                          placeholder="BPC-Batch264"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-200"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Tgl Dokumen</label>
                        <input
                          type="date"
                          value={pdfDocDate}
                          onChange={e => setPdfDocDate(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-mono text-slate-200"
                        />
                      </div>
                    </div>

                    {/* Editable Surat Jalan Items Preview */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-slate-200 flex items-center gap-2 uppercase tracking-wider">
                          <Layers className="w-4 h-4 text-emerald-400" />
                          <span>Daftar Barang dari Surat Jalan ({pdfDraftRows.length} SKU)</span>
                        </h4>
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-400 font-mono font-bold text-xs border border-emerald-500/20">
                          Total List Qty: {formatNumber(pdfValidTotalPcs)} Pcs
                        </span>
                      </div>

                      <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200 space-y-1">
                        <div>
                          Admin cukup memastikan <strong>SKU / Nama Barang &amp; List Qty</strong> sesuai Surat Jalan. <strong>Barcode Fisik, Expired Date (ED), dan Lokasi Rak</strong> akan diisi oleh <strong>Operator Inbound</strong> saat cek fisik GRN.
                        </div>
                        {pdfDraftRows.some(r => !r.matchedCatalog) && (
                          <div className="text-amber-300 font-semibold">
                            ⚠ Ada {pdfDraftRows.filter(r => !r.matchedCatalog).length} item belum cocok otomatis di Katalog — pilih <strong>Cocokkan Katalog</strong> jika barang sudah ada, atau edit <strong>Kode SKU baru</strong> (otomatis masuk Katalog saat dikirim; barcode bisa dilengkapi Operator Inbound).
                          </div>
                        )}
                      </div>

                      <div className="border border-slate-800 rounded-xl overflow-x-auto bg-slate-950 max-h-72 overflow-y-auto">
                        <table className="w-full text-left text-xs min-w-[700px]">
                          <thead className="bg-slate-900 text-slate-400 text-[11px] uppercase border-b border-slate-800 sticky top-0">
                            <tr>
                              <th className="p-2.5 w-8">#</th>
                              <th className="p-2.5 w-28">Brand</th>
                              <th className="p-2.5">SKU / Nama Barang &amp; Mapping Katalog</th>
                              <th className="p-2.5 w-24 text-center">UOM</th>
                              <th className="p-2.5 w-24 text-right">List Qty</th>
                              <th className="p-2.5 w-10 text-right"></th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60 text-slate-200">
                            {pdfDraftRows.map((row, idx) => (
                              <tr key={row.id} className={row.matchedCatalog ? 'hover:bg-slate-900/50' : 'bg-amber-950/15 hover:bg-amber-950/25'}>
                                <td className="p-2 font-mono text-slate-500 align-top pt-3">{idx + 1}</td>
                                <td className="p-2 align-top">
                                  <input
                                    type="text"
                                    value={row.brand}
                                    onChange={e =>
                                      setPdfDraftRows(prev =>
                                        prev.map(r => (r.id === row.id ? { ...r, brand: e.target.value.toUpperCase() } : r))
                                      )
                                    }
                                    className="w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] font-bold uppercase"
                                  />
                                </td>
                                <td className="p-2 space-y-1.5 align-top">
                                  <input
                                    type="text"
                                    value={row.skuName}
                                    onChange={e =>
                                      setPdfDraftRows(prev =>
                                        prev.map(r => (r.id === row.id ? { ...r, skuName: e.target.value } : r))
                                      )
                                    }
                                    className="w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-100"
                                  />
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <input
                                      type="text"
                                      aria-label={`Kode SKU baris ${idx + 1}`}
                                      value={row.skuId}
                                      onChange={e => {
                                        const nextSku = e.target.value.toUpperCase().replace(/\s+/g, '');
                                        const cat = catalogBySkuMap.get(nextSku);
                                        setPdfDraftRows(prev =>
                                          prev.map(r =>
                                            r.id === row.id
                                              ? {
                                                  ...r,
                                                  skuId: nextSku,
                                                  barcode: cat?.barcode || r.barcode,
                                                  brand: cat?.brand ? cat.brand.toUpperCase() : r.brand,
                                                  matchedCatalog: Boolean(cat),
                                                }
                                              : r
                                          )
                                        );
                                      }}
                                      placeholder="Kode SKU"
                                      className="w-40 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-mono font-bold text-emerald-400 uppercase"
                                    />
                                    <select
                                      aria-label={`Cocokkan SKU Katalog baris ${idx + 1}`}
                                      value={row.matchedCatalog ? row.skuId : ''}
                                      onChange={e => {
                                        const pickedSku = e.target.value;
                                        if (!pickedSku) return;
                                        const cat = catalogBySkuMap.get(pickedSku.toUpperCase());
                                        if (!cat) return;
                                        setPdfDraftRows(prev =>
                                          prev.map(r =>
                                            r.id === row.id
                                              ? {
                                                  ...r,
                                                  skuId: cat.skuId.toUpperCase(),
                                                  brand: (cat.brand || r.brand).toUpperCase(),
                                                  barcode: cat.barcode || '',
                                                  matchedCatalog: true,
                                                }
                                              : r
                                          )
                                        );
                                      }}
                                      className="max-w-[210px] rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] text-slate-300"
                                    >
                                      <option value="">{row.matchedCatalog ? 'Ganti SKU Katalog...' : '↳ Cocokkan ke Katalog...'}</option>
                                      {catalog.map(c => (
                                        <option key={c.id} value={c.skuId}>
                                          {c.skuId} — {c.skuName}
                                        </option>
                                      ))}
                                    </select>
                                    {row.matchedCatalog ? (
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[9px] font-bold">
                                        COCOK KATALOG
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[9px] font-bold">
                                        SKU BARU · BARCODE DIISI OPERATOR
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="p-2 align-top">
                                  <select
                                    value={row.uom}
                                    onChange={e =>
                                      setPdfDraftRows(prev =>
                                        prev.map(r => (r.id === row.id ? { ...r, uom: e.target.value } : r))
                                      )
                                    }
                                    className="w-full min-w-[74px] rounded border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] font-mono"
                                  >
                                    {GRN_UOM_OPTIONS.map(u => (
                                      <option key={u} value={u}>
                                        {u}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="p-2 align-top">
                                  <input
                                    type="text"
                                    inputMode="numeric"
                                    value={String(row.listQty)}
                                    onFocus={e => e.currentTarget.select()}
                                    onChange={e =>
                                      setPdfDraftRows(prev =>
                                        prev.map(r =>
                                          r.id === row.id ? { ...r, listQty: parseWholeNumberInput(e.target.value) } : r
                                        )
                                      )
                                    }
                                    className="w-full rounded border border-slate-800 bg-slate-900 px-2 py-1 text-right font-mono font-bold text-emerald-300"
                                  />
                                </td>
                                <td className="p-2 text-right align-top">
                                  <button
                                    type="button"
                                    onClick={() => setPdfDraftRows(prev => prev.filter(r => r.id !== row.id))}
                                    className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TABS 2-4: EXCEL / TEXT / MANUAL */}
            {activeImportTab !== 'pdf' && (
              <>
                <div className="blues-inbound-details">
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1">Nomor PO / DN *</label>
                    <input
                      type="text"
                      required
                      value={poNumber}
                      onChange={e => setPoNumber(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1">Supplier / Penjual *</label>
                    <input
                      type="text"
                      required
                      value={supplierName}
                      onChange={e => setSupplierName(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1">Customer (Pembeli)</label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={e => setCustomerName(e.target.value)}
                      className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1">Default Rak &amp; Expired Date</label>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={defaultLocation}
                        onChange={e => setDefaultLocation(e.target.value.toUpperCase())}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-2 text-xs text-slate-200 font-mono uppercase"
                      />
                      <input
                        type="date"
                        value={defaultExpDate}
                        onChange={e => setDefaultExpDate(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2 py-2 text-xs text-slate-200 font-mono"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1">Tahap Awal Inbound</label>
                    <div className="flex flex-wrap items-center gap-3 pt-1">
                      <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input type="radio" name="qc" checked={qcStatus === 'OUTSTANDING'} onChange={() => setQcStatus('OUTSTANDING')} className="accent-sky-500" />
                        <span className="text-sky-400 font-semibold">Surat Jalan / ASN</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input type="radio" name="qc" checked={qcStatus === 'RECEIVED'} onChange={() => setQcStatus('RECEIVED')} className="accent-emerald-500" />
                        <span>Siap Putaway</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer">
                        <input type="radio" name="qc" checked={qcStatus === 'QC_HOLD'} onChange={() => setQcStatus('QC_HOLD')} className="accent-rose-500" />
                        <span className="text-rose-400">QC Hold</span>
                      </label>
                    </div>
                  </div>
                </div>

                <fieldset className="blues-inbound-modes">
                  <legend>Alur penerimaan</legend>
                  <div>
                    <label className={executionMode === 'INBOUND_QUEUE' ? 'is-selected' : ''}>
                      <input type="radio" name="inbound-execution" value="INBOUND_QUEUE" checked={executionMode === 'INBOUND_QUEUE'} onChange={() => setExecutionMode('INBOUND_QUEUE')} />
                      <span>
                        <strong>Simpan ke antrean inbound</strong>
                        <small>Operator Inbound cek fisik &amp; isi GRN lalu putaway.</small>
                      </span>
                    </label>
                    <label className={executionMode === 'INSTANT_PUTAWAY' ? 'is-selected' : ''}>
                      <input type="radio" name="inbound-execution" value="INSTANT_PUTAWAY" checked={executionMode === 'INSTANT_PUTAWAY'} onChange={() => setExecutionMode('INSTANT_PUTAWAY')} />
                      <span>
                        <strong>Langsung masuk stok</strong>
                        <small>Barang langsung masuk rak tujuan tanpa tahap GRN.</small>
                      </span>
                    </label>
                  </div>
                </fieldset>

                {activeImportTab === 'excel' && (
                  <div>
                    <input type="file" ref={fileInputRef} onChange={handleExcelFileUpload} accept=".xlsx,.xls,.csv,.pdf" className="hidden" />
                    <div
                      onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
                      onDragLeave={() => setIsDragging(false)}
                      onDrop={e => {
                        e.preventDefault();
                        setIsDragging(false);
                        const f = e.dataTransfer.files?.[0];
                        if (!f) return;
                        if (f.name.toLowerCase().endsWith('.pdf')) {
                          setActiveImportTab('pdf');
                          void processSuratJalanPdfFile(f);
                        } else {
                          processExcelFile(f);
                        }
                      }}
                      onClick={() => fileInputRef.current?.click()}
                      className={`border-2 border-dashed rounded-2xl p-6 text-center cursor-pointer transition-all ${
                        isDragging ? 'border-emerald-400 bg-emerald-500/10' : 'border-slate-700 hover:border-emerald-500/50 bg-slate-950/50'
                      }`}
                    >
                      <Upload className="w-6 h-6 text-emerald-400 mx-auto mb-2" />
                      <h4 className="text-sm font-bold text-slate-200">Klik atau Tarik File Excel (.xlsx, .xls) / .csv</h4>
                    </div>
                  </div>
                )}

                {activeImportTab === 'text' && (
                  <textarea
                    rows={5}
                    value={inputText}
                    onChange={e => setInputText(e.target.value)}
                    placeholder={`SKU-001\t240\tRAK-A01\t15/08/2028\tKODE-PRODUKSI (opsional)`}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-200 font-mono"
                  />
                )}

                {activeImportTab === 'manual' && (
                  <div className="bg-slate-950/80 border border-slate-800 p-3.5 rounded-xl space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Pilih SKU dari Katalog</label>
                        <select
                          value={selectedSku}
                          onChange={e => setSelectedSku(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono"
                        >
                          <option value="">-- Pilih Kode SKU --</option>
                          {catalog.map(c => (
                            <option key={c.id} value={c.skuId}>
                              {c.skuId} - {c.skuName}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Qty (Pcs)</label>
                        <input
                          type="number"
                          min="1"
                          value={manualQty}
                          onChange={e => setManualQty(e.target.value)}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Rak Target</label>
                        <input
                          type="text"
                          placeholder={defaultLocation}
                          value={manualLoc}
                          onChange={e => setManualLoc(e.target.value.toUpperCase())}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono uppercase"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[11px] font-bold text-slate-400 mb-1">Kode Produksi (opsional)</label>
                        <input
                          type="text"
                          maxLength={64}
                          placeholder="Kosongkan bila tidak ada"
                          value={manualPc}
                          onChange={e => setManualPc(e.target.value.toUpperCase())}
                          className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-200 font-mono uppercase"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleAddManualRow}
                        className="px-4 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-lg cursor-pointer inline-flex items-center gap-1.5"
                      >
                        <Plus className="w-3.5 h-3.5 stroke-[3]" />
                        <span>Tambah Ke Daftar</span>
                      </button>
                    </div>
                  </div>
                )}

                {parsedRows.length > 0 && (
                  <div className="border border-slate-800 rounded-xl overflow-hidden bg-slate-950">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-900 text-slate-400 text-[11px] uppercase border-b border-slate-800">
                        <tr>
                          <th className="p-2.5">#</th>
                          <th className="p-2.5">SKU</th>
                          <th className="p-2.5">Nama Barang</th>
                          <th className="p-2.5 text-center">Qty</th>
                          <th className="p-2.5 text-center">Rak</th>
                          <th className="p-2.5 text-right"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60 text-slate-300">
                        {parsedRows.map((row, idx) => (
                          <tr key={row.id} className={row.isValid ? '' : 'bg-rose-950/20 text-rose-300'}>
                            <td className="p-2.5 font-mono text-slate-500">{idx + 1}</td>
                            <td className="p-2.5 font-mono font-bold text-emerald-400">{row.skuId}</td>
                            <td className="p-2.5">
                              <div>{row.skuName}</div>
                              <div className="text-[10px] font-mono text-slate-500">ED {row.expiredDate}{row.productionCode ? ` · PC ${row.productionCode}` : ''}</div>
                              {!row.isValid && row.error && <div className="text-[10px] text-rose-400">{row.error}</div>}
                            </td>
                            <td className="p-2.5 text-center font-mono font-bold">{formatNumber(row.qty)}</td>
                            <td className="p-2.5 text-center">
                              <input
                                type="text"
                                value={row.location}
                                onChange={e => handleUpdateRowLocation(idx, e.target.value)}
                                className="w-24 bg-slate-900 border border-slate-800 rounded px-2 py-1 text-center font-mono font-bold text-amber-300 uppercase"
                              />
                            </td>
                            <td className="p-2.5 text-right">
                              <button type="button" onClick={() => handleRemoveParsedRow(idx)} className="p-1 text-slate-500 hover:text-rose-400 cursor-pointer">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="blues-inbound-modal-footer">
            {activeImportTab === 'pdf' ? (
              <>
                <div className="text-xs text-slate-400">
                  Siap Diterbitkan: <strong className="text-emerald-400 font-mono">{pdfDraftRows.length} SKU</strong> (
                  {formatNumber(pdfValidTotalPcs)} Pcs)
                </div>
                <div className="flex items-center gap-2 justify-end">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs rounded-xl cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={pdfDraftRows.length === 0}
                    onClick={() => void handlePublishSuratJalan()}
                    className="px-5 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-black text-xs rounded-xl shadow-lg shadow-emerald-500/20 inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>Kirim Surat Jalan ke Operator Inbound ({pdfDraftRows.length} SKU)</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="text-xs text-slate-400">
                  Siap Diproses: <strong className="text-emerald-400 font-mono">{validRowsCount} SKU</strong> ({formatNumber(validTotalPcs)} Pcs)
                </div>
                <div className="flex items-center gap-2 justify-end">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-xs rounded-xl cursor-pointer"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    onClick={handleExecuteInboundBatch}
                    className="px-5 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-xs rounded-xl inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      {executionMode === 'INSTANT_PUTAWAY'
                        ? `Proses & Masuk Stok (${validRowsCount} SKU)`
                        : `Simpan ke Antrean (${validRowsCount} SKU)`}
                    </span>
                  </button>
                </div>
              </>
            )}
          </div>
        </ModalFrame>
      )}

      {/* GRN PRINT / PDF PREVIEW MODAL */}
      <GrnPrintModal document={printPreviewDoc} onClose={() => setPrintPreviewDoc(null)} />

      {/* CAMERA BARCODE SCANNER FOR PHYSICAL INBOUND CHECK */}
      <BarcodeScannerModal
        isOpen={Boolean(scanningBarcodeRowId)}
        onClose={() => setScanningBarcodeRowId(null)}
        stock={stock}
        title={
          scanningBarcodeRowId === '__SEARCH__'
            ? 'Scan Barcode untuk Cari Barang di GRN'
            : 'Scan Barcode Fisik Barang (Inbound GRN)'
        }
        onScanSuccess={scannedCode => {
          const clean = scannedCode.trim();
          if (scanningBarcodeRowId === '__SEARCH__') {
            setGrnSearch(clean);
          } else if (scanningBarcodeRowId && clean) {
            updateGrnRow(scanningBarcodeRowId, { barcode: clean });
          }
          setScanningBarcodeRowId(null);
        }}
      />
    </div>
  );
}
