export interface StockItem {
  __wms_revision?: number;
  __wms_revision_document_id?: string;
  __wms_source_ids?: string[];
  __wms_source_revisions?: Record<string, number>;
  id: string; // unique combination of SKU, Location, and Expired Date
  skuId: string;
  skuName: string;
  brand?: string;
  barcode?: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  location: string;
  qty: number;
  totalQtySku: number; // total quantity across all locations
  qtyCtnSize: number; // Qty/CTN
  qtyCtn: number; // Qty CTN
  qtyInnerSize: number; // Qty Inner/PCS
  qtyInner: number; // Qty Inner
  qtyLoose: number; // Qty Loose
  status: 'AMAN' | 'Under 24Month' | 'Under 18 Month' | 'Under 6 Month' | 'Under 3 Month' | 'Near ED' | 'Damage' | 'Expired' | string;
  warehouseId?: string; // ID / Code of warehouse e.g. WH-CENTRAL, WH-SUB-SBY
  warehouseName?: string; // Display name of warehouse
}

export type StockItemInput = Omit<
  StockItem,
  'totalQtySku' | 'qtyCtnSize' | 'qtyCtn' | 'qtyInnerSize' | 'qtyInner' | 'qtyLoose' | 'status'
> & {
  totalQtySku?: number | null;
  qtyCtnSize?: number | null;
  qtyCtn?: number | null;
  qtyInnerSize?: number | null;
  qtyInner?: number | null;
  qtyLoose?: number | null;
  status?: StockItem['status'] | null;
};

export interface OutboundItem {
  packingBoxes?: Array<{ boxNumber: string; qty: number }>;
  /** No invoice diisi packer saat packing B2B; ikut tercetak di resi box. */
  invoiceNumber?: string;
  /** Total carton order ini (diisi packer), untuk label "CTN 1 FROM 5". */
  cartonTotal?: number;
  createdBy?: string;
  createdById?: string;
  createdAt?: string;
  pickedBy?: string;
  pickedById?: string;
  sortedBy?: string;
  sortedById?: string;
  sortedAt?: string;
  packedBy?: string;
  packedById?: string;
  completedAt?: string;
  packedAt?: string;
  id: string;
  referenceNumber: string;
  skuId: string;
  skuName: string;
  brand?: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  qty: number;
  location: string;
  timestamp: string;
  scanned: boolean; // barcode verified
  status: 'Pending' | 'Completed' | 'Cancelled';
  notes?: string;
  orderNumber?: string;
  noPo?: string;
  customerName?: string;
  customerAddress?: string;
  customerPhone?: string;
  picked?: boolean; // picking verification complete
  isPicked?: boolean; // picking verification complete alias
  pickedAt?: string;
  stockDeducted?: boolean; // indicates whether stock has been deducted from racks
  pickingBy?: string; // name of user currently picking this order
  pickingStartedAt?: string; // ISO timestamp
  packingBy?: string; // name of user currently packing this order
  packingStartedAt?: string; // ISO timestamp
  batchNumber?: string; // Batch number assignment
  basketNumber?: string; // Picking and packing basket assignment
  masterBasketNumber?: string; // Preserved picking master basket across sorting/packing
  shipped?: boolean; // Whether the item/batch is shipped
  shippedAt?: string;
  shippedBy?: string;
  manifestId?: string;
  issueReportedAt?: string;
  issueReportedBy?: string;
  issueStage?: 'Picking' | 'Sortir' | 'Packing';
  issueType?: 'Stok Kurang' | 'Barang Rusak' | 'Barcode Bermasalah' | 'Lainnya';
  issueNotes?: string;
  issueResolvedAt?: string;
  issueResolvedBy?: string;
  centralWmsDeducted?: boolean; // Whether stock has been deducted from Central WMS
  centralWmsDeductedAt?: string;
  warehouseId?: string;
  warehouseName?: string;
  outboundType?: 'quick' | 'standard' | 'bulk';
  isQuickOutbound?: boolean;
  orderType?: OrderType;
  orderSource?: string;
  orderTypeAssignedAt?: string;
  orderTypeAssignedBy?: string;
  /** Bundle SKU this component line was expanded from. */
  bundleSkuId?: string;
  /** Number of bundles ordered on the original line. */
  bundleQty?: number;
  /** Set when the order is a Transfer Cabang moved through Picking/Packing B2B (not a sale). */
  branchTransferId?: string;
  branchTransferDestination?: string;
  /** Disalin server dari Master Distributor/Logistik saat order dibuat. */
  distributorId?: string;
  logisticId?: string;
  logisticName?: string;
  logisticSlaDays?: number;
  resiNumber?: string;
  /** Waktu mulai picking/packing dari jam server; tidak hilang setelah selesai. */
  pickStartAt?: string;
  packStartAt?: string;
  /** Tanggal diterima customer, YYYY-MM-DD (WIB). */
  deliveredDate?: string;
  deliveredTo?: string;
  deliveredBy?: string;
}

export type BranchOperationType = 'B2B' | 'ONLINE' | 'HYBRID';
export type OrderType = 'B2B' | 'ONLINE' | 'UNASSIGNED';
export type ChannelOperationType = 'B2B' | 'ONLINE';

export interface BranchConfig {
  id: string;
  name: string;
  operationType: BranchOperationType;
}

export interface DccLog {
  id: string;
  timestamp: string;
  type: 'INBOUND' | 'OUTBOUND' | 'TRANSFER' | 'ADJUSTMENT' | 'TRANSFER_IN' | 'TRANSFER_OUT';
  skuId: string;
  skuName: string;
  locationFrom: string;
  locationTo: string;
  qty: number;
  description: string;
  user: string;
  expiredDate?: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  warehouseId?: string;
  warehouseName?: string;
  targetWarehouseId?: string;
  targetWarehouseName?: string;
}

export interface LocationDetail {
  name: string;
  zone: string;
  itemsCount: number;
  totalQty: number;
}

export interface UserAccount {
  branch_id?: string;
  id?: string;
  email?: string;
  is_active?: boolean;
  username: string;
  password?: string;
  role: string;
  fullName: string;
}

export interface PhysicalAuditItem {
  id: string;
  timestamp: string;
  skuId: string;
  skuName: string;
  location: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  systemQty: number;
  physicalQty: number;
  difference: number; // physicalQty - systemQty
  status: 'MATCH' | 'PLUS' | 'MINUS';
  operator: string;
  notes: string;
  brand?: string;
  barcode?: string;
  isAdjusted?: boolean;
  countOperatorId?: string;
  itemCount?: {
    barcode: string;
    brand: string;
    reason: 'GOOD' | 'DAMAGE';
    box: string;
    warehouseId: string;
    state: 'RECORDED' | 'PENDING' | 'RECONCILED';
    reviewedAt?: string;
    reviewedBy?: string;
    reviewedSkuId?: string;
    reviewNote?: string;
  };
  stockCount?: {
    sessionId: string;
    mode: 'DCC' | 'OPNAME';
    state: 'PENDING' | 'RECOUNT' | 'APPROVED';
    stockId: string;
    warehouseId: string;
    revision: number | null;
  };
}

export interface CatalogItem {
  sellingPrice?: number | null;
  id: string; // SKU ID
  skuId: string;
  skuName: string;
  sku?: string;
  name?: string;
  brand?: string;
  barcode?: string;
  qtyCtnSize: number;
  qtyInnerSize: number;
  /** Reorder point in pcs; alert when free stock drops below it. */
  minStock?: number | null;
  /** Virtual bundle: ordering 1 of this SKU picks these components instead. */
  bundleComponents?: Array<{ skuId: string; qty: number }> | null;
}

export interface ReturnItem {
  id: string;
  caseId?: string;
  returnNumber?: string;
  branchId?: string;
  timestamp: string;
  skuId: string;
  skuName: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  qty: number;
  customerName: string;
  batchNumber: string;
  reason?: string;
  location: string;
  operator: string;
  status: 'DRAFT' | 'AWAITING_VIDEO' | 'QC_PENDING' | 'QC_ACCEPTED' | 'QC_REJECTED' | 'TRANSIT' | 'KARANTINA' | 'RESTOCKED' | 'CLOSED' | 'PROCESSED' | string;
  claimedCondition?: 'BAGUS' | 'RUSAK';
  qtyCtnSize?: number;
  qtyInnerSize?: number;
  evidenceStatus?: 'MISSING' | 'UPLOADING' | 'READY' | 'FAILED';
  evidenceUrl?: string;
  evidenceFileId?: string;
  evidenceFileName?: string;
  evidenceMimeType?: string;
  evidenceSize?: number;
  evidenceChecksum?: string | null;
  evidenceUploadStartedAt?: string;
  evidenceUploadedAt?: string;
  evidenceUploadedBy?: string;
  evidenceUploadedById?: string;
  evidenceDeletedAt?: string;
  evidenceDeletedBy?: string;
  evidenceDeleteReason?: string;
  qcDecision?: 'ACCEPT' | 'QUARANTINE' | 'REJECT';
  qcNotes?: string;
  qcBy?: string;
  qcById?: string;
  qcAt?: string;
  stockPostedAt?: string;
}

export interface InboundReceiptItem {
  id: string;
  poNumber: string;
  supplierName: string;
  customerName?: string;
  skuId: string;
  skuName: string;
  brand?: string;
  barcode?: string;
  uom?: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  expectedQty?: number;
  actualQty?: number;
  acceptedQty?: number;
  receivedQty: number;
  damageQty?: number;
  discrepancy?: number;
  boxCount?: number;
  boxNumber?: string;
  remarks?: string;
  targetLocation: string;
  damageLocation?: string;
  status: 'OUTSTANDING' | 'RECEIVED' | 'PUTAWAY' | 'QC_HOLD';
  receivedDate: string;
  docDate?: string;
  operator: string;
  notes?: string | null;
  batchNumber?: string | null;
  grnNo?: string;
  grnDate?: string;
  vehicleNo?: string;
  vehicleType?: string;
  receivedBy?: string;
  checkedBy?: string;
  approvedBy?: string;
  checkedAt?: string;
  putawayAt?: string;
  putawayBy?: string;
  lineOrder?: number;
  sourceItemId?: string;
  damagePutawayDone?: boolean;
  partialPartNumber?: number;
  isPartialReceipt?: boolean;
  parentGrnNo?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function hasOptionalStringFields(record: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((field) => record[field] === undefined || typeof record[field] === 'string');
}

function hasNullableOptionalStringFields(record: Record<string, unknown>, fields: string[]): boolean {
  return fields.every((field) => record[field] == null || typeof record[field] === 'string');
}

function isOptionalNonNegativeInteger(value: unknown): boolean {
  return value == null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

function isOptionalPositiveInteger(value: unknown): boolean {
  return value == null || (typeof value === 'number' && Number.isSafeInteger(value) && value > 0);
}

export function isStockItem(value: unknown): value is StockItemInput {
  if (!isRecord(value)) return false;

  const identityFields = ['id', 'skuId', 'skuName', 'expiredDate', 'location'];
  return identityFields.every((field) => typeof value[field] === 'string' && value[field].trim().length > 0)
    && Number.isSafeInteger(value.qty) && typeof value.qty === 'number' && value.qty >= 0
    && isOptionalNonNegativeInteger(value.totalQtySku)
    && isOptionalPositiveInteger(value.qtyCtnSize)
    && isOptionalNonNegativeInteger(value.qtyCtn)
    && isOptionalPositiveInteger(value.qtyInnerSize)
    && isOptionalNonNegativeInteger(value.qtyInner)
    && isOptionalNonNegativeInteger(value.qtyLoose)
    && (value.status == null || typeof value.status === 'string')
    && (value.__wms_revision === undefined || (Number.isSafeInteger(value.__wms_revision) && typeof value.__wms_revision === 'number' && value.__wms_revision >= 0))
    && hasOptionalStringFields(value, ['brand', 'barcode', 'warehouseId', 'warehouseName', 'productionCode']);
}

export function isInboundReceiptItem(value: unknown): value is InboundReceiptItem {
  if (!isRecord(value)) return false;

  const stringFields = ['id', 'poNumber', 'supplierName', 'skuId', 'skuName', 'expiredDate', 'targetLocation', 'receivedDate', 'operator'];
  return stringFields.every((field) => typeof value[field] === 'string')
    && isFiniteNumber(value.receivedQty)
    && (value.status === 'OUTSTANDING' || value.status === 'RECEIVED' || value.status === 'PUTAWAY' || value.status === 'QC_HOLD')
    && hasNullableOptionalStringFields(value, ['notes', 'batchNumber', 'productionCode']);
}

export type BatchShippingStatus = 'BELUM_TERKIRIM' | 'DALAM_PENGIRIMAN' | 'SUDAH_TERKIRIM';
export type CentralWmsStatus = 'BELUM_TERPOTONG' | 'SUDAH_TERPOTONG';

export interface BatchItemDetail {
  skuId: string;
  skuName: string;
  qty: number;
  location?: string;
  expiredDate?: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  orderNumber?: string;
  referenceNumber?: string;
}

export interface BatchRecord {
  id: string; // Unique ID (usually normalized batch number)
  batchNumber: string; // e.g., BATCH-20261009-01, OUT-BULK-20261009-123
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp

  // 1. Status Pengiriman (Barang sudah terkirim atau belum)
  shippingStatus: BatchShippingStatus;
  shippedAt?: string;
  shippedBy?: string;
  courierName?: string; // J&T, SiCepat, Lalamove, Truk Internal, dll.
  trackingNumber?: string; // No Resi / Surat Jalan / DO
  driverName?: string;
  vehiclePlate?: string; // Nomor Plat Kendaraan

  // 2. Status Pemotongan Stok WMS Pusat (Stok sudah terpotong dari WMS pusat atau belum)
  centralWmsStatus: CentralWmsStatus;
  centralWmsDeductedAt?: string;
  centralWmsDeductedBy?: string;
  centralWmsDocNumber?: string; // No Dokumen / SAP / No Transaksi WMS Pusat
  centralWmsNotes?: string;

  // Metadata agregat
  customerName?: string;
  destination?: string;
  totalSkus: number;
  totalPcs: number;
  notes?: string;
  createdBy?: string;
  orderNumber?: string;
  sourceReference?: string; // Reference Number / Order Number
  items?: BatchItemDetail[];
}

export interface ActiveDevice {
  deviceId: string;
  deviceType: 'desktop' | 'mobile' | 'tablet';
  deviceModel: string;
  browser: string;
  os: string;
  screenResolution: string;
  username: string;
  role: string;
  fullName: string;
  currentTab: string;
  lastActive: string;
  onlineStatus: 'online' | 'offline' | 'idle';
}

export type WarehouseType = 'CENTRAL' | 'SUB_BRANCH' | 'TRANSIT' | 'RETAIL' | 'QUARANTINE';
export type WarehouseStatus = 'ACTIVE' | 'INACTIVE';

export type PickingRoutePattern = 'TRUEBLUE_DC' | 'LINEAR_ASC' | 'S_SHAPE_SNAKE' | 'CUSTOM';

export interface WarehousePickingRouteConfig {
  pattern: PickingRoutePattern;
  aisleSequence?: string[]; // Urutan lorong/rak, misal: ['E', 'F', 'D', 'DISPLAY'] atau ['A', 'B', 'C', 'D']
  customRules?: string; // Deskripsi alur
  specialAreas?: string[]; // Area khusus, misal: ['DISPLAY', 'MEZZANINE', 'STAGE']
}

export interface Warehouse {
  id: string; // e.g., 'WH-CENTRAL', 'WH-SUB-SBY', 'WH-SUB-BDG'
  code: string; // e.g., 'WH-CENTRAL'
  name: string; // e.g., 'Gudang Pusat (Jakarta)'
  type: WarehouseType;
  address: string;
  city: string;
  picName: string; // Penanggung Jawab / Kepala Gudang
  picPhone: string;
  capacityCbm?: number; // Kapasitas (m³)
  status: WarehouseStatus;
  isCentral?: boolean; // True untuk Gudang Utama
  isMain?: boolean;
  notes?: string;
  pickingRouteConfig?: WarehousePickingRouteConfig; // Alur rute picking per warehouse
  createdAt: string;
  updatedAt?: string;
}

export interface InterWarehouseTransferItem {
  skuId: string;
  skuName: string;
  expiredDate: string;
  productionCode?: string; // optional kode produksi (lot), part of stock identity like expiredDate
  sourceLocation: string;
  targetLocation?: string;
  sourceStockId?: string;
  qty: number;
  qtyCtn?: number;
  qtyInner?: number;
  qtyLoose?: number;
}

export interface InterWarehouseTransfer {
  id: string; // e.g., 'TRF-20261025-001'
  transferNumber: string;
  suratJalanNumber: string; // e.g., 'SJ-MUTASI-20261025-01'
  sourceWarehouseId: string;
  sourceWarehouseName: string;
  targetWarehouseId: string;
  targetWarehouseName: string;
  status: 'PENDING' | 'IN_TRANSIT' | 'RECEIVED' | 'COMPLETED' | 'CANCELLED';
  items: InterWarehouseTransferItem[];
  totalSkus: number;
  totalQty: number;
  courierName?: string;
  vehiclePlate?: string;
  driverName?: string;
  driverPhone?: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
  dispatchedAt?: string;
  dispatchedBy?: string;
  receivedAt?: string;
  receivedBy?: string;
}
