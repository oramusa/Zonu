import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

// Helpers are browser-independent except their theme import; load the actual
// module through a data URL with that import resolved for Node.
const helperUrl = new URL('../../frontend/src/reportHelpers.js', import.meta.url);
const source = (await fs.readFile(helperUrl, 'utf8')).replace('from "./theme"',
  `from "${new URL('../../frontend/src/theme.js', import.meta.url).href}"`);
const { plainLanguageSummary, recBadge, formatPricePerSqft } = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('low aggregate score never describes numerous review flags as small issues', () => {
  const result = { _scoreDetail: { recommendation: 'approve', red: 10, yellow: 18 },
    flags: [...Array.from({ length: 11 }, () => ({ severity: 'high' })),
      ...Array.from({ length: 18 }, () => ({ severity: 'yellow' }))] };
  assert.match(plainLanguageSummary(result), /11 high and 18 medium/);
  assert.doesNotMatch(plainLanguageSummary(result), /looks solid|small things|looks mostly/i);
  assert.equal(recBadge('approve')[2], 'Lower Score Band');
  assert.match(plainLanguageSummary({ _scoreDetail: { recommendation: 'approve', red: 0, yellow: 0 } }), /Independent source review/);
});

test('price rates use currency per area without changing the source number', () => {
  for (const value of ['106.24 sq. ft.', '$106.24', '106.24', '$106.24/sf']) {
    assert.equal(formatPricePerSqft(value), '$106.24/sq ft');
  }
  assert.equal(formatPricePerSqft('unknown'), 'unknown');
  assert.equal(formatPricePerSqft('—'), '—');
});
