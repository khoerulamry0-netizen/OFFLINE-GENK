import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickBrand } from '../src/utils/brand.ts';

test('the SKU code is never used as brand', () => {
  assert.equal(pickBrand('HC010', 'HC010', 'O.TWO.O'), 'O.TWO.O');
  assert.equal(pickBrand('hc010', '', '-', undefined, 'HC010'), '');
  assert.equal(pickBrand('9981', ' O.TWO.O '), 'O.TWO.O');
  for (const file of ['components/InboundManager.tsx', 'components/GrnPrintModal.tsx', 'utils/inboundGrn.ts']) {
    assert.doesNotMatch(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), /skuName\.split\(\/\\s\+\/\)\[0\]/, file);
  }
});
