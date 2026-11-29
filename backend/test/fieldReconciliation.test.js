import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileFields, FIELD_MAPPING } from '../src/fieldReconciliation.js';
import { finalizePdfAnalysis } from '../src/pdfAnalysisResult.js';
function pair() {
  const pdf = {}, xml = {};
  for (const [field, mapping] of Object.entries(FIELD_MAPPING)) {
    const value = field === 'grossLivingArea' ? '1850' : field === 'effectiveDate' ? '2026-10-01' : '250000';
    const common = { value, rawValue: value, reportId: 'synthetic-report', basis: mapping.basis,
      unit: mapping.kind === 'area' ? 'ft2' : mapping.kind === 'money' ? 'USD' : null,
      evidenceStatus: 'source-located', methodVersion: 'synthetic-fixture-v1' };
    pdf[field] = { ...common, documentId: 'synthetic-pdf', page: 2, method: 'fixture' };
    xml[field] = { ...common, documentId: 'synthetic-xml', xmlPath: '/synthetic-fixture/' + field, method: 'fixture' };
  }
  return { pdf, xml };
}
const status = e => reconcileFields(e).fields[0].status;
test('1850 matches 1850; 1580 is a critical mismatch', () => {
  const p = pair(); assert.equal(status(p), 'VERIFIED');
  p.xml.grossLivingArea.value = '1580'; assert.equal(status(p), 'MISMATCH');
});
test('equivalent square metres and feet agree within conversion-only tolerance', () => {
  const p = pair(); p.xml.grossLivingArea.unit = 'm2'; p.xml.grossLivingArea.value = '171.870624';
  assert.equal(status(p), 'VERIFIED');
});
test('missing is distinct from zero and explicit not-applicable is not comparable', () => {
  const p = pair(); p.pdf.grossLivingArea.value = null; p.xml.grossLivingArea.value = 0;
  assert.equal(status(p), 'MISSING_PDF');
  p.pdf.grossLivingArea.value = 0; assert.equal(status(p), 'VERIFIED');
  p.pdf.grossLivingArea.applicability = 'not-applicable'; assert.equal(status(p), 'NOT_COMPARABLE');
});
test('negative versus positive amounts preserve signs', () => {
  const p = pair(); p.pdf.finalValue.value = '($250,000)';
  assert.equal(reconcileFields(p).fields[2].status, 'MISMATCH');
});
test('missing location or confidence-only OCR is review required', () => {
  const p = pair(); delete p.pdf.grossLivingArea.page; p.pdf.grossLivingArea.confidence = 0.999;
  assert.equal(status(p), 'REVIEW_REQUIRED');
});
test('different GLA meanings, report identity and unsupported units are never verified', () => {
  for (const change of [p => p.xml.grossLivingArea.basis = 'all-units-including-ADU', p => p.xml.grossLivingArea.reportId = 'other-report']) {
    const p = pair(); change(p); assert.equal(status(p), 'NOT_COMPARABLE');
  }
  const p = pair(); p.xml.grossLivingArea.unit = 'acres'; assert.equal(status(p), 'REVIEW_REQUIRED');
});
test('invalid or ambiguous dates and malformed numbers require review', () => {
  for (const date of ['2026-02-30', '10/01/2026']) {
    const p = pair(); p.xml.effectiveDate.value = date;
    assert.equal(reconcileFields(p).fields[1].status, 'REVIEW_REQUIRED');
  }
  const p = pair(); p.pdf.grossLivingArea.value = '1,85'; assert.equal(status(p), 'REVIEW_REQUIRED');
});
test('comparable rows and unsupported mappings cannot be compared without a mapping', () => {
  const p = pair(); p.pdf.comp1Price = { value: 100000 }; p.xml.comp2Price = { value: 100000 };
  assert.ok(reconcileFields(p).fields.slice(3).every(f => f.status === 'NOT_COMPARABLE'));
});
function parsed() { return { appraiser: { effectiveDate: '2026-10-01' }, siteAndImprovements: { grossLivingArea: '1850' }, salesComparison: {
  appraisedValue: '250000',
  comps: [{ compNumber: 1, salePrice: '185000', grossLivingArea: '1850', pricePerSqft: '100' }] } }; }
test('critical mismatches remain unscored through shared PDF finalization', () => {
  const p = pair(); p.xml.grossLivingArea.value = '1580';
  const result = finalizePdfAnalysis(parsed(), { sourceEvidence: p });
  assert.equal(result.qualityScore, null); assert.equal(result.recommendation, 'review');
  assert.equal(result._scoreDetail.score, null); assert.equal(result.assessment.status, 'insufficient-data');
  assert.equal(result.fieldReconciliation.fields[0].status, 'MISMATCH');
});
test('evidence must bind to the parsed value and AI-supplied verification is discarded', () => {
  const data = parsed(); data.fieldReconciliation = { status: 'VERIFIED' };
  assert.equal(finalizePdfAnalysis(data).fieldReconciliation, undefined);
  const p = pair(); p.pdf.grossLivingArea.value = '999'; p.xml.grossLivingArea.value = '999';
  const result = finalizePdfAnalysis(parsed(), { sourceEvidence: p });
  assert.equal(result.fieldReconciliation.fields[0].status, 'REVIEW_REQUIRED');
  assert.equal(result.qualityScore, null);
});
test('fully matching evidence does not itself impose a risk score or new weights', () => {
  const baseline = finalizePdfAnalysis(parsed());
  const result = finalizePdfAnalysis(parsed(), { sourceEvidence: pair() });
  assert.equal(result.qualityScore, baseline.qualityScore); assert.equal(result.recommendation, baseline.recommendation);
  assert.equal(result.fieldReconciliation.reviewRequired, false);
});

// Uses the actual PDF extractor/UAD mapper contract, not a synthetic shadow field.
test('effective date binds to appraiser.effectiveDate, never a shadow salesComparison date', () => {
  const data = parsed(); data.salesComparison.effectiveDate = '2026-10-02';
  const good = finalizePdfAnalysis(data, { sourceEvidence: pair() });
  assert.equal(good.fieldReconciliation.fields[1].status, 'VERIFIED');
  const wrong = pair(); wrong.pdf.effectiveDate.value = '2026-10-02'; wrong.xml.effectiveDate.value = '2026-10-02';
  const result = finalizePdfAnalysis(parsed(), { sourceEvidence: wrong });
  assert.equal(result.qualityScore, null);
  assert.equal(result.fieldReconciliation.fields[1].status, 'REVIEW_REQUIRED');
});

test('score binding compares normalized numeric values, while retaining raw evidence', () => {
  const p = pair(); p.pdf.grossLivingArea.value = '1,850'; p.pdf.finalValue.value = '$250,000';
  const result = finalizePdfAnalysis(parsed(), { sourceEvidence: p });
  assert.equal(result.fieldReconciliation.reviewRequired, false);
  assert.equal(result.fieldReconciliation.version, 'pdf-xml-fields-v1.1');
  assert.equal(result.fieldReconciliation.fields[0].pdf.value, '1,850');
});
