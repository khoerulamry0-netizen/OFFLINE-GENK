import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseInboundPdfLines } from '../src/utils/inboundPdfParser.ts';
import { findStockIndex, getCanonicalStockId, normalizeDateToDmy } from '../src/utils/calculations.ts';
import {
  calcGrnRowMetrics,
  calcGrnSummary,
  extractReceiptRowMetrics,
  formatGrnIndonesianDate,
  generateGrnNumber,
  normalizeCustomerShortLabel,
  splitGrnRow,
  buildGrnDocumentsFromHistory,
  findCatalogBarcodeConflict,
  planCatalogBarcodeUpdates,
  extractIsoDate,
  resolveInboundItemDateIso,
  isInboundDateInRange,
  selectInboundHistoryExportItems,
  buildInboundHistoryExportRows,
  buildInboundHistoryExportFilename,
  INBOUND_HISTORY_EXPORT_COL_WIDTHS,
  UNRECEIVED_REMARK,
  computeNextInboundPartNumber,
  summarizeDnPartialProgress,
  planPartialInboundBackorder,
} from '../src/utils/inboundGrn.ts';

test('Delivery Note PDF extracts customerName, supplierName, batchNumber, brand, and exact product names', () => {
  const lines = [
    'Delivery Note',
    'BPC-Batch264',
    'Informasi Penjual Informasi Pembeli',
    'Penjual PT Pillar Brite Care Pembeli PT. Baskit Technology Aplikasi',
    'Purchase ID PO-GTSO-0355 Tanggal Pembelian 26/11/2026',
    'DELIVERY NOTE',
    'Informasi Produk Qty',
    'Buttered Lanosalve Bubble Gum 10gr 10',
    'Fss Premium Round Cotton Pads 100S 1,379',
    '1,819',
  ];
  const res = parseInboundPdfLines(lines, [], 'OUTSTANDING_REMAINING');
  assert.equal(res.docType, 'DELIVERY_NOTE');
  assert.equal(res.poNumber, 'PO-GTSO-0355');
  assert.equal(res.batchNumber, 'BPC-Batch264');
  assert.equal(res.supplierName, 'PT Pillar Brite Care');
  assert.equal(res.customerName, 'PT. Baskit Technology Aplikasi');
  assert.equal(normalizeCustomerShortLabel(res.customerName), 'BASKIT');
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].brand, 'BUTTERED');
  assert.equal(res.items[0].itemName, 'Buttered Lanosalve Bubble Gum 10gr');
  assert.equal(res.items[0].uom, 'PCS');
  assert.equal(res.items[1].brand, 'FSS');
  assert.equal(res.items[1].qty, 1379);
});

test('GRN calculations reproduce PT. Tirta Kumala Sari GRN summary accurately', () => {
  const rows = [
    { listQty: 264, actualQty: 264, damageQty: 0 },
    { listQty: 40, actualQty: 40, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 1 },
    { listQty: 176, actualQty: 176, damageQty: 2 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 1 },
    { listQty: 176, actualQty: 176, damageQty: 1 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 176, actualQty: 176, damageQty: 0 },
    { listQty: 312, actualQty: 312, damageQty: 0 },
    { listQty: 312, actualQty: 312, damageQty: 4 },
    { listQty: 2256, actualQty: 0, damageQty: 0 },
    { listQty: 1248, actualQty: 0, damageQty: 0 },
    { listQty: 744, actualQty: 0, damageQty: 0 },
    { listQty: 744, actualQty: 0, damageQty: 0 },
    { listQty: 744, actualQty: 0, damageQty: 0 },
    { listQty: 384, actualQty: 0, damageQty: 0 },
    { listQty: 384, actualQty: 0, damageQty: 0 },
  ];

  const summary = calcGrnSummary(rows);
  assert.equal(summary.totalListQty, 9192);
  assert.equal(summary.totalActualQty, 2688);
  assert.equal(summary.totalDiscrepancy, -6504);
  assert.equal(summary.totalDamageQty, 9);
  assert.equal(summary.totalAcceptedQty, 2679);
  assert.equal(summary.receivedRowCount, 14);
  assert.equal(summary.unreceivedRowCount, 7);

  // Damage is physically received -> raises actualQty to at least damageQty so Discrepancy stays accurate
  const damageReceived = calcGrnRowMetrics({ listQty: 5, actualQty: 0, damageQty: 5 });
  assert.equal(damageReceived.actualQty, 5);
  assert.equal(damageReceived.damageQty, 5);
  assert.equal(damageReceived.acceptedQty, 0);
  assert.equal(damageReceived.discrepancy, 0);
});

test('splitGrnRow assigns sequential boxes and carries remaining listQty cleanly', () => {
  const initial = [
    {
      id: 'row-1',
      skuId: 'PW-100',
      skuName: 'PERFECT WHITE AHA Body Serum 100ml',
      brand: 'PERFECT WHITE',
      barcode: '',
      uom: 'PCS',
      listQty: 392,
      actualQty: 40,
      damageQty: 0,
      boxNumber: '',
      expIso: '2028-05-02',
      location: 'RAK-A01',
      remarks: '',
    },
  ];

  const afterFirstSplit = splitGrnRow(initial, 'row-1', 'row-1-box2');
  assert.equal(afterFirstSplit.length, 2);
  assert.equal(afterFirstSplit[0].boxNumber, '1');
  assert.equal(afterFirstSplit[0].listQty, 40);
  assert.equal(afterFirstSplit[1].boxNumber, '2');
  assert.equal(afterFirstSplit[1].listQty, 352);
  assert.equal(afterFirstSplit[1].isSplitRow, true);
  assert.equal(afterFirstSplit[1].sourceItemId, 'row-1');
});

test('GRN number generation and Indonesian date formatting match TKS GRN format', () => {
  assert.equal(formatGrnIndonesianDate('2026-05-02'), '02 Mei 2026');
  const first = generateGrnNumber('PT. Baskit Technology Aplikasi', '2026-05-02', [], 'WH-TGR');
  assert.equal(first, 'GRN/TKS/WH-TGR-BASKIT-02-05-2026/001');

  const next = generateGrnNumber(
    'BASKIT',
    '2026-05-02',
    ['GRN/TKS/WH-TGR-BASKIT-02-05-2026/011'],
    'WH-TGR'
  );
  assert.equal(next, 'GRN/TKS/WH-TGR-BASKIT-02-05-2026/012');
});

test('buildGrnDocumentsFromHistory groups GRN rows in order including unreceived 0-actual rows', () => {
  const docs = buildGrnDocumentsFromHistory([
    {
      id: 'r2',
      poNumber: 'PO-GTSO-0355',
      supplierName: 'PT Pillar Brite Care',
      customerName: 'BASKIT',
      skuId: 'SKU-2',
      skuName: 'Item Tidak Datang',
      brand: 'BUTTERED',
      uom: 'PCS',
      expiredDate: 'No Expired',
      expectedQty: 50,
      actualQty: 0,
      receivedQty: 0,
      damageQty: 0,
      discrepancy: -50,
      boxNumber: '0',
      remarks: UNRECEIVED_REMARK,
      targetLocation: 'RAK-A01',
      status: 'RECEIVED',
      receivedDate: '2026-12-08',
      operator: 'Annas',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-08-12-2026/001',
      grnDate: '2026-12-08',
      vehicleNo: 'B 1234 XY',
      vehicleType: 'Grand Max',
      receivedBy: 'Annas',
      checkedBy: 'Andri',
      approvedBy: 'Komaludin',
      lineOrder: 2,
    },
    {
      id: 'r1',
      poNumber: 'PO-GTSO-0355',
      supplierName: 'PT Pillar Brite Care',
      customerName: 'BASKIT',
      skuId: 'SKU-1',
      skuName: 'Item Datang',
      brand: 'BUTTERED',
      uom: 'PCS',
      expiredDate: '31/12/2028',
      expectedQty: 100,
      actualQty: 100,
      receivedQty: 98,
      damageQty: 2,
      discrepancy: 0,
      boxNumber: '1',
      targetLocation: 'RAK-A01',
      status: 'RECEIVED',
      receivedDate: '2026-12-08',
      operator: 'Annas',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-08-12-2026/001',
      grnDate: '2026-12-08',
      vehicleNo: 'B 1234 XY',
      vehicleType: 'Grand Max',
      receivedBy: 'Annas',
      checkedBy: 'Andri',
      approvedBy: 'Komaludin',
      lineOrder: 1,
    },
  ]);

  assert.equal(docs.length, 1);
  assert.equal(docs[0].rows[0].id, 'r1');
  assert.equal(docs[0].rows[1].id, 'r2');
  assert.equal(docs[0].summary.totalListQty, 150);
  assert.equal(docs[0].summary.totalActualQty, 100);
  assert.equal(docs[0].summary.totalDiscrepancy, -50);
  assert.equal(docs[0].summary.totalDamageQty, 2);
  assert.equal(docs[0].summary.totalAcceptedQty, 98);
});

test('extractReceiptRowMetrics handles legacy positive receivedQty fallback on OUTSTANDING and unreceived GRN rows', () => {
  const outstandingMetrics = extractReceiptRowMetrics({
    id: 'asn-1',
    poNumber: 'PO-GTSO-0355',
    supplierName: 'PT Pillar Brite Care',
    skuId: 'SKU-1',
    skuName: 'Buttered Lanosalve Bubble Gum 10gr',
    expiredDate: '',
    targetLocation: '',
    expectedQty: 10,
    actualQty: 0,
    acceptedQty: 0,
    receivedQty: 10,
    damageQty: 0,
    discrepancy: -10,
    status: 'OUTSTANDING',
    receivedDate: '2026-12-08',
    operator: 'Admin',
  });
  assert.deepEqual(outstandingMetrics, {
    listQty: 10,
    actualQty: 0,
    discrepancy: -10,
    damageQty: 0,
    acceptedQty: 0,
  });

  const unreceivedGrnMetrics = extractReceiptRowMetrics({
    id: 'grn-15',
    poNumber: 'PO-GTSO-0201',
    supplierName: 'BASKIT',
    skuId: 'PW-015',
    skuName: 'Perfect White Advanced Aha Body Serum (50Ml)',
    expiredDate: 'No Expired',
    targetLocation: '',
    expectedQty: 2256,
    actualQty: 0,
    acceptedQty: 0,
    receivedQty: 2256,
    damageQty: 0,
    discrepancy: -2256,
    status: 'RECEIVED',
    receivedDate: '2026-05-02',
    operator: 'Annas',
  });
  assert.deepEqual(unreceivedGrnMetrics, {
    listQty: 2256,
    actualQty: 0,
    discrepancy: -2256,
    damageQty: 0,
    acceptedQty: 0,
  });
});

test('Operator Inbound role is wired consistently across SQL migration, edge function, and UI', () => {
  const migration = readFileSync(
    new URL('../supabase/migrations/20261208203000_operator_inbound_grn.sql', import.meta.url),
    'utf8'
  );
  const edgeFn = readFileSync(
    new URL('../supabase/functions/admin-users/index.ts', import.meta.url),
    'utf8'
  );
  const userMgmt = readFileSync(
    new URL('../src/components/UserManagement.tsx', import.meta.url),
    'utf8'
  );
  const appShell = readFileSync(
    new URL('../src/components/AppShell.tsx', import.meta.url),
    'utf8'
  );

  assert.match(migration, /'Operator Inbound'/);
  assert.match(migration, /documents_operator_inbound_read/);
  assert.match(migration, /create or replace function wms_private\.validate_menu_audit_write/i);
  assert.match(migration, /create or replace function wms_private\.validate_operational_write/i);
  assert.match(migration, /Operator Inbound hanya dapat melengkapi barcode pada katalog/i);
  assert.match(edgeFn, /'Operator Inbound'/);
  assert.match(userMgmt, /'Operator Inbound'/);
  assert.match(appShell, /'Operator Inbound'/);
});

test('planCatalogBarcodeUpdates enriches empty barcodes on new SKUs and blocks cross-SKU conflicts', () => {
  const catalog = [
    { id: 'BTR012', skuId: 'BTR012', skuName: 'Buttered Lanosalve Bubble Gum 10gr', brand: 'BUTTERED', barcode: '899000111', qtyCtnSize: 24, qtyInnerSize: 1 },
    { id: 'BTR015', skuId: 'BTR015', skuName: 'Buttered New Variant 10gr', brand: 'BUTTERED', qtyCtnSize: 24, qtyInnerSize: 1 },
  ];

  // Conflict detection when scanning barcode owned by another SKU
  const conflict = findCatalogBarcodeConflict('899000111', 'BTR015', catalog);
  assert.equal(conflict?.skuId, 'BTR012');
  assert.equal(findCatalogBarcodeConflict('899000111', 'BTR012', catalog), undefined);

  // Operator Inbound (allowOverwriteExisting = false) fills empty barcode on BTR015, skips conflict & existing barcode
  const operatorUpdates = planCatalogBarcodeUpdates(
    [
      { skuId: 'BTR015', barcode: '899000999' },
      { skuId: 'BTR012', barcode: '899777777' },
    ],
    catalog,
    false
  );
  assert.equal(operatorUpdates.length, 1);
  assert.equal(operatorUpdates[0].skuId, 'BTR015');
  assert.equal(operatorUpdates[0].barcode, '899000999');
  assert.equal(operatorUpdates[0].skuName, 'Buttered New Variant 10gr');
  assert.equal(operatorUpdates[0].qtyCtnSize, 24);

  // Duplicate barcode across two SKUs is never written
  const conflictUpdates = planCatalogBarcodeUpdates(
    [{ skuId: 'BTR015', barcode: '899000111' }],
    catalog,
    true
  );
  assert.equal(conflictUpdates.length, 0);
});

test('Inbound history date range filter and selective Excel export helpers work accurately', () => {
  assert.equal(extractIsoDate('2026-12-08T10:20:00.000Z'), '2026-12-08');
  assert.equal(extractIsoDate('08/12/2026'), '2026-12-08');
  assert.equal(extractIsoDate('8-12-2026'), '2026-12-08');
  assert.equal(extractIsoDate(''), '');

  assert.equal(isInboundDateInRange('2026-12-08', '2026-12-01', '2026-12-08'), true);
  assert.equal(isInboundDateInRange('2026-12-01', '2026-12-01', '2026-12-08'), true);
  assert.equal(isInboundDateInRange('2026-11-30', '2026-12-01', '2026-12-08'), false);
  assert.equal(isInboundDateInRange('2026-12-09', '2026-12-01', '2026-12-08'), false);
  assert.equal(isInboundDateInRange('2026-12-05', '2026-12-05', ''), true);
  assert.equal(isInboundDateInRange('2026-12-04', '2026-12-05', ''), false);
  assert.equal(isInboundDateInRange('2026-12-05', '', '2026-12-05'), true);
  assert.equal(isInboundDateInRange('2026-12-06', '', '2026-12-05'), false);
  assert.equal(isInboundDateInRange('', '2026-12-01', '2026-12-08'), false);
  assert.equal(isInboundDateInRange('', '', ''), true);

  const items = [
    {
      id: 'in-1',
      poNumber: 'PO-001',
      grnNo: 'GRN-001',
      grnDate: '2026-12-02',
      receivedDate: '02/12/2026',
      supplierName: 'Supplier A',
      customerName: 'BASKIT',
      brand: 'BUTTERED',
      skuId: 'BTR001',
      skuName: 'Buttered Lip Balm',
      expiredDate: '31/12/2027',
      targetLocation: 'A1-01',
      expectedQty: 20,
      actualQty: 20,
      acceptedQty: 20,
      receivedQty: 20,
      damageQty: 0,
      discrepancy: 0,
      status: 'PUTAWAY',
      operator: 'Annas',
    },
    {
      id: 'in-2',
      poNumber: 'PO-002',
      grnNo: 'GRN-002',
      receivedDate: '08/12/2026',
      supplierName: 'Supplier B',
      customerName: 'BASKIT',
      brand: 'FSS',
      skuId: 'FSS001',
      skuName: 'Cotton Pads',
      expiredDate: 'No Expired',
      targetLocation: '',
      damageLocation: 'DMG-01',
      expectedQty: 5,
      actualQty: 5,
      acceptedQty: 0,
      receivedQty: 5,
      damageQty: 5,
      discrepancy: 0,
      status: 'PUTAWAY',
      operator: 'Annas',
    },
    {
      id: 'in-3',
      poNumber: 'PO-003',
      grnNo: 'GRN-003',
      grnDate: '2026-12-09',
      receivedDate: '2026-12-09',
      supplierName: 'Supplier C',
      skuId: 'SKU003',
      skuName: 'Unreceived Item',
      expiredDate: 'No Expired',
      targetLocation: 'A2-01',
      expectedQty: 10,
      actualQty: 0,
      acceptedQty: 0,
      receivedQty: 10,
      damageQty: 0,
      discrepancy: -10,
      status: 'PUTAWAY',
      operator: 'Annas',
    },
  ];

  assert.equal(resolveInboundItemDateIso(items[1]), '2026-12-08');

  const dateFiltered = items.filter(it =>
    isInboundDateInRange(resolveInboundItemDateIso(it), '2026-12-01', '2026-12-08')
  );
  assert.deepEqual(dateFiltered.map(i => i.id), ['in-1', 'in-2']);

  // Checklist selection picks ONLY checked items; empty selection falls back to filtered items
  assert.deepEqual(
    selectInboundHistoryExportItems(dateFiltered, new Set(['in-2'])).map(i => i.id),
    ['in-2']
  );
  assert.deepEqual(
    selectInboundHistoryExportItems(dateFiltered, new Set()).map(i => i.id),
    ['in-1', 'in-2']
  );
  // Stale ID outside current filter falls back cleanly to filtered items
  assert.deepEqual(
    selectInboundHistoryExportItems(dateFiltered, new Set(['in-3'])).map(i => i.id),
    ['in-1', 'in-2']
  );

  const exportedRows = buildInboundHistoryExportRows(items);
  assert.equal(Object.keys(exportedRows[0]).length, INBOUND_HISTORY_EXPORT_COL_WIDTHS.length);
  assert.equal(exportedRows[0]['Part'], '-');
  assert.equal(exportedRows[0]['Tanggal'], '2026-12-02');
  assert.equal(exportedRows[0]['Lokasi Rak'], 'A1-01');
  assert.equal(exportedRows[1]['Tanggal'], '2026-12-08');
  assert.equal(exportedRows[1]['Lokasi Rak'], 'DMG-01');
  assert.equal(exportedRows[2]['Lokasi Rak'], '-');

  assert.equal(
    buildInboundHistoryExportFilename('2026-12-01', '2026-12-08'),
    'Laporan_Inbound_GRN_2026-12-01_sd_2026-12-08.xlsx'
  );
  assert.equal(
    buildInboundHistoryExportFilename('2026-12-01', ''),
    'Laporan_Inbound_GRN_mulai_2026-12-01.xlsx'
  );
  assert.equal(
    buildInboundHistoryExportFilename('', '2026-12-08'),
    'Laporan_Inbound_GRN_sampai_2026-12-08.xlsx'
  );
  assert.equal(
    buildInboundHistoryExportFilename('', '', '2026-12-09'),
    'Laporan_Inbound_GRN_WMS_2026-12-09.xlsx'
  );
});

test('findStockIndex preserves distinct EDs on the same SKU and rack during multi-ED inbound putaway', () => {
  const stock = [];
  const inboundRows = [
    { skuId: 'INU002', ed: '01/04/2028', loc: 'RAK TEST1', qty: 333 },
    { skuId: 'INU002', ed: '01/05/2028', loc: 'RAK TEST1', qty: 86 },
    { skuId: 'INU002', ed: '01/09/2027', loc: 'RAK TEST1', qty: 30 },
    { skuId: 'INU003', ed: '04/06/2030', loc: 'RAK TEST1', qty: 14 },
    { skuId: 'INU003', ed: '31/05/2030', loc: 'RAK TEST1', qty: 12 },
    { skuId: 'INU003', ed: '19/06/2030', loc: 'RAK TEST1', qty: 12 },
    { skuId: 'INU003', ed: '04/06/2030', loc: 'RAK TEST1', qty: 4 },
    { skuId: 'INU003', ed: '18/06/2030', loc: 'RAK TEST1', qty: 12 },
    { skuId: 'INU003', ed: '30/05/2030', loc: 'RAK TEST1', qty: 19 },
    { skuId: 'INU003', ed: '04/05/2030', loc: 'RAK TEST1', qty: 14 },
    { skuId: 'INU003', ed: 'No Expired', loc: 'RAK TEST1', qty: 5 },
  ];

  for (const row of inboundRows) {
    const normEd = normalizeDateToDmy(row.ed);
    const id = getCanonicalStockId(row.skuId, normEd, row.loc, 'WH-CENTRAL');
    const idx = findStockIndex(stock, row.skuId, normEd, row.loc, id, 'WH-CENTRAL');
    if (idx !== -1) {
      stock[idx].qty += row.qty;
    } else {
      stock.push({
        id,
        skuId: row.skuId,
        skuName: row.skuId,
        expiredDate: normEd,
        location: row.loc,
        qty: row.qty,
        warehouseId: 'WH-CENTRAL',
      });
    }
  }

  const inu002 = stock.filter(s => s.skuId === 'INU002');
  const inu003 = stock.filter(s => s.skuId === 'INU003');
  assert.equal(inu002.length, 3, 'INU002 must keep all 3 distinct EDs on RAK TEST1');
  assert.equal(inu002.reduce((sum, s) => sum + s.qty, 0), 449);
  assert.equal(inu003.length, 7, 'INU003 must keep all 6 distinct EDs + No Expired separately on RAK TEST1');
  assert.equal(inu003.find(s => s.expiredDate === '04/06/2030')?.qty, 18, 'Identical SKU+ED+Rak rows must still merge');
  assert.equal(findStockIndex(stock, 'INU002', '01/04/2028', 'RAK TEST1', undefined, 'WH-SUB-1'), -1, 'Different warehouse must not collide');
});

test('Partial inbound workflow plans Part 1 -> Part 2 -> Part 3 backorders, handles split boxes, and tracks progress', () => {
  const asnRow1 = {
    id: 'asn-1',
    poNumber: 'DN-BASKIT-100',
    supplierName: 'PT Pillar Brite Care',
    customerName: 'BASKIT',
    skuId: 'SKU-A',
    skuName: 'Item A (PDF blank ED)',
    brand: 'BUTTERED',
    barcode: '899111',
    uom: 'PCS',
    expiredDate: '',
    expectedQty: 100,
    actualQty: 0,
    acceptedQty: 0,
    receivedQty: 100,
    damageQty: 0,
    discrepancy: -100,
    targetLocation: '',
    status: 'OUTSTANDING',
    receivedDate: '2026-12-09',
    docDate: '2026-12-08',
    operator: 'Admin',
    batchNumber: 'BATCH-100',
  };
  const asnRow2 = {
    ...asnRow1,
    id: 'asn-2',
    skuId: 'SKU-B',
    skuName: 'Item B (Excel dated ED)',
    expiredDate: '31/12/2028',
    expectedQty: 60,
    receivedQty: 60,
    discrepancy: -60,
  };
  const asnRow3 = {
    ...asnRow1,
    id: 'asn-3',
    skuId: 'SKU-C',
    skuName: 'Item C (Full / Overage)',
    expiredDate: 'No Expired',
    expectedQty: 20,
    receivedQty: 20,
    discrepancy: -20,
  };
  const asnRow4 = {
    ...asnRow1,
    id: 'asn-4',
    skuId: 'SKU-D',
    skuName: 'Item D (Not arrived in Part 1)',
    expiredDate: '',
    expectedQty: 40,
    receivedQty: 40,
    discrepancy: -40,
  };

  // Before Part 1 is received
  const initialHistory = [asnRow1, asnRow2, asnRow3, asnRow4];
  assert.equal(computeNextInboundPartNumber('DN-BASKIT-100', initialHistory), 1);
  const progressBefore = summarizeDnPartialProgress('DN-BASKIT-100', initialHistory);
  assert.equal(progressBefore.nextPartNumber, 1);
  assert.equal(progressBefore.priorGrnCount, 0);
  assert.equal(progressBefore.remainingOutstandingQty, 220);
  assert.equal(progressBefore.progressPercent, 0);

  // Part 1: Operator splits SKU-A into Box 1 (actual 30) + Box 2 (actual 20) + Box 3 (actual 0),
  // receives SKU-B partial 25 (with 2 damage -> actual 25, accepted 23), SKU-C overage 25, SKU-D 0.
  let drafts = [
    {
      id: 'asn-1',
      skuId: 'SKU-A',
      skuName: 'Item A (PDF blank ED)',
      brand: 'BUTTERED',
      barcode: '899111',
      uom: 'PCS',
      listQty: 100,
      actualQty: 30,
      damageQty: 0,
      boxNumber: '',
      expIso: '2028-06-01',
      location: 'RAK-A1',
      remarks: '',
    },
    {
      id: 'asn-2',
      skuId: 'SKU-B',
      skuName: 'Item B (Excel dated ED)',
      brand: 'BUTTERED',
      barcode: '899222',
      uom: 'PCS',
      listQty: 60,
      actualQty: 25,
      damageQty: 2,
      boxNumber: '4',
      expIso: '2028-12-31',
      location: 'RAK-A2',
      remarks: '',
    },
    {
      id: 'asn-3',
      skuId: 'SKU-C',
      skuName: 'Item C (Full / Overage)',
      brand: 'BUTTERED',
      barcode: '',
      uom: 'PCS',
      listQty: 20,
      actualQty: 25,
      damageQty: 0,
      boxNumber: '5',
      expIso: '',
      location: 'RAK-A3',
      remarks: '',
    },
    {
      id: 'asn-4',
      skuId: 'SKU-D',
      skuName: 'Item D (Not arrived in Part 1)',
      brand: 'BUTTERED',
      barcode: '',
      uom: 'PCS',
      listQty: 40,
      actualQty: 0,
      damageQty: 0,
      boxNumber: '0',
      expIso: '',
      location: '',
      remarks: UNRECEIVED_REMARK,
    },
  ];
  // Split SKU-A twice (Box 1: list 30/actual 30, Box 2: list 20/actual 20, Box 3: list 50/actual 0)
  drafts = splitGrnRow(drafts, 'asn-1', 'asn-1-box2');
  drafts[1].actualQty = 20;
  drafts = splitGrnRow(drafts, 'asn-1-box2', 'asn-1-box3');

  const sourceLookup = new Map(initialHistory.map(r => [r.id, r]));
  let seqId = 1;
  const part1Plan = planPartialInboundBackorder(drafts, {
    poNumber: 'DN-BASKIT-100',
    grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001',
    currentPartNumber: 1,
    supplierName: 'PT Pillar Brite Care',
    customerName: 'BASKIT',
    batchNumber: 'BATCH-100',
    docDate: '2026-12-08',
    receivedDate: '2026-12-09',
    operator: 'Annas',
    sourceLookup,
    idFactory: () => `p2-row-${seqId++}`,
  });

  assert.equal(part1Plan.nextPartNumber, 2);
  assert.equal(part1Plan.remainingRowCount, 3, 'SKU-C overage must not create a backorder row');
  assert.equal(part1Plan.remainingTotalQty, 50 + 35 + 40);

  const p2SkuA = part1Plan.items.find(i => i.skuId === 'SKU-A');
  const p2SkuB = part1Plan.items.find(i => i.skuId === 'SKU-B');
  const p2SkuD = part1Plan.items.find(i => i.skuId === 'SKU-D');
  assert.equal(p2SkuA?.expectedQty, 50, 'Split boxes must aggregate cleanly (100 - 30 - 20 = 50)');
  assert.equal(p2SkuA?.receivedQty, 50, 'OUTSTANDING legacy receivedQty must stay positive');
  assert.equal(p2SkuA?.actualQty, 0);
  assert.equal(p2SkuA?.expiredDate, '', 'PDF blank ED stays blank on Part 2');
  assert.equal(p2SkuA?.partialPartNumber, 2);
  assert.equal(p2SkuA?.parentGrnNo, 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001');
  assert.equal(p2SkuB?.expectedQty, 35, 'Remaining uses actualQty (damage still counts as delivered): 60 - 25 = 35');
  assert.equal(p2SkuB?.expiredDate, '31/12/2028', 'Explicit Excel ED is preserved on Part 2');
  assert.equal(p2SkuD?.expectedQty, 40, 'Unreceived SKU carries full qty to Part 2');

  // Simulate state after Part 1 saved (GRN-001 RECEIVED + Part 2 OUTSTANDING rows)
  const grnPart1Rows = [
    {
      ...asnRow1,
      id: 'grn1-a',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001',
      grnDate: '2026-12-09',
      expectedQty: 100,
      actualQty: 50,
      acceptedQty: 50,
      receivedQty: 50,
      damageQty: 0,
      discrepancy: -50,
      status: 'PUTAWAY',
      partialPartNumber: 1,
      isPartialReceipt: true,
    },
    {
      ...asnRow2,
      id: 'grn1-b',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001',
      grnDate: '2026-12-09',
      expectedQty: 60,
      actualQty: 25,
      acceptedQty: 23,
      receivedQty: 23,
      damageQty: 2,
      discrepancy: -35,
      status: 'PUTAWAY',
      partialPartNumber: 1,
      isPartialReceipt: true,
    },
    {
      ...asnRow3,
      id: 'grn1-c',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001',
      grnDate: '2026-12-09',
      expectedQty: 20,
      actualQty: 25,
      acceptedQty: 25,
      receivedQty: 25,
      damageQty: 0,
      discrepancy: 5,
      status: 'PUTAWAY',
      partialPartNumber: 1,
      isPartialReceipt: true,
    },
    {
      ...asnRow4,
      id: 'grn1-d',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/001',
      grnDate: '2026-12-09',
      expectedQty: 40,
      actualQty: 0,
      acceptedQty: 0,
      receivedQty: 40,
      damageQty: 0,
      discrepancy: -40,
      status: 'PUTAWAY',
      partialPartNumber: 1,
      isPartialReceipt: true,
    },
  ];

  const historyAfterPart1 = [...grnPart1Rows, ...part1Plan.items];
  const progressPart2 = summarizeDnPartialProgress('DN-BASKIT-100', historyAfterPart1);
  assert.equal(progressPart2.nextPartNumber, 2);
  assert.equal(progressPart2.priorGrnCount, 1);
  assert.equal(progressPart2.priorActualQty, 100);
  assert.equal(progressPart2.priorAcceptedQty, 98);
  assert.equal(progressPart2.priorDamageQty, 2);
  assert.equal(progressPart2.remainingOutstandingQty, 125);
  assert.equal(progressPart2.totalCombinedQty, 225);
  assert.equal(progressPart2.progressPercent, Math.round((100 / 225) * 100));

  // Part 2 receives SKU-A (50 full) and SKU-B (20 of 35), SKU-D still 0 -> plans Part 3 with 15 + 40 = 55
  const part2Plan = planPartialInboundBackorder(
    [
      {
        id: 'p2-row-1',
        skuId: 'SKU-A',
        skuName: 'Item A (PDF blank ED)',
        brand: 'BUTTERED',
        barcode: '899111',
        uom: 'PCS',
        listQty: 50,
        actualQty: 50,
        damageQty: 0,
        boxNumber: '1',
        expIso: '',
        location: 'RAK-A1',
        remarks: '',
      },
      {
        id: 'p2-row-2',
        skuId: 'SKU-B',
        skuName: 'Item B (Excel dated ED)',
        brand: 'BUTTERED',
        barcode: '899222',
        uom: 'PCS',
        listQty: 35,
        actualQty: 20,
        damageQty: 0,
        boxNumber: '2',
        expIso: '2028-12-31',
        location: 'RAK-A2',
        remarks: '',
      },
      {
        id: 'p2-row-3',
        skuId: 'SKU-D',
        skuName: 'Item D (Not arrived in Part 1)',
        brand: 'BUTTERED',
        barcode: '',
        uom: 'PCS',
        listQty: 40,
        actualQty: 0,
        damageQty: 0,
        boxNumber: '0',
        expIso: '',
        location: '',
        remarks: UNRECEIVED_REMARK,
      },
    ],
    {
      poNumber: 'DN-BASKIT-100',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/002',
      currentPartNumber: 2,
      supplierName: 'PT Pillar Brite Care',
      customerName: 'BASKIT',
      receivedDate: '2026-12-10',
      operator: 'Annas',
      sourceLookup: new Map(part1Plan.items.map(r => [r.id, r])),
      idFactory: () => `p3-row-${seqId++}`,
    }
  );
  assert.equal(part2Plan.nextPartNumber, 3);
  assert.equal(part2Plan.remainingRowCount, 2);
  assert.equal(part2Plan.remainingTotalQty, 55);
  assert.equal(part2Plan.items[0].skuId, 'SKU-B');
  assert.equal(part2Plan.items[0].expectedQty, 15);
  assert.equal(part2Plan.items[0].expiredDate, '31/12/2028');
  assert.equal(part2Plan.items[0].partialPartNumber, 3);
  assert.equal(part2Plan.items[1].skuId, 'SKU-D');
  assert.equal(part2Plan.items[1].expectedQty, 40);

  // Full receipt produces zero backorder rows
  const completePlan = planPartialInboundBackorder(
    [
      {
        id: 'p3-row-1',
        skuId: 'SKU-B',
        skuName: 'Item B (Excel dated ED)',
        brand: 'BUTTERED',
        barcode: '899222',
        uom: 'PCS',
        listQty: 15,
        actualQty: 15,
        damageQty: 0,
        boxNumber: '1',
        expIso: '2028-12-31',
        location: 'RAK-A2',
        remarks: '',
      },
    ],
    {
      poNumber: 'DN-BASKIT-100',
      grnNo: 'GRN/TKS/WH-TGR-BASKIT-11-12-2026/001',
      currentPartNumber: 3,
      supplierName: 'PT Pillar Brite Care',
      customerName: 'BASKIT',
      receivedDate: '2026-12-11',
      operator: 'Annas',
    }
  );
  assert.equal(completePlan.remainingRowCount, 0);
  assert.equal(completePlan.remainingTotalQty, 0);
  assert.equal(completePlan.items.length, 0);

  // GRN documents and Excel export preserve Part labels
  const grnPart2Row = {
    ...asnRow1,
    id: 'grn2-a',
    grnNo: 'GRN/TKS/WH-TGR-BASKIT-09-12-2026/002',
    grnDate: '2026-12-10',
    expectedQty: 50,
    actualQty: 50,
    acceptedQty: 50,
    receivedQty: 50,
    damageQty: 0,
    discrepancy: 0,
    status: 'RECEIVED',
    partialPartNumber: 2,
    isPartialReceipt: true,
  };
  const docs = buildGrnDocumentsFromHistory([...grnPart1Rows, grnPart2Row]);
  assert.equal(docs.length, 2);
  const docPart2 = docs.find(d => d.header.grnNo.endsWith('/002'));
  const docPart1 = docs.find(d => d.header.grnNo.endsWith('/001'));
  assert.equal(docPart1?.header.partialPartNumber, 1);
  assert.equal(docPart1?.header.isPartialReceipt, true);
  assert.equal(docPart2?.header.partialPartNumber, 2);

  const exportRows = buildInboundHistoryExportRows([grnPart1Rows[0], grnPart2Row]);
  assert.equal(exportRows[0]['Part'], 'Part 1');
  assert.equal(exportRows[1]['Part'], 'Part 2');
});
