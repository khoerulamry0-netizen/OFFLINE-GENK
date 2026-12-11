import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateStockWithEdRule,
  findCustomerEdProfile,
  parseExcelEdSpec,
  formatEdRuleBadge,
  getRemainingShelfMonths,
} from '../src/utils/outboundEdPolicy.ts';
import {
  parseOrderTable,
  planOrderImport,
  ORDER_IMPORT_ED_TEMPLATE_HEADERS,
} from '../src/utils/orderImport.ts';

const NOW = new Date(Date.UTC(2026, 11, 8)); // 08 Dec 2026

const SAMPLE_STOCK = [
  {
    id: 'BTR012__A01__01/03/2027',
    skuId: 'BTR012',
    skuName: 'Buttered Lanosalve Bubble Gum 10gr',
    expiredDate: '01/03/2027', // ~2 months
    location: 'A01',
    qty: 50,
    totalQtySku: 200,
    qtyCtnSize: 24,
    qtyInnerSize: 1,
    qtyCtn: 2,
    qtyInner: 0,
    qtyLoose: 2,
    status: 'Under 3 Month',
    warehouseId: 'WH-CENTRAL',
  },
  {
    id: 'BTR012__A02__15/06/2028',
    skuId: 'BTR012',
    skuName: 'Buttered Lanosalve Bubble Gum 10gr',
    expiredDate: '15/06/2028', // ~18 months
    location: 'A02',
    qty: 80,
    totalQtySku: 200,
    qtyCtnSize: 24,
    qtyInnerSize: 1,
    qtyCtn: 3,
    qtyInner: 0,
    qtyLoose: 8,
    status: 'Under 24Month',
    warehouseId: 'WH-CENTRAL',
  },
  {
    id: 'BTR012__A03__20/12/2029',
    skuId: 'BTR012',
    skuName: 'Buttered Lanosalve Bubble Gum 10gr',
    expiredDate: '20/12/2029', // ~36 months
    location: 'A03',
    qty: 70,
    totalQtySku: 200,
    qtyCtnSize: 24,
    qtyInnerSize: 1,
    qtyCtn: 2,
    qtyInner: 0,
    qtyLoose: 22,
    status: 'AMAN',
    warehouseId: 'WH-CENTRAL',
  },
];

test('Smart FEFO allocates earliest qualifying batch for MIN_MONTHS, longest batch for LEFO, and exact batch for exactExpDmy', () => {
  // 1. Standard FEFO takes earliest (01/03/2027) first
  const fefo = allocateStockWithEdRule(SAMPLE_STOCK, 60, { strategy: 'FEFO' }, { now: NOW });
  assert.equal(fefo.ok, true);
  assert.equal(fefo.allocated[0].stock.expiredDate, '01/03/2027');
  assert.equal(fefo.allocated[0].qty, 50);
  assert.equal(fefo.allocated[1].stock.expiredDate, '15/06/2028');
  assert.equal(fefo.allocated[1].qty, 10);

  // 2. MIN_MONTHS = 12 skips 01/03/2027, still applies FEFO among qualifying batches (takes 15/06/2028 before 20/12/2029)
  const min12 = allocateStockWithEdRule(SAMPLE_STOCK, 100, { strategy: 'MIN_MONTHS', minMonths: 12 }, { now: NOW });
  assert.equal(min12.ok, true);
  assert.equal(min12.allocated[0].stock.expiredDate, '15/06/2028');
  assert.equal(min12.allocated[0].qty, 80);
  assert.equal(min12.allocated[1].stock.expiredDate, '20/12/2029');
  assert.equal(min12.allocated[1].qty, 20);

  // 3. LEFO takes longest ED (20/12/2029) first
  const lefo = allocateStockWithEdRule(SAMPLE_STOCK, 60, { strategy: 'LEFO' }, { now: NOW });
  assert.equal(lefo.ok, true);
  assert.equal(lefo.allocated.length, 1);
  assert.equal(lefo.allocated[0].stock.expiredDate, '20/12/2029');

  // 4. Exact ED only takes that exact batch and reports helpful alternatives when short
  const exactShort = allocateStockWithEdRule(
    SAMPLE_STOCK,
    100,
    { strategy: 'FEFO', exactExpDmy: '15/06/2028' },
    { now: NOW }
  );
  assert.equal(exactShort.ok, false);
  assert.equal(exactShort.matchingAvailable, 80);
  assert.equal(exactShort.totalAvailableAllEd, 200);
  assert.equal(exactShort.alternativeEds.length, 3);
  assert.match(exactShort.reason || '', /Khusus ED: 15\/06\/2028/);
});

test('parseExcelEdSpec parses Min ED (months, date, LEFO) and Request ED cleanly', () => {
  assert.deepEqual(parseExcelEdSpec('12M', '').rule, { strategy: 'MIN_MONTHS', minMonths: 12 });
  assert.deepEqual(parseExcelEdSpec('18 bln', '').rule, { strategy: 'MIN_MONTHS', minMonths: 18 });
  assert.deepEqual(parseExcelEdSpec('01/06/2028', '').rule, { strategy: 'MIN_DATE', minDateIso: '2028-06-01' });
  assert.deepEqual(parseExcelEdSpec('LEFO', '').rule, { strategy: 'LEFO' });
  assert.deepEqual(parseExcelEdSpec('', '15/06/2028').rule, { strategy: 'FEFO', exactExpDmy: '15/06/2028' });
  assert.ok(parseExcelEdSpec('invalid-ed', '').error);
  assert.equal(formatEdRuleBadge({ strategy: 'MIN_MONTHS', minMonths: 12 }), 'FEFO ≥ 12 Bln');
  assert.equal(getRemainingShelfMonths('15/06/2028', NOW), 18);
});

test('Customer ED profile matching ignores PT./CV. prefixes and applies precedence in planOrderImport', () => {
  const profiles = [
    {
      id: 'cust_ed_baskit_1',
      type: 'CUSTOMER_ED_PROFILE',
      customerName: 'BASKIT',
      strategy: 'MIN_MONTHS',
      minMonths: 12,
      updatedAt: '2026-12-08T00:00:00Z',
    },
  ];

  assert.equal(findCustomerEdProfile('PT. Baskit', profiles)?.customerName, 'BASKIT');

  const lines = parseOrderTable([
    [...ORDER_IMPORT_ED_TEMPLATE_HEADERS],
    ['ORD-ED-01', 'BTR012', 40, 'PT. Baskit', 'Jl. Tangerang', '0812', 'PO-01', '', ''],
    ['ORD-ED-02', 'BTR012', 30, 'PT. Baskit', 'Jl. Tangerang', '0812', 'PO-02', '', '20/12/2029'],
  ]);

  const planned = planOrderImport(lines, SAMPLE_STOCK, [], 'WH-CENTRAL', {
    customerProfiles: profiles,
    now: NOW,
  });

  // Row 1 uses Customer Profile (BASKIT -> Min 12M -> skips 01/03/2027, picks 15/06/2028)
  assert.equal(planned[0].errors.length, 0);
  assert.equal(planned[0].appliedEdSource, 'CUSTOMER_PROFILE');
  assert.equal(planned[0].allocations[0].stock.expiredDate, '15/06/2028');

  // Row 2 has explicit Request ED in Excel -> overrides Customer Profile -> picks 20/12/2029
  assert.equal(planned[1].errors.length, 0);
  assert.equal(planned[1].appliedEdSource, 'EXCEL');
  assert.equal(planned[1].allocations[0].stock.expiredDate, '20/12/2029');

  // Inline lineOverride takes top precedence over Excel & Customer Profile
  const overridden = planOrderImport(lines, SAMPLE_STOCK, [], 'WH-CENTRAL', {
    customerProfiles: profiles,
    lineOverrides: { 2: { strategy: 'FEFO' } },
    now: NOW,
  });
  assert.equal(overridden[0].appliedEdSource, 'OVERRIDE');
  assert.equal(overridden[0].allocations[0].stock.expiredDate, '01/03/2027');
});

test('parseOrderTable and planOrderImport allow 1 SKU with 2 different Request EDs in the same order while rejecting exact duplicates', () => {
  const multiEdLines = parseOrderTable([
    [...ORDER_IMPORT_ED_TEMPLATE_HEADERS],
    ['ORD-MULTI-01', 'BTR012', 60, 'BASKIT', 'Jl. Tangerang', '0812', 'PO-99', '', '15/06/2028'],
    ['ORD-MULTI-01', 'BTR012', 40, 'BASKIT', 'Jl. Tangerang', '0812', 'PO-99', '', '20/12/2029'],
  ]);
  assert.deepEqual(multiEdLines[0].errors, []);
  assert.deepEqual(multiEdLines[1].errors, []);

  const planned = planOrderImport(multiEdLines, SAMPLE_STOCK, [], 'WH-CENTRAL', { now: NOW });
  assert.equal(planned[0].errors.length, 0);
  assert.equal(planned[0].allocations[0].stock.expiredDate, '15/06/2028');
  assert.equal(planned[0].allocations[0].qty, 60);
  assert.equal(planned[1].errors.length, 0);
  assert.equal(planned[1].allocations[0].stock.expiredDate, '20/12/2029');
  assert.equal(planned[1].allocations[0].qty, 40);

  // Duplicate SKU with the SAME (or empty) ED is still rejected
  const dupLines = parseOrderTable([
    [...ORDER_IMPORT_ED_TEMPLATE_HEADERS],
    ['ORD-DUP-01', 'BTR012', 10, 'BASKIT', 'Jl. Tangerang', '0812', 'PO-100', '', '15/06/2028'],
    ['ORD-DUP-01', 'BTR012', 15, 'BASKIT', 'Jl. Tangerang', '0812', 'PO-100', '', '15/06/2028'],
  ]);
  assert.equal(dupLines[0].errors.length, 0);
  assert.equal(dupLines[1].errors.length, 1);
  assert.match(dupLines[1].errors[0], /berulang/i);
});
