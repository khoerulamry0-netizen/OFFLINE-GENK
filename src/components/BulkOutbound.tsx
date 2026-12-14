import {initialOutboundMode,isOrderRowPicked,type OutboundMode} from '../utils/dashboardView';
import {startConfirmedOrderSession} from '../utils/confirmedOrderSession';
import { scanServerUnavailable } from '../utils/packingValidation';
import { collection, db, deleteDoc, doc, getActiveBranch, onSnapshot, SERVER_SCAN_ENABLED, serverScanRpc, setDoc, supabase } from '../supabase';
import CustomerEdProfilesModal from './CustomerEdProfilesModal';
import {
  type AvailableEdBucket,
  type CustomerEdProfile,
  type EdRule,
  DEFAULT_ED_RULE,
  SHELF_LIFE_PRESETS,
  allocateStockWithEdRule,
  buildCustomerEdProfileDocId,
  dmyToIsoDate,
  findCustomerEdProfile,
  formatEdRuleBadge,
  formatRemainingMonthsLabel,
  isCustomerEdProfile,
  profileToEdRule,
} from '../utils/outboundEdPolicy';
import { createScanServerSession } from '../utils/sortingServerSession';
import type { ScanProgress } from '../utils/serverScanRpc';
import type {OrderIssueReportInput, OrderSessionData, OrderSessionResult} from '../utils/orderSession';
import { useLanguage } from '../i18n/LanguageContext';
import React, { useState, useMemo, useRef, useEffect } from 'react';
import { StockItem, OutboundItem, Warehouse, ChannelOperationType, CatalogItem } from '../types';
import UnassignedOrdersBanner from './UnassignedOrdersBanner';
import { resolveOrderType } from '../utils/orderType';
import { 
  formatNumber, 
  getExpiredStatus, 
  isNearExpiryStatus, 
  getLockedStockSummary, 
  getAvailableStockPool, 
  getItemStockBreakdown,
  normalizeDateToDmy,
  isZoneOrUrbanLocation,
  isStockPickable
} from '../utils/calculations';
import { 
  FileText, 
  HelpCircle, 
  CheckCircle, 
  AlertTriangle, 
  Trash2, 
  X, 
  Layers, 
  ArrowRight,
  Sparkles,
  Barcode,
  Scan,
  Volume2,
  Plus,
  ClipboardList,
  PackageCheck,
  AlertCircle,
  ArrowLeft,
  Check,
  PackageOpen,
  Play,
  Printer,
  Circle,
  History,
  Lock,
  UserCheck,
  ShieldAlert,
  Unlock,
  Calendar,
  CheckCheck,
  Zap,
  RotateCcw,
  Edit3,
  Maximize2,
  Minimize2
} from 'lucide-react';
import { findSkuId, getBarcodeForSku, BARCODE_MAP } from '../data/barcodeMap';
import HistoryOrder from './HistoryOrder';
import BoxReceiptButtons from './BoxReceiptButtons';
import { nextPackingBoxNumber, orderInvoiceNumber } from '../utils/orderReceipt';
import { isBranchTransferOrder } from '../utils/branchTransferOrders';
import { checkTypedProductionCodes, needsProductionCode, rowsForProductionCode } from '../utils/packingProductionCode';
import OrderFileImport from './OrderFileImport';
import { buildBundleMap, expandBundleLine } from '../utils/bundles';
import { OrderAgeBadge, OrderAgeSummary } from './OrderAgeBadge';
import DeliveryProofBar from './DeliveryProofBar';
import BatchPickingModal from './BatchPickingModal';
import OrderIssueModal from './OrderIssueModal';
import { Navigation } from 'lucide-react';
import { WarehousePickingRouteConfig } from '../types';
import { getLocationRank, getWarehouseRouteScore, describeRouteConfig, DEFAULT_TRUEBLUE_ROUTE_CONFIG, ensureCentralWarehouse, isCentralWarehouse } from '../utils/warehouseRouting';
import BulkLastPackedModal from './BulkLastPackedModal';
import BulkPackingView from './BulkPackingView';
import BulkPickingView from './BulkPickingView';
import BulkCreateView from './BulkCreateView';

export { getLocationRank };


/** One pending order as grouped for picking and packing. */
export interface BulkPendingOrder {
  referenceNumber: string;
  orderNumber?: string;
  noPo?: string;
  customerName?: string;
  customerPhone?: string;
  customerAddress?: string;
  timestamp: string;
  items: OutboundItem[];
  totalQty: number;
  isPicked: boolean;
  pickingBy?: string;
  pickingStartedAt?: string;
  packingBy?: string;
  packingStartedAt?: string;
}

interface BulkOutboundProps {
  initialMode?: OutboundMode;
  allowedModes?: ('create' | 'pick' | 'validate' | 'history')[];
  channelMode?: ChannelOperationType;
  stock: StockItem[];
  catalog?: CatalogItem[];
  warehouses?: Warehouse[];
  onProcessOutbound: (items: Omit<OutboundItem, 'id' | 'timestamp'>[]) => Promise<boolean>;
  currentUser?: { username: string; role: string; fullName: string } | null;
  orderHistory?: OutboundItem[];
  onEditOrderHistory?: (newItem: OutboundItem, oldItem: OutboundItem, isPackerEdit?: boolean) => Promise<boolean>;
  onEditOrderHistoryBatch?: (refNum: string, updatedItems: OutboundItem[], isPicking?: boolean) => Promise<boolean>;
  onEditMultipleOrdersBatch?: (updates: import('../utils/orderCompletion').OrderCompletion[]) => Promise<boolean>;
  onCompleteImportedDirect?: (referenceNumbers: string[]) => Promise<boolean>;
  onDeleteOrderHistory?: (item: OutboundItem) => boolean;
  onDeleteMultipleOrders?: (items: OutboundItem[]) => boolean;
  onClearAllOrderHistory?: () => Promise<boolean> | void;
  onBatchEditExpiredDate?: (items: OutboundItem[], newRawExpDate: string) => Promise<boolean>;
  onUpdateOrderSession?: (
    refNum: string,
    sessionData: OrderSessionData
  ) => Promise<OrderSessionResult | false>;
  onUpdateOrdersShipped?: (orderRefs: string[], manifestInfo: any, isCancelled?: boolean) => Promise<boolean>;
  onAssignOrderType?: (assignments: Array<{ id?: string; referenceNumber?: string; orderType: ChannelOperationType }>) => Promise<boolean>;
  /** Transfer Cabang: same Input Order form, destination branch instead of customer; always picking + packing. */
  branchTransferMode?: { destinations: Array<{ id: string; name: string }> };
}

export interface ParsedRow {
  skuId: string;
  qty: number;
  originalText: string;
  isValid: boolean;
  error?: string;
  appliedEdRule?: EdRule;
  hasSkuOverride?: boolean;
  alternativeEds?: AvailableEdBucket[];
  /** Set when this row is a component of a bundle line. */
  bundleSkuId?: string;
  bundleQty?: number;
  allocatedLines: {
    location: string;
    expiredDate: string;
    productionCode?: string;
    qtyAllocated: number;
  }[];
}

export default function BulkOutbound({ 
  stock = [], 
  catalog = [],
  warehouses = [],
  onProcessOutbound,
  currentUser,
  orderHistory = [],
  onEditOrderHistory,
  onEditOrderHistoryBatch,
  onEditMultipleOrdersBatch,
  onCompleteImportedDirect,
  onDeleteOrderHistory,
  onDeleteMultipleOrders,
  onClearAllOrderHistory,
  onBatchEditExpiredDate,
  onUpdateOrderSession,
  onUpdateOrdersShipped,
  onAssignOrderType,
  channelMode,
  initialMode,
  allowedModes,
  branchTransferMode
}: BulkOutboundProps) {
  const { t, language } = useLanguage();
  const [inputText, setInputText] = useState('');
  const [refNumber, setRefNumber] = useState(`OUT-BULK-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`);
  const [orderNumber, setOrderNumber] = useState('');
  const [noPo, setNoPo] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const lastAutoFilledContactRef = useRef<{ phone: string; address: string }>({ phone: '', address: '' });
  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [orderEdRule, setOrderEdRule] = useState<EdRule>(DEFAULT_ED_RULE);
  const [skuEdOverrides, setSkuEdOverrides] = useState<Record<string, EdRule>>({});
  const [customerEdProfiles, setCustomerEdProfiles] = useState<CustomerEdProfile[]>([]);
  const [edProfilesModalOpen, setEdProfilesModalOpen] = useState(false);
  const [appliedProfileNotice, setAppliedProfileNotice] = useState<string>('');
  const [showInstructions, setShowInstructions] = useState(true);
  // Remember the Draft checkbox so it does not silently re-check itself after a menu switch or refresh.
  // Re-render order age badges every minute.
  const [ageNowMs, setAgeNowMs] = useState(() => Date.now());
  React.useEffect(() => {
    const t = window.setInterval(() => setAgeNowMs(Date.now()), 60000);
    return () => window.clearInterval(t);
  }, []);
  const [requirePacking, setRequirePackingState] = useState<boolean>(() => {
    try { return localStorage.getItem('wms_bulk_require_packing') !== 'false'; } catch { return true; }
  });
  const setRequirePacking = (next: boolean) => {
    setRequirePackingState(next);
    try { localStorage.setItem('wms_bulk_require_packing', String(next)); } catch {}
  };
  const effectiveRequirePacking = branchTransferMode ? true : requirePacking;
  const availableWarehouses: Warehouse[] = useMemo(() => {
    return ensureCentralWarehouse(warehouses);
  }, [warehouses]);

  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>(() => {
    const list = ensureCentralWarehouse(warehouses);
    return list[0]?.id || 'WH-CENTRAL';
  });

  const activeWarehouse = useMemo(() => {
    return availableWarehouses.find(w => w.id.toUpperCase() === (selectedWarehouseId || '').toUpperCase()) || availableWarehouses[0];
  }, [availableWarehouses, selectedWarehouseId]);

  const activeRouteConfig = activeWarehouse?.pickingRouteConfig || DEFAULT_TRUEBLUE_ROUTE_CONFIG;

  React.useEffect(() => {
    if (availableWarehouses.length > 0) {
      const centralWh = availableWarehouses.find(isCentralWarehouse) || availableWarehouses[0];
      if (!selectedWarehouseId || !availableWarehouses.some(w => w.id.toUpperCase() === selectedWarehouseId.toUpperCase())) {
        setSelectedWarehouseId(centralWh.id);
      }
    }
  }, [availableWarehouses, selectedWarehouseId]);

  // Live subscribe to Customer ED Profiles stored in Supabase 'settings' collection (Admin only)
  const isAdminUser = currentUser?.role === 'Administrator' || currentUser?.role === 'Admin';
  React.useEffect(() => {
    if (!isAdminUser) return;
    const unsub = onSnapshot(
      collection(db, 'settings'),
      snapshot => {
        const list: CustomerEdProfile[] = [];
        snapshot.forEach(d => {
          const data = d.data();
          if (isCustomerEdProfile(data)) list.push(data);
        });
        list.sort((a, b) => a.customerName.localeCompare(b.customerName));
        setCustomerEdProfiles(list);
      },
      err => {
        console.warn('Customer ED profiles listener warning:', err);
      }
    );
    return () => unsub();
  }, [isAdminUser]);

  const handleSaveCustomerEdProfile = async (profile: CustomerEdProfile) => {
    await setDoc(doc(db, 'settings', profile.id), profile);
  };

  const handleDeleteCustomerEdProfile = async (profileId: string) => {
    await deleteDoc(doc(db, 'settings', profileId));
  };

  const customerContactByName = useMemo(() => {
    const map = new Map<string, { phone: string; address: string; ts: number }>();
    for (const o of orderHistory) {
      const key = o.customerName?.trim().toLowerCase();
      if (!key) continue;
      const phone = o.customerPhone?.trim() || '';
      const address = o.customerAddress?.trim() || '';
      if (!phone && !address) continue;
      const ts = Date.parse(o.timestamp) || 0;
      const prev = map.get(key);
      if (!prev || ts >= prev.ts) {
        map.set(key, {
          phone: phone || prev?.phone || '',
          address: address || prev?.address || '',
          ts: Math.max(ts, prev?.ts || 0),
        });
      } else {
        if (!prev.phone && phone) prev.phone = phone;
        if (!prev.address && address) prev.address = address;
      }
    }
    return map;
  }, [orderHistory]);

  const handleCustomerNameChange = (nextName: string) => {
    setCustomerName(nextName);
    const matched = findCustomerEdProfile(nextName, customerEdProfiles);
    if (matched) {
      const nextRule = profileToEdRule(matched);
      setOrderEdRule(nextRule);
      setAppliedProfileNotice(`Profil ED otomatis: ${matched.customerName} → ${formatEdRuleBadge(nextRule)}`);
      if (inputText.trim()) {
        handleParseDataDirect(inputText, undefined, nextRule, skuEdOverrides);
      }
    } else {
      setAppliedProfileNotice('');
    }
    const contact = customerContactByName.get(nextName.trim().toLowerCase());
    if (contact) {
      const canFillPhone = !customerPhone.trim() || customerPhone === lastAutoFilledContactRef.current.phone;
      const canFillAddr = !customerAddress.trim() || customerAddress === lastAutoFilledContactRef.current.address;
      if (canFillPhone && contact.phone) {
        setCustomerPhone(contact.phone);
        lastAutoFilledContactRef.current.phone = contact.phone;
      }
      if (canFillAddr && contact.address) {
        setCustomerAddress(contact.address);
        lastAutoFilledContactRef.current.address = contact.address;
      }
    }
  };

  const handleQuickSaveCurrentCustomerProfile = async () => {
    const cleanName = customerName.trim();
    if (!cleanName) {
      alert('Isi Customer Name terlebih dahulu untuk menyimpan profil ED.');
      return;
    }
    const existing = findCustomerEdProfile(cleanName, customerEdProfiles);
    const profile: CustomerEdProfile = {
      id: existing?.id || buildCustomerEdProfileDocId(cleanName),
      type: 'CUSTOMER_ED_PROFILE',
      customerName: cleanName,
      strategy: orderEdRule.strategy,
      minMonths: orderEdRule.strategy === 'MIN_MONTHS' ? orderEdRule.minMonths || 12 : undefined,
      minDateIso: orderEdRule.strategy === 'MIN_DATE' ? orderEdRule.minDateIso : undefined,
      notes: existing?.notes,
      updatedAt: new Date().toISOString(),
      updatedBy: currentUser?.fullName || currentUser?.username || 'Admin',
    };
    try {
      await handleSaveCustomerEdProfile(profile);
      setAppliedProfileNotice(`✓ Profil ED tersimpan untuk ${cleanName}: ${formatEdRuleBadge(orderEdRule)}`);
    } catch (e: any) {
      alert(e?.message || 'Gagal menyimpan profil ED customer.');
    }
  };

  const customerNameSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const p of customerEdProfiles) if (p.customerName) set.add(p.customerName);
    for (const o of orderHistory) if (o.customerName?.trim()) set.add(o.customerName.trim());
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [customerEdProfiles, orderHistory]);

  // High-level mode selection tab: 'create', 'pick', 'validate' or 'history'
  const [activeModeTab, setActiveModeTab] = useState<'create' | 'pick' | 'validate' | 'history'>(() => {
    if (initialMode && (!allowedModes || allowedModes.includes(initialMode))) {
      return initialMode as any;
    }
    if (allowedModes && allowedModes.length > 0) {
      return allowedModes[0];
    }
    return initialOutboundMode(currentUser?.role, initialMode);
  });

  React.useEffect(() => {
    if (allowedModes && allowedModes.length > 0 && !allowedModes.includes(activeModeTab)) {
      setActiveModeTab(allowedModes[0]);
    }
  }, [allowedModes]);

  // Enforce mode lock for Packer and Picker roles
  React.useEffect(() => {
    if (currentUser?.role === 'Packer' && (!allowedModes || allowedModes.includes('validate')) && activeModeTab !== 'validate') {
      setActiveModeTab('validate');
    } else if (currentUser?.role === 'Picker' && (!allowedModes || allowedModes.includes('pick')) && activeModeTab !== 'pick') {
      setActiveModeTab('pick');
    }
  }, [currentUser?.role, activeModeTab, allowedModes]);

  // Active picking/packing states
  const [activePickerRef, setActivePickerRef] = useState<string | null>(null);
  const sessionStartBusy=useRef(false);
  const pickingSaveBusy=useRef(false);
  const [startingSession,setStartingSession]=useState(false);
  const [savingPicking,setSavingPicking]=useState(false);
  const [pickingFeedback,setPickingFeedback]=useState('');
  const [pickingItems, setPickingItems] = useState<OutboundItem[]>([]);
  const [confirmedPickingIds, setConfirmedPickingIds] = useState<{ [id: string]: boolean }>({});
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [tempExpDate, setTempExpDate] = useState<string>('');
  const [showMobilePickingSummary, setShowMobilePickingSummary] = useState(false);
  const [hideConfirmedPicker, setHideConfirmedPicker] = useState(true);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [operatorFocusMode, setOperatorFocusMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('wms_bulk_focus_mode') === 'true';
    } catch {
      return false;
    }
  });
  const toggleOperatorFocusMode = () => {
    setOperatorFocusMode(prev => {
      const next = !prev;
      try { localStorage.setItem('wms_bulk_focus_mode', String(next)); } catch {}
      return next;
    });
  };
  React.useEffect(() => {
    if (!operatorFocusMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !issueModalOpen) {
        setOperatorFocusMode(false);
        try { localStorage.setItem('wms_bulk_focus_mode', 'false'); } catch {}
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [operatorFocusMode, issueModalOpen]);

  // Active packing validation session states
  const [activePackingRef, setActivePackingRef] = useState<string | null>(null);
  const [lastPackedOrder, setLastPackedOrder] = useState<any | null>(null);
  const [activeBox, setActiveBox] = useState('BOX-001');
  // Validasi kode produksi: setelah scan SKU yang punya kode produksi, scan berikutnya wajib kode produksinya.
  const [pendingPcScan, setPendingPcScan] = useState<{ skuId: string; skuName: string; qty: number; allowNoCode: boolean } | null>(null);
  useEffect(() => { setPendingPcScan(null); }, [activePackingRef]);
  // B2B packing: No Invoice + total carton diisi packer, tercetak di resi tiap box ("CTN 1 FROM 5").
  const [packingLabel, setPackingLabel] = useState<{ invoiceNumber: string; cartonTotal: string }>({ invoiceNumber: '', cartonTotal: '' });
  const packingBoxes = useRef<Record<string, NonNullable<OutboundItem['packingBoxes']>>>({});
  const usesPackingBoxes = channelMode === 'B2B' && !SERVER_SCAN_ENABLED;
  const [packingScannedQty, setPackingScannedQty] = useState<{ [itemId: string]: number }>({});
  const [packingScanError, setPackingScanError] = useState<string | null>(null);
  const [packingScanSuccess, setPackingScanSuccess] = useState<string | null>(null);
  const [packingManualCode, setPackingManualCode] = useState('');
  const [packingScanMultiplier, setPackingScanMultiplier] = useState<number>(1);
  const [packingFilter, setPackingFilter] = useState<'all' | 'pending' | 'completed'>('all');
  const [outboundChannelFilter, setOutboundChannelFilter] = useState<'all' | 'b2b' | 'online'>('all');
  const [editingSkuQty, setEditingSkuQty] = useState<{ skuId: string; val: number } | null>(null);
  const [packingTask, setPackingTask] = useState<{branch:string; actor:string; reference:string; basket:string} | null>(null);
  const [packingReady, setPackingReady] = useState(false);
  const [packingFinished, setPackingFinished] = useState(false);
  const [packingBusy, setPackingBusy] = useState(false);
  const packingBusyRef = useRef(false);
  const packingControllers = useRef(new Map<string, ReturnType<typeof createScanServerSession>>());

  // Iframe check and clipboard states
  const [isInIframe, setIsInIframe] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [showBatchPickingModal, setShowBatchPickingModal] = useState(false);

  // Custom dialogs state for browser confirm block bypass
  const [customConfirmState, setCustomConfirmState] = useState<{
    type: 'bulk_outbound' | 'unpicked_packing' | 'unconfirmed_picking';
    message?: string;
    details?: {
      invalidRowsCount: number;
      overallMismatch: boolean;
      under24Items: string[];
    };
    onConfirm: () => void;
  } | null>(null);

  const [bulkProcessError, setBulkProcessError] = useState<string | null>(null);
  const [bulkProcessSuccess, setBulkProcessSuccess] = useState<string | null>(null);

  const playFinishSound = () => {
    try {
      // 1. Voice Speech Synthesis to say "FINISH"
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel(); // Stop any ongoing speech
        const utterance = new SpeechSynthesisUtterance('FINISH');
        utterance.lang = 'en-US';
        utterance.rate = 1.15;
        utterance.pitch = 1.05;
        window.speechSynthesis.speak(utterance);
      }
      
      // 2. Play a cool high-tech success chime using Web Audio API
      if (typeof window.AudioContext !== 'undefined' || typeof (window as any).webkitAudioContext !== 'undefined') {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new AudioContextClass();
        const now = ctx.currentTime;
        
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gainNode = ctx.createGain();
        
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(523.25, now); // C5
        osc1.frequency.exponentialRampToValueAtTime(1046.50, now + 0.12); // C6
        
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(659.25, now); // E5
        osc2.frequency.exponentialRampToValueAtTime(1318.51, now + 0.12); // E6
        
        gainNode.gain.setValueAtTime(0.12, now);
        gainNode.gain.exponentialRampToValueAtTime(0.01, now + 0.25);
        
        osc1.connect(gainNode);
        osc2.connect(gainNode);
        gainNode.connect(ctx.destination);
        
        osc1.start(now);
        osc2.start(now);
        
        osc1.stop(now + 0.25);
        osc2.stop(now + 0.25);
      }
    } catch (err) {
      console.error('Error playing sound:', err);
    }
  };

  React.useEffect(() => {
    try {
      setIsInIframe(window.self !== window.top);
    } catch (e) {
      setIsInIframe(true);
    }
  }, []);

  const handleCopyReceipt = () => {
    if (!lastPackedOrder) return;
    const dateStr = new Date().toLocaleString('id-ID');
    const itemsText = lastPackedOrder.items.map((item: any) => 
      `- ${item.skuId} (${item.skuName}) | Rak: ${item.location} | Exp: ${item.expiredDate}${item.productionCode ? ` | PC: ${item.productionCode}` : ''} | Qty: ${item.qty} pcs`
    ).join('\n');

    const receiptText = `==================================
RESI OUTBOUND / PACKING SLIP
OFFLINE DIVISION WMS
Tanggal: ${dateStr}
==================================
No. Referensi : ${lastPackedOrder.referenceNumber}
No. Order     : ${lastPackedOrder.orderNumber || '-'}
No. PO        : ${lastPackedOrder.noPo || '-'}
Customer      : ${lastPackedOrder.customerName || '-'}${lastPackedOrder.customerPhone ? `\nNo. HP        : ${lastPackedOrder.customerPhone}` : ''}${lastPackedOrder.customerAddress ? `\nAlamat        : ${lastPackedOrder.customerAddress}` : ''}
Packer        : ${currentUser?.fullName || 'Simulated Packer'}
Status        : 100% VERIFIED
----------------------------------
DETAIL BARANG:
${itemsText}
----------------------------------
TOTAL QTY     : ${lastPackedOrder.totalQty} pcs
==================================`;

    navigator.clipboard.writeText(receiptText);
    setCopiedReceipt(true);
    setTimeout(() => setCopiedReceipt(false), 2500);
  };

  const handleDownloadReceipt = () => {
    if (!lastPackedOrder) return;
    const dateStr = new Date().toLocaleString('id-ID');
    const itemsText = lastPackedOrder.items.map((item: any) => 
      `- ${item.skuId} (${item.skuName}) | Rak: ${item.location} | Exp: ${item.expiredDate}${item.productionCode ? ` | PC: ${item.productionCode}` : ''} | Qty: ${item.qty} pcs`
    ).join('\n');

    const receiptText = `==================================
RESI OUTBOUND / PACKING SLIP
OFFLINE DIVISION WMS
Tanggal: ${dateStr}
==================================
No. Referensi : ${lastPackedOrder.referenceNumber}
No. Order     : ${lastPackedOrder.orderNumber || '-'}
No. PO        : ${lastPackedOrder.noPo || '-'}
Customer      : ${lastPackedOrder.customerName || '-'}${lastPackedOrder.customerPhone ? `\nNo. HP        : ${lastPackedOrder.customerPhone}` : ''}${lastPackedOrder.customerAddress ? `\nAlamat        : ${lastPackedOrder.customerAddress}` : ''}
Packer        : ${currentUser?.fullName || 'Simulated Packer'}
Status        : 100% VERIFIED
----------------------------------
DETAIL BARANG:
${itemsText}
----------------------------------
TOTAL QTY     : ${lastPackedOrder.totalQty} pcs
==================================`;

    const blob = new Blob([receiptText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Resi_${lastPackedOrder.referenceNumber}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  // New Barcode Scan states
  const [orderInputMode, setOrderInputMode] = useState<'scan' | 'bulk'>('bulk');
  const [barcodeSearchInput, setBarcodeSearchInput] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [scannedItems, setScannedItems] = useState<{ skuId: string; skuName: string; qty: number }[]>([]);
  const [scannedItemsError, setScannedItemsError] = useState<string | null>(null);
  const [scannedItemsSuccess, setScannedItemsSuccess] = useState<string | null>(null);
  const scanInputRef = useRef<HTMLInputElement>(null);

  // Stock Locking & Reservation calculation for Pending un-deducted orders
  const lockedStockSummary = useMemo(() => getLockedStockSummary(orderHistory), [orderHistory]);
  const availableStockPool = useMemo(() => getAvailableStockPool(stock, orderHistory), [stock, orderHistory]);

  // Allocatable Outbound Stock Pool: filtered by warehouse
  const allocatableOutboundStockPool = useMemo(() => {
    const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
    return availableStockPool
      .filter(item => (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh);
  }, [availableStockPool, selectedWarehouseId]);

  // Group pending orders from orderHistory
  const pendingOrders = useMemo(() => {
    const groups: { [ref: string]: BulkPendingOrder } = {};

    (orderHistory || []).forEach(item => {
      if (item.status === 'Pending' && !item.isQuickOutbound && item.outboundType !== 'quick' && !item.referenceNumber?.startsWith('OUT-QUICK-')) {
        if (channelMode && resolveOrderType(item) !== channelMode) return;
        if (!groups[item.referenceNumber]) {
          groups[item.referenceNumber] = {
            referenceNumber: item.referenceNumber,
            orderNumber: item.orderNumber,
            noPo: item.noPo,
            customerName: item.customerName,
            customerPhone: item.customerPhone,
            customerAddress: item.customerAddress,
            timestamp: item.timestamp,
            items: [],
            totalQty: 0,
            isPicked: true,
            pickingBy: item.pickingBy,
            pickingStartedAt: item.pickingStartedAt,
            packingBy: item.packingBy,
            packingStartedAt: item.packingStartedAt
          };
        }
        groups[item.referenceNumber].items.push(item);
        groups[item.referenceNumber].totalQty += item.qty;
        if (!isOrderRowPicked(item)) {
          groups[item.referenceNumber].isPicked = false;
        }
        if (item.pickingBy && !groups[item.referenceNumber].pickingBy) {
          groups[item.referenceNumber].pickingBy = item.pickingBy;
        }
        if (item.pickingStartedAt && !groups[item.referenceNumber].pickingStartedAt) {
          groups[item.referenceNumber].pickingStartedAt = item.pickingStartedAt;
        }
        if (item.packingBy && !groups[item.referenceNumber].packingBy) {
          groups[item.referenceNumber].packingBy = item.packingBy;
        }
        if (item.packingStartedAt && !groups[item.referenceNumber].packingStartedAt) {
          groups[item.referenceNumber].packingStartedAt = item.packingStartedAt;
        }
      }
    });

    return Object.values(groups).sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }, [orderHistory]);

  // Riwayat order reguler (mengecualikan transaksi Outbound Cepat agar tidak tercampur & mengikuti kanal aktif)
  const regularOrderHistory = useMemo(() => {
    return (orderHistory || []).filter(
      item =>
        !item.isQuickOutbound &&
        item.outboundType !== 'quick' &&
        !item.referenceNumber?.startsWith('OUT-QUICK-') &&
        !isBranchTransferOrder(item) && // transfer cabang tidak masuk Riwayat Order
        (!channelMode || resolveOrderType(item) === channelMode)
    );
  }, [orderHistory, channelMode]);

  const getGroupOrderType = (ord: { items?: OutboundItem[] }) => resolveOrderType(ord.items?.[0]);
  const isOrderB2b = (ord: { items?: OutboundItem[] }) => getGroupOrderType(ord) === 'B2B';
  const isOrderOnline = (ord: { items?: OutboundItem[] }) => getGroupOrderType(ord) === 'ONLINE';

  // Only orders that need picking (not yet picked) are shown to the Picker
  const pickerPendingOrders = useMemo(() => {
    return pendingOrders.filter(ord => !ord.isPicked);
  }, [pendingOrders]);

  const filteredPickerPendingOrders = useMemo(() => {
    return pickerPendingOrders.filter(ord => {
      if (channelMode === 'B2B') return isOrderB2b(ord);
      if (channelMode === 'ONLINE') return isOrderOnline(ord);
      if (outboundChannelFilter === 'b2b') return isOrderB2b(ord);
      if (outboundChannelFilter === 'online') return isOrderOnline(ord);
      return true;
    });
  }, [pickerPendingOrders, outboundChannelFilter, channelMode]);

  // Only orders that are ready to pack (fully picked) are shown to the Packer
  const packerPendingOrders = useMemo(() => {
    return pendingOrders.filter(ord => ord.isPicked);
  }, [pendingOrders]);

  const filteredPackerPendingOrders = useMemo(() => {
    return packerPendingOrders.filter(ord => {
      if (channelMode === 'B2B') return isOrderB2b(ord);
      if (channelMode === 'ONLINE') return isOrderOnline(ord);
      if (outboundChannelFilter === 'b2b') return isOrderB2b(ord);
      if (outboundChannelFilter === 'online') return isOrderOnline(ord);
      return true;
    });
  }, [packerPendingOrders, outboundChannelFilter, channelMode]);

  const handleForceReleaseLock = (refNum: string, type: 'picking' | 'packing') => {
    if (onUpdateOrderSession) {
      if (type === 'picking') {
        onUpdateOrderSession(refNum, { pickingBy: null, pickingStartedAt: null });
      } else {
        onUpdateOrderSession(refNum, { packingBy: null, packingStartedAt: null });
      }
    }
  };

  const handleStartPicking = async (refNum: string) => {
    if(sessionStartBusy.current)return;
    const ord = pendingOrders.find(o => o.referenceNumber === refNum);
    if (!ord) return;

    const myName = currentUser?.fullName || currentUser?.username || 'User';

    if (ord.pickingBy && ord.pickingBy !== myName && activePickerRef !== refNum) {
      setCustomConfirmState({
        type: 'unconfirmed_picking',
        message: `PERINGATAN SINKRONISASI REALTIME:\nDokumen order ${refNum} saat ini sedang DIPICKING oleh "${ord.pickingBy}" di perangkat lain.\n\nPerangkat lain tidak dapat memulai proses picking pada dokumen ini.`,
        onConfirm: () => setCustomConfirmState(null)
      });
      return;
    }

    sessionStartBusy.current=true;setStartingSession(true);setPickingFeedback('');
    try {
      const confirmed=await startConfirmedOrderSession(refNum,{pickingBy:myName,pickingStartedAt:new Date().toISOString()},onUpdateOrderSession);
      setPickingItems([...confirmed].sort((a,b)=>getLocationRank(a.location)-getLocationRank(b.location)));
      setConfirmedPickingIds({});setActivePickerRef(refNum);
    }catch(e){setPickingFeedback(e instanceof Error?e.message:'Sesi picking gagal dimuat. Coba buka ulang order.');}
    finally{sessionStartBusy.current=false;setStartingSession(false);}
  };

  const handleCancelPicking = () => {
    if (activePickerRef && onUpdateOrderSession) {
      onUpdateOrderSession(activePickerRef, {
        pickingBy: null,
        pickingStartedAt: null
      });
    }
    setActivePickerRef(null);
    setPickingItems([]);
    setConfirmedPickingIds({});
  };

  const packingIdentity = async () => {
    if (!SERVER_SCAN_ENABLED || !supabase) throw new Error(scanServerUnavailable);
    const branch = getActiveBranch();
    const {data, error} = await supabase.auth.getUser();
    if (error || !data.user || branch !== getActiveBranch()) throw new Error('Identitas operator atau cabang tidak terverifikasi.');
    return {branch, actor:data.user.id};
  };
  const packingLock = async <T,>(name: string, action: () => Promise<T>): Promise<T> => {
    if (!navigator.locks) throw new Error('Browser tidak mendukung penguncian sesi packing yang aman.');
    return navigator.locks.request(name, {ifAvailable:true}, async held => {
      if (!held) throw new Error('Sesi packing sedang digunakan di tab lain.');
      return action();
    });
  };
  const packingTaskKey = (branch: string, actor: string) => `wms-packing-task-v1:${JSON.stringify([branch, actor])}`;
  const packingController = async (task: NonNullable<typeof packingTask>) => {
    const identity = await packingIdentity();
    if (identity.branch !== task.branch || identity.actor !== task.actor) throw new Error('Operator atau cabang berubah; buka ulang sesi.');
    const key = JSON.stringify([task.branch, task.actor, task.reference]);
    let controller = packingControllers.current.get(key);
    if (!controller) {
      controller = createScanServerSession(serverScanRpc, localStorage, () => crypto.randomUUID(),
        task.branch, task.actor, task.reference, 'packing', packingLock);
      packingControllers.current.set(key, controller);
    }
    return controller;
  };
  const applyPackingProgress = (task: NonNullable<typeof packingTask>, progress: ScanProgress) => {
    if (progress.reference !== task.reference || progress.basket !== task.basket ||
        progress.session.branch !== task.branch || progress.session.phase !== 'packing' || !progress.current) {
      throw new Error('Sesi packing server tidak cocok atau order telah berubah.');
    }
    const order = pendingOrders.find(candidate => candidate.referenceNumber === task.reference);
    if (order && (order.items.length !== progress.counts.length || order.items.some(item =>
      !progress.counts.some(line => line.documentId === item.id && line.required === item.qty &&
        line.sku.trim().toUpperCase() === item.skuId.trim().toUpperCase())))) {
      throw new Error('Baris order tidak cocok dengan sesi server. Muat ulang data.');
    }
    setPackingScannedQty(Object.fromEntries(progress.counts.map(line => [line.documentId, line.scanned])));
    setPackingFinished(false);
    setPackingReady(progress.state === 'open');
  };
  const verifyPackingCompletion = async (task: NonNullable<typeof packingTask>, progress: ScanProgress) => {
    if (progress.state !== 'finished' || !progress.current || !progress.finishRequest) throw new Error('Penyelesaian packing belum dikonfirmasi server.');
    await packingController(task);
    const receipt = await serverScanRpc.receipt(task.branch, task.reference);
    if (receipt.source !== 'packing' || receipt.operationId !== progress.finishRequest) throw new Error('Bukti resi tidak cocok dengan penyelesaian packing.');
    setPackingReady(false); setPackingFinished(true); setPackingScanError(null);
    setPackingScanSuccess(`Packing ${task.reference} dikonfirmasi server. Cetak resi tetap dinonaktifkan.`);
  };
  const recoverPackingTask = async (task: NonNullable<typeof packingTask>) => {
    const controller = await packingController(task);
    let progress = await controller.open(task.basket);
    if (controller.hasPending()) progress = await controller.retry();
    applyPackingProgress(task, progress);
    if (progress.state === 'finished') await verifyPackingCompletion(task, progress);
    else if (progress.state !== 'open') throw new Error('Sesi packing tidak aktif.');
    else { setPackingScanError(null); setPackingScanSuccess('Progres packing dipulihkan dari server.'); }
  };

  React.useEffect(() => {
    if (!SERVER_SCAN_ENABLED || !currentUser || currentUser.role === 'Picker') return;
    let active = true;
    let acquired = false;
    (async () => {
      try {
        const {branch, actor} = await packingIdentity();
        const raw = localStorage.getItem(packingTaskKey(branch, actor));
        if (!raw || !active) return;
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Data pemulihan packing tidak valid.');
        const entry = value as Record<string, unknown>;
        if (typeof entry.reference !== 'string' || !entry.reference || typeof entry.basket !== 'string' || !entry.basket) throw new Error('Data pemulihan packing tidak valid.');
        const task = {branch, actor, reference:entry.reference, basket:entry.basket};
        if (!active || packingBusyRef.current) return;
        acquired = true; packingBusyRef.current = true; setPackingBusy(true);
        setPackingTask(task); setActivePackingRef(task.reference);
        await recoverPackingTask(task);
      } catch (error) {
        if (active) { setPackingReady(false); setPackingScanError(error instanceof Error ? error.message : 'Pemulihan packing gagal.'); }
      } finally {
        if (acquired) packingBusyRef.current = false;
        if (active && acquired) setPackingBusy(false);
      }
    })();
    return () => {active = false;};
  }, [currentUser?.username, currentUser?.role]);

  const startPacking = async (ref: string) => {
    if (packingBusyRef.current) return;
    if (!SERVER_SCAN_ENABLED) {
      // Fallback mode: Operasional packing berjalan langsung di perangkat client
      const ord = pendingOrders.find(o => o.referenceNumber === ref);
      if (!ord) return;
      const myName = currentUser?.fullName || currentUser?.username || 'Packer';
      if (onUpdateOrderSession) {
        onUpdateOrderSession(ref, {
          packingBy: myName,
          packingStartedAt: new Date().toISOString()
        }).catch(() => {});
      }
      const savedBoxes = usesPackingBoxes ? Object.fromEntries(ord.items.flatMap(item =>
        item.packingBoxes?.length && item.packingBoxes.reduce((sum, box) => sum + box.qty, 0) === item.qty
          ? [[item.id, item.packingBoxes] as const] : []
      )) : {};
      setActiveBox(Object.values(savedBoxes).flat().at(-1)?.boxNumber || 'BOX-001');
      setPackingLabel({
        invoiceNumber: orderInvoiceNumber(ord.items),
        cartonTotal: String(ord.items.map(item => item.cartonTotal).find(n => Number.isSafeInteger(n) && (n as number) > 0) || ''),
      });
      setActivePackingRef(ref);
      setPackingTask({ branch: getActiveBranch(), actor: myName, reference: ref, basket: ord.items[0]?.basketNumber?.trim() || '-' });
      packingBoxes.current = savedBoxes;
      setPackingScannedQty(Object.fromEntries(Object.entries(savedBoxes).map(([id, boxes]) => [id, boxes.reduce((sum, box) => sum + box.qty, 0)])));
      setPackingScanError(null);
      setPackingScanSuccess(null);
      setPackingManualCode('');
      setPackingFinished(false);
      setPackingReady(true);
      return;
    }
    if (packingTask && !packingFinished) {
      setPackingScanError('Pulihkan atau selesaikan sesi packing sebelumnya.'); return;
    }
    const ord = pendingOrders.find(o => o.referenceNumber === ref);
    const basket = ord?.items[0]?.basketNumber?.trim();
    if (!ord || !basket || ord.items.some(item => item.basketNumber?.trim() !== basket)) {
      setPackingScanError('Order pending atau keranjang sortir tidak konsisten.'); return;
    }
    packingBusyRef.current = true; setPackingBusy(true); setPackingReady(false); setPackingScanError(null);
    try {
      const {branch, actor} = await packingIdentity();
      const task = {branch, actor, reference:ref, basket};
      const key = packingTaskKey(branch, actor);
      await packingLock(key, async () => {
        const existing = localStorage.getItem(key);
        const previous = packingTask && JSON.stringify({reference:packingTask.reference,basket:packingTask.basket});
        if (existing && !(packingFinished && existing === previous)) throw new Error('Sesi packing tersimpan belum dipulihkan.');
        localStorage.setItem(key, JSON.stringify({reference:task.reference,basket:task.basket}));
      });
      setPackingTask(task); setActivePackingRef(ref); setPackingFinished(false); setPackingScanSuccess(null);
      await recoverPackingTask(task);
    } catch (error) {
      setPackingReady(false); setPackingScanError(error instanceof Error ? error.message : 'Sesi packing gagal.');
    } finally { packingBusyRef.current = false; setPackingBusy(false); }
  };
  const cancelPacking = () => {
    if (packingBusyRef.current) return;
    if (packingBusyRef.current) return;
    if (activePackingRef && onUpdateOrderSession) {
      onUpdateOrderSession(activePackingRef, {
        packingBy: null,
        packingStartedAt: null
      }).catch(() => {});
    }
    setActivePackingRef(null);
    setPackingTask(null);
    packingBoxes.current = {};
    setPackingScannedQty({});
    setPackingScanError(null);
    setPackingScanSuccess(null);
  };

  const handlePackerEditExpiredDate = async (item: OutboundItem, newExpDate: string) => {
    if (!onEditOrderHistory) return;
    const normalizedEd = normalizeDateToDmy(newExpDate);
    const updatedItem: OutboundItem = {
      ...item,
      expiredDate: normalizedEd
    };
    const success = await onEditOrderHistory(updatedItem, item, true);
    if (success) {
      setPackingScanSuccess(`✓ Expired Date SKU ${item.skuId} berhasil diubah ke ${normalizedEd} sesuai fisik.`);
      setPackingScanError(null);
    } else {
      setPackingScanError(`❌ Gagal mengubah Expired Date.`);
      setPackingScanSuccess(null);
    }
  };

  const confirmPickingCompleted = () => {
    if (!activePickerRef || !onEditOrderHistoryBatch) return;

    // Verify all active items (qty > 0) are confirmed OK by the picker
    const activeItemsToPick = pickingItems.filter(item => item.qty > 0);
    const unconfirmedItems = activeItemsToPick.filter(item => !confirmedPickingIds[item.id]);

    const executeConfirmPicking = async () => {
      if(pickingSaveBusy.current)return;
      pickingSaveBusy.current=true;setSavingPicking(true);setPickingFeedback('');
      try{const success=await onEditOrderHistoryBatch(activePickerRef,pickingItems,true);
       if(success){setActivePickerRef(null);setPickingItems([]);setConfirmedPickingIds({});if(!allowedModes||allowedModes.includes('validate')){setActiveModeTab('validate');}playFinishSound();}
       else setPickingFeedback('Picking belum tersimpan. Periksa pesan kesalahan; jika versi order berubah, kembali dan buka ulang order untuk memuat data terbaru.');
      }catch(e){setPickingFeedback(e instanceof Error?e.message:'Picking belum tersimpan. Periksa data terbaru.');}
      finally{pickingSaveBusy.current=false;setSavingPicking(false);}
    };

    if (unconfirmedItems.length > 0) {
      setCustomConfirmState({
        type: 'unconfirmed_picking',
        message: `Masih ada ${unconfirmedItems.length} SKU yang belum Anda konfirmasi OK. Apakah Anda yakin ingin melanjutkan dan menyelesaikan picking?`,
        onConfirm: () => {
          executeConfirmPicking();
          setCustomConfirmState(null);
        }
      });
      return;
    }

    executeConfirmPicking();
  };

  const allocatePackingBox = (items: OutboundItem[], target: number): boolean => {
    const box = activeBox.trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9._-]{0,39}$/.test(box)) {
      setPackingScanError('Isi No Box aktif dengan maksimal 40 karakter (huruf, angka, titik, garis atau strip).');
      return false;
    }
    const next = { ...packingBoxes.current };
    const totalFor = (item: OutboundItem) => (next[item.id] || []).reduce((sum, entry) => sum + entry.qty, 0);
    let difference = target - items.reduce((sum, item) => sum + totalFor(item), 0);
    if (target === 0) {
      for (const item of items) delete next[item.id];
    } else {
      for (const item of items) {
        if (!difference) break;
        const boxes = next[item.id] || [];
        const current = boxes.find(entry => entry.boxNumber === box)?.qty || 0;
        const change = difference > 0 ? Math.min(difference, item.qty - totalFor(item)) : -Math.min(-difference, current);
        if (!change) continue;
        next[item.id] = [...boxes.filter(entry => entry.boxNumber !== box),
          ...(current + change > 0 ? [{ boxNumber: box, qty: current + change }] : [])];
        difference -= change;
      }
      if (difference) {
        setPackingScanError('Kurangi qty dari box asalnya, atau reset SKU untuk mengulang pembagian.');
        return false;
      }
    }
    packingBoxes.current = next;
    setPackingScannedQty(Object.fromEntries(Object.entries(next).map(([id, boxes]) => [id, boxes.reduce((sum, entry) => sum + entry.qty, 0)])));
    return true;
  };

  const handlePackingScan = async (scannedText: string, qtyToAdd: number = 1) => {
    if (packingBusyRef.current) return;
    const barcode = scannedText.trim();
    if (!SERVER_SCAN_ENABLED) {
      if (!barcode || !activePackingRef) return;
      const orderItems = (orderHistory || []).filter(
        item => item.referenceNumber === activePackingRef && item.status === 'Pending'
      );
      if (orderItems.length === 0) {
        setPackingScanError('Order tidak ditemukan atau sudah selesai.');
        triggerErrorSound();
        return;
      }
      const packedOf = (rows: OutboundItem[]) => rows.reduce((sum, item) => sum + (usesPackingBoxes
        ? (packingBoxes.current[item.id] || []).reduce((qty, box) => qty + box.qty, 0)
        : (packingScannedQty[item.id] || 0)), 0);
      const sameSku = (item: OutboundItem, sku: string) => item.skuId.toLowerCase() === sku.toLowerCase();
      // Adds qty to these rows (one SKU, optionally one production code) and reports the result.
      const addPacked = (rows: OutboundItem[], qty: number, label: string) => {
        const total = rows.reduce((sum, item) => sum + item.qty, 0);
        const current = packedOf(rows);
        const remainingNeeded = total - current;
        if (remainingNeeded <= 0) {
          setPackingScanError(`❌ ${label} sudah lengkap (${total}/${total} pcs)!`);
          setPackingScanSuccess(null);
          triggerErrorSound();
          return;
        }
        const actualAdd = Math.min(Math.max(1, qty), remainingNeeded);
        let toDistribute = actualAdd;
        if (usesPackingBoxes && !allocatePackingBox(rows, current + actualAdd)) return;
        if (!usesPackingBoxes) setPackingScannedQty(prev => {
          const next = { ...prev };
          for (const item of rows) {
            if (toDistribute <= 0) break;
            const done = next[item.id] || 0;
            const room = item.qty - done;
            if (room > 0) {
              const addThis = Math.min(toDistribute, room);
              next[item.id] = done + addThis;
              toDistribute -= addThis;
            }
          }
          return next;
        });
        setPackingScanSuccess(`✓ Validasi ${label} (${rows[0].skuName}) (+${actualAdd} Pcs)`);
        setPackingScanError(null);
        setPackingManualCode('');
        triggerBeep();
      };

      // Step 2: the SKU was scanned and has production codes; this scan must be the code on the packaging.
      if (pendingPcScan) {
        const skuRows = orderItems.filter(item => sameSku(item, pendingPcScan.skuId));
        const pcRows = rowsForProductionCode(skuRows, barcode);
        if (pcRows.length) {
          setPendingPcScan(null);
          const code = pcRows[0].productionCode?.trim();
          addPacked(pcRows, pendingPcScan.qty, `SKU ${pendingPcScan.skuId} · Kode Produksi ${code || 'tanpa kode'}`);
          return;
        }
        const otherSku = findSkuId(barcode) || barcode;
        if (!orderItems.some(item => sameSku(item, otherSku))) {
          setPackingScanError(`❌ Kode Produksi ${barcode} tidak sesuai untuk SKU ${pendingPcScan.skuId} di order ini. Cek kode di kemasan lalu scan lagi.`);
          setPackingScanSuccess(null);
          setPackingManualCode('');
          triggerErrorSound();
          return;
        }
        setPendingPcScan(null); // a different SKU of this order was scanned: start over with it
      }

      const skuId = findSkuId(barcode) || barcode;
      const matchingItems = orderItems.filter(item => sameSku(item, skuId));
      if (matchingItems.length === 0) {
        setPackingScanError(`❌ SKU ${skuId} tidak terdaftar dalam order ${activePackingRef}!`);
        setPackingScanSuccess(null);
        triggerErrorSound();
        return;
      }
      const openRows = matchingItems.filter(item => packedOf([item]) < item.qty);
      if (openRows.length && needsProductionCode(openRows)) {
        setPendingPcScan({ skuId: matchingItems[0].skuId, skuName: matchingItems[0].skuName, qty: qtyToAdd, allowNoCode: openRows.some(item => !item.productionCode?.trim()) });
        setPackingScanSuccess(`SKU ${matchingItems[0].skuId} dikenali. Sekarang scan / ketik KODE PRODUKSI yang tertera di kemasan${openRows.some(item => !item.productionCode?.trim()) ? ' (ketik - untuk barang tanpa kode)' : ''}.`);
        setPackingScanError(null);
        setPackingManualCode('');
        triggerBeep();
        return;
      }
      addPacked(matchingItems, qtyToAdd, `SKU ${matchingItems[0].skuId}`);
      return;
    }
    if (!SERVER_SCAN_ENABLED || !packingTask || !packingReady || !barcode) {
      setPackingScanError(SERVER_SCAN_ENABLED ? 'Pulihkan sesi packing sebelum scan.' : scanServerUnavailable); return;
    }
    packingBusyRef.current = true; setPackingBusy(true);
    try {
      const controller = await packingController(packingTask);
      const progress = await controller.scan(packingTask.basket, barcode);
      applyPackingProgress(packingTask, progress);
      setPackingManualCode(''); setPackingScanError(null); setPackingScanSuccess('Scan dikonfirmasi server.');
      triggerBeep();
    } catch (error) {
      setPackingReady(false); setPackingScanSuccess(null);
      setPackingScanError(error instanceof Error ? error.message : 'Scan belum terkonfirmasi.');
      triggerErrorSound();
    } finally { packingBusyRef.current = false; setPackingBusy(false); }
  };

  const handleSetSkuQuantity = (items: OutboundItem[], targetQty: number) => {
    if (packingBusyRef.current) return;
    const totalOrderQty = items.reduce((sum, i) => sum + i.qty, 0);
    const clampedQty = Math.max(0, Math.min(targetQty, totalOrderQty));
    let remainingToSet = clampedQty;
    const alreadyPacked = items.reduce((sum, item) => sum + (packingScannedQty[item.id] || 0), 0);
    if (clampedQty > alreadyPacked && !confirmTypedProductionCodes(items)) return;

    if (usesPackingBoxes && !allocatePackingBox(items, clampedQty)) return;
    if (!usesPackingBoxes) setPackingScannedQty(prev => {
      const next = { ...prev };
      for (const item of items) {
        const take = Math.min(remainingToSet, item.qty);
        next[item.id] = take;
        remainingToSet -= take;
      }
      return next;
    });

    const skuId = items[0]?.skuId || 'SKU';
    setPackingScanSuccess(`✓ Validasi Manual SKU ${skuId}: ${clampedQty} / ${totalOrderQty} pcs.`);
    setPackingScanError(null);
    setEditingSkuQty(null);
    triggerBeep();
  };

  /** Shortcut paths (manual qty / validate all): packer types the SKU's production codes from the packaging. */
  const confirmTypedProductionCodes = (items: OutboundItem[]): boolean => {
    if (!needsProductionCode(items)) return true;
    const sku = items[0].skuId;
    const count = new Set(items.map(item => item.productionCode?.trim().toUpperCase()).filter(Boolean)).size;
    const typed = window.prompt(`Validasi Kode Produksi SKU ${sku}\nKetik ${count > 1 ? `semua ${count} kode produksi (pisahkan dengan koma)` : 'kode produksi'} yang tertera di kemasan:`);
    if (typed === null) return false;
    const result = checkTypedProductionCodes(items, typed);
    if (result.ok) return true;
    setPackingScanSuccess(null);
    setPackingScanError(`❌ Kode Produksi SKU ${sku} tidak sesuai${result.extra.length ? ` (${result.extra.join(', ')} tidak ada di order)` : ''}${result.missing ? `, ${result.missing} kode belum diketik` : ''}. Cek kemasan lalu ulangi.`);
    triggerErrorSound();
    return false;
  };

  const handleValidateAllSkus = () => {
    if (packingBusyRef.current) return;
    const activeOrder = pendingOrders.find(ord => ord.referenceNumber === activePackingRef);
    if (!activeOrder) return;

    const nextScanned: { [id: string]: number } = {};
    activeOrder.items.forEach(item => {
      nextScanned[item.id] = item.qty;
    });
    // Every SKU with production codes must have its codes confirmed before the shortcut validates it.
    const skuGroups = new Map<string, OutboundItem[]>();
    for (const item of activeOrder.items) skuGroups.set(item.skuId.toUpperCase(), [...(skuGroups.get(item.skuId.toUpperCase()) || []), item]);
    for (const rows of skuGroups.values()) if (!confirmTypedProductionCodes(rows)) return;

    if (usesPackingBoxes) {
      for (const item of activeOrder.items) if (!allocatePackingBox([item], item.qty)) return;
    } else setPackingScannedQty(nextScanned);
    setPackingScanSuccess(`✓ Mode B2B: Seluruh SKU order ${activePackingRef} divalidasi 100% (${activeOrder.totalQty} pcs).`);
    setPackingScanError(null);
    triggerBeep();
  };

  const handleResetAllSkus = () => {
    if (packingBusyRef.current) return;
    packingBoxes.current = {};
    setPackingScannedQty({});
    setPackingScanSuccess('Status validasi scan dikosongkan kembali ke 0 pcs.');
    setPackingScanError(null);
  };
  const handleRecoverPacking = async () => {
    if (packingBusyRef.current || !SERVER_SCAN_ENABLED || !packingTask) return;
    packingBusyRef.current = true; setPackingBusy(true); setPackingReady(false);
    setActivePackingRef(packingTask.reference);
    try { await recoverPackingTask(packingTask); }
    catch (error) { setPackingScanSuccess(null); setPackingScanError(error instanceof Error ? error.message : 'Pemulihan packing gagal.'); }
    finally { packingBusyRef.current = false; setPackingBusy(false); }
  };
  const confirmPackingCompleted = async () => {
    if (packingBusyRef.current) return;
    if (!SERVER_SCAN_ENABLED) {
      const ref = packingTask?.reference;
      const activeOrder = ref ? pendingOrders.find(ord => ord.referenceNumber === ref) : undefined;
      if (!activeOrder || !activeOrder.items?.length || !activeOrder.items.every((item: OutboundItem) => (packingScannedQty[item.id] || 0) >= item.qty)) {
        setPackingScanSuccess(null);
        setPackingScanError(scanServerUnavailable);
        triggerErrorSound();
        return;
      }
      if (!onEditOrderHistoryBatch) return;
      let labelFields: Pick<OutboundItem, 'invoiceNumber' | 'cartonTotal'> = {};
      if (usesPackingBoxes) {
        const invoiceNumber = packingLabel.invoiceNumber.trim();
        const cartonTotal = Number(packingLabel.cartonTotal);
        const usedBoxes = new Set(activeOrder.items.flatMap((item: OutboundItem) => (packingBoxes.current[item.id] || []).filter(box => box.qty > 0).map(box => box.boxNumber))).size;
        const problem = !Number.isSafeInteger(cartonTotal) || cartonTotal < 1 ? 'Isi Total Carton (angka) sebelum menyelesaikan packing.'
          : cartonTotal !== usedBoxes ? `Total Carton ${cartonTotal} tidak sama dengan jumlah box terisi (${usedBoxes}). Perbaiki dulu supaya label "CTN x FROM y" benar.`
          : '';
        if (problem) { setPackingScanSuccess(null); setPackingScanError(problem); triggerErrorSound(); return; }
        labelFields = { invoiceNumber: invoiceNumber || undefined, cartonTotal };
      }
      const updatedItems = activeOrder.items.map((item: OutboundItem) => ({
        ...item,
        status: 'Completed' as const,
        scanned: true,
        ...(usesPackingBoxes ? { packingBoxes: packingBoxes.current[item.id] || [], ...labelFields } : {}),
      }));
      packingBusyRef.current = true;
      setPackingBusy(true);
      const success = await onEditOrderHistoryBatch(ref, updatedItems, false).finally(() => {
        packingBusyRef.current = false;
        setPackingBusy(false);
      });
      if (success) {
        setLastPackedOrder({ ...activeOrder, items: updatedItems });
        setActivePackingRef(null);
        setPackingTask(null);
        packingBoxes.current = {};
        setPackingScannedQty({});
        setPackingFinished(true);
        setPackingScanSuccess('✓ Validasi Packing & Scan selesai. Status dokumen diubah ke Completed.');
      }
      return;
    }
    if (packingBusyRef.current || !SERVER_SCAN_ENABLED || !packingTask || !packingReady) return;
    packingBusyRef.current = true; setPackingBusy(true); setPackingReady(false);
    try {
      const controller = await packingController(packingTask);
      const progress = await controller.finish(packingTask.basket);
      applyPackingProgress(packingTask, progress);
      await verifyPackingCompletion(packingTask, progress);
    } catch (error) {
      setPackingScanSuccess(null); setPackingScanError(error instanceof Error ? error.message : 'Penyelesaian belum dikonfirmasi.');
    } finally { packingBusyRef.current = false; setPackingBusy(false); }
  };

  // Sound generator for barcode gun simulation
  const triggerBeep = () => {
    if (!soundEnabled) return;
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = audioCtx.createOscillator();
      const gainNode = audioCtx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(1200, audioCtx.currentTime); // Crisp scanner gun pitch
      gainNode.gain.setValueAtTime(0.08, audioCtx.currentTime);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.08); // Short 80ms beep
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
      oscillator.frequency.setValueAtTime(160, audioCtx.currentTime); // Low error buzz
      gainNode.gain.setValueAtTime(0.12, audioCtx.currentTime);

      oscillator.start();
      oscillator.stop(audioCtx.currentTime + 0.25); // 250ms buzz
    } catch (e) {
      console.warn(e);
    }
  };

  // Date parsing utility for FEFO sorting
  const parseDateForSort = (dateStr: string): Date => {
    const norm = normalizeDateToDmy(dateStr || '');
    if (!norm || norm === '-' || norm === 'No expired' || norm === 'No Expired' || norm === 'NO ED') {
      return new Date(2050, 0, 1); // Way in the future
    }
    const parts = norm.split('/');
    if (parts.length === 3) {
      const d = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10) - 1;
      const y = parseInt(parts[2], 10);
      if (!isNaN(d) && !isNaN(m) && !isNaN(y)) {
        return new Date(y, m, d);
      }
    }
    return new Date(2045, 0, 1);
  };

  // Sync scanned items to FEFO engine
  const syncScannedToInputText = (itemsList: { skuId: string; qty: number }[]) => {
    const text = itemsList.map(item => `${item.skuId}\t${item.qty}`).join('\n');
    setInputText(text);
    handleParseDataDirect(text);
  };

  // Parse action with bypass state scope (Smart FEFO: Order ED rule + per-SKU ED overrides)
  const handleParseDataDirect = (
    text: string,
    whOverride?: string,
    ruleOverride?: EdRule,
    skuOverridesParam?: Record<string, EdRule>
  ) => {
    if (!text.trim()) {
      setParsedRows([]);
      return;
    }

    const activeWh = (whOverride || selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
    const activeOrderRule = ruleOverride || orderEdRule;
    const activeSkuOverrides = skuOverridesParam || skuEdOverrides;
    const poolForWh = availableStockPool
      .filter(item => (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh)
      .filter(item => isStockPickable(item));

    // Bundle SKUs are replaced by their component lines before allocation.
    const bundleMap = buildBundleMap(catalog);
    const entries: { text: string; bundleSkuId?: string; bundleQty?: number; sourceText?: string }[] = [];
    text.split('\n').forEach(raw => {
      const t = raw.trim();
      if (!t) return;
      if (bundleMap.size) {
        const p = t.split(/[\t,;]+/).map(x => x.trim()).filter(Boolean);
        const fp = p.length >= 2 ? p : t.split(/\s+/).map(x => x.trim()).filter(Boolean);
        const bundleSku = fp.length >= 2 ? (findSkuId(fp[0]) || fp[0]).toUpperCase() : '';
        const bundleQty = fp.length >= 2 ? parseInt(fp[1], 10) : NaN;
        if (bundleSku && bundleMap.has(bundleSku) && bundleQty > 0) {
          expandBundleLine(bundleSku, bundleQty, bundleMap).forEach(l =>
            entries.push({ text: `${l.skuId}\t${l.qty}`, bundleSkuId: bundleSku, bundleQty, sourceText: t })
          );
          return;
        }
      }
      entries.push({ text: t });
    });
    const lines = entries.map(e => e.text);
    const newParsedRows: ParsedRow[] = [];
    // Clone allocatable stock pool filtered by warehouse
    const stockClone: StockItem[] = JSON.parse(JSON.stringify(poolForWh));

    lines.forEach(line => {
      const trimmed = line.trim();
      if (!trimmed) return;

      const parts = trimmed.split(/[\t,;]+/).map(p => p.trim()).filter(p => p);
      const finalParts = parts.length >= 2 ? parts : trimmed.split(/\s+/).map(p => p.trim()).filter(p => p);

      if (finalParts.length < 2) {
        newParsedRows.push({
          skuId: finalParts[0] || 'Unknown',
          qty: 0,
          originalText: trimmed,
          isValid: false,
          error: 'Format tidak valid. Gunakan format SKU [TAB] QTY.',
          allocatedLines: []
        });
        return;
      }

      const skuId = findSkuId(finalParts[0]).toUpperCase();
      const qtyStr = finalParts[1];
      const qty = parseInt(qtyStr, 10);

      if (isNaN(qty) || qty <= 0) {
        newParsedRows.push({
          skuId,
          qty: 0,
          originalText: trimmed,
          isValid: false,
          error: `Kuantitas "${qtyStr}" harus berupa angka bulat positif.`,
          allocatedLines: []
        });
        return;
      }

      const skuOverrideRule = activeSkuOverrides[skuId];
      const appliedRule = skuOverrideRule || activeOrderRule;

      // Check matches from allocatable stock pool
      const matches = stockClone.filter(item =>
        item.skuId.toLowerCase() === skuId.toLowerCase() && item.qty > 0
      );

      const physicalMatches = stock.filter(item =>
        (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh &&
        item.skuId.toLowerCase() === skuId.toLowerCase() && item.qty > 0
      );
      const totalPhysical = physicalMatches.reduce((sum, item) => sum + item.qty, 0);
      const lockedForSku = lockedStockSummary.byWarehouseSku.get(`${activeWh}__${skuId.toUpperCase()}`) || 0;

      if (matches.length === 0) {
        let errorMsg = `SKU "${skuId}" tidak memiliki stok aktif di gudang terpilih (${activeWh}) atau tidak terdaftar.`;
        if (totalPhysical > 0 && lockedForSku > 0) {
          errorMsg = `SKU "${skuId}" memiliki stok fisik (${totalPhysical} pcs) namun seluruhnya sedang TERKUNCI oleh order pending (${lockedForSku} pcs).`;
        }

        newParsedRows.push({
          skuId,
          qty,
          originalText: trimmed,
          isValid: false,
          error: errorMsg,
          appliedEdRule: appliedRule,
          hasSkuOverride: Boolean(skuOverrideRule),
          alternativeEds: [],
          allocatedLines: []
        });
        return;
      }

      const result = allocateStockWithEdRule(matches, qty, appliedRule, {
        getLocationRank,
        mutatePool: true,
      });

      if (!result.ok) {
        let errorMsg = result.reason || `Stok bersih tidak mencukupi! Diminta: ${qty} pcs.`;
        if (result.totalAvailableAllEd < qty && lockedForSku > 0) {
          errorMsg = `Stok bebas tidak mencukupi! Diminta: ${qty} pcs, Tersedia bebas: ${result.totalAvailableAllEd} pcs (Total Fisik: ${totalPhysical} pcs, Terkunci Order Lain: ${lockedForSku} pcs).`;
        }
        newParsedRows.push({
          skuId,
          qty,
          originalText: trimmed,
          isValid: false,
          error: errorMsg,
          appliedEdRule: appliedRule,
          hasSkuOverride: Boolean(skuOverrideRule),
          alternativeEds: result.alternativeEds,
          allocatedLines: []
        });
        return;
      }

      newParsedRows.push({
        skuId,
        qty,
        originalText: trimmed,
        isValid: true,
        appliedEdRule: appliedRule,
        hasSkuOverride: Boolean(skuOverrideRule),
        alternativeEds: result.alternativeEds,
        allocatedLines: result.allocated.map(a => ({
          location: a.stock.location,
          expiredDate: a.stock.expiredDate,
          ...(a.stock.productionCode ? { productionCode: a.stock.productionCode } : {}),
          qtyAllocated: a.qty,
        }))
      });
    });

    // Every entry yields exactly one row, so rows line up with entries.
    newParsedRows.forEach((row, i) => {
      const entry = entries[i];
      if (entry?.bundleSkuId) {
        row.bundleSkuId = entry.bundleSkuId;
        row.bundleQty = entry.bundleQty;
        row.originalText = `${entry.sourceText} → ${row.skuId} ${row.qty}`;
      }
    });

    setParsedRows(newParsedRows);
  };

  const handleChangeOrderEdRule = (nextRule: EdRule) => {
    setOrderEdRule(nextRule);
    setAppliedProfileNotice('');
    if (inputText.trim()) {
      handleParseDataDirect(inputText, undefined, nextRule, skuEdOverrides);
    }
  };

  const handleChangeSkuEdOverride = (skuId: string, nextRule: EdRule | null) => {
    const cleanSku = skuId.trim().toUpperCase();
    const updatedOverrides = { ...skuEdOverrides };
    if (!nextRule) delete updatedOverrides[cleanSku];
    else updatedOverrides[cleanSku] = nextRule;
    setSkuEdOverrides(updatedOverrides);
    if (inputText.trim()) {
      handleParseDataDirect(inputText, undefined, orderEdRule, updatedOverrides);
    }
  };

  const handleBarcodeScan = (scannedValue: string) => {
    const trimmed = scannedValue.trim();
    if (!trimmed) return;

    setScannedItemsError(null);
    setScannedItemsSuccess(null);

    // Resolve code (barcode or SKU ID) to clean SKU ID
    const resolvedSkuId = findSkuId(trimmed);
    const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();

    // Check stock presence & availability in selected warehouse
    const matchedPhysical = stock.filter(item => 
      (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh &&
      item.skuId.toLowerCase() === resolvedSkuId.toLowerCase() && item.qty > 0
    );

    if (matchedPhysical.length === 0) {
      triggerErrorSound();
      setScannedItemsError(`❌ Kode / Barcode "${trimmed}" tidak memiliki stok aktif di gudang terpilih (${activeWh}).`);
      return;
    }

    const skuName = matchedPhysical[0].skuName;
    const validAllocatable = allocatableOutboundStockPool.filter(item => 
      item.skuId.toLowerCase() === resolvedSkuId.toLowerCase() && item.qty > 0
    );
    const availableQty = validAllocatable.reduce((sum, item) => sum + item.qty, 0);

    const existingCurrentScanned = scannedItems.find(
      item => item.skuId.toLowerCase() === resolvedSkuId.toLowerCase()
    )?.qty || 0;

    if (availableQty <= 0) {
      triggerErrorSound();
      const totalPhysical = matchedPhysical.reduce((sum, item) => sum + item.qty, 0);
      const lockedQty = lockedStockSummary.byWarehouseSku.get(`${activeWh}__${resolvedSkuId.toUpperCase()}`) || 0;
      setScannedItemsError(`❌ Stok SKU "${resolvedSkuId}" tidak tersedia di rak aktif! Total fisik: ${totalPhysical} pcs, namun ${lockedQty} pcs sedang TERKUNCI oleh order pending.`);
      return;
    }

    if (existingCurrentScanned + 1 > availableQty) {
      triggerErrorSound();
      setScannedItemsError(`❌ Kuantitas scan (${existingCurrentScanned + 1} pcs) melebihi sisa stok rak aktif yang dapat diambil (${availableQty} pcs).`);
      return;
    }

    setScannedItems(prev => {
      const existingIdx = prev.findIndex(item => item.skuId.toLowerCase() === resolvedSkuId.toLowerCase());
      let updated = [];
      if (existingIdx >= 0) {
        updated = [...prev];
        updated[existingIdx] = {
          ...updated[existingIdx],
          qty: updated[existingIdx].qty + 1
        };
      } else {
        updated = [
          {
            skuId: resolvedSkuId,
            skuName,
            qty: 1
          },
          ...prev
        ];
      }
      triggerBeep();
      setScannedItemsSuccess(`✓ Scan sukses: ${resolvedSkuId} - ${skuName} (+1 pcs). Sisa bebas: ${availableQty - (existingCurrentScanned + 1)} pcs`);
      syncScannedToInputText(updated);
      return updated;
    });

    setBarcodeSearchInput('');
    if (scanInputRef.current) {
      scanInputRef.current.focus();
    }
  };

  const handleUpdateScannedQty = (skuId: string, newQty: number) => {
    if (newQty <= 0) {
      handleRemoveScannedItem(skuId);
      return;
    }

    const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
    const matchedPhysical = stock.filter(item => 
      (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh &&
      item.skuId.toLowerCase() === skuId.toLowerCase() && item.qty > 0
    );
    const totalPhysical = matchedPhysical.reduce((sum, item) => sum + item.qty, 0);
    const lockedQty = lockedStockSummary.byWarehouseSku.get(`${activeWh}__${skuId.toUpperCase()}`) || 0;
    const validAllocatable = allocatableOutboundStockPool.filter(item =>
      item.skuId.toLowerCase() === skuId.toLowerCase() && item.qty > 0 && isStockPickable(item)
    );
    const availableQty = validAllocatable.reduce((sum, item) => sum + item.qty, 0);

    if (newQty > availableQty) {
      triggerErrorSound();
      setScannedItemsError(`❌ Kuantitas (${newQty} pcs) melebihi stok bersih rak aktif yang tersedia (${availableQty} pcs). Total fisik: ${totalPhysical} pcs, Terkunci: ${lockedQty} pcs.`);
      return;
    }

    setScannedItemsError(null);
    setScannedItems(prev => {
      const updated = prev.map(item => {
        if (item.skuId.toLowerCase() === skuId.toLowerCase()) {
          return { ...item, qty: newQty };
        }
        return item;
      });
      syncScannedToInputText(updated);
      return updated;
    });
  };

  const handleRemoveScannedItem = (skuId: string) => {
    setScannedItems(prev => {
      const updated = prev.filter(item => item.skuId.toLowerCase() !== skuId.toLowerCase());
      syncScannedToInputText(updated);
      return updated;
    });
  };

  const handleParseData = (text: string, whOverride?: string) => {
    setInputText(text);
    handleParseDataDirect(text, whOverride);
  };

  const handleUpdateAllocation = (rowIndex: number, lineIndex: number, newLocation: string, newExpiredDate: string, newProductionCode?: string) => {
    if (!isStockPickable({ location: newLocation, expiredDate: newExpiredDate, status: getExpiredStatus(newExpiredDate) })) {
      alert(`⚠️ LOKASI TIDAK LAYAK PICK:\nLokasi "${newLocation}" (Exp: ${newExpiredDate}) berstatus Rusak/Expired/Karantina/Buffer dan tidak dapat dialokasikan untuk outbound.`);
      return;
    }

    setParsedRows(prev => prev.map((row, rIdx) => {
      if (rIdx !== rowIndex) return row;
      const updatedLines = row.allocatedLines.map((line, lIdx) => {
        if (lIdx !== lineIndex) return line;
        return {
          ...line,
          location: newLocation,
          expiredDate: newExpiredDate,
          productionCode: newProductionCode || undefined
        };
      });
      return {
        ...row,
        allocatedLines: updatedLines
      };
    }));
  };

  const handleUpdateQty = (rowIndex: number, lineIndex: number, newQty: number) => {
    setParsedRows(prev => prev.map((row, rIdx) => {
      if (rIdx !== rowIndex) return row;
      const updatedLines = row.allocatedLines.map((line, lIdx) => {
        if (lIdx !== lineIndex) return line;
        return {
          ...line,
          qtyAllocated: newQty
        };
      });
      return {
        ...row,
        allocatedLines: updatedLines
      };
    }));
  };

  const handleAddAllocationLine = (rowIndex: number) => {
    const activeWh = (selectedWarehouseId || 'WH-CENTRAL').toUpperCase();
    setParsedRows(prev => prev.map((row, rIdx) => {
      if (rIdx !== rowIndex) return row;
      const matchedStocks = allocatableOutboundStockPool
        .filter(item => item.skuId.toLowerCase() === row.skuId.toLowerCase() && item.qty > 0 && isStockPickable(item))
        .sort((a, b) => parseDateForSort(a.expiredDate).getTime() - parseDateForSort(b.expiredDate).getTime());
      const fallbackStock = stock.filter(item => (item.warehouseId || 'WH-CENTRAL').toUpperCase() === activeWh && item.skuId.toLowerCase() === row.skuId.toLowerCase() && isStockPickable(item));

      const usedKeys = new Set(row.allocatedLines.map(l => `${l.location}||${l.expiredDate}||${l.productionCode || ''}`));
      const usedEds = new Set(row.allocatedLines.map(l => l.expiredDate));
      const chosen =
        matchedStocks.find(s => !usedEds.has(s.expiredDate)) ||
        matchedStocks.find(s => !usedKeys.has(`${s.location}||${s.expiredDate}||${s.productionCode || ''}`)) ||
        matchedStocks[0] ||
        fallbackStock[0] ||
        { location: 'E1-01-01', expiredDate: '01/01/2028', productionCode: undefined as string | undefined, qty: 0 };

      const alreadyAllocated = row.allocatedLines.reduce((sum, l) => sum + (Number(l.qtyAllocated) || 0), 0);
      const remaining = Math.max(0, row.qty - alreadyAllocated);
      const autoQty = remaining > 0 ? Math.min(remaining, chosen.qty > 0 ? chosen.qty : remaining) : 0;

      return {
        ...row,
        allocatedLines: [
          ...row.allocatedLines,
          {
            location: chosen.location,
            expiredDate: chosen.expiredDate,
            productionCode: chosen.productionCode || undefined,
            qtyAllocated: autoQty
          }
        ]
      };
    }));
  };

  const handleRemoveAllocationLine = (rowIndex: number, lineIndex: number) => {
    setParsedRows(prev => prev.map((row, rIdx) => {
      if (rIdx !== rowIndex) return row;
      return {
        ...row,
        allocatedLines: row.allocatedLines.filter((_, lIdx) => lIdx !== lineIndex)
      };
    }));
  };

  const handleClear = () => {
    setInputText('');
    setParsedRows([]);
    setSkuEdOverrides({});
    setScannedItems([]);
    setScannedItemsError(null);
    setScannedItemsSuccess(null);
    setBarcodeSearchInput('');
  };

  const executeProcessBulk = async (validRows: ParsedRow[]) => {
    // Convert parsed allocations into standard outbound items
    const outboundItemsToProcess: Omit<OutboundItem, 'id' | 'timestamp'>[] = [];
    const targetWarehouseId = selectedWarehouseId || 'WH-CENTRAL';

    validRows.forEach(row => {
      // Find original item metadata to carry SKU Name
      const itemMeta = stock.find(item => item.skuId.toLowerCase() === row.skuId.toLowerCase());
      const skuName = itemMeta ? itemMeta.skuName : `${row.skuId} Product`;

      row.allocatedLines.forEach(alloc => {
        const outItem: Omit<OutboundItem, 'id' | 'timestamp'> = {
          referenceNumber: refNumber,
          skuId: row.skuId,
          skuName,
          expiredDate: alloc.expiredDate,
          ...(alloc.productionCode ? { productionCode: alloc.productionCode } : {}),
          qty: alloc.qtyAllocated,
          location: alloc.location,
          scanned: !effectiveRequirePacking, // if immediate, marked as scanned
          status: effectiveRequirePacking ? 'Pending' : 'Completed',
          picked: !effectiveRequirePacking,
          batchNumber: refNumber,
          warehouseId: targetWarehouseId,
          ...(row.bundleSkuId ? { bundleSkuId: row.bundleSkuId, bundleQty: row.bundleQty } : {}),
          ...(channelMode ? {
            orderType: channelMode,
            orderSource: channelMode === 'ONLINE' ? 'MANUAL_ONLINE' : 'MANUAL_B2B',
          } : {}),
        };
        if (orderNumber.trim()) outItem.orderNumber = orderNumber.trim();
        if (noPo.trim()) outItem.noPo = noPo.trim();
        if (customerName.trim()) outItem.customerName = customerName.trim();
        if (customerPhone.trim()) outItem.customerPhone = customerPhone.trim();
        if (customerAddress.trim()) outItem.customerAddress = customerAddress.trim();

        outboundItemsToProcess.push(outItem);
      });
    });

    if(!await onProcessOutbound(outboundItemsToProcess))return;
    handleClear();
    setOrderNumber('');
    setNoPo('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerAddress('');
    lastAutoFilledContactRef.current = { phone: '', address: '' };
    setRefNumber(`OUT-BULK-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`);
    
    const msg = branchTransferMode
      ? '✓ Transfer cabang dibuat dan masuk antrian Picking B2B. Stok terpotong saat picking.'
      : requirePacking 
      ? `✓ Sukses! Draft order (${refNumber}) berhasil dibuat. Stok BELUM terpotong sampai Picker menyelesaikan proses picking.`
      : `✓ Sukses! Outbound massal langsung diselesaikan (Completed) & stok terpotong secara real-time.`;
    setBulkProcessSuccess(msg);
    setTimeout(() => {
      setBulkProcessSuccess(null);
    }, 6000);
  };

  const handleProcessBulk = () => {
    setBulkProcessError(null);
    setBulkProcessSuccess(null);

    const validRows = parsedRows.filter(r => r.isValid);
    const invalidRows = parsedRows.filter(r => !r.isValid);
    if (branchTransferMode && !customerName.trim()) {
      setBulkProcessError('Pilih cabang tujuan transfer terlebih dahulu.');
      return;
    }

    if (validRows.length === 0) {
      setBulkProcessError('Tidak ada data outbound valid untuk diproses. Silakan input SKU & kuantitas terlebih dahulu.');
      return;
    }

    const overallMismatch = validRows.some(row => {
      const totalAllocated = row.allocatedLines.reduce((sum, line) => sum + line.qtyAllocated, 0);
      return totalAllocated !== row.qty;
    });

    // Check if any allocated line is near expiry (Under 24M / 18M / 6M / 3M)
    const under24Items: { skuId: string; expiredDate: string }[] = [];
    validRows.forEach(row => {
      row.allocatedLines.forEach(line => {
        const status = getExpiredStatus(line.expiredDate);
        if (isNearExpiryStatus(status)) {
          under24Items.push({ skuId: row.skuId, expiredDate: line.expiredDate });
        }
      });
    });

    // If there are warnings, open custom confirm dialog
    if (invalidRows.length > 0 || overallMismatch || under24Items.length > 0) {
      setCustomConfirmState({
        type: 'bulk_outbound',
        details: {
          invalidRowsCount: invalidRows.length,
          overallMismatch,
          under24Items: under24Items.map(item => `${item.skuId} (ED: ${item.expiredDate})`)
        },
        onConfirm: () => {
          executeProcessBulk(validRows);
          setCustomConfirmState(null);
        }
      });
      return;
    }

    // No warnings: execute directly!
    executeProcessBulk(validRows);
  };

  // Compute status totals for preview
  const totalRowsParsed = parsedRows.length;
  const validCount = parsedRows.filter(r => r.isValid).length;
  const invalidCount = parsedRows.filter(r => !r.isValid).length;

  const bulkIssueStage: 'Picking' | 'Packing' = activeModeTab === 'validate' ? 'Packing' : 'Picking';
  const bulkIssueRef = activeModeTab === 'validate' ? activePackingRef : activePickerRef;

  const handleReportBulkIssue = async (
    reference: string,
    report: Exclude<OrderIssueReportInput, { resolveBy: string }>
  ) => {
    if (!onUpdateOrderSession) {
      throw new Error('Fungsi simpan kendala order belum tersedia.');
    }
    const saved = await onUpdateOrderSession(reference, { issueReport: report });
    if (!saved) {
      throw new Error('Laporan kendala gagal disimpan. Periksa koneksi dan muat ulang order.');
    }
    const msg = `Kendala order ${reference} (${report.type}) tercatat ke Laporan Exception Supervisor.`;
    if (activeModeTab === 'validate') setPackingScanSuccess(msg);
    else setPickingFeedback(msg);
  };

  return (
    <div className="space-y-6">
      {pickingFeedback&&<p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{pickingFeedback}</p>}
      {startingSession&&<p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">Memuat sesi order yang sudah dikonfirmasi server…</p>}
      {savingPicking&&<p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">Menyimpan picking, tunggu konfirmasi server…</p>}
      {/* Warehouse Selector */}
      <div className="bg-[#11141B] p-4 rounded-xl border border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <label className="text-xs font-bold text-slate-400 uppercase">{language === 'en' ? 'Select Source Warehouse:' : 'Pilih Gudang Asal:'}</label>
          <select
            value={selectedWarehouseId}
            onChange={(e) => {
              const nextWh = e.target.value;
              setSelectedWarehouseId(nextWh);
              if (inputText.trim()) {
                handleParseDataDirect(inputText, nextWh);
              }
            }}
            className="bg-[#161B25] text-white text-sm font-bold px-3 py-2 rounded-lg border border-slate-800 focus:ring-2 focus:ring-emerald-500 outline-none"
          >
            {availableWarehouses.map(w => (
              <option key={w.id} value={w.id}>
                {w.name} — [{describeRouteConfig(w.pickingRouteConfig)}]
              </option>
            ))}
          </select>
        </div>
      </div>
      
      {/* High-level Role-based Navigation Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-slate-800 pb-4 gap-4">
        <div className="flex flex-wrap gap-2">
          {(!allowedModes || allowedModes.includes('create')) && currentUser?.role !== 'Packer' && currentUser?.role !== 'Picker' && currentUser?.role !== 'Shipping' && (
            <button
              onClick={() => setActiveModeTab('create')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition-all border flex items-center gap-2 cursor-pointer ${
                activeModeTab === 'create'
                  ? 'bg-emerald-500 text-slate-950 border-emerald-500 shadow-md'
                  : 'text-slate-400 hover:text-white bg-[#11141B] border-slate-800/80'
              }`}
            >
              <ClipboardList className="w-4 h-4" />
              <span>{language === 'en' ? '1. New Order Input (Admin)' : '1. Input Order Baru (Admin)'}</span>
            </button>
          )}

          {(!allowedModes || allowedModes.includes('pick')) && currentUser?.role !== 'Packer' && currentUser?.role !== 'Shipping' && (
            <button
              onClick={() => setActiveModeTab('pick')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition-all border flex items-center gap-2 cursor-pointer relative ${
                activeModeTab === 'pick'
                  ? 'bg-emerald-500 text-slate-950 border-emerald-500 shadow-md'
                  : 'text-slate-400 hover:text-white bg-[#11141B] border-slate-800/80'
              }`}
            >
              <Layers className="w-4 h-4 text-amber-400" />
              <span>{allowedModes && !allowedModes.includes('create') ? (language === 'en' ? '1. Order Picking (Picker)' : '1. Pengambilan Barang (Picker)') : (language === 'en' ? '2. Order Picking (Picker)' : '2. Pengambilan Barang (Picker)')}</span>
              {pendingOrders.filter(o => !o.isPicked).length > 0 && (
                <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-500 text-[10px] font-bold text-slate-950 shadow-sm animate-pulse">
                  {pendingOrders.filter(o => !o.isPicked).length}
                </span>
              )}
            </button>
          )}

          {(!allowedModes || allowedModes.includes('validate')) && currentUser?.role !== 'Picker' && currentUser?.role !== 'Shipping' && (
            <button
              onClick={() => setActiveModeTab('validate')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition-all border flex items-center gap-2 cursor-pointer relative ${
                activeModeTab === 'validate'
                  ? 'bg-emerald-500 text-slate-950 border-emerald-500 shadow-md'
                  : 'text-slate-400 hover:text-white bg-[#11141B] border-slate-800/80'
              }`}
            >
              <Scan className="w-4 h-4 text-emerald-400" />
              <span>{allowedModes && !allowedModes.includes('pick') ? (language === 'en' ? '1. Packing Validation & Scan (Packer)' : '1. Validasi Packing & Scan (Packer)') : (allowedModes && !allowedModes.includes('create') ? (language === 'en' ? '2. Packing Validation & Scan (Packer)' : '2. Validasi Packing & Scan (Packer)') : (language === 'en' ? '3. Packing Validation & Scan (Packer)' : '3. Validasi Packing & Scan (Packer)'))}</span>
              {pendingOrders.filter(o => o.isPicked).length > 0 && (
                <span className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 text-[10px] font-bold text-slate-950 shadow-sm animate-pulse">
                  {pendingOrders.filter(o => o.isPicked).length}
                </span>
              )}
            </button>
          )}

          {(!allowedModes || allowedModes.includes('history')) && currentUser?.role !== 'Packer' && currentUser?.role !== 'Picker' && currentUser?.role !== 'Shipping' && (
            <button
              onClick={() => setActiveModeTab('history')}
              className={`px-4 py-2 text-xs font-bold rounded-lg transition-all border flex items-center gap-2 cursor-pointer relative ${
                activeModeTab === 'history'
                  ? 'bg-emerald-500 text-slate-950 border-emerald-500 shadow-md'
                  : 'text-slate-400 hover:text-white bg-[#11141B] border-slate-800/80'
              }`}
            >
              <History className="w-4 h-4 text-emerald-450" />
              <span>{allowedModes && !allowedModes.includes('pick') ? (language === 'en' ? '2. Order History' : '2. Riwayat Order') : (language === 'en' ? '4. Order History' : '4. Riwayat Order')}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 bg-slate-900 border border-slate-800/80 px-3 py-1.5 rounded-lg shrink-0">
          <div className={`h-1.5 w-1.5 rounded-full ${currentUser?.role === 'Packer' ? 'bg-amber-400 animate-pulse' : currentUser?.role === 'Picker' ? 'bg-indigo-400 animate-pulse' : 'bg-emerald-400 animate-pulse'}`}></div>
          <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono">
            Operator: {currentUser?.fullName || 'Simulated User'} ({currentUser?.role || 'Guest'})
          </span>
        </div>
      </div>

      {activeModeTab === 'create' && currentUser?.role !== 'Packer' && currentUser?.role !== 'Picker' && (
        <BulkCreateView
          appliedProfileNotice={appliedProfileNotice}
          barcodeSearchInput={barcodeSearchInput}
          bulkProcessError={bulkProcessError}
          bulkProcessSuccess={bulkProcessSuccess}
          catalog={catalog}
          channelMode={channelMode}
          currentUser={currentUser}
          customerAddress={customerAddress}
          customerEdProfiles={customerEdProfiles}
          customerName={customerName}
          customerNameSuggestions={customerNameSuggestions}
          customerPhone={customerPhone}
          handleAddAllocationLine={handleAddAllocationLine}
          handleBarcodeScan={handleBarcodeScan}
          handleChangeOrderEdRule={handleChangeOrderEdRule}
          handleChangeSkuEdOverride={handleChangeSkuEdOverride}
          handleClear={handleClear}
          handleCustomerNameChange={handleCustomerNameChange}
          handleParseData={handleParseData}
          handleProcessBulk={handleProcessBulk}
          handleQuickSaveCurrentCustomerProfile={handleQuickSaveCurrentCustomerProfile}
          handleRemoveAllocationLine={handleRemoveAllocationLine}
          handleRemoveScannedItem={handleRemoveScannedItem}
          handleUpdateAllocation={handleUpdateAllocation}
          handleUpdateQty={handleUpdateQty}
          handleUpdateScannedQty={handleUpdateScannedQty}
          inputText={inputText}
          invalidCount={invalidCount}
          language={language}
          lockedStockSummary={lockedStockSummary}
          noPo={noPo}
          onAssignOrderType={onAssignOrderType}
          onCompleteImportedDirect={onCompleteImportedDirect}
          orderEdRule={orderEdRule}
          orderHistory={orderHistory}
          orderInputMode={orderInputMode}
          orderNumber={orderNumber}
          parsedRows={parsedRows}
          refNumber={refNumber}
          requirePacking={effectiveRequirePacking}
          branchTransferMode={branchTransferMode}
          setCustomerName={setCustomerName}
          scanInputRef={scanInputRef}
          scannedItems={scannedItems}
          scannedItemsError={scannedItemsError}
          scannedItemsSuccess={scannedItemsSuccess}
          selectedWarehouseId={selectedWarehouseId}
          setBarcodeSearchInput={setBarcodeSearchInput}
          setCustomerAddress={setCustomerAddress}
          setCustomerPhone={setCustomerPhone}
          setEdProfilesModalOpen={setEdProfilesModalOpen}
          setInputText={setInputText}
          setNoPo={setNoPo}
          setOrderInputMode={setOrderInputMode}
          setOrderNumber={setOrderNumber}
          setParsedRows={setParsedRows}
          setRequirePacking={setRequirePacking}
          setShowInstructions={setShowInstructions}
          showInstructions={showInstructions}
          skuEdOverrides={skuEdOverrides}
          stock={stock}
          totalRowsParsed={totalRowsParsed}
          validCount={validCount}
        />
      )}

      {/* THE GORGEOUS PICKER RENDER */}
      {activeModeTab === 'pick' && currentUser?.role !== 'Packer' && (
        <BulkPickingView
          activePickerRef={activePickerRef}
          ageNowMs={ageNowMs}
          channelMode={channelMode}
          confirmPickingCompleted={confirmPickingCompleted}
          confirmedPickingIds={confirmedPickingIds}
          currentUser={currentUser}
          filteredPickerPendingOrders={filteredPickerPendingOrders}
          handleCancelPicking={handleCancelPicking}
          handleForceReleaseLock={handleForceReleaseLock}
          handleStartPicking={handleStartPicking}
          hideConfirmedPicker={hideConfirmedPicker}
          isOrderB2b={isOrderB2b}
          isOrderOnline={isOrderOnline}
          onUpdateOrderSession={onUpdateOrderSession}
          operatorFocusMode={operatorFocusMode}
          outboundChannelFilter={outboundChannelFilter}
          pendingOrders={pendingOrders}
          pickerPendingOrders={pickerPendingOrders}
          pickingItems={pickingItems}
          playFinishSound={playFinishSound}
          savingPicking={savingPicking}
          setConfirmedPickingIds={setConfirmedPickingIds}
          setHideConfirmedPicker={setHideConfirmedPicker}
          setIssueModalOpen={setIssueModalOpen}
          setOutboundChannelFilter={setOutboundChannelFilter}
          setPickingItems={setPickingItems}
          setShowBatchPickingModal={setShowBatchPickingModal}
          setShowMobilePickingSummary={setShowMobilePickingSummary}
          showMobilePickingSummary={showMobilePickingSummary}
          startingSession={startingSession}
          stock={stock}
          toggleOperatorFocusMode={toggleOperatorFocusMode}
        />
      )}

      {/* THE GORGEOUS PACKING VALIDATION RENDER */}
      {activeModeTab === 'validate' && currentUser?.role !== 'Picker' && (
        <BulkPackingView
          activeBox={activeBox}
          pendingPcScan={pendingPcScan}
          onCancelPendingPc={() => { setPendingPcScan(null); setPackingScanSuccess(null); }}
          packingLabel={packingLabel}
          setPackingLabel={setPackingLabel}
          activePackingRef={activePackingRef}
          activeRouteConfig={activeRouteConfig}
          ageNowMs={ageNowMs}
          cancelPacking={cancelPacking}
          channelMode={channelMode}
          confirmPackingCompleted={confirmPackingCompleted}
          currentUser={currentUser}
          editingItemId={editingItemId}
          editingSkuQty={editingSkuQty}
          filteredPackerPendingOrders={filteredPackerPendingOrders}
          handlePackingScan={handlePackingScan}
          handleRecoverPacking={handleRecoverPacking}
          handleResetAllSkus={handleResetAllSkus}
          handleSetSkuQuantity={handleSetSkuQuantity}
          handleValidateAllSkus={handleValidateAllSkus}
          isOrderB2b={isOrderB2b}
          isOrderOnline={isOrderOnline}
          onBatchEditExpiredDate={onBatchEditExpiredDate}
          onUpdateOrderSession={onUpdateOrderSession}
          operatorFocusMode={operatorFocusMode}
          outboundChannelFilter={outboundChannelFilter}
          packerPendingOrders={packerPendingOrders}
          packingBoxes={packingBoxes}
          packingBusy={packingBusy}
          packingFilter={packingFilter}
          packingFinished={packingFinished}
          packingManualCode={packingManualCode}
          packingReady={packingReady}
          packingScanError={packingScanError}
          packingScanMultiplier={packingScanMultiplier}
          packingScanSuccess={packingScanSuccess}
          packingScannedQty={packingScannedQty}
          packingTask={packingTask}
          pendingOrders={pendingOrders}
          setActiveBox={setActiveBox}
          setEditingItemId={setEditingItemId}
          setEditingSkuQty={setEditingSkuQty}
          setIssueModalOpen={setIssueModalOpen}
          setOutboundChannelFilter={setOutboundChannelFilter}
          setPackingFilter={setPackingFilter}
          setPackingManualCode={setPackingManualCode}
          setPackingScanError={setPackingScanError}
          setPackingScanMultiplier={setPackingScanMultiplier}
          setPackingScanSuccess={setPackingScanSuccess}
          setSoundEnabled={setSoundEnabled}
          setTempExpDate={setTempExpDate}
          soundEnabled={soundEnabled}
          startPacking={startPacking}
          tempExpDate={tempExpDate}
          toggleOperatorFocusMode={toggleOperatorFocusMode}
          usesPackingBoxes={usesPackingBoxes}
        />
      )}

      {/* LAST PACKED ORDER PRINT MODAL */}
      {lastPackedOrder && (
        <BulkLastPackedModal
          copiedReceipt={copiedReceipt}
          currentUser={currentUser}
          handleCopyReceipt={handleCopyReceipt}
          handleDownloadReceipt={handleDownloadReceipt}
          isInIframe={isInIframe}
          lastPackedOrder={lastPackedOrder}
          setLastPackedOrder={setLastPackedOrder}
        />
      )}

      {activeModeTab === 'history' && (
        <div className="space-y-6 animate-in fade-in duration-200">
          {channelMode === 'B2B' && <DeliveryProofBar orders={regularOrderHistory} role={currentUser?.role} />}
          <HistoryOrder
            orderHistory={regularOrderHistory}
            catalog={catalog}
            stock={stock}
            currentUser={currentUser ?? null}
            onEditOrderHistory={onEditOrderHistory}
            onDeleteOrderHistory={onDeleteOrderHistory}
            onDeleteMultipleOrders={onDeleteMultipleOrders}
            onClearAllOrderHistory={onClearAllOrderHistory}
          />
        </div>
      )}

      {/* CUSTOM CONFIRMATION DIALOG MODAL */}
      {customConfirmState && (
        <div className="fixed inset-0 bg-slate-950/85 backdrop-blur-sm z-[100] flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[#11141B] border border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl animate-in zoom-in-95 duration-150 flex flex-col my-8">
            {/* Modal Header */}
            <div className="bg-[#151922] px-6 py-4 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2 text-amber-400">
                <AlertTriangle className="w-5 h-5 stroke-[2]" />
                <h3 className="font-extrabold text-white text-sm uppercase tracking-wider">
                  {customConfirmState.type === 'bulk_outbound' ? 'Konfirmasi Outbound Massal' : 'Butuh Konfirmasi Anda'}
                </h3>
              </div>
              <button 
                onClick={() => setCustomConfirmState(null)}
                className="text-slate-400 hover:text-white transition-colors p-1 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-6 overflow-y-auto space-y-4 max-h-[60vh] text-sm text-slate-300">
              {customConfirmState.type === 'bulk_outbound' && customConfirmState.details ? (
                <div className="space-y-4">
                  <p className="text-xs text-slate-400">
                    Sistem mendeteksi beberapa kondisi khusus dalam data outbound massal yang Anda masukkan. Mohon tinjau detail berikut sebelum melanjutkan:
                  </p>

                  {customConfirmState.details.invalidRowsCount > 0 && (
                    <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl space-y-1">
                      <p className="text-xs font-bold text-amber-400 uppercase tracking-wide">⚠ Baris Bermasalah Diabaikan</p>
                      <p className="text-[11px] text-slate-300 leading-relaxed">
                        Terdapat <strong>{customConfirmState.details.invalidRowsCount} baris</strong> yang memiliki format salah atau stok tidak mencukupi. Baris-baris ini akan otomatis dilewati saat pengolahan order.
                      </p>
                    </div>
                  )}

                  {customConfirmState.details.overallMismatch && (
                    <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-xl space-y-1">
                      <p className="text-xs font-bold text-rose-450 uppercase tracking-wide">⚠ Selisih Kuantitas Alokasi</p>
                      <p className="text-[11px] text-slate-300 leading-relaxed">
                        Ada ketidakcocokan jumlah alokasi lokasi dengan kuantitas yang diminta pada beberapa SKU. Sistem akan memproses pengeluaran barang sesuai kuantitas alokasi aktual yang tersedia.
                      </p>
                    </div>
                  )}

                  {customConfirmState.details.under24Items.length > 0 && (
                    <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl space-y-1">
                      <p className="text-xs font-bold text-amber-400 uppercase tracking-wide">⚠ Peringatan Expired Date (Dekat / Under 24M)</p>
                      <p className="text-[11px] text-slate-300 leading-relaxed mb-1.5">
                        Terdapat SKU dengan Expired Date di bawah 24 bulan atau Near ED yang terpilih untuk alokasi:
                      </p>
                      <ul className="text-[10px] text-slate-350 list-disc list-inside space-y-0.5 max-h-24 overflow-y-auto">
                        {customConfirmState.details.under24Items.map((item, idx) => (
                          <li key={idx} className="font-mono">{item}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <p className="text-xs text-slate-400 font-medium">
                    Apakah Anda yakin ingin memproses draft order ini?
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="leading-relaxed text-xs text-slate-300 whitespace-pre-line">
                    {customConfirmState.message}
                  </p>
                </div>
              )}
            </div>

            {/* Modal Actions */}
            <div className="bg-[#151922] px-6 py-4 border-t border-slate-800 flex gap-3 justify-end">
              <button
                onClick={() => setCustomConfirmState(null)}
                className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-bold rounded-xl transition-colors cursor-pointer"
              >
                Batal
              </button>
              <button
                onClick={customConfirmState.onConfirm}
                className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-450 text-slate-950 text-xs font-black rounded-xl tracking-wider uppercase transition-colors cursor-pointer flex items-center gap-1.5 shadow-lg shadow-emerald-500/10"
              >
                Ya, Lanjutkan
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch / Wave Picking Route Modal */}
      {showBatchPickingModal && (
        <BatchPickingModal
          isOpen={showBatchPickingModal}
          onClose={() => setShowBatchPickingModal(false)}
          orderHistory={
            channelMode
              ? orderHistory.filter((o) => resolveOrderType(o) === channelMode)
              : orderHistory
          }
          allStock={stock}
          warehouses={availableWarehouses}
          selectedWarehouseId={selectedWarehouseId}
          onCompleteBatchPicking={async (referenceNumbers) => {
            if(!onEditMultipleOrdersBatch)return false;
            const updates=referenceNumbers.map(refNum=>({refNum,updatedItems:orderHistory.filter(o=>o.referenceNumber===refNum&&o.status==='Pending'),isPicking:true}));
            return await onEditMultipleOrdersBatch(updates);

          }}
        />
      )}

      <OrderIssueModal
        open={issueModalOpen && Boolean(bulkIssueRef)}
        references={bulkIssueRef ? [bulkIssueRef] : []}
        stage={bulkIssueStage}
        reporterName={currentUser?.fullName || currentUser?.username || 'Operator'}
        onClose={() => setIssueModalOpen(false)}
        onSubmit={handleReportBulkIssue}
      />

      <CustomerEdProfilesModal
        isOpen={edProfilesModalOpen}
        onClose={() => setEdProfilesModalOpen(false)}
        profiles={customerEdProfiles}
        onSaveProfile={handleSaveCustomerEdProfile}
        onDeleteProfile={handleDeleteCustomerEdProfile}
        currentUserName={currentUser?.fullName || currentUser?.username || 'Admin'}
      />
    </div>
  );
}
