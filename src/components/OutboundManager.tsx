import React, { useState, useMemo, useEffect } from 'react';
import { StockItem, OutboundItem, Warehouse, UserAccount, BranchOperationType, ChannelOperationType } from '../types';
import { resolveOrderType } from '../utils/orderType';
import { findSkuId, getBarcodeForSku } from '../data/barcodeMap';
import { formatNumber, getStatusBadgeClass, isStockPickable, getAvailableStockPool, normalizeDateToDmy, normalizeProductionCode } from '../utils/calculations';
import { ensureCentralWarehouse, isCentralWarehouse } from '../utils/warehouseRouting';
import * as XLSX from 'xlsx';
import { useLanguage } from '../i18n/LanguageContext';
import { 
  Scan, 
  Plus, 
  Calendar, 
  CheckCircle, 
  ShoppingCart, 
  Trash2, 
  Volume2, 
  PackageCheck,
  Zap,
  Tag,
  FileSpreadsheet,
  History,
  Search,
  Download,
  Building2,
  Clock,
  Layers,
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Upload
} from 'lucide-react';

function historyOrderKey(item: OutboundItem): string {
  const orderNumber = item.orderNumber?.trim();
  return orderNumber ? 'order:' + orderNumber : 'document:' + (item.referenceNumber || item.id);
}

interface OutboundManagerProps {
  stock: StockItem[];
  orderHistory?: OutboundItem[];
  warehouses?: Warehouse[];
  onCancelQuickOrder: (items: OutboundItem[], reason: string) => Promise<void>;
  onEditQuickOrder: (edits: { original: OutboundItem; updated: OutboundItem }[]) => Promise<boolean>;
  onProcessOutbound: (items: Omit<OutboundItem, 'id' | 'timestamp'>[]) => Promise<boolean>;
  currentUser?: UserAccount | null;
  branchOperationType?: BranchOperationType;
}

const parseDateForSort = (dateStr: string): number => {
  if (!dateStr) return 9999999999999;
  const parts = dateStr.split('/');
  if (parts.length === 3) {
    return new Date(`${parts[2]}-${parts[1]}-${parts[0]}`).getTime();
  }
  const time = new Date(dateStr).getTime();
  return isNaN(time) ? 9999999999999 : time;
};

const formatIsoDateTime = (isoStr?: string): string => {
  if (!isoStr) return '-';
  try {
    const d = new Date(isoStr);
    if (isNaN(d.getTime())) return isoStr;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  } catch {
    return isoStr;
  }
};

const generateQuickRef = () => {
  const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = Math.floor(100 + Math.random() * 900);
  return `OUT-QUICK-${ymd}-${rand}`;
};

export default function OutboundManager({
  stock,
  orderHistory = [],
  warehouses = [],
  onProcessOutbound,
  onCancelQuickOrder,
  onEditQuickOrder,
  currentUser,
  branchOperationType = 'HYBRID',
}: OutboundManagerProps) {
  const { t, language } = useLanguage();
  // Main Navigation Tab: Input vs Riwayat Khusus Outbound Cepat
  const [activeMainTab, setActiveMainTab] = useState<'input' | 'history'>('input');

  const [selectedOrderType, setSelectedOrderType] = useState<ChannelOperationType | null>(() =>
    branchOperationType === 'HYBRID' ? null : branchOperationType
  );
  useEffect(() => {
    if (branchOperationType === 'B2B' || branchOperationType === 'ONLINE') {
      setSelectedOrderType(branchOperationType);
    } else {
      setSelectedOrderType(null);
    }
  }, [branchOperationType]);
  const effectiveOrderType: ChannelOperationType | null =
    branchOperationType === 'HYBRID' ? selectedOrderType : branchOperationType;

  const [refNumber, setRefNumber] = useState(generateQuickRef);
  const [batchNumber, setBatchNumber] = useState('');
  const [activeSubTab, setActiveSubTab] = useState<'scan' | 'import'>('import');
  const [uploadRows, setUploadRows] = useState<Array<{
    barcode: string;
    skuId: string;
    skuName: string;
    qty: number;
    expiredDate: string;
    productionCode: string;
    boxNumber: string;
    orderNumber: string;
    customerName: string;
    customerAddress: string;
    customerPhone: string;
    availableQty: number;
    matchedLocation: string;
    matchedExpDate: string;
    matchedProductionCode?: string;
    isValid: boolean;
    error?: string;
  }>>([]);
  const [uploadBusy, setUploadBusy] = useState(false);
  const availableWarehouses = useMemo(() => {
    return ensureCentralWarehouse(warehouses);
  }, [warehouses]);

  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(() => {
    const list = ensureCentralWarehouse(warehouses);
    return list[0]?.id || 'WH-CENTRAL';
  });

  // History Tab Filters
  const [orderAction, setOrderAction] = useState<{ mode: 'edit' | 'cancel'; key: string; label: string; rows: OutboundItem[] } | null>(null);
  const [orderActionBusy, setOrderActionBusy] = useState(false);
  const [orderActionError, setOrderActionError] = useState('');
  const [historySearch, setHistorySearch] = useState('');
  const [expandedOrders, setExpandedOrders] = useState<Set<string>>(() => new Set());
  const [selectedOrders, setSelectedOrders] = useState<Set<string>>(() => new Set());
  const [historyDateFilter, setHistoryDateFilter] = useState<'all' | 'today' | '7days' | '30days'>('all');
  const [historyWarehouseFilter, setHistoryWarehouseFilter] = useState<string>('all');

  useEffect(() => {
    if (availableWarehouses.length > 0) {
      const centralWh = availableWarehouses.find(isCentralWarehouse) || availableWarehouses[0];
      if (!selectedWarehouseId || !availableWarehouses.some(w => w.id === selectedWarehouseId)) {
        setSelectedWarehouseId(centralWh.id);
      }
    }
  }, [availableWarehouses, selectedWarehouseId]);

  const availableStock = useMemo(() => {
    const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
    return getAvailableStockPool(stock, orderHistory).filter(
      item => (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh
    );
  }, [stock, orderHistory, selectedWarehouseId]);
  
  // Scanned / Manual Input states
  const [scannedSkuId, setScannedSkuId] = useState('');
  const [matchedStockLines, setMatchedStockLines] = useState<StockItem[]>([]);
  const [selectedLine, setSelectedLine] = useState<StockItem | null>(null);
  const [outboundQty, setOutboundQty] = useState<number>(0);
  const [scanningMessage, setScanningMessage] = useState<string | null>(null);
  const [scanningError, setScanningError] = useState<string | null>(null);
  
  // Audio state
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Active Outbound Queue before processed (Draft)
  const [outboundQueue, setOutboundQueue] = useState<Omit<OutboundItem, 'id' | 'timestamp'>[]>([]);

  // Sound generator
  const triggerBeep = () => {
    if (!soundEnabled) return;
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(1100, audioCtx.currentTime); // High pitch beep
      gainNode.gain.setValueAtTime(0.1, audioCtx.currentTime);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.12); // Short beep 120ms
    } catch (e) {
      console.warn('Audio feedback blocked by browser policies', e);
    }
  };

  const triggerErrorSound = () => {
    if (!soundEnabled) return;
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      oscillator.type = 'sawtooth';
      oscillator.frequency.setValueAtTime(150, audioCtx.currentTime); // Low error buzz
      gainNode.gain.setValueAtTime(0.15, audioCtx.currentTime);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.3); // Longer low buzz
    } catch (e) {
      console.warn(e);
    }
  };

  // Search SKU lines when SKU is scanned / input
  const handleBarcodeSubmit = (skuToSearch: string) => {
    const cleanSku = skuToSearch.trim();
    if (!cleanSku) return;

    setScanningError(null);
    setScanningMessage(null);

    const resolvedSku = findSkuId(cleanSku).trim().toLowerCase();
    const matches = availableStock
      .filter(item => item.qty > 0 && isStockPickable(item) && (
        item.skuId.toLowerCase() === resolvedSku ||
        (cleanSku !== '-' && getBarcodeForSku(item.skuId, item.barcode).trim().toLowerCase() === cleanSku.toLowerCase())
      ))
      .sort((a, b) => {
        const expDiff = parseDateForSort(a.expiredDate) - parseDateForSort(b.expiredDate);
        if (expDiff !== 0) return expDiff;
        return a.location.localeCompare(b.location);
      });

    if (matches.length > 0) {
      triggerBeep();
      setMatchedStockLines(matches);
      setSelectedLine(matches[0]); // Default select first matching line
      setScannedSkuId(cleanSku);
      setScanningMessage(`✓ SKU ${cleanSku} berhasil di-scan! Ditemukan di ${matches.length} lokasi.`);
      setOutboundQty(1); // Default Qty to 1
    } else {
      triggerErrorSound();
      setMatchedStockLines([]);
      setSelectedLine(null);
      setScanningError(`❌ SKU "${cleanSku}" tidak ditemukan di lokasi penyimpanan aktif.`);
    }
  };

  // Mock Barcode Gun click helper
  const handleMockScan = (skuId: string) => {
    setScannedSkuId(skuId);
    handleBarcodeSubmit(skuId);
  };

  // Add current selected line item to outbound queue (Prepared directly as Completed so stock is deducted immediately)
  const handleAddToQueue = (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveOrderType) {
      triggerErrorSound();
      alert('Cabang HYBRID wajib memilih Jenis Order (B2B atau ONLINE) sebelum menambahkan item.');
      return;
    }
    if (!selectedLine) return;

    if (outboundQty <= 0) {
      alert('Kuantitas outbound harus lebih dari 0.');
      return;
    }

    // Check availability limit
    const alreadyInQueueQty = outboundQueue
      .filter(item => item.skuId === selectedLine.skuId && item.location === selectedLine.location && item.expiredDate === selectedLine.expiredDate && normalizeProductionCode(item.productionCode) === normalizeProductionCode(selectedLine.productionCode))
      .reduce((sum, item) => sum + item.qty, 0);

    const availableLimit = selectedLine.qty - alreadyInQueueQty;

    if (outboundQty > availableLimit) {
      triggerErrorSound();
      alert(`Stok tidak mencukupi! Tersedia sisa ${availableLimit} pcs di lokasi ${selectedLine.location} (termasuk antrean draf).`);
      return;
    }

    const activeWhObj = availableWarehouses.find(w => w.id === selectedWarehouseId);
    const nowIso = new Date().toISOString();
    const operatorName = currentUser?.fullName || currentUser?.username || 'Operator';

    // Outbound Cepat: Status langsung 'Completed', picked: true, stockDeducted: true sehingga memotong stok instan tanpa picking/packing
    const queueItem: Omit<OutboundItem, 'id' | 'timestamp'> = {
      referenceNumber: refNumber,
      batchNumber: batchNumber.trim() || undefined,
      skuId: selectedLine.skuId,
      skuName: selectedLine.skuName,
      expiredDate: selectedLine.expiredDate,
      ...(selectedLine.productionCode ? { productionCode: selectedLine.productionCode } : {}),
      qty: outboundQty,
      location: selectedLine.location,
      scanned: true,
      warehouseId: selectedLine.warehouseId || selectedWarehouseId || 'WH-CENTRAL',
      warehouseName: selectedLine.warehouseName || activeWhObj?.name || 'Gudang Pusat',
      picked: true,
      isPicked: true,
      stockDeducted: true,
      status: 'Completed',
      outboundType: 'quick',
      isQuickOutbound: true,
      orderType: effectiveOrderType,
      orderSource: effectiveOrderType === 'ONLINE' ? 'QUICK_OUTBOUND_ONLINE' : 'QUICK_OUTBOUND_B2B',
      completedAt: nowIso,
      pickedAt: nowIso,
      packedAt: nowIso,
      createdBy: operatorName,
      pickedBy: operatorName,
      packedBy: operatorName,
      notes: 'Outbound Cepat (Potong Stok Langsung)'
    };

    setOutboundQueue([...outboundQueue, queueItem]);
    triggerBeep();

    // Reset input states
    setScannedSkuId('');
    setMatchedStockLines([]);
    setSelectedLine(null);
    setOutboundQty(0);
    setScanningMessage('✓ Item berhasil dimasukkan ke daftar Outbound Cepat.');
  };

  const handleRemoveFromQueue = (index: number) => {
    const updated = [...outboundQueue];
    updated.splice(index, 1);
    setOutboundQueue(updated);
  };

  const handleFinalizeOutbound = async () => {
    if (!effectiveOrderType) {
      alert('Pilih Jenis Order (B2B atau ONLINE) terlebih dahulu.');
      return;
    }
    if (outboundQueue.length === 0) {
      alert('Daftar item Outbound Cepat masih kosong.');
      return;
    }
    const normalizedQueue = outboundQueue.map((item) => ({
      ...item,
      orderType:
        resolveOrderType(item) === 'UNASSIGNED'
          ? effectiveOrderType
          : resolveOrderType(item),
      orderSource:
        item.orderSource ||
        (effectiveOrderType === 'ONLINE' ? 'QUICK_OUTBOUND_ONLINE' : 'QUICK_OUTBOUND_B2B'),
    }));

    const success = await onProcessOutbound(normalizedQueue);
    if (!success) return;

    setOutboundQueue([]);
    if (branchOperationType === 'HYBRID') {
      setSelectedOrderType(null);
    }
    // Regenerate unique ref number
    setRefNumber(generateQuickRef());
    setScanningMessage('✓ Sukses! Outbound Cepat selesai dan stok sistem langsung dipotong secara real-time.');
  };

  const handleDownloadOutboundTemplate = () => {
    const templateData = [
      {
        'No Order': 'ORD-001',
        'Barcode (Opsional)': '',
        'SKU ID': 'SKU-001',
        'Qty': 10,
        'No Box': 'BOX-001',
        'ED (Opsional)': '',
        'Kode Produksi (Opsional)': '',
        'Customer Name': 'Pelanggan Contoh',
        'Alamat (Opsional)': '',
        'No HP (Opsional)': ''
      }
    ];
    const worksheet = XLSX.utils.json_to_sheet(templateData);
    worksheet['!cols'] = [
      { wch: 22 }, // No Order
      { wch: 24 }, // Barcode (Opsional)
      { wch: 18 }, // SKU ID
      { wch: 12 }, // Qty
      { wch: 18 }, // No Box
      { wch: 16 }, // ED (Opsional)
      { wch: 24 }, // Kode Produksi (Opsional)
      { wch: 26 }, // Customer Name
      { wch: 42 }, // Alamat (Opsional)
      { wch: 22 }  // No HP (Opsional)
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'TEMPLATE_OUTBOUND');
    XLSX.writeFile(workbook, 'Template_Outbound_Upload_OD.xlsx');
  };

  const handleOutboundFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array', raw: true });
        const sheetName = workbook.SheetNames[0];
        const rows: any[] = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' });
        if (rows.length === 0) {
          alert('File Excel/CSV kosong.');
          return;
        }
        const remainingPool = new Map<string, number>();
        availableStock.forEach(s => remainingPool.set(s.id, s.qty));

        const parsed = rows.map((row) => {
          const keys = Object.keys(row);
          const findKeyVal = (candidates: string[]) => {
            const matchedKey = keys.find(k => {
              const cleanKey = k.toLowerCase().replace(/[^a-z0-9]/g, '');
              return candidates.some(c => {
                const cleanC = c.toLowerCase().replace(/[^a-z0-9]/g, '');
                return cleanKey === cleanC || cleanKey.includes(cleanC);
              });
            });
            const val = matchedKey !== undefined ? row[matchedKey] : '';
            return val !== undefined && val !== null ? String(val).trim() : '';
          };

          const customerNameHeaders = ['customername', 'namapelanggan', 'namacustomer'];
          const requiresCustomerName = keys.some(key => customerNameHeaders.includes(key.toLowerCase().replace(/[^a-z0-9]/g, '')));
          const customer = {
            customerName: findKeyVal(customerNameHeaders),
            customerAddress: findKeyVal(['customeraddress', 'alamat', 'address']),
            customerPhone: findKeyVal(['customerphone', 'nohp', 'nomorhp', 'phone', 'telepon']),
          };
          const orderNumber = findKeyVal(['noorder', 'ordernumber', 'nomororder', 'orderno']);
          const rawBarcode = findKeyVal(['barcode', 'ean', 'upc', 'kodebarcode']);
          const rawSkuId = findKeyVal(['skuid', 'sku', 'kodesku', 'kodebarang', 'itemcode']);
          const rawQty = findKeyVal(['qty', 'quantity', 'jumlah', 'pcs', 'keluar']);
          const rawEd = findKeyVal(['edbarang', 'expireddate', 'expdate', 'ed', 'expired', 'tanggaled']);
          const rawBox = findKeyVal(['nomorbox', 'nobox', 'box', 'boxno', 'boxnumber']);
          const normPc = normalizeProductionCode(findKeyVal(['kodeproduksi', 'productioncode', 'prodcode']));

          let skuId = rawSkuId.toUpperCase();
          if (!skuId && rawBarcode) {
            const matchByBarcode = availableStock.find(s => (s.barcode || '').trim().toUpperCase() === rawBarcode.toUpperCase());
            skuId = matchByBarcode ? matchByBarcode.skuId.toUpperCase() : findSkuId(rawBarcode).toUpperCase();
          }

          const qtyNum = /^\d+$/.test(rawQty) ? Number(rawQty) : NaN;
          const normEd = rawEd ? (normalizeDateToDmy(rawEd) || rawEd) : '';

          if (!skuId) {
            return {
              barcode: rawBarcode,
              skuId: '-',
              skuName: '-',
              qty: 0,
              expiredDate: normEd,
              productionCode: normPc,
              boxNumber: rawBox,
              orderNumber,
              ...customer,
              availableQty: 0,
              matchedLocation: '-',
              matchedExpDate: '-',
              isValid: false,
              error: 'Barcode / SKU ID kosong'
            };
          }
          if (!Number.isSafeInteger(qtyNum) || qtyNum <= 0 || (requiresCustomerName && !customer.customerName)) {
            return {
              barcode: rawBarcode,
              skuId,
              skuName: '-',
              qty: 0,
              expiredDate: normEd,
              productionCode: normPc,
              boxNumber: rawBox,
              orderNumber,
              ...customer,
              availableQty: 0,
              matchedLocation: '-',
              matchedExpDate: '-',
              isValid: false,
              error: requiresCustomerName && !customer.customerName ? 'Customer Name wajib diisi' : `Qty "${rawQty}" tidak valid`
            };
          }

          const candidates = availableStock
            .filter(s =>
              s.skuId.toUpperCase() === skuId &&
              isStockPickable(s) &&
              (remainingPool.get(s.id) || 0) > 0 &&
              (!normEd || normalizeDateToDmy(s.expiredDate) === normEd) &&
              (!normPc || normalizeProductionCode(s.productionCode) === normPc)
            )
            .sort((a, b) => parseDateForSort(a.expiredDate) - parseDateForSort(b.expiredDate));

          const totalAvailable = candidates.reduce((sum, s) => sum + (remainingPool.get(s.id) || 0), 0);
          const best = candidates[0];

          if (!best || totalAvailable < qtyNum) {
            return {
              barcode: rawBarcode,
              skuId,
              skuName: best?.skuName || availableStock.find(s => s.skuId.toUpperCase() === skuId)?.skuName || skuId,
              qty: qtyNum,
              expiredDate: normEd,
              productionCode: normPc,
              boxNumber: rawBox,
              orderNumber,
              ...customer,
              availableQty: totalAvailable,
              matchedLocation: best?.location || '-',
              matchedExpDate: best?.expiredDate || normEd || '-',
              isValid: false,
              error: totalAvailable === 0
                ? `Stok SKU ${skuId}${normEd ? ` ED ${normEd}` : ''}${normPc ? ` Kode Produksi ${normPc}` : ''} kosong`
                : `Stok kurang (tersedia ${totalAvailable})`
            };
          }

          let toTake = qtyNum;
          for (const c of candidates) {
            if (toTake <= 0) break;
            const avail = remainingPool.get(c.id) || 0;
            const take = Math.min(avail, toTake);
            remainingPool.set(c.id, avail - take);
            toTake -= take;
          }

          return {
            barcode: rawBarcode || getBarcodeForSku(skuId),
            skuId,
            skuName: best.skuName,
            qty: qtyNum,
            expiredDate: normEd,
            productionCode: normPc,
            boxNumber: rawBox,
            orderNumber,
            ...customer,
            availableQty: totalAvailable,
            matchedLocation: best.location,
            matchedExpDate: best.expiredDate,
            matchedProductionCode: best.productionCode || '',
            isValid: true
          };
        });

        setUploadRows(parsed);
      } catch (err) {
        console.error('Outbound upload error:', err);
        alert('Gagal membaca file Excel/CSV.');
      }
    };
    reader.readAsArrayBuffer(file);
    event.target.value = '';
  };

  const handleExecuteOutboundUpload = async () => {
    const validRows = uploadRows.filter(r => r.isValid);
    if (validRows.length === 0 || uploadRows.some(r => !r.isValid)) {
      alert('Pastikan semua baris valid sebelum memotong stok.');
      return;
    }
    setUploadBusy(true);
    try {
      const selectedWh = availableWarehouses.find(w => w.id === selectedWarehouseId);
      const operatorName = currentUser?.fullName || 'WMS Outbound Officer';
      const channelType: ChannelOperationType = effectiveOrderType || 'B2B';
      const remainingPool = new Map<string, number>();
      availableStock.forEach(s => remainingPool.set(s.id, s.qty));

      const itemsToProcess: Omit<OutboundItem, 'id' | 'timestamp'>[] = [];
      for (const row of validRows) {
        const candidates = availableStock
          .filter(s =>
            s.skuId.toUpperCase() === row.skuId &&
            isStockPickable(s) &&
            (remainingPool.get(s.id) || 0) > 0 &&
            (!row.expiredDate || normalizeDateToDmy(s.expiredDate) === normalizeDateToDmy(row.expiredDate)) &&
            (!row.productionCode || normalizeProductionCode(s.productionCode) === row.productionCode)
          )
          .sort((a, b) => parseDateForSort(a.expiredDate) - parseDateForSort(b.expiredDate));

        let toTake = row.qty;
        for (const c of candidates) {
          if (toTake <= 0) break;
          const avail = remainingPool.get(c.id) || 0;
          const take = Math.min(avail, toTake);
          if (take <= 0) continue;
          remainingPool.set(c.id, avail - take);
          toTake -= take;
          itemsToProcess.push({
            referenceNumber: refNumber,
            ...(row.orderNumber ? { orderNumber: row.orderNumber } : {}),
            ...(row.customerName ? { customerName: row.customerName } : {}),
            ...(row.customerAddress ? { customerAddress: row.customerAddress } : {}),
            ...(row.customerPhone ? { customerPhone: row.customerPhone } : {}),
            skuId: c.skuId,
            skuName: c.skuName,
            expiredDate: c.expiredDate,
            ...(c.productionCode ? { productionCode: c.productionCode } : {}),
            qty: take,
            location: c.location,
            scanned: true,
            status: 'Completed',
            outboundType: 'quick',
            isQuickOutbound: true,
            orderType: channelType,
            orderSource: channelType === 'ONLINE' ? 'QUICK_OUTBOUND_ONLINE' : 'QUICK_OUTBOUND_B2B',
            batchNumber: row.boxNumber || batchNumber || undefined,
            warehouseId: selectedWarehouseId || 'WH-CENTRAL',
            warehouseName: selectedWh?.name || 'Gudang Pusat',
            picked: true,
            stockDeducted: true,
            packedBy: operatorName,
            notes: `Outbound Upload (Potong Stok Langsung)${row.boxNumber ? ` · Box: ${row.boxNumber}` : ''}`
          });
        }
        if (toTake > 0) {
          alert(`Stok ${row.skuId} kurang ${toTake} pcs. Periksa ulang file sebelum melanjutkan.`);
          return;
        }
      }

      const success = await onProcessOutbound(itemsToProcess);
      if (success) {
        setUploadRows([]);
        setRefNumber(generateQuickRef());
        setScanningMessage(`✓ Sukses! ${validRows.length} baris Outbound Upload selesai dan stok langsung dipotong.`);
      }
    } finally {
      setUploadBusy(false);
    }
  };

  // List of distinct SKUs with available pickable stock to display as clickable barcodes for testing
  const quickBarcodes = useMemo(() => {
    const uniqueMap = new Map<string, string>();
    availableStock.forEach(item => {
      if (item.qty > 0 && isStockPickable(item) && uniqueMap.size < 6) {
        uniqueMap.set(item.skuId, item.skuName);
      }
    });
    return Array.from(uniqueMap.entries());
  }, [availableStock]);

  // Dedicated History for Quick Outbound (Filtered cleanly from regular B2B/Online orders)
  const quickOutboundHistory = useMemo(() => {
    return (orderHistory || []).filter(item => {
      return item.isQuickOutbound === true || item.outboundType === 'quick' || item.referenceNumber?.startsWith('OUT-QUICK-');
    }).sort((a, b) => {
      const timeA = new Date(a.completedAt || a.timestamp).getTime();
      const timeB = new Date(b.completedAt || b.timestamp).getTime();
      return timeB - timeA;
    });
  }, [orderHistory]);

  // Filtered History based on Search, Date, and Warehouse
  const filteredQuickHistory = useMemo(() => {
    return quickOutboundHistory.filter(item => {
      // Warehouse filter
      if (historyWarehouseFilter !== 'all' && (item.warehouseId || 'WH-CENTRAL').toUpperCase() !== historyWarehouseFilter.toUpperCase()) {
        return false;
      }

      // Date filter
      if (historyDateFilter !== 'all') {
        const itemDate = new Date(item.completedAt || item.timestamp);
        const now = new Date();
        const diffMs = now.getTime() - itemDate.getTime();
        const diffDays = diffMs / (1000 * 60 * 60 * 24);

        if (historyDateFilter === 'today') {
          const isSameDay = itemDate.getDate() === now.getDate() &&
            itemDate.getMonth() === now.getMonth() &&
            itemDate.getFullYear() === now.getFullYear();
          if (!isSameDay) return false;
        } else if (historyDateFilter === '7days' && diffDays > 7) {
          return false;
        } else if (historyDateFilter === '30days' && diffDays > 30) {
          return false;
        }
      }

      return true;
    });
  }, [quickOutboundHistory, historyWarehouseFilter, historyDateFilter]);

  const searchedHistory = useMemo(() => {
    const matchingOrders = new Set(filteredQuickHistory.filter(item => {
      // Search filter
      if (historySearch.trim()) {
        const term = historySearch.toLowerCase().trim();
        const matchesRef = item.referenceNumber?.toLowerCase().includes(term) || item.orderNumber?.toLowerCase().includes(term);
        const matchesSku = item.skuId?.toLowerCase().includes(term);
        const matchesName = item.skuName?.toLowerCase().includes(term);
        const matchesUser = (item.createdBy || item.pickedBy || item.packedBy || '')?.toLowerCase().includes(term);
        const matchesLoc = item.location?.toLowerCase().includes(term);
        if (!matchesRef && !matchesSku && !matchesName && !matchesUser && !matchesLoc) {
          return false;
        }
      }

      return true;
    }).map(historyOrderKey));
    return filteredQuickHistory.filter(item => matchingOrders.has(historyOrderKey(item)));
  }, [filteredQuickHistory, historySearch]);

  const historyGroups = useMemo(() => {
    const groups = new Map<string, OutboundItem[]>();
    for (const row of searchedHistory) {
      const key = historyOrderKey(row);
      const rows = groups.get(key);
      if (rows) rows.push(row);
      else groups.set(key, [row]);
    }
    return Array.from(groups, ([key, rows]) => ({ key, rows, label: rows[0].orderNumber?.trim() || rows[0].referenceNumber || rows[0].id }));
  }, [searchedHistory]);
  const selectedHistoryGroups = historyGroups.filter(group => selectedOrders.has(group.key));

  const canManageHistory = ['Admin', 'Administrator'].includes(currentUser?.role || '');
  const fullHistoryGroups = useMemo(() => {
    const groups = new Map<string, OutboundItem[]>();
    for (const row of quickOutboundHistory) {
      const key = historyOrderKey(row);
      const rows = groups.get(key);
      if (rows) rows.push(row);
      else groups.set(key, [row]);
    }
    return groups;
  }, [quickOutboundHistory]);

  const submitOrderAction = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!orderAction || orderActionBusy || !canManageHistory) return;
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? '').trim();
    setOrderActionBusy(true);
    setOrderActionError('');
    try {
      const current = fullHistoryGroups.get(orderAction.key) || [];
      const previousIds = new Set(orderAction.rows.map(row => row.id));
      if (current.length !== previousIds.size || current.some(row => !previousIds.has(row.id) || (row.status !== 'Cancelled' && (row.shipped || row.shippedAt)))) {
        throw new Error('Order berubah. Tutup form lalu buka kembali.');
      }
      if (orderAction.mode === 'cancel') {
        if (field('reason').length < 5) throw new Error('Isi alasan minimal 5 karakter.');
        await onCancelQuickOrder(orderAction.rows.filter(row => row.status !== 'Cancelled'), field('reason'));
      } else {
        const metadata = {
          orderNumber: field('orderNumber'),
          customerName: field('customerName'),
          customerAddress: field('customerAddress'),
          customerPhone: field('customerPhone'),
        };
        if (metadata.orderNumber && historyOrderKey({ ...orderAction.rows[0], orderNumber: metadata.orderNumber }) !== orderAction.key &&
          fullHistoryGroups.has('order:' + metadata.orderNumber)) throw new Error('No Order sudah digunakan.');
        const saved = await onEditQuickOrder(orderAction.rows.filter(row => row.status !== 'Cancelled').map(original => ({ original, updated: { ...original, ...metadata } })));
        if (!saved) return;
      }
      setOrderAction(null);
    } catch (error) {
      setOrderActionError(error instanceof Error ? error.message : String((error as { message?: string })?.message || 'Order gagal diproses.'));
    } finally {
      setOrderActionBusy(false);
    }
  };

  const handleExportSelectedOrders = () => {
    const rows = selectedHistoryGroups.flatMap(group => group.rows.map(item => ({
      'No Order': item.orderNumber || '',
      'No Dokumen': item.referenceNumber,
      'Waktu Selesai': formatIsoDateTime(item.completedAt || item.timestamp),
      'Customer Name': item.customerName || '',
      'SKU ID': item.skuId,
      'Nama Barang': item.skuName,
      'Qty (Pcs)': item.qty,
      'No Box': item.batchNumber || '',
      'Lokasi Rak': item.location,
      'ED Barang': item.expiredDate || '',
      'Kode Produksi': item.productionCode || '',
      'Gudang': item.warehouseName || item.warehouseId || 'WH-CENTRAL',
      'Petugas': item.createdBy || item.pickedBy || item.packedBy || '',
      'Status': item.status,
    })));
    if (!rows.length) return;
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.json_to_sheet(rows);
    sheet['!cols'] = [22, 29, 21, 26, 18, 42, 12, 16, 16, 20, 16, 26, 22, 16].map(wch => ({ wch }));
    XLSX.utils.book_append_sheet(workbook, sheet, 'Outbound Cepat');
    XLSX.writeFile(workbook, 'Outbound_Cepat_Pilihan_' + new Date().toISOString().slice(0, 10) + '.xlsx');
  };

  // Quick Outbound History KPIs
  const historyStats = useMemo(() => {
    const totalTransactions = new Set(searchedHistory.map(item => item.referenceNumber)).size;
    const totalPcs = searchedHistory.reduce((sum, item) => sum + (item.status === 'Cancelled' ? 0 : item.qty), 0);
    const totalSkus = new Set(searchedHistory.map(item => item.skuId)).size;
    return { totalTransactions, totalPcs, totalSkus };
  }, [searchedHistory]);

  // Export to CSV Function
  const handleExportHistoryCsv = () => {
    if (searchedHistory.length === 0) {
      alert('Tidak ada data riwayat outbound cepat untuk diexport.');
      return;
    }

    const headers = ['Waktu Selesai', 'No Dokumen', 'SKU ID', 'Nama Produk', 'Lokasi Rak', 'Expired Date', 'Kode Produksi', 'Qty (Pcs)', 'Gudang', 'Petugas', 'Status'];
    const rows = searchedHistory.map(item => [
      `"${formatIsoDateTime(item.completedAt || item.timestamp)}"`,
      `"${item.referenceNumber}"`,
      `"${item.skuId}"`,
      `"${(item.skuName || '').replace(/"/g, '""')}"`,
      `"${item.location}"`,
      `"${item.expiredDate || '-'}"`,
      `"${(item.productionCode || '').replace(/"/g, '""')}"`,
      item.qty,
      `"${item.warehouseName || item.warehouseId || 'WH-CENTRAL'}"`,
      `"${item.createdBy || item.pickedBy || 'Operator'}"`,
      item.status === 'Cancelled' ? '"Dibatalkan"' : '"Selesai (Stok Terpotong Langsung)"'
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `Riwayat_Outbound_Cepat_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="space-y-6">
      {/* Top Main Tab Navigation */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 border-b border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveMainTab('input')}
            className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
              activeMainTab === 'input'
                ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20'
                : 'bg-[#11141B] text-slate-400 hover:text-white border border-slate-800/80'
            }`}
          >
            <Zap className="w-4 h-4 fill-current" />
            <span>{t('quick.inputTab')}</span>
            {outboundQueue.length > 0 && (
              <span className="bg-slate-950 text-emerald-400 px-2 py-0.5 rounded-full text-[10px] font-bold">
                {outboundQueue.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveMainTab('history')}
            className={`flex items-center gap-2.5 px-5 py-2.5 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
              activeMainTab === 'history'
                ? 'bg-emerald-500 text-slate-950 shadow-lg shadow-emerald-500/20'
                : 'bg-[#11141B] text-slate-400 hover:text-white border border-slate-800/80'
            }`}
          >
            <History className="w-4 h-4" />
            <span>{t('quick.historyTab')}</span>
            <span className="bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full text-[10px] font-bold">
              {quickOutboundHistory.length}
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 font-semibold text-[11px]">
            <CheckCircle className="w-3.5 h-3.5" />
                {t('quick.directStock')}
          </span>
        </div>
      </div>

      {/* TAB 1: INPUT OUTBOUND CEPAT */}
      {activeMainTab === 'input' && (
        <div className="space-y-6">
          {/* Upper Reference Header */}
          <div className="bg-[#11141B] rounded-xl p-4 border border-slate-800/60 shadow-md flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">{t('quick.documentNo')}</span>
                <div className="flex items-center gap-2 mt-1">
                  <span className="font-mono font-bold text-lg text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-lg flex items-center gap-1.5">
                    <Zap className="w-4 h-4 text-emerald-400 fill-emerald-400" />
                    {refNumber}
                  </span>
                  <button
                    onClick={() => setRefNumber(generateQuickRef())}
                    className="text-xs font-semibold text-emerald-450 hover:text-emerald-400 underline bg-transparent border-none cursor-pointer"
                  >
                    Ubah No. Doc
                  </button>
                </div>
              </div>

              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">{t('quick.sourceWarehouse')}</span>
                <select
                  value={selectedWarehouseId}
                  onChange={(e) => {
                    setSelectedWarehouseId(e.target.value);
                    setMatchedStockLines([]);
                    setSelectedLine(null);
                  }}
                  className="mt-1 px-3 py-1.5 text-xs font-bold bg-[#161B25] border border-slate-800 rounded-lg text-white outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                >
                  {availableWarehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>
                      [{wh.code}] {wh.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">
                  Jenis Order {branchOperationType === 'HYBRID' ? '(Wajib Pilih)' : '(Terkunci Cabang)'}
                </span>
                {branchOperationType === 'HYBRID' ? (
                  <div className="mt-1 inline-flex items-center gap-1.5" role="group" aria-label="Pilih jenis order outbound cepat">
                    {(['B2B', 'ONLINE'] as const).map((opt) => (
                      <button
                        key={opt}
                        type="button"
                        disabled={outboundQueue.length > 0 && selectedOrderType !== null && selectedOrderType !== opt}
                        onClick={() => setSelectedOrderType(opt)}
                        className={`px-3 py-1.5 text-xs font-extrabold rounded-lg border transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                          selectedOrderType === opt
                            ? opt === 'B2B'
                              ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-sm'
                              : 'bg-emerald-500 text-slate-950 border-emerald-400 shadow-sm'
                            : 'bg-[#161B25] text-slate-300 border-slate-700 hover:border-slate-500'
                        }`}
                      >
                        {opt}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span
                    className={`mt-1 inline-flex items-center px-3 py-1.5 text-xs font-extrabold rounded-lg border ${
                      branchOperationType === 'B2B'
                        ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                        : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    }`}
                  >
                    TERKUNCI: {branchOperationType}
                  </span>
                )}
              </div>

              <div>
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">{t('quick.batchNumber')}</span>
                <input
                  type="text"
                  value={batchNumber}
                  onChange={(e) => setBatchNumber(e.target.value)}
                  placeholder="Misal: BATCH-QC-01 / Penjualan Langsung"
                  className="mt-1 px-3 py-1.5 text-xs font-bold font-mono bg-[#161B25] border border-slate-800 rounded-lg text-white outline-none focus:ring-2 focus:ring-emerald-500 w-56 placeholder:text-slate-600"
                />
              </div>
            </div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-300">
                <input
                  type="checkbox"
                  checked={soundEnabled}
                  onChange={(e) => setSoundEnabled(e.target.checked)}
                  className="rounded border-slate-800 text-emerald-500 focus:ring-emerald-500 bg-[#161B25] w-4 h-4"
                />
                <Volume2 className="w-4 h-4 text-slate-400" />
                Efek Suara Beep
              </label>
            </div>
          </div>

          {branchOperationType === 'HYBRID' && !effectiveOrderType && (
            <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-bold text-amber-200 flex items-center justify-between gap-3">
              <span>Cabang ini bertipe HYBRID. Pilih wajib jenis order <strong>B2B</strong> atau <strong>ONLINE</strong> di atas sebelum memindai, mengimpor, atau memproses Outbound Cepat.</span>
            </div>
          )}

          {/* Sub Tab Switcher: Scan Satuan vs Import Massal */}
          <div className="flex items-center gap-2 border-b border-slate-800/80 pb-2">
            <button
              type="button"
              onClick={() => setActiveSubTab('scan')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                activeSubTab === 'scan'
                  ? 'bg-emerald-500 text-slate-950 shadow-md'
                  : 'bg-[#11141B] text-slate-400 hover:text-white border border-slate-800/80'
              }`}
            >
              <Scan className="w-4 h-4" />
              <span>{t('quick.scanInput')}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('import')}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-extrabold transition-all cursor-pointer ${
                activeSubTab === 'import'
                  ? 'bg-emerald-500 text-slate-950 shadow-md'
                  : 'bg-[#11141B] text-slate-400 hover:text-white border border-slate-800/80'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              <span>{t('quick.bulkImport')}</span>
            </button>
          </div>

          {activeSubTab === 'import' ? (
            <div className="bg-[#11141B] rounded-xl p-6 border border-slate-800/60 shadow-md space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <FileSpreadsheet className="w-5 h-5 text-emerald-400" />
                    Outbound Upload (Potong Stok Langsung)
                  </h3>
                  <p className="text-xs text-slate-400 mt-1">
                    Kolom Excel/CSV: <span className="text-emerald-400 font-semibold">Barcode · SKU ID · Qty · ED Barang · Nomor Box</span>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadOutboundTemplate}
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-emerald-400" />
                    <span>Template .xlsx</span>
                  </button>
                  <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer">
                    <Upload className="w-4 h-4" />
                    <span>Upload Excel / CSV</span>
                    <input type="file" accept=".xlsx,.xls,.csv" onChange={handleOutboundFileUpload} className="hidden" />
                  </label>
                </div>
              </div>

              {uploadRows.length > 0 && (
                <div className="space-y-4">
                  <div className="overflow-x-auto rounded-xl border border-slate-800">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="bg-slate-900/80 text-slate-400 border-b border-slate-800">
                          <th className="py-2.5 px-3">No Order</th>
                          <th className="py-2.5 px-3">Customer Name</th>
                          <th className="py-2.5 px-3">Barcode</th>
                          <th className="py-2.5 px-3">SKU ID</th>
                          <th className="py-2.5 px-3">Nama Barang</th>
                          <th className="py-2.5 px-3">ED Barang</th>
                          <th className="py-2.5 px-3">Nomor Box</th>
                          <th className="py-2.5 px-3 text-right">Qty</th>
                          <th className="py-2.5 px-3 text-right">Stok Tersedia</th>
                          <th className="py-2.5 px-3 text-center">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {uploadRows.map((r, idx) => (
                          <tr key={idx} className="text-slate-200">
                            <td className="py-2 px-3 font-mono">{r.orderNumber || '-'}</td>
                            <td className="py-2 px-3">
                              {r.customerName || '-'}
                              {r.customerAddress && <div>{r.customerAddress}</div>}
                              {r.customerPhone && <div className="font-mono">{r.customerPhone}</div>}
                            </td>
                            <td className="py-2 px-3 font-mono">{r.barcode || '-'}</td>
                            <td className="py-2 px-3 font-mono font-bold text-emerald-400">{r.skuId}</td>
                            <td className="py-2 px-3">{r.skuName}</td>
                            <td className="py-2 px-3 font-mono">{r.matchedExpDate || r.expiredDate || '-'}{(r.matchedProductionCode || r.productionCode) ? <span className="block text-[10px] text-amber-300">PC {r.matchedProductionCode || r.productionCode}</span> : null}</td>
                            <td className="py-2 px-3 font-mono">{r.boxNumber || '-'}</td>
                            <td className="py-2 px-3 text-right font-bold">{formatNumber(r.qty)}</td>
                            <td className="py-2 px-3 text-right">{formatNumber(r.availableQty)}</td>
                            <td className="py-2 px-3 text-center">
                              {r.isValid ? (
                                <span className="text-emerald-400 font-bold">✓ Siap Potong</span>
                              ) : (
                                <span className="text-rose-400 font-bold" title={r.error}>✗ {r.error}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setUploadRows([])}
                      className="px-4 py-2 rounded-xl text-xs font-bold border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      disabled={uploadBusy || uploadRows.some(r => !r.isValid)}
                      onClick={handleExecuteOutboundUpload}
                      className="px-5 py-2 rounded-xl text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 cursor-pointer"
                    >
                      {uploadBusy ? 'Memproses...' : 'Proses & Potong Stok Sekarang'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* LEFT COLUMN - BARCODE SCANNING SIMULATOR */}
            <div className="lg:col-span-6 space-y-6">
              <div className="bg-[#11141B] rounded-xl p-6 border border-slate-800/60 shadow-md">
                <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
                  <Scan className="w-5 h-5 text-emerald-400 animate-pulse" />
                  Pemindai Barcode (Scanner Simulator)
                </h3>

                {/* Visual Scanner Layout */}
                <div className="relative border-2 border-dashed border-slate-800 rounded-xl p-8 bg-[#161B25] flex flex-col items-center justify-center overflow-hidden min-h-[220px]">
                  {/* Laser beam animation */}
                  <div className="absolute left-0 right-0 h-0.5 bg-rose-500 shadow-lg shadow-rose-500/80 animate-laser z-10"></div>
                  
                  {/* Camera-like corners */}
                  <div className="absolute top-4 left-4 w-6 h-6 border-t-2 border-l-2 border-emerald-500"></div>
                  <div className="absolute top-4 right-4 w-6 h-6 border-t-2 border-r-2 border-emerald-500"></div>
                  <div className="absolute bottom-4 left-4 w-6 h-6 border-b-2 border-l-2 border-emerald-500"></div>
                  <div className="absolute bottom-4 right-4 w-6 h-6 border-b-2 border-r-2 border-emerald-500"></div>

                  {/* Barcode SVG illustration */}
                  <div className="opacity-70 flex flex-col items-center">
                    <svg className="w-48 h-20 text-slate-200 fill-current" viewBox="0 0 100 30" xmlns="http://www.w3.org/2000/svg">
                      <rect x="0" y="0" width="4" height="30" />
                      <rect x="6" y="0" width="2" height="30" />
                      <rect x="10" y="0" width="6" height="30" />
                      <rect x="18" y="0" width="1" height="30" />
                      <rect x="22" y="0" width="3" height="30" />
                      <rect x="28" y="0" width="5" height="30" />
                      <rect x="36" y="0" width="2" height="30" />
                      <rect x="40" y="0" width="4" height="30" />
                      <rect x="46" y="0" width="1" height="30" />
                      <rect x="50" y="0" width="8" height="30" />
                      <rect x="60" y="0" width="2" height="30" />
                      <rect x="64" y="0" width="4" height="30" />
                      <rect x="70" y="0" width="6" height="30" />
                      <rect x="78" y="0" width="2" height="30" />
                      <rect x="82" y="0" width="1" height="30" />
                      <rect x="85" y="0" width="5" height="30" />
                      <rect x="92" y="0" width="3" height="30" />
                      <rect x="97" y="0" width="3" height="30" />
                    </svg>
                    <span className="text-[10px] text-slate-500 font-mono tracking-[4px] mt-2 uppercase">Barcode Scanner</span>
                  </div>

                  {/* Feedback Notifications inside viewport */}
                  <div className="absolute inset-x-4 bottom-4 z-20 text-center">
                    {scanningMessage && (
                      <div className="bg-emerald-950/90 border border-emerald-800 text-emerald-400 px-3 py-1.5 rounded-lg text-xs font-semibold animate-pulse-soft">
                        {scanningMessage}
                      </div>
                    )}
                    {scanningError && (
                      <div className="bg-rose-950/90 border border-rose-900 text-rose-400 px-3 py-1.5 rounded-lg text-xs font-semibold">
                        {scanningError}
                      </div>
                    )}
                  </div>
                </div>

                {/* Input Form triggers */}
                <div className="mt-4">
                  <label className="block text-xs font-bold text-slate-400 uppercase mb-1">Ditembak Barcode Gun / Input Manual SKU</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="Ketik SKU ID (e.g. 1019, 9144-01, SN010)"
                      value={scannedSkuId}
                      onChange={(e) => setScannedSkuId(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleBarcodeSubmit(scannedSkuId);
                        }
                      }}
                      className="flex-1 px-3 py-2 text-sm bg-[#161B25] border border-slate-800 rounded-xl font-mono focus:ring-2 focus:ring-emerald-500 text-white outline-none uppercase"
                    />
                    <button
                      type="button"
                      onClick={() => handleBarcodeSubmit(scannedSkuId)}
                      className="px-4 py-2 bg-emerald-500 hover:bg-emerald-450 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-md shadow-emerald-500/10"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      Tembak Scan
                    </button>
                  </div>
                </div>

                {/* Simulated Handheld Gun Click board */}
                <div className="mt-6 border-t border-slate-800/60 pt-4">
                  <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2 flex items-center gap-1">
                    <Tag className="w-3 h-3 text-slate-500" />
                    Papan Simulasi Fisik (Klik Barcode Cepat)
                  </h4>
                  <p className="text-[10px] text-slate-500 mb-3">
                    Gunakan tombol di bawah ini untuk mensimulasikan tembakan barcode gun sungguhan pada produk:
                  </p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {quickBarcodes.map(([sku, name]) => (
                      <button
                        key={sku}
                        onClick={() => handleMockScan(sku)}
                        className="p-2 border border-slate-800 bg-[#161B25] hover:border-emerald-500/40 hover:bg-emerald-500/10 rounded-xl text-left transition-all cursor-pointer group"
                        type="button"
                      >
                        <span className="block font-mono font-bold text-slate-200 text-xs group-hover:text-emerald-400">{sku}</span>
                        <span className="block text-[10px] text-slate-400 line-clamp-1 mt-0.5">{name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* OUTBOUND QUANTITY & LOCATION FORM */}
              {matchedStockLines.length > 0 && selectedLine && (
                <div className="bg-[#11141B] rounded-xl p-6 border border-slate-800/60 shadow-md">
                  <h3 className="text-base font-bold text-white mb-4 flex items-center gap-2">
                    <PackageCheck className="w-5 h-5 text-emerald-450" />
                    {language === 'en' ? 'Outbound Location & Quantity Validation' : 'Validasi Lokasi & Kuantitas Outbound'}
                  </h3>

                  <form onSubmit={handleAddToQueue} className="space-y-4">
                    <div className="bg-[#161B25] rounded-xl p-3 border border-slate-800">
                      <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">Barang Terpilih</p>
                      <h4 className="font-bold text-white mt-1">{selectedLine.skuName}</h4>
                      <p className="text-xs text-slate-400 mt-0.5 font-mono">SKU ID: {selectedLine.skuId}</p>
                    </div>

                    {/* Location Picker with stock availability */}
                    <div>
                      <label className="block text-xs font-bold text-slate-400 uppercase mb-1.5">Pilih Lokasi Rak Pengambilan (FEFO)</label>
                      <div className="space-y-2 max-h-[140px] overflow-y-auto">
                        {matchedStockLines.map(line => {
                          const isSelected = selectedLine.id === line.id;
                          return (
                            <div 
                              key={line.id}
                              onClick={() => setSelectedLine(line)}
                              className={`flex items-center justify-between p-2.5 rounded-xl border text-xs cursor-pointer transition-all ${isSelected ? 'bg-indigo-500/10 border-indigo-500/40 text-white font-semibold' : 'bg-[#161B25] border-slate-800 hover:bg-slate-800/40 text-slate-300'}`}
                            >
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-[11px] font-bold bg-slate-950/40 border border-slate-800 px-1.5 py-0.5 rounded text-slate-200">
                                  {line.location}
                                </span>
                                <span className="text-slate-400">Exp: {line.expiredDate}</span>
                                {line.productionCode && <span className="text-amber-300 font-mono">PC {line.productionCode}</span>}
                              </div>
                              <div className="flex items-center gap-2">
                                <span>Tersedia: <strong className="text-white">{formatNumber(line.qty)}</strong> pcs</span>
                                <span className="text-[10px] text-slate-500">({line.qtyCtn} Ctn, {line.qtyInner} Inr, {line.qtyLoose} Ls)</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Outbound Qty Input */}
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-bold text-slate-400 uppercase mb-1">Qty Keluar (Pcs)</label>
                        <div className="relative">
                          <input
                            type="number"
                            required
                            min="1"
                            max={selectedLine.qty}
                            value={outboundQty === 0 ? '' : outboundQty}
                            onChange={(e) => setOutboundQty(Math.min(selectedLine.qty, parseInt(e.target.value, 10) || 0))}
                            className="w-full px-3 py-2 text-sm bg-[#161B25] border border-slate-800 text-white rounded-lg focus:ring-2 focus:ring-emerald-500 outline-none"
                          />
                          <span className="absolute right-3 top-2 text-xs font-semibold text-slate-500">Pcs</span>
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs font-bold text-slate-400 uppercase mb-1">Status Expired</span>
                        <span className={`inline-block px-3 py-1.5 rounded-lg text-xs font-bold mt-0.5 ${getStatusBadgeClass(selectedLine.status)}`}>
                          {selectedLine.status === 'Damage' ? '⚠️ Damage' : selectedLine.status === 'Expired' ? '⏰ Expired' : selectedLine.status}
                        </span>
                      </div>
                    </div>

                    {/* Add to list trigger */}
                    <button
                      type="submit"
                      disabled={!effectiveOrderType}
                      className="w-full py-2.5 bg-emerald-500 hover:bg-emerald-450 disabled:bg-slate-800 disabled:text-slate-500 disabled:cursor-not-allowed text-slate-950 font-extrabold rounded-xl text-sm flex items-center justify-center gap-2 transition-all shadow-md shadow-emerald-500/10 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      {effectiveOrderType ? t('quick.addToQueue') : 'Pilih Jenis Order (B2B / ONLINE) Dahulu'}
                    </button>
                  </form>
                </div>
              )}
            </div>

            {/* RIGHT COLUMN - OUTBOUND QUEUE LIST */}
            <div className="lg:col-span-6">
              <div className="bg-[#11141B] rounded-xl border border-slate-800/60 shadow-md h-full flex flex-col min-h-[420px]">
                <div className="p-5 border-b border-slate-800/60 bg-slate-950/40 rounded-t-xl flex justify-between items-center">
                  <h3 className="font-bold text-white flex items-center gap-2">
                    <ShoppingCart className="w-5 h-5 text-emerald-400" />
                    {t('quick.queue')} ({outboundQueue.length})
                  </h3>
                  <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2.5 py-1 rounded-full font-bold flex items-center gap-1">
                    <Zap className="w-3 h-3 fill-current" />
                    {t('quick.cutStock')}
                  </span>
                </div>

                {/* Queue items list */}
                <div className="p-4 flex-1 overflow-y-auto max-h-[380px] divide-y divide-slate-800/60">
                  {outboundQueue.length === 0 ? (
                    <div className="flex flex-col items-center justify-center text-center py-20 text-slate-500 h-full">
                      <ShoppingCart className="w-12 h-12 stroke-1 mb-2 animate-bounce text-slate-600" />
                      <p className="text-sm font-bold text-slate-400">Daftar Item Masih Kosong</p>
                      <p className="text-xs text-slate-500 mt-1 max-w-[280px]">
                        Scan atau ketik SKU ID produk di sebelah kiri, pilih lokasi rak, lalu masukkan kuantitas barang yang keluar.
                      </p>
                    </div>
                  ) : (
                    outboundQueue.map((item, idx) => (
                      <div key={idx} className="py-3 flex justify-between items-start text-xs group">
                        <div className="space-y-1 pr-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-emerald-400 text-xs bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded">
                              {item.skuId}
                            </span>
                            <span className="font-mono text-[10px] bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 px-1.5 py-0.5 rounded-md font-semibold">
                              Lokasi: {item.location}
                            </span>
                          </div>
                          <p className="font-semibold text-white text-sm line-clamp-1">{item.skuName}</p>
                          <div className="flex gap-3 text-slate-400 text-[11px] items-center">
                            <span className="flex items-center gap-1">
                              <Calendar className="w-3 h-3 text-slate-500" />
                              Exp: {item.expiredDate}
                            </span>
                            {item.productionCode && <span className="font-mono text-amber-300">PC {item.productionCode}</span>}
                            <span className="flex items-center gap-1 text-emerald-400 font-bold bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 rounded">
                              <CheckCircle className="w-3 h-3" />
                              Scan Ok
                            </span>
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="text-right">
                            <p className="font-extrabold text-white text-sm">{formatNumber(item.qty)} pcs</p>
                            <p className="text-[10px] text-emerald-450 font-medium">Potong Stok</p>
                          </div>
                          <button
                            onClick={() => handleRemoveFromQueue(idx)}
                            className="p-1 text-slate-500 hover:text-rose-450 rounded-lg hover:bg-rose-500/10 transition-colors cursor-pointer"
                            title="Hapus dari daftar"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Bottom Actions */}
                <div className="p-5 border-t border-slate-800/60 bg-slate-950/40 rounded-b-xl space-y-4">
                  {outboundQueue.length > 0 && (
                    <div className="flex justify-between items-center text-xs text-slate-400">
                      <span>Total Kuantitas Keluar:</span>
                      <span className="font-extrabold text-white text-base">
                        {formatNumber(outboundQueue.reduce((sum, item) => sum + item.qty, 0))} pcs
                      </span>
                    </div>
                  )}
                  <button
                    disabled={outboundQueue.length === 0 || !effectiveOrderType}
                    onClick={handleFinalizeOutbound}
                    className={`w-full py-3.5 rounded-xl text-xs font-extrabold flex items-center justify-center gap-2 transition-all shadow-lg cursor-pointer ${
                      outboundQueue.length === 0 || !effectiveOrderType
                        ? 'bg-slate-800/50 text-slate-600 shadow-none cursor-not-allowed' 
                        : 'bg-emerald-500 hover:bg-emerald-450 text-slate-950 shadow-emerald-500/20'
                    }`}
                  >
                    <Zap className="w-4 h-4 fill-current" />
                    SIMPAN & PROSES OUTBOUND CEPAT (POTONG STOK LANGSUNG)
                  </button>
                  <p className="text-[11px] text-center text-slate-500">
                    ⚡ Transaksi ini langsung menyelesaikan order dan memotong stok rak seketika tanpa antrean picking/packing.
                  </p>
                </div>
              </div>
            </div>
          </div>
          )}
        </div>
      )}

      {/* TAB 2: RIWAYAT OUTBOUND CEPAT (TERPISAH KHUSUS) */}
      {activeMainTab === 'history' && (
        <div className="space-y-6">
          {/* KPI Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800/60 shadow-md">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Total Transaksi</span>
                <span className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400">
                  <Zap className="w-4 h-4 fill-current" />
                </span>
              </div>
              <p className="text-2xl font-black text-white mt-2 font-mono">
                {formatNumber(historyStats.totalTransactions)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">Dokumen Outbound Cepat</p>
            </div>

            <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800/60 shadow-md">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Total Stok Terpotong</span>
                <span className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400">
                  <CheckCircle className="w-4 h-4" />
                </span>
              </div>
              <p className="text-2xl font-black text-emerald-400 mt-2 font-mono">
                {formatNumber(historyStats.totalPcs)} <span className="text-xs font-normal text-slate-400">pcs</span>
              </p>
              <p className="text-[11px] text-slate-500 mt-1">Langsung terpotong dari rak</p>
            </div>

            <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800/60 shadow-md">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Total SKU Terlibat</span>
                <span className="p-2 rounded-lg bg-indigo-500/10 text-indigo-400">
                  <Layers className="w-4 h-4" />
                </span>
              </div>
              <p className="text-2xl font-black text-white mt-2 font-mono">
                {formatNumber(historyStats.totalSkus)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">Variasi SKU produk</p>
            </div>

            <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800/60 shadow-md">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Gudang Aktif</span>
                <span className="p-2 rounded-lg bg-amber-500/10 text-amber-400">
                  <Building2 className="w-4 h-4" />
                </span>
              </div>
              <p className="text-lg font-black text-white mt-2 truncate">
                {historyWarehouseFilter === 'all' 
                  ? 'Semua Gudang' 
                  : (availableWarehouses.find(w => w.id === historyWarehouseFilter)?.name || historyWarehouseFilter)}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">Filter cabang / lokasi</p>
            </div>
          </div>

          {/* Filter Bar & Export */}
          <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800/60 shadow-md flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4">
            <div className="flex-1 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
              {/* Search input */}
              <div className="relative flex-1">
                <Search className="w-4 h-4 absolute left-3 top-3 text-slate-500" />
                <input
                  type="text"
                  placeholder="Cari No Order, No Dokumen, SKU, Petugas, atau Rak..."
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 text-xs bg-[#161B25] border border-slate-800 rounded-xl text-white outline-none focus:ring-2 focus:ring-emerald-500 placeholder:text-slate-600"
                />
              </div>

              {/* Date Filter */}
              <div className="flex items-center gap-1.5 shrink-0">
                <Clock className="w-4 h-4 text-slate-500 ml-1" />
                <select
                  value={historyDateFilter}
                  onChange={(e) => setHistoryDateFilter(e.target.value as any)}
                  className="px-3 py-2 text-xs font-bold bg-[#161B25] border border-slate-800 rounded-xl text-white outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                >
                  <option value="all">Semua Waktu</option>
                  <option value="today">Hari Ini</option>
                  <option value="7days">7 Hari Terakhir</option>
                  <option value="30days">30 Hari Terakhir</option>
                </select>
              </div>

              {/* Warehouse Filter */}
              <div className="flex items-center gap-1.5 shrink-0">
                <Building2 className="w-4 h-4 text-slate-500 ml-1" />
                <select
                  value={historyWarehouseFilter}
                  onChange={(e) => setHistoryWarehouseFilter(e.target.value)}
                  className="px-3 py-2 text-xs font-bold bg-[#161B25] border border-slate-800 rounded-xl text-white outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                >
                  <option value="all">Semua Gudang</option>
                  {availableWarehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>
                      [{wh.code}] {wh.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button type="button" onClick={handleExportSelectedOrders} disabled={!selectedHistoryGroups.length}
              className="px-4 py-2 rounded-xl border border-emerald-500/30 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50 shrink-0">
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" aria-hidden="true" />
              Export Excel ({selectedHistoryGroups.length})
            </button>
            {/* Export CSV button */}
            <button
              type="button"
              onClick={handleExportHistoryCsv}
              className="px-4 py-2 bg-[#161B25] hover:bg-slate-800 text-slate-200 border border-slate-800 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all cursor-pointer shrink-0"
            >
              <Download className="w-4 h-4 text-emerald-400" />
              <span>Export CSV</span>
            </button>
          </div>

          {/* History Table */}
          <div className="bg-[#11141B] rounded-xl border border-slate-800/60 shadow-md overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-950/60 text-slate-400 border-b border-slate-800 text-[11px] uppercase tracking-wider font-bold">
                    <th className="py-3 px-4">Waktu Selesai</th>
                    <th className="py-3 px-4">No. Dokumen Outbound</th>
                    <th className="py-3 px-4">SKU & Nama Barang</th>
                    <th className="py-3 px-4">Lokasi Rak</th>
                    <th className="py-3 px-4">Exp Date</th>
                    <th className="py-3 px-4 text-right">Qty Keluar</th>
                    <th className="py-3 px-4">Gudang</th>
                    <th className="py-3 px-4">Petugas</th>
                    <th className="py-3 px-4 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 text-slate-300">
                  {searchedHistory.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center py-16 text-slate-500">
                        <History className="w-10 h-10 mx-auto stroke-1 mb-2 text-slate-600" />
                        <p className="text-sm font-bold text-slate-400">Belum Ada Riwayat Outbound Cepat</p>
                        <p className="text-xs text-slate-500 mt-1">
                          Transaksi yang diproses lewat tab "Input Outbound Cepat" akan otomatis tersimpan di sini.
                        </p>
                      </td>
                    </tr>
                  ) : (
                    historyGroups.map(group => {
                      const actionRows = fullHistoryGroups.get(group.key) || group.rows;
                      const activeRows = actionRows.filter(row => row.status !== 'Cancelled');
                      const canChange = canManageHistory && activeRows.length > 0 && activeRows.every(row => !row.shipped && !row.shippedAt);
                      const openAction = (mode: 'edit' | 'cancel') => {
                        setOrderActionError('');
                        setOrderAction({ mode, key: group.key, label: group.label, rows: actionRows });
                      };
                      return <React.Fragment key={group.key}>
                        <tr className="bg-slate-800/25">
                          <td colSpan={9} className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <input type="checkbox" aria-label={'Pilih ' + group.label} checked={selectedOrders.has(group.key)}
                                onChange={event => {
                                  const checked = event.target.checked;
                                  setSelectedOrders(previous => {
                                    const next = new Set(previous);
                                    if (checked) next.add(group.key);
                                    else next.delete(group.key);
                                    return next;
                                  });
                                }} />
                              <button type="button" aria-expanded={expandedOrders.has(group.key)}
                                className="flex flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left font-semibold"
                                onClick={() => setExpandedOrders(previous => {
                                  const next = new Set(previous);
                                  if (next.has(group.key)) next.delete(group.key);
                                  else next.add(group.key);
                                  return next;
                                })}>
                                {expandedOrders.has(group.key) ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                                <span>{group.rows[0].orderNumber?.trim() ? 'No Order ' : ''}{group.label}</span>
                                {group.rows[0].customerName && <span>{group.rows[0].customerName}</span>}
                                <span className="font-normal">{new Set(group.rows.map(row => row.skuId)).size} SKU</span>
                                <span>{formatNumber(group.rows.reduce((sum, row) => sum + row.qty, 0))} pcs</span>
                                <time className="ml-auto font-normal">{formatIsoDateTime(group.rows[0].completedAt || group.rows[0].timestamp)}</time>
                              </button>
                              {!activeRows.length && <span className="text-rose-500">Dibatalkan</span>}
                              {canChange && <>
                                <button type="button" className="rounded border px-2 py-1" onClick={() => openAction('edit')}>Edit Order</button>
                                <button type="button" className="rounded border border-rose-500/40 px-2 py-1 text-rose-500" onClick={() => openAction('cancel')}>Cancel Order</button>
                              </>}
                            </div>
                          </td>
                        </tr>
                        {expandedOrders.has(group.key) && group.rows.map((item, idx) => (
                      <tr key={item.id || idx} className="hover:bg-slate-800/20 transition-colors">
                        <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                          {formatIsoDateTime(item.completedAt || item.timestamp)}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 font-mono font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-lg text-xs">
                            <Zap className="w-3 h-3 fill-current shrink-0" />
                            {item.referenceNumber}
                          </span>
                          {item.orderNumber && <span className="block mt-0.5 font-mono text-xs">No Order {item.orderNumber}</span>}
                          {item.batchNumber && (
                            <span className="block text-[10px] text-slate-500 mt-0.5 font-mono">
                              Batch: {item.batchNumber}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 max-w-[240px]">
                          <div className="font-mono font-bold text-white text-xs">{item.skuId}</div>
                          <div className="text-slate-400 text-[11px] line-clamp-1 mt-0.5">{item.skuName}</div>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="font-mono font-bold text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded">
                            {item.location}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                          {item.expiredDate || '-'}
                          {item.productionCode && <div className="text-[10px] text-amber-300">PC {item.productionCode}</div>}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-extrabold text-white text-sm whitespace-nowrap">
                          {formatNumber(item.qty)} <span className="text-[10px] font-normal text-slate-400">pcs</span>
                        </td>
                        <td className="py-3 px-4 text-slate-400 whitespace-nowrap">
                          {item.warehouseName || item.warehouseId || 'Gudang Pusat'}
                        </td>
                        <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                          {item.createdBy || item.pickedBy || item.packedBy || 'Operator'}
                        </td>
                        <td className="py-3 px-4 text-center whitespace-nowrap">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                            <CheckCircle className="w-3 h-3" />
                            {item.status === 'Cancelled' ? 'Dibatalkan' : 'Stok Terpotong (Selesai Langsung)'}
                          </span>
                        </td>
                      </tr>
                        ))}
                      </React.Fragment>;
                    })
                  )}
                </tbody>
              </table>
            </div>

            {searchedHistory.length > 0 && (
              <div className="p-4 border-t border-slate-800/60 bg-slate-950/40 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-400">
                <span>
                  Menampilkan <strong>{historyGroups.length}</strong> order Outbound Cepat
                </span>
                <span className="font-mono">
                  Total kuantitas: <strong className="text-emerald-400 font-bold">{formatNumber(historyStats.totalPcs)}</strong> pcs
                </span>
              </div>
            )}
          </div>
        </div>
      )}
      {orderAction && <div className="fixed inset-0 z-[150] grid place-items-center bg-black/50 p-4">
        <form role="dialog" aria-modal="true" aria-labelledby="quick-order-action-title" onSubmit={submitOrderAction}
          className="w-full max-w-lg max-h-[90dvh] overflow-auto rounded-xl border border-slate-700 bg-[#11141B] p-5 space-y-3">
          <h2 id="quick-order-action-title" className="font-bold">{orderAction.mode === 'edit' ? 'Edit' : 'Batalkan'} Order {orderAction.label}</h2>
          {orderAction.mode === 'cancel' ? <>
            <p className="text-sm">Stok yang sudah dipotong akan dikembalikan ke lokasi asal. Riwayat pembatalan tetap tersimpan.</p>
            <label className="block text-sm">Alasan pembatalan
              <textarea name="reason" required minLength={5} maxLength={1000} className="mt-1 w-full rounded border p-2" />
            </label>
          </> : <>
            <p className="text-sm">Edit data pelanggan dan nomor order. SKU, qty, rak, dan ED terkunci setelah stok dipotong.</p>
            {([
              ['orderNumber', 'No Order'],
              ['customerName', 'Customer Name'],
              ['customerAddress', 'Alamat'],
              ['customerPhone', 'No HP'],
            ] as const).map(([key, label]) => <label key={key} className="block text-sm">{label}
              <input name={key} defaultValue={orderAction.rows.find(row => row[key])?.[key] || ''} className="mt-1 w-full rounded border p-2" />
            </label>)}
          </>}
          {orderActionError && <p role="alert" className="text-sm text-rose-500">{orderActionError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" disabled={orderActionBusy} onClick={() => setOrderAction(null)} className="rounded border px-3 py-2">Tutup</button>
            <button type="submit" disabled={orderActionBusy} className="rounded bg-blue-600 px-3 py-2 text-white">
              {orderActionBusy ? 'Memproses?' : orderAction.mode === 'edit' ? 'Simpan Perubahan' : 'Konfirmasi Pembatalan'}
            </button>
          </div>
        </form>
      </div>}
    </div>
  );
}
