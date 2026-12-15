import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/InboundManager.tsx', import.meta.url), 'utf8');

test('TKS import line never has an empty cell before the production code (parser drops empty cells)', () => {
  assert.match(src, /parts = parts\.filter\(p => p\.length > 0\)/, 'parser still drops empty cells');
  const line = src.split('\n').find(l => l.includes('lines.push(`TKS\\t'));
  assert.ok(line, 'TKS line builder found');
  assert.match(line, /cleanName\.replace\(\/\\t\/g, ' '\) \|\| '-'/, 'empty item name must be written as "-"');
  assert.match(line, /\$\{rawLocation \|\| defaultLocation \|\| 'RAK-A01'\}/, 'location must never be empty');
  assert.match(src, /rowName = parts\[8\] === '-' \? '' : parts\[8\] \|\| '';/, 'parser maps "-" name back to empty');
});

test('simulated paste without item name keeps the production code at index 9', () => {
  const name = '' || '-';
  const line = `TKS\t-\tHC010\t120\tGOOD\t21/06/2029\t-\tE4-01-01\t${name}\tP2406A`;
  const parts = line.split('\t').map(p => p.trim()).filter(p => p.length > 0);
  assert.equal(parts[9], 'P2406A');
});
