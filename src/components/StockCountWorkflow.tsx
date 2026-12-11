import { useMemo, useState, type ReactNode } from 'react';
import * as XLSX from 'xlsx';
import type { CatalogItem, PhysicalAuditItem, StockItem, UserAccount } from '../types';
import { getBarcodeForSku, findSkuId } from '../data/barcodeMap';
import BarcodeScannerModal from './BarcodeScannerModal';

type Props = {
  stock: StockItem[];
  catalog?: CatalogItem[];
  audits: PhysicalAuditItem[];
  user: UserAccount | null;
  save: (records: PhysicalAuditItem[], approve?: boolean) => Promise<boolean>;
  onDeleteSession?: (ids: string[]) => Promise<boolean>;
  reconcileSlot?: ReactNode;
};

const ZERO_PREFIX = 'ZERO::';

function localDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function recordDateKey(timestamp?: string): string {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  return Number.isNaN(d.getTime()) ? '' : localDateKey(d);
}

function formatDateTimeId(timestamp?: string): string {
  if (!timestamp) return '-';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return timestamp;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dmyToIsoInput(value?: string): string {
  const clean = (value || '').trim();
  if (!clean || /^no\s*exp$/i.test(clean) || clean === '-') return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean;
  const m = clean.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function isoInputToDmy(value: string): string {
  const clean = value.trim();
  if (!clean) return 'NO EXP';
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return clean;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function normalizeBrand(value?: string): string {
  const clean = (value || '').trim();
  return clean || 'Tanpa Brand';
}

export default function StockCountWorkflow({ stock, catalog = [], audits, user, save, onDeleteSession, reconcileSlot }: Props) {
  const isViewer = user?.role === 'Viewer';
  const [activeSubTab, setActiveSubTab] = useState<'DCC' | 'RECONCILE'>(isViewer ? 'RECONCILE' : 'DCC');
  const [reconcileView, setReconcileView] = useState<'DCC_DIFF' | 'ERP_WMS'>('DCC_DIFF');
  const [mode] = useState<'DCC' | 'OPNAME'>('DCC');
  const [dccScope] = useState<'RACK' | 'BRAND'>('BRAND');
  const [reviewDate, setReviewDate] = useState(() => localDateKey());
  const [reviewState, setReviewState] = useState<'ALL' | 'PENDING' | 'RECOUNT' | 'APPROVED'>('ALL');
  const [selectedBrand, setSelectedBrand] = useState('');
  const [customBrands, setCustomBrands] = useState<string[]>([]);
  const [addingNewBrand, setAddingNewBrand] = useState(false);
  const [newBrandInput, setNewBrandInput] = useState('');
  const [includeZeroStock, setIncludeZeroStock] = useState(true);
  const [zeroAddSearch, setZeroAddSearch] = useState('');
  const [zeroAddEd, setZeroAddEd] = useState('NO EXP');
  const [addedZeroRows, setAddedZeroRows] = useState<StockItem[]>([]);
  const [showNewItemForm, setShowNewItemForm] = useState(false);
  const [newItemBarcode, setNewItemBarcode] = useState('');
  const [newItemSku, setNewItemSku] = useState('');
  const [newItemName, setNewItemName] = useState('');
  const [newItemLoc, setNewItemLoc] = useState('');
  const [newItemEd, setNewItemEd] = useState('NO EXP');
  const [newItemPc, setNewItemPc] = useState('');
  const [newItemQty, setNewItemQty] = useState('1');
  const [rackInput, setRackInput] = useState('');
  const [rack, setRack] = useState('');
  const [warehouse, setWarehouse] = useState('WH-CENTRAL');
  const [barcode, setBarcode] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [counts, setCounts] = useState<Record<string, {qty: number; row: StockItem}>>({});
  const [scanner, setScanner] = useState<'rack' | 'product' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [emptyChecked, setEmptyChecked] = useState(false);
  const [finding, setFinding] = useState('');
  const [scopeInput, setScopeInput] = useState('');
  const [completedRacks, setCompletedRacks] = useState<Record<string, PhysicalAuditItem[]>>({});
  const [sessionId, setSessionId] = useState(() => crypto.randomUUID());

  const warehouses = [...new Set(['WH-CENTRAL', ...stock.map(row => row.warehouseId || 'WH-CENTRAL')])];

  const catalogBySku = useMemo(() => {
    const map = new Map<string, CatalogItem>();
    for (const item of catalog) {
      const key = (item.skuId || item.sku || '').trim().toUpperCase();
      if (key) map.set(key, item);
    }
    return map;
  }, [catalog]);

  const getRowBrand = (row: Pick<StockItem, 'skuId' | 'brand'>) => {
    const cat = catalogBySku.get(row.skuId.trim().toUpperCase());
    return normalizeBrand(row.brand || cat?.brand);
  };

  const warehouseStock = useMemo(
    () => stock.filter(row => (row.warehouseId || 'WH-CENTRAL') === warehouse),
    [stock, warehouse]
  );

  const brands = useMemo(() => {
    const set = new Set<string>();
    for (const row of warehouseStock) set.add(getRowBrand(row));
    for (const item of catalog) set.add(normalizeBrand(item.brand));
    for (const custom of customBrands) if (custom.trim()) set.add(custom.trim());
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [warehouseStock, catalog, catalogBySku, customBrands]);

  const buildZeroRow = (cat: CatalogItem, location: string, ed = 'NO EXP'): StockItem => {
    const skuId = (cat.skuId || cat.sku || '').trim().toUpperCase();
    const mappedBc = getBarcodeForSku(skuId);
    return {
      id: `${ZERO_PREFIX}${skuId}::${location}::${ed}`,
      skuId,
      skuName: (cat.skuName || cat.name || skuId).trim(),
      brand: normalizeBrand(cat.brand),
      barcode: cat.barcode || (mappedBc !== '-' ? mappedBc : undefined),
      expiredDate: ed.trim() || 'NO EXP',
      location: location.trim().toUpperCase() || 'UMUM',
      qty: 0,
      totalQtySku: 0,
      qtyCtnSize: cat.qtyCtnSize || 1,
      qtyCtn: 0,
      qtyInnerSize: cat.qtyInnerSize || 1,
      qtyInner: 0,
      qtyLoose: 0,
      status: 'AMAN',
      warehouseId: warehouse,
    };
  };

  const isBrandMode = mode === 'DCC' && dccScope === 'BRAND';

  const rows = useMemo(() => {
    if (isBrandMode) {
      if (!selectedBrand) return [];
      const stockInBrand = warehouseStock.filter(row => getRowBrand(row) === selectedBrand);
      const filteredStock = includeZeroStock ? stockInBrand : stockInBrand.filter(row => row.qty > 0);
      if (!includeZeroStock) return filteredStock;

      const existingSkus = new Set(stockInBrand.map(row => row.skuId.trim().toUpperCase()));
      const zeroCatalogRows = catalog
        .filter(item => {
          const sku = (item.skuId || item.sku || '').trim().toUpperCase();
          return sku && !existingSkus.has(sku) && normalizeBrand(item.brand) === selectedBrand;
        })
        .map(item => buildZeroRow(item, rack || 'UMUM', 'NO EXP'));
      const customBrandRows = addedZeroRows.filter(row => normalizeBrand(row.brand) === selectedBrand);
      return [...filteredStock, ...zeroCatalogRows, ...customBrandRows];
    }

    const rackStock = warehouseStock.filter(row => row.location.trim().toUpperCase() === rack);
    const filteredRack = includeZeroStock || mode === 'OPNAME' ? rackStock : rackStock.filter(row => row.qty > 0);
    return [...filteredRack, ...addedZeroRows.filter(row => row.location === rack)];
  }, [isBrandMode, selectedBrand, warehouseStock, includeZeroStock, catalog, rack, mode, addedZeroRows, catalogBySku]);

  const catalogZeroCandidates = useMemo(() => {
    const q = zeroAddSearch.trim().toLowerCase();
    if (!q) return [];
    const existingIds = new Set(rows.map(r => r.skuId.trim().toUpperCase()));
    return catalog
      .filter(item => {
        const sku = (item.skuId || item.sku || '').trim().toUpperCase();
        if (!sku || existingIds.has(sku)) return false;
        const name = (item.skuName || item.name || '').toLowerCase();
        const bc = (item.barcode || getBarcodeForSku(sku) || '').toLowerCase();
        const br = normalizeBrand(item.brand).toLowerCase();
        return sku.toLowerCase().includes(q) || name.includes(q) || bc.includes(q) || br.includes(q);
      })
      .slice(0, 10);
  }, [zeroAddSearch, catalog, rows]);

  const targetRacks = [...new Set(scopeInput.toUpperCase().split(/[,\n]/).map(value => value.trim()).filter(Boolean))];
  const hasStagedRacks = Object.keys(completedRacks).length > 0;
  const rowMatchesQuery = (row: StockItem, rawQuery: string) => {
    const q = rawQuery.trim().toUpperCase();
    if (!q) return true;
    const catBarcode = catalogBySku.get(row.skuId.trim().toUpperCase())?.barcode;
    return (
      findSkuId(q).toUpperCase() === row.skuId.toUpperCase() ||
      [row.barcode, catBarcode, row.skuId, getBarcodeForSku(row.skuId), row.skuName, getRowBrand(row)].some(
        value => value?.toUpperCase().includes(q)
      )
    );
  };
  const query = barcode.trim().toUpperCase();
  const matching = rows.filter(row => rowMatchesQuery(row, query));
  const selected = matching.find(row => row.id === selectedId);
  const canReview = ['Admin', 'Administrator'].includes(user?.role || '');
  const sessions = new Map<string, PhysicalAuditItem[]>();
  for (const record of audits) {
    if (record.stockCount?.mode !== mode) continue;
    const id = record.stockCount.sessionId;
    const session = sessions.get(id);
    if (session) session.push(record);
    else sessions.set(id, [record]);
  }

  const dccAuditRows = useMemo(() => {
    return audits
      .filter(record => record.stockCount?.mode === 'DCC' && Boolean(record.skuId))
      .filter(record => !reviewDate || recordDateKey(record.timestamp) === reviewDate)
      .filter(record => reviewState === 'ALL' || record.stockCount?.state === reviewState)
      .sort((a, b) => Date.parse(b.timestamp || '') - Date.parse(a.timestamp || ''));
  }, [audits, reviewDate, reviewState]);

  const dccReconcileSummary = useMemo(() => {
    let match = 0;
    let plus = 0;
    let minus = 0;
    let netDiff = 0;
    for (const r of dccAuditRows) {
      if (r.difference === 0) match++;
      else if (r.difference > 0) plus++;
      else minus++;
      netDiff += r.difference;
    }
    return { total: dccAuditRows.length, match, plus, minus, netDiff };
  }, [dccAuditRows]);

  function handleExportDccReconcile() {
    if (!dccAuditRows.length) return;
    const exportRows = dccAuditRows.map(r => ({
      'Tanggal & Jam': formatDateTimeId(r.timestamp),
      'Status Review': r.stockCount?.state === 'APPROVED' ? 'Disetujui' : r.stockCount?.state === 'RECOUNT' ? 'Hitung Ulang' : 'Menunggu Review',
      'Operator': r.operator,
      'Lokasi / Rak': r.location,
      'SKU ID': r.skuId,
      'Nama Barang': r.skuName,
      'ED': r.expiredDate,
      'Kode Produksi': r.productionCode || '',
      'Stok Sistem': r.systemQty,
      'Stok Fisik': r.physicalQty,
      'Selisih': r.difference,
      'Status Selisih': r.status,
      'Catatan': r.notes || '',
    }));
    const ws = XLSX.utils.json_to_sheet(exportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'REKONSILIASI_DCC');
    XLSX.writeFile(wb, `Rekonsiliasi_DCC_${reviewDate || 'ALL'}.xlsx`);
  }

  function switchMode() {}

  function openRack(value: string) {
    if (!value.trim()) return;
    if (mode === 'OPNAME' && targetRacks.length && !targetRacks.includes(value.trim().toUpperCase())) {
      setMessage('Rak ini di luar cakupan sesi opname.');
      return;
    }
    if ((Object.keys(counts).length || finding.trim()) && !window.confirm('Buang draf hitung yang belum dikirim?')) return;
    setRack(value.trim().toUpperCase());
    setCounts({});
    setAddedZeroRows([]);
    setBarcode('');
    setSelectedId('');
    setEmptyChecked(false);
    setFinding('');
    setMessage('');
  }

  function handleSelectBrand(nextBrand: string) {
    if (nextBrand === '__NEW_BRAND__') {
      setAddingNewBrand(true);
      setNewBrandInput('');
      return;
    }
    if ((Object.keys(counts).length || finding.trim()) && !window.confirm('Buang draf hitung yang belum dikirim?')) return;
    setAddingNewBrand(false);
    setSelectedBrand(nextBrand);
    setCounts({});
    setBarcode('');
    setSelectedId('');
    setFinding('');
    setMessage('');
  }

  function handleConfirmNewBrand() {
    const clean = newBrandInput.trim();
    if (!clean) {
      setMessage('Isi nama brand baru terlebih dahulu.');
      return;
    }
    if ((Object.keys(counts).length || finding.trim()) && !window.confirm('Buang draf hitung yang belum dikirim?')) return;
    setCustomBrands(prev => (prev.some(b => b.toLowerCase() === clean.toLowerCase()) ? prev : [...prev, clean]));
    setSelectedBrand(clean);
    setAddingNewBrand(false);
    setNewBrandInput('');
    setCounts({});
    setBarcode('');
    setSelectedId('');
    setFinding('');
    setShowNewItemForm(true);
    setMessage(`Brand baru "${clean}" dipilih. Silakan tambahkan barang baru di bawah.`);
  }

  function handleAddNewUncatalogedItem() {
    const cleanBarcode = newItemBarcode.trim();
    const cleanSku = (newItemSku.trim() || cleanBarcode).toUpperCase();
    const cleanName = newItemName.trim();
    const qtyNum = /^\d+$/.test(newItemQty.trim()) ? Number(newItemQty.trim()) : NaN;
    if (!cleanSku) {
      setMessage('Isi SKU ID atau Barcode untuk barang baru.');
      return;
    }
    if (!cleanName) {
      setMessage('Isi Nama Barang untuk barang baru.');
      return;
    }
    if (!Number.isSafeInteger(qtyNum) || qtyNum < 0) {
      setMessage('Qty fisik harus berupa angka bulat >= 0.');
      return;
    }
    const cleanLoc = (newItemLoc.trim() || rack || 'UMUM').toUpperCase();
    const cleanEd = newItemEd.trim() || 'NO EXP';
    const cleanPc = newItemPc.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, 64);
    const newRow: StockItem = {
      id: `${ZERO_PREFIX}${cleanSku}::${cleanLoc}::${cleanEd}${cleanPc ? `::${cleanPc}` : ''}`,
      skuId: cleanSku,
      skuName: cleanName,
      brand: selectedBrand || 'Tanpa Brand',
      barcode: cleanBarcode || undefined,
      expiredDate: cleanEd,
      ...(cleanPc ? { productionCode: cleanPc } : {}),
      location: cleanLoc,
      qty: 0,
      totalQtySku: 0,
      qtyCtnSize: 1,
      qtyCtn: 0,
      qtyInnerSize: 1,
      qtyInner: 0,
      qtyLoose: 0,
      status: 'AMAN',
      warehouseId: warehouse,
    };
    setAddedZeroRows(prev => (prev.some(r => r.id === newRow.id) ? prev : [...prev, newRow]));
    setCounts(prev => ({ ...prev, [newRow.id]: { qty: qtyNum, row: newRow } }));
    setSelectedId(newRow.id);
    setNewItemBarcode('');
    setNewItemSku('');
    setNewItemName('');
    setNewItemLoc('');
    setNewItemEd('NO EXP');
    setNewItemPc('');
    setNewItemQty('1');
    setShowNewItemForm(false);
    setMessage(`Barang baru ${cleanSku} (${cleanName}) masuk draf hitung (${qtyNum} pcs).`);
  }

  function handleAddZeroCatalogItem(cat: CatalogItem) {
    const loc = rack || 'UMUM';
    const newRow = buildZeroRow(cat, loc, zeroAddEd || 'NO EXP');
    setAddedZeroRows(prev => (prev.some(r => r.id === newRow.id) ? prev : [...prev, newRow]));
    setSelectedId(newRow.id);
    setZeroAddSearch('');
    setMessage(`SKU stok 0 (${newRow.skuId}) ditambahkan ke daftar DCC.`);
  }

  async function persist(records: PhysicalAuditItem[], approve = false) {
    setBusy(true);
    try {
      return await save(records, approve);
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    const entries = Object.values(counts);
    if (mode === 'OPNAME' && rows.some(row => !counts[row.id])) {
      setMessage('Hitung semua baris SKU dan ED di rak ini sebelum mengirim.');
      return;
    }
    if (!entries.length && !finding.trim() && !(mode === 'OPNAME' && !rows.length && emptyChecked)) return;

    const timestamp = new Date().toISOString();
    const operator = user?.fullName || '';
    const activeLocationLabel = isBrandMode ? `BRAND:${selectedBrand}` : rack;
    const records: PhysicalAuditItem[] = entries.map(({ qty, row }) => {
      const isVirtualZero = row.id.startsWith(ZERO_PREFIX);
      const cleanLocation = (row.location || activeLocationLabel).trim().toUpperCase() || activeLocationLabel;
      const cleanEd = (row.expiredDate || 'NO EXP').trim() || 'NO EXP';
      const originalStockRow = isVirtualZero ? undefined : warehouseStock.find(item => item.id === row.id);
      const relocatedZeroStock = Boolean(
        originalStockRow &&
        originalStockRow.qty === 0 &&
        (cleanLocation !== (originalStockRow.location || '').trim().toUpperCase() ||
          cleanEd !== (originalStockRow.expiredDate || '').trim())
      );
      const detachStockRef = isVirtualZero || relocatedZeroStock;
      return {
        id: crypto.randomUUID(), timestamp, operator,
        skuId: row.skuId.trim().toUpperCase(), skuName: row.skuName.trim() || row.skuId.trim().toUpperCase(), brand: getRowBrand(row), barcode: row.barcode, location: cleanLocation, expiredDate: cleanEd,
        ...(row.productionCode ? { productionCode: row.productionCode } : {}),
        systemQty: row.qty, physicalQty: qty, difference: qty - row.qty,
        status: qty === row.qty ? 'MATCH' : qty > row.qty ? 'PLUS' : 'MINUS',
        notes: isBrandMode
          ? `DCC per Brand (${selectedBrand})${detachStockRef ? ' · Stok 0' : ''}`
          : mode === 'DCC'
            ? `DCC Harian${detachStockRef ? ' · Stok 0' : ''}`
            : 'Opname per Lokasi',
        stockCount: {
          sessionId,
          mode,
          state: 'PENDING',
          stockId: detachStockRef ? '' : row.id,
          warehouseId: warehouse,
          revision: detachStockRef ? null : (row.__wms_revision ?? null),
        },
      };
    });
    if (finding.trim() || !entries.length) records.push({
      id: crypto.randomUUID(), timestamp, operator, skuId: '', skuName: finding.trim() ? 'Temuan fisik' : 'Rak kosong', location: activeLocationLabel, expiredDate: '-',
      systemQty: 0, physicalQty: 0, difference: 0, status: 'MATCH', notes: finding.trim() || 'Rak diperiksa dan kosong',
      stockCount: {sessionId, mode, state:'PENDING', stockId:'', warehouseId:warehouse, revision:null},
    });
    const staged = {...completedRacks, [activeLocationLabel]: records};
    if (mode === 'OPNAME' && targetRacks.some(target => !staged[target])) {
      setCompletedRacks(staged);
      setCounts({});
      setRack('');
      setRackInput('');
      setEmptyChecked(false);
      setSelectedId('');
      setFinding('');
      setMessage('Rak tercatat di draf sesi. Lanjutkan ke rak berikutnya.');
      return;
    }
    if (await persist(mode === 'OPNAME' ? Object.values(staged).flat() : records)) {
      setCompletedRacks({});
      setSessionId(crypto.randomUUID());
      setCounts({});
      setAddedZeroRows([]);
      setEmptyChecked(false);
      setSelectedId('');
      setFinding('');
      setMessage('Hasil hitung terkirim untuk pemeriksaan supervisor.');
    }
  }

  const canCountNow = isBrandMode ? Boolean(selectedBrand) : Boolean(rack);

  return <section className="mx-auto grid max-w-6xl gap-5 p-3 sm:p-6">
    <h1 className="text-2xl font-bold">DCC &amp; Rekonsiliasi</h1>
    <div className="flex flex-wrap gap-2" role="group" aria-label="Jenis penghitungan">
      <button type="button" aria-pressed={activeSubTab === 'DCC'}
        className="rounded-lg border px-4 py-2 aria-pressed:bg-teal-700 aria-pressed:text-white"
        disabled={busy} onClick={() => setActiveSubTab('DCC')}>
        DCC per Brand
      </button>
      <button type="button" aria-pressed={activeSubTab === 'RECONCILE'}
        className="rounded-lg border px-4 py-2 aria-pressed:bg-teal-700 aria-pressed:text-white"
        disabled={busy} onClick={() => setActiveSubTab('RECONCILE')}>
        Rekonsiliasi
      </button>
    </div>

    {activeSubTab === 'RECONCILE' ? (
      <div className="grid gap-4">
        {reconcileSlot && (
          <div className="flex flex-wrap gap-2">
            <button type="button" aria-pressed={reconcileView === 'DCC_DIFF'}
              className="rounded-lg border px-3 py-1.5 text-sm aria-pressed:bg-teal-700 aria-pressed:text-white"
              onClick={() => setReconcileView('DCC_DIFF')}>
              Rekonsiliasi Hasil DCC
            </button>
            <button type="button" aria-pressed={reconcileView === 'ERP_WMS'}
              className="rounded-lg border px-3 py-1.5 text-sm aria-pressed:bg-teal-700 aria-pressed:text-white"
              onClick={() => setReconcileView('ERP_WMS')}>
              Rekonsiliasi ERP vs WMS
            </button>
          </div>
        )}

        {reconcileView === 'ERP_WMS' && reconcileSlot ? (
          reconcileSlot
        ) : (
          <div className="grid gap-4 rounded-xl border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">Rekonsiliasi Hasil DCC</h2>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <input type="date" aria-label="Filter tanggal rekonsiliasi" className="rounded border px-2 py-1.5"
                  value={reviewDate} onChange={event => setReviewDate(event.target.value)} />
                {reviewDate ? (
                  <button type="button" className="rounded border px-2.5 py-1.5 text-xs" onClick={() => setReviewDate('')}>Semua tanggal</button>
                ) : (
                  <button type="button" className="rounded border px-2.5 py-1.5 text-xs" onClick={() => setReviewDate(localDateKey())}>Hari ini</button>
                )}
                <select aria-label="Filter status rekonsiliasi" className="rounded border px-2 py-1.5"
                  value={reviewState} onChange={event => setReviewState(event.target.value as 'ALL' | 'PENDING' | 'RECOUNT' | 'APPROVED')}>
                  <option value="ALL">Semua status</option>
                  <option value="PENDING">Menunggu review</option>
                  <option value="RECOUNT">Hitung ulang</option>
                  <option value="APPROVED">Disetujui</option>
                </select>
                {!isViewer && (
                  <button type="button" disabled={!dccAuditRows.length} onClick={handleExportDccReconcile}
                    className="rounded bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
                    Export Excel (.xlsx)
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <div className="rounded-lg border p-3"><div className="text-xs opacity-70">Total Baris</div><div className="text-xl font-bold">{dccReconcileSummary.total}</div></div>
              <div className="rounded-lg border p-3"><div className="text-xs opacity-70">Match (0)</div><div className="text-xl font-bold text-emerald-600">{dccReconcileSummary.match}</div></div>
              <div className="rounded-lg border p-3"><div className="text-xs opacity-70">Selisih Plus (+)</div><div className="text-xl font-bold text-blue-600">{dccReconcileSummary.plus}</div></div>
              <div className="rounded-lg border p-3"><div className="text-xs opacity-70">Selisih Minus (-)</div><div className="text-xl font-bold text-rose-600">{dccReconcileSummary.minus}</div></div>
              <div className="rounded-lg border p-3"><div className="text-xs opacity-70">Net Selisih (Pcs)</div><div className="text-xl font-bold">{dccReconcileSummary.netDiff > 0 ? `+${dccReconcileSummary.netDiff}` : dccReconcileSummary.netDiff}</div></div>
            </div>

            {!dccAuditRows.length ? (
              <p className="text-sm opacity-75">Belum ada data DCC untuk filter tanggal/status ini.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b">
                      {['Tanggal', 'Operator', 'Rak', 'SKU', 'Nama Barang', 'ED', 'Sistem', 'Fisik', 'Selisih', 'Status'].map(h => (
                        <th key={h} className="p-2">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {dccAuditRows.map(r => (
                      <tr key={r.id} className="border-t">
                        <td className="p-2 whitespace-nowrap">{formatDateTimeId(r.timestamp)}</td>
                        <td className="p-2">{r.operator}</td>
                        <td className="p-2">{r.location}</td>
                        <td className="p-2 font-mono font-semibold">{r.skuId}</td>
                        <td className="p-2">{r.skuName}</td>
                        <td className="p-2 whitespace-nowrap">{r.expiredDate}{r.productionCode && <small className="block">PC {r.productionCode}</small>}</td>
                        <td className="p-2">{r.systemQty}</td>
                        <td className="p-2">{r.physicalQty}</td>
                        <td className={'p-2 font-bold ' + (r.difference > 0 ? 'text-blue-600' : r.difference < 0 ? 'text-rose-600' : 'text-emerald-600')}>
                          {r.difference > 0 ? `+${r.difference}` : r.difference}
                        </td>
                        <td className="p-2 text-xs">
                          {r.stockCount?.state === 'APPROVED' ? 'Disetujui' : r.stockCount?.state === 'RECOUNT' ? 'Hitung ulang' : 'Menunggu review'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    ) : <>

    <div className="grid gap-4 rounded-xl border p-4">
      <h2 className="text-lg font-semibold">
        {isBrandMode ? '1. Pilih Brand untuk DCC' : '1. Pilih atau scan rak'}
      </h2>
      {mode === 'OPNAME' && <div className="grid gap-2">
        <label className="grid gap-1">Cakupan sesi (opsional)
          <input className="rounded border p-2" value={scopeInput}
            placeholder="Contoh: RAK-B01, RAK-B02, RAK-B03"
            disabled={busy || hasStagedRacks || Boolean(rack)}
            onChange={event => setScopeInput(event.target.value)} />
        </label>
        {targetRacks.length > 0 && <p role="status">{Object.keys(completedRacks).length} dari {targetRacks.length} rak selesai</p>}
      </div>}

      <div className="flex flex-wrap items-center gap-4">
        <label>Gudang <select className="rounded border p-2" value={warehouse} disabled={busy || hasStagedRacks || Object.keys(counts).length > 0}
          onChange={event => { setWarehouse(event.target.value); setRack(''); setSelectedBrand(''); setEmptyChecked(false); }}>
          {warehouses.map(id => <option key={id}>{id}</option>)}
        </select></label>

        {mode === 'DCC' && <label className="inline-flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={includeZeroStock} onChange={event => setIncludeZeroStock(event.target.checked)} />
          Sertakan barang stok 0
        </label>}
      </div>

      {isBrandMode ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="grid gap-2">
            <label className="grid gap-1">Pilih Brand
              <select aria-label="Pilih Brand" className="rounded border p-2" value={addingNewBrand ? '__NEW_BRAND__' : selectedBrand}
                disabled={busy} onChange={event => handleSelectBrand(event.target.value)}>
                <option value="">-- Pilih Brand --</option>
                <option value="__NEW_BRAND__">+ Tambah Brand Baru...</option>
                {brands.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
            {addingNewBrand && (
              <div className="flex flex-wrap gap-2">
                <input
                  aria-label="Nama Brand Baru"
                  className="min-w-0 flex-1 rounded border p-2 text-sm"
                  placeholder="Ketik nama brand baru..."
                  value={newBrandInput}
                  onChange={e => setNewBrandInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleConfirmNewBrand(); } }}
                />
                <button type="button" onClick={handleConfirmNewBrand} className="rounded bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white">
                  Pakai Brand
                </button>
                <button type="button" onClick={() => setAddingNewBrand(false)} className="rounded border px-3 py-1.5 text-sm">
                  Batal
                </button>
              </div>
            )}
          </div>
          <label className="grid gap-1">Lokasi rak default untuk stok 0 (opsional)
            <input className="rounded border p-2" value={rack} placeholder="Contoh: RAK-A01 atau UMUM"
              onChange={event => setRack(event.target.value.toUpperCase())} />
          </label>
        </div>
      ) : (
        <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); openRack(rackInput); }}>
          <input aria-label="Kode rak" data-wms-scan="submit" className="min-w-0 flex-1 rounded border p-2" placeholder="Kode rak, mis. RAK-B02"
            value={rackInput} onChange={event => setRackInput(event.target.value)} />
          <button className="rounded border px-3" type="submit" disabled={busy}>Buka rak</button>
          <button className="rounded bg-teal-700 px-3 py-2 text-white" type="button" disabled={busy} onClick={() => setScanner('rack')}>Scan rak</button>
        </form>
      )}

      {canCountNow && <>
        <h2 className="text-lg font-semibold">
          {isBrandMode ? `2. Scan atau pilih barang Brand ${selectedBrand}` : `2. Scan barang di ${rack}`}
        </h2>
        <div className="flex flex-wrap gap-2">
          <input aria-label="Barcode atau SKU" data-wms-scan="field" value={barcode} className="min-w-0 flex-1 rounded border p-2"
            onChange={event => { setBarcode(event.target.value); setSelectedId(''); }} placeholder="Barcode, SKU, atau nama barang" />
          <button className="rounded bg-teal-700 px-3 py-2 text-white" type="button" onClick={() => setScanner('product')}>Scan barcode</button>
        </div>
        {matching.length > 0 && <label>Barang dan ED
          <select className="block w-full rounded border p-2" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
            <option value="">Pilih barang dan ED</option>
            {matching.map(row => (
              <option key={row.id} value={row.id}>
                {row.skuId} · {row.skuName} · {row.expiredDate}{row.productionCode ? ` · PC ${row.productionCode}` : ''} · {row.location}{row.qty === 0 ? ' [Stok 0]' : ''}{counts[row.id] ? ' ✓' : ''}
              </option>
            ))}
          </select>
        </label>}
        {!matching.length && <p>{rows.length ? 'Barcode atau SKU tidak ditemukan.' : (isBrandMode ? 'Belum ada barang untuk brand ini.' : 'Belum ada stok tercatat di rak ini.')}</p>}

        {isBrandMode && (
          <div className="grid gap-2">
            <div>
              <button
                type="button"
                className="rounded-lg border border-teal-700/50 px-3 py-1.5 text-sm font-semibold text-teal-700 hover:bg-teal-700/10"
                onClick={() => setShowNewItemForm(prev => !prev)}
              >
                {showNewItemForm ? 'Tutup form barang baru' : '+ Barang Baru (Belum di Katalog)'}
              </button>
            </div>
            {showNewItemForm && (
              <div className="grid gap-2 rounded-lg border border-dashed p-3 sm:grid-cols-2">
                <label className="grid gap-1 text-sm">
                  Barcode (opsional)
                  <input className="rounded border p-2" placeholder="Scan / ketik barcode" value={newItemBarcode} onChange={e => setNewItemBarcode(e.target.value)} />
                </label>
                <label className="grid gap-1 text-sm">
                  SKU ID *
                  <input className="rounded border p-2 uppercase" placeholder="Mis. ANU-001" value={newItemSku} onChange={e => setNewItemSku(e.target.value.toUpperCase())} />
                </label>
                <label className="grid gap-1 text-sm sm:col-span-2">
                  Nama Barang *
                  <input className="rounded border p-2" placeholder="Nama lengkap produk" value={newItemName} onChange={e => setNewItemName(e.target.value)} />
                </label>
                <label className="grid gap-1 text-sm">
                  Lokasi Rak
                  <input className="rounded border p-2 uppercase" placeholder={rack || 'UMUM'} value={newItemLoc} onChange={e => setNewItemLoc(e.target.value.toUpperCase())} />
                </label>
                <label className="grid gap-1 text-sm">
                  ED Barang (kosongkan jika NO EXP)
                  <input
                    type="date"
                    aria-label="ED barang baru"
                    className="rounded border p-2"
                    value={dmyToIsoInput(newItemEd)}
                    onChange={e => setNewItemEd(isoInputToDmy(e.target.value))}
                  />
                </label>
                <label className="grid gap-1 text-sm">
                  Kode Produksi (opsional)
                  <input className="rounded border p-2 uppercase" maxLength={64} placeholder="Kosongkan jika tidak ada" value={newItemPc} onChange={e => setNewItemPc(e.target.value.toUpperCase())} />
                </label>
                <label className="grid gap-1 text-sm">
                  Qty Fisik (pcs) *
                  <input type="number" min={0} step={1} className="rounded border p-2" value={newItemQty} onChange={e => setNewItemQty(e.target.value)} />
                </label>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={handleAddNewUncatalogedItem}
                    className="w-full rounded bg-teal-700 px-3 py-2 text-sm font-semibold text-white"
                  >
                    Tambahkan ke Draf Hitung
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {mode === 'DCC' && !isBrandMode && includeZeroStock && catalog.length > 0 && (
          <div className="grid gap-2 rounded-lg border border-dashed p-3">
            <span className="text-sm font-semibold">+ Tambah barang stok 0 dari Katalog ke DCC rak {rack}</span>
            <div className="flex flex-wrap gap-2">
              <input aria-label="Cari katalog stok 0" className="min-w-0 flex-1 rounded border p-2 text-sm"
                placeholder="Cari SKU, barcode, nama, atau brand..." value={zeroAddSearch}
                onChange={event => setZeroAddSearch(event.target.value)} />
              <input type="date" aria-label="ED stok 0" className="w-40 rounded border p-2 text-sm"
                value={dmyToIsoInput(zeroAddEd)}
                onChange={event => setZeroAddEd(isoInputToDmy(event.target.value))} />
            </div>
            {catalogZeroCandidates.length > 0 && (
              <div className="grid gap-1">
                {catalogZeroCandidates.map(cat => (
                  <button key={cat.skuId} type="button" onClick={() => handleAddZeroCatalogItem(cat)}
                    className="flex items-center justify-between rounded border px-3 py-1.5 text-left text-sm hover:bg-teal-700/10">
                    <span><strong>{cat.skuId}</strong> · {cat.skuName} <small>({normalizeBrand(cat.brand)})</small></span>
                    <span className="text-xs font-semibold text-teal-600">+ Tambah (Stok 0)</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {selected && <div className="grid gap-3">
          <label className="grid gap-1">3. Qty fisik (pcs) {selected.qty === 0 && <small>(Stok sistem: 0)</small>}
            <input key={selected.id} type="number" inputMode="numeric" min={0} step={1} className="w-full rounded border p-3 text-xl"
              placeholder="Belum dihitung" value={counts[selected.id]?.qty ?? ''}
              onChange={event => {
                const value = event.target.value;
                setCounts(previous => {
                  const next = {...previous};
                  if (value === '') delete next[selected.id];
                  else if (Number.isSafeInteger(Number(value)) && Number(value) >= 0) next[selected.id] = {
                    qty: Number(value), row: previous[selected.id]?.row ?? selected,
                  };
                  return next;
                });
              }} />
          </label>
          {selected.qty === 0 && (counts[selected.id]?.qty ?? 0) > 0 && (
            <div className="grid gap-2 rounded-lg border border-teal-700/40 bg-teal-950/10 p-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm font-medium">
                Lokasi rak ditemukan
                <input
                  aria-label="Lokasi rak ditemukan"
                  className="rounded border p-2 uppercase"
                  placeholder="Contoh: RAK-A01"
                  value={counts[selected.id]?.row.location || ''}
                  onChange={event => {
                    const nextLoc = event.target.value.toUpperCase();
                    setCounts(previous => {
                      const entry = previous[selected.id];
                      if (!entry) return previous;
                      return { ...previous, [selected.id]: { ...entry, row: { ...entry.row, location: nextLoc } } };
                    });
                  }}
                />
              </label>
              <label className="grid gap-1 text-sm font-medium">
                ED barang ditemukan (kosong = NO EXP)
                <input
                  type="date"
                  aria-label="ED barang ditemukan"
                  className="rounded border p-2"
                  value={dmyToIsoInput(counts[selected.id]?.row.expiredDate)}
                  onChange={event => {
                    const nextEd = isoInputToDmy(event.target.value);
                    setCounts(previous => {
                      const entry = previous[selected.id];
                      if (!entry) return previous;
                      return { ...previous, [selected.id]: { ...entry, row: { ...entry.row, expiredDate: nextEd } } };
                    });
                  }}
                />
              </label>
            </div>
          )}
        </div>}
        {mode === 'OPNAME' && !rows.length && <label><input type="checkbox" checked={emptyChecked} onChange={event => setEmptyChecked(event.target.checked)} /> Rak sudah diperiksa dan kosong</label>}
        <label className="grid gap-1">Temuan fisik
          <textarea className="rounded border p-2" value={finding} maxLength={500}
            onChange={event => { setFinding(event.target.value); if (event.target.value.trim()) setEmptyChecked(false); }}
            placeholder="Catat SKU, ED, qty, dan kondisi barang yang belum tercatat atau salah rak" />
        </label>
        <p>{Object.keys(counts).length} dari {rows.length} baris dihitung</p>
        {!isViewer && (
          <button className="rounded bg-teal-700 px-4 py-3 font-semibold text-white disabled:opacity-50" disabled={busy || (!Object.keys(counts).length && !emptyChecked && !finding.trim())}
            onClick={() => void submit()}>Kirim hasil hitung</button>
        )}
      </>}
      {message && <p role="status">{message}</p>}
    </div>
    {(canReview || isViewer || [...sessions.values()].some(records => records[0].operator === user?.fullName)) && (() => {
      const visibleSessions = [...sessions]
        .filter(([, records]) => canReview || isViewer || records[0].operator === user?.fullName)
        .filter(([, records]) => !reviewDate || recordDateKey(records[0].timestamp) === reviewDate)
        .filter(([, records]) => reviewState === 'ALL' || records[0].stockCount?.state === reviewState)
        .sort(([, a], [, b]) => Date.parse(b[0].timestamp || '') - Date.parse(a[0].timestamp || ''));
      const isAdministrator = user?.role === 'Administrator';
      return <section className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Review hasil hitung</h2>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input
            type="date"
            aria-label="Filter tanggal review"
            className="rounded border px-2 py-1.5"
            value={reviewDate}
            onChange={event => setReviewDate(event.target.value)}
          />
          {reviewDate && (
            <button type="button" className="rounded border px-2.5 py-1.5 text-xs" onClick={() => setReviewDate('')}>
              Semua tanggal
            </button>
          )}
          {!reviewDate && (
            <button type="button" className="rounded border px-2.5 py-1.5 text-xs" onClick={() => setReviewDate(localDateKey())}>
              Hari ini
            </button>
          )}
          <select
            aria-label="Filter status review"
            className="rounded border px-2 py-1.5"
            value={reviewState}
            onChange={event => setReviewState(event.target.value as 'ALL' | 'PENDING' | 'RECOUNT' | 'APPROVED')}
          >
            <option value="ALL">Semua status</option>
            <option value="PENDING">Menunggu review</option>
            <option value="RECOUNT">Hitung ulang</option>
            <option value="APPROVED">Disetujui</option>
          </select>
        </div>
      </div>
      {!visibleSessions.length && <p>Belum ada hasil hitung untuk filter ini.</p>}
      {visibleSessions.map(([id, records]) => <article key={id} className="grid gap-2 rounded-xl border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">
            {[...new Set(records.map(record => record.location))].join(', ')} · {records[0].operator} · {formatDateTimeId(records[0].timestamp)} · {records[0].stockCount?.state === 'PENDING' ? 'Menunggu review' : records[0].stockCount?.state === 'RECOUNT' ? 'Hitung ulang' : 'Disetujui'}
          </h3>
          {isAdministrator && onDeleteSession && (
            <button
              type="button"
              disabled={busy}
              className="rounded border border-rose-500/40 px-2.5 py-1 text-xs text-rose-600 hover:bg-rose-500/10"
              onClick={async () => {
                if (!window.confirm('Hapus riwayat sesi DCC ini? (Saldo stok di Inventory tidak berubah.)')) return;
                setBusy(true);
                try {
                  const ok = await onDeleteSession(records.map(r => r.id));
                  if (ok) setMessage('Riwayat sesi DCC berhasil dihapus.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              Hapus riwayat
            </button>
          )}
        </div>
        <div className="overflow-x-auto"><table className="w-full text-left">
          <thead><tr>{['Rak', 'SKU', 'ED', 'Sistem', 'Fisik', 'Selisih'].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead>
          <tbody>{records.map(record => <tr key={record.id} className="border-t">
            <td className="p-2">{record.location}</td><td className="p-2">{record.skuId || record.skuName}{!record.skuId && <small className="block">{record.notes}</small>}</td><td className="p-2">{record.expiredDate}{record.productionCode && <small className="block">PC {record.productionCode}</small>}</td>
            <td className="p-2">{record.systemQty}</td><td className="p-2">{record.physicalQty}</td><td className="p-2">{record.difference}</td>
          </tr>)}</tbody>
        </table></div>
        {canReview && records.every(record => record.stockCount?.state === 'PENDING') && <div className="flex flex-wrap gap-2">
          <button className="rounded border px-3 py-2" disabled={busy} onClick={() => void persist(records.map(record => ({
            ...record, stockCount: {...record.stockCount!, state:'RECOUNT'},
          })))}>Hitung ulang</button>
          <button className="rounded bg-teal-700 px-3 py-2 text-white" disabled={busy} onClick={() => void persist(records, true)}>Setujui hasil</button>
        </div>}
      </article>)}
    </section>;
    })()}
    </>}
    {scanner && <BarcodeScannerModal isOpen stock={stock} onClose={() => setScanner(null)}
      title={scanner === 'rack' ? 'Scan barcode rak' : 'Scan barcode produk'}
      onScanSuccess={value => {
        const clean = value.trim();
        if (scanner === 'rack') {
          setRackInput(clean);
          openRack(clean);
        } else {
          setBarcode(clean);
          const hits = rows.filter(row => rowMatchesQuery(row, clean));
          if (hits.length === 1) {
            setSelectedId(hits[0].id);
            setMessage(`Barcode terbaca: ${hits[0].skuId} · ${hits[0].skuName}. Silakan input Qty fisik.`);
          } else if (hits.length > 1) {
            setSelectedId('');
            setMessage(`Ditemukan ${hits.length} baris ED untuk "${clean}". Pilih ED di daftar Barang dan ED.`);
          } else {
            setSelectedId('');
            const upper = clean.toUpperCase();
            const mappedSku = findSkuId(upper).toUpperCase();
            const otherStock = warehouseStock.find(r => {
              const catBc = catalogBySku.get(r.skuId.trim().toUpperCase())?.barcode;
              return (
                r.skuId.toUpperCase() === mappedSku ||
                [r.barcode, catBc, r.skuId, getBarcodeForSku(r.skuId)].some(v => v?.toUpperCase() === upper)
              );
            });
            const otherCat = !otherStock
              ? catalog.find(c => {
                  const sku = (c.skuId || c.sku || '').trim().toUpperCase();
                  return (
                    sku === mappedSku ||
                    [c.barcode, sku, getBarcodeForSku(sku)].some(v => v?.toUpperCase() === upper)
                  );
                })
              : undefined;
            if (isBrandMode && (otherStock || otherCat)) {
              const foundBrand = otherStock ? getRowBrand(otherStock) : normalizeBrand(otherCat?.brand);
              const foundSku = otherStock ? otherStock.skuId : (otherCat?.skuId || otherCat?.sku || '');
              setMessage(`Barcode "${clean}" ditemukan di Brand ${foundBrand} (${foundSku}). Ganti pilihan Brand ke "${foundBrand}" untuk menghitungnya.`);
            } else {
              setMessage(`Barcode "${clean}" belum ditemukan di daftar ini.`);
            }
          }
        }
        setScanner(null);
      }} />}
  </section>;
}
