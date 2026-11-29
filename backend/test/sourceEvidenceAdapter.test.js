import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { extractSourceEvidence } from '../src/sourceEvidenceAdapter.js';
import { reconcileFields } from '../src/fieldReconciliation.js';
import { finalizePdfAnalysis } from '../src/pdfAnalysisResult.js';
const execute = promisify(execFile);
const fixture = fileURLToPath(new URL('../validation/sourceEvidenceFixture.py', import.meta.url));
async function withPair(options, action) {
  const dir = await mkdtemp(path.join(tmpdir(), 'source-evidence-'));
  try {
    await execute('python3', [fixture, dir, JSON.stringify(options)]);
    const inputs = { pdfPath: path.join(dir, 'sample.pdf'), xmlPath: path.join(dir, 'sample.xml'), profilePath: path.join(dir, 'profile.json') };
    await action(inputs);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const profileChange = async (inputs, change) => {
  const p = JSON.parse(await readFile(inputs.profilePath, 'utf8'));change(p);await writeFile(inputs.profilePath, JSON.stringify(p));
};
test('real PDF region text and XML produce located evidence, without inferred coordinates', async () => withPair({}, async inputs => {
  const evidence = await extractSourceEvidence(inputs);
  assert.equal(reconcileFields(evidence).reviewRequired, false);
  assert.equal(evidence.pdf.grossLivingArea.rawValue, '1850');assert.equal(evidence.pdf.grossLivingArea.page, 1);
  assert.deepEqual(evidence.pdf.grossLivingArea.bbox, [230, 57, 480, 77]);
  assert.match(evidence.pdf.grossLivingArea.documentId, /^[a-f0-9]{64}$/);
  assert.equal(evidence.xml.grossLivingArea.xmlPath, '/EVIDENCE_SAMPLE/grossLivingArea');
}));
test('native PDF versus XML contradiction is unscored at shared finalization', async () => withPair({ xml: { grossLivingArea: '1580' } }, async inputs => {
  const sourceEvidence = await extractSourceEvidence(inputs);
  const parsed = { appraiser: { effectiveDate: '2026-10-01' }, siteAndImprovements: { grossLivingArea: '1850' }, salesComparison: { appraisedValue: '250000', comps: [{ compNumber: 1, salePrice: '185000', grossLivingArea: '1850', pricePerSqft: '100' }] } };
  const result = finalizePdfAnalysis(parsed, { sourceEvidence });
  assert.equal(result.fieldReconciliation.fields[0].status, 'MISMATCH');assert.equal(result.qualityScore, null);assert.equal(result.recommendation, 'review');
}));
test('blank or ambiguous PDF region never borrows XML value', async () => {
  for (const value of ['', '1850 1580', 'GLA 1850']) await withPair({ pdf: { grossLivingArea: value } }, async inputs => {
    const evidence = await extractSourceEvidence(inputs);assert.equal(evidence.pdf.grossLivingArea.value, null);
    assert.equal(reconcileFields(evidence).fields[0].status, 'MISSING_PDF');
  });
});
test('native source preserves zero and numeric signs', async () => withPair({ pdf: { grossLivingArea: '0', finalValue: '($250,000)' }, xml: { grossLivingArea: '0' } }, async inputs => {
  const result = reconcileFields(await extractSourceEvidence(inputs));
  assert.equal(result.fields[0].status, 'VERIFIED');assert.equal(result.fields[2].status, 'MISMATCH');
}));
test('changed/unreviewed files are rejected before evidence is trusted', async () => withPair({}, async inputs => {
  await profileChange(inputs, p => { p.reviewedPair = false; });await assert.rejects(extractSourceEvidence(inputs), /Source evidence unavailable/);
  await profileChange(inputs, p => { p.reviewedPair = true; p.pdfSha256 = '0'.repeat(64); });await assert.rejects(extractSourceEvidence(inputs), /Source evidence unavailable/);
}));
test('out-of-page crop and unsupported XPath are rejected', async () => {
  for (const change of [p => { p.fields.grossLivingArea.bbox = [0, -1, 400, 80]; }, p => { p.fields.grossLivingArea.xmlPath = '//grossLivingArea'; }]) {
    await withPair({}, async inputs => { await profileChange(inputs, change);await assert.rejects(extractSourceEvidence(inputs), /Source evidence unavailable/); });
  }
});

test('separately declared source units allow equivalent quantities without changing raw values', async () => withPair({ xml: { grossLivingArea: '171.870624' } }, async inputs => {
  await profileChange(inputs, p => { p.fields.grossLivingArea.xmlUnit = 'm2'; });
  const e = await extractSourceEvidence(inputs);assert.equal(e.xml.grossLivingArea.rawValue, '171.870624');
  assert.equal(reconcileFields(e).fields[0].status, 'VERIFIED');
}));
test('document type declarations are rejected even when file digest is reviewed', async () => withPair({}, async inputs => {
  const { createHash } = await import('node:crypto');
  const bytes = '<!DOCTYPE EVIDENCE_SAMPLE [<!ENTITY x SYSTEM "file:///not-authorized">]><EVIDENCE_SAMPLE/>';
  await writeFile(inputs.xmlPath, bytes);
  await profileChange(inputs, p => { p.xmlSha256 = createHash('sha256').update(bytes).digest('hex'); });
  await assert.rejects(extractSourceEvidence(inputs), /Source evidence unavailable/);
}));
