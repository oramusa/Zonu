// Tiny synthetic plumbing baseline; NOT appraisal extraction accuracy.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractSourceEvidence } from '../src/sourceEvidenceAdapter.js';
import { reconcileFields } from '../src/fieldReconciliation.js';
const execute = promisify(execFile);
const fixture = fileURLToPath(new URL('./sourceEvidenceFixture.py', import.meta.url));
const cases = [
  { id: 'equal', options: {}, expected: ['VERIFIED', 'VERIFIED', 'VERIFIED'], gla: '1850' },
  { id: 'gla-mismatch', options: { xml: { grossLivingArea: '1580' } }, expected: ['MISMATCH', 'VERIFIED', 'VERIFIED'], gla: '1850' },
  { id: 'missing-pdf', options: { pdf: { grossLivingArea: '' } }, expected: ['MISSING_PDF', 'VERIFIED', 'VERIFIED'], gla: null },
  { id: 'ambiguous-pdf', options: { pdf: { grossLivingArea: '1850 1580' } }, expected: ['MISSING_PDF', 'VERIFIED', 'VERIFIED'], gla: null },
  { id: 'negative-value', options: { pdf: { finalValue: '($250,000)' } }, expected: ['VERIFIED', 'VERIFIED', 'MISMATCH'], gla: '1850' },
  { id: 'invalid-date', options: { pdf: { effectiveDate: '2026-02-30' } }, expected: ['VERIFIED', 'REVIEW_REQUIRED', 'VERIFIED'], gla: '1850' },
];
const rows = [];
for (const scenario of cases) {
  const dir = await mkdtemp(path.join(tmpdir(), 'evidence-benchmark-'));
  try {
    await execute('python3', [fixture, dir, JSON.stringify(scenario.options)]);
    const start = performance.now();
    const evidence = await extractSourceEvidence({ pdfPath: path.join(dir, 'sample.pdf'), xmlPath: path.join(dir, 'sample.xml'), profilePath: path.join(dir, 'profile.json') });
    const actual = reconcileFields(evidence).fields.map(f => f.status);
    rows.push({ case: scenario.id, actual, expected: scenario.expected,
      outcomesMatched: actual.every((value, i) => value === scenario.expected[i]),
      pdfGlaMatched: evidence.pdf.grossLivingArea.value === scenario.gla,
      extractionMs: Math.round(performance.now() - start) });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
console.log(JSON.stringify({ version: 'source-evidence-synthetic-v1', cases: rows.length,
  fieldComparisons: rows.length * 3, passingCases: rows.filter(r => r.outcomesMatched && r.pdfGlaMatched).length,
  externalProviderCalls: 0, providerCostUSD: 0, localComputeCost: 'not measured',
  limitation: 'Six native-text synthetic pairs with reviewed regions; not a representative OCR benchmark, UAD certification or measured 99.5% accuracy.', rows }, null, 2));
if (rows.some(r => !r.outcomesMatched || !r.pdfGlaMatched)) process.exitCode = 1;
