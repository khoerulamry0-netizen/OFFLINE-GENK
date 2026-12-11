import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_GRN_LETTERHEAD,
  normalizeGrnLetterhead,
  grnLetterheadDetailLines,
  getGrnLetterhead,
  setCurrentGrnLetterhead,
} from '../src/utils/grnLetterhead.ts';

test('letterhead falls back to defaults and drops unsafe logos', () => {
  assert.deepEqual(normalizeGrnLetterhead(null), DEFAULT_GRN_LETTERHEAD);
  const l = normalizeGrnLetterhead({ companyName: '  PT Contoh  ', logoDataUrl: 'javascript:alert(1)', showLogo: false });
  assert.equal(l.companyName, 'PT Contoh');
  assert.equal(l.logoDataUrl, '');
  assert.equal(l.showLogo, false);
});

test('detail lines skip empty fields and join phone/email', () => {
  const l = normalizeGrnLetterhead({ companyName: 'X', addressLine1: 'Jl. A', phone: '021', email: 'a@b.c' });
  assert.deepEqual(grnLetterheadDetailLines(l), ['Jl. A', 'Telp : 021   Email : a@b.c']);
  assert.deepEqual(grnLetterheadDetailLines(normalizeGrnLetterhead({ companyName: 'X' })), []);
});

test('current letterhead updates without storage', () => {
  setCurrentGrnLetterhead(normalizeGrnLetterhead({ companyName: 'Gudang Baru' }));
  assert.equal(getGrnLetterhead().companyName, 'Gudang Baru');
});

test('GRN print and Excel no longer hardcode the old TKS letterhead', () => {
  for (const f of ['src/components/GrnPrintModal.tsx', 'src/utils/inboundGrn.ts', 'src/components/InboundManager.tsx']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /TIRTA KUMALA|Taman Sari Raya|6390110/, f);
  }
});

test('inbound import is Excel-only (no PDF surat jalan upload)', () => {
  const src = readFileSync('src/components/InboundManager.tsx', 'utf8');
  assert.doesNotMatch(src, /extractPdfLinesFromFile|processSuratJalanPdfFile|activeImportTab/);
  assert.match(src, /'Kode Produksi'/);
});
