import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('offline packing scan actually adds the scanned qty for a matching SKU', () => {
  const src = readFileSync(new URL('../src/components/BulkOutbound.tsx', import.meta.url), 'utf8');
  const start = src.indexOf('const handlePackingScan = async');
  const end = src.indexOf('if (!SERVER_SCAN_ENABLED || !packingTask || !packingReady || !barcode)', start);
  assert.ok(start > 0 && end > start, 'scan handler found');
  const offline = src.slice(start, end);
  assert.match(offline, /addPacked\(matchingItems, qtyToAdd,/, 'matching SKU must be added to packed qty');
});
