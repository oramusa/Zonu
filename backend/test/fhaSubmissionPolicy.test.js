import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSubmissionPolicy, normalizePolicyContext } from '../src/submissionPolicy.js';
import { evaluateFhaSubmissionPolicy, FHA_PROFILE } from '../src/fhaSubmissionPolicy.js';
import { attachPolicyReview } from '../src/policyReview.js';

const base = { programProfile: 'fha', fhaLoanProgram: 'titleII', fhaCaseNumber: 'SYNTHETIC-CASE-A',
  reportFormat: '3.6', submissionType: 'new', currentSubmissionDate: '2026-10-01' };
const evaluate = extra => evaluateSubmissionPolicy({ ...base, ...extra });
const subsequent = { submissionType: 'resubmission', originalFhaCaseNumber: 'SYNTHETIC-CASE-A', originalReportFormat: '3.6', initialSubmissionDate: '2026-10-01' };

test('October 1 opens optional UAD 3.6 for FHA Title II and HECM', () => {
  for (const fhaLoanProgram of ['titleII', 'hecm']) {
    const r = evaluate({ fhaLoanProgram });
    assert.equal(r.status, 'permitted'); assert.equal(r.portal, 'FHA EAD');
    assert.equal(r.mandatoryAdoptionDate, null); assert.equal(r.consequence, null);
  }
});
test('FHA UAD 2.6 is not subject to GSE November, May, or June mandate dates', () => {
  for (const currentSubmissionDate of ['2026-11-02', '2027-03-01', '2027-05-20', '2027-06-28']) {
    const r = evaluate({ reportFormat: '2.6', currentSubmissionDate, sellerExceptions: { fannieMae: 'none', freddieMac: 'none' } });
    assert.equal(r.status, 'permitted'); assert.equal(r.consequence, null);
  }
});
test('same FHA case cannot change formats in either direction, even with different GSE identifiers', () => {
  for (const [reportFormat, originalReportFormat] of [['3.6', '2.6'], ['2.6', '3.6']]) {
    const r = evaluate({ ...subsequent, reportFormat, originalReportFormat, currentSubmissionDate: '2026-10-12', documentFileId: 'new', originalDocumentFileId: 'old' });
    assert.equal(r.status, 'not-permitted'); assert.equal(r.findings[0].code, 'FHA_CASE_FORMAT_MIX');
    assert.ok(r.findings[0].evidence.some(e => e.field === 'fhaCaseNumber' && e.value === 'SYNTHETIC-CASE-A'));
  }
});
test('same-version subsequent FHA case submissions are permitted', () => {
  for (const format of ['2.6', '3.6']) assert.equal(evaluate({ ...subsequent, reportFormat: format, originalReportFormat: format, currentSubmissionDate: '2026-10-12' }).status, 'permitted');
});
test('unknown initial format stays undetermined', () => assert.equal(evaluate({ ...subsequent, originalReportFormat: null }).status, 'undetermined'));
test('missing FHA case or loan program cannot be asserted compliant', () => {
  for (const extra of [{ fhaCaseNumber: null }, { fhaLoanProgram: null }]) assert.equal(evaluate(extra).status, 'undetermined');
});
test('different FHA cases do not establish the current case initial format', () => assert.equal(evaluate({ ...subsequent, originalFhaCaseNumber: 'SYNTHETIC-CASE-B' }).status, 'undetermined'));
test('FHA/GSE conflicting context produces review rather than GSE mandate failure', () => {
  const r = evaluate({ gse: 'fannieMae', reportFormat: '2.6', currentSubmissionDate: '2026-11-02' });
  assert.equal(r.status, 'undetermined'); assert.equal(r.findings[0].code, 'CONFLICTING_PROGRAM');
});
test('legacy loanProgram FHA cannot accidentally fall through to GSE rules', () => {
  const r = evaluate({ programProfile: undefined, loanProgram: 'FHA', reportFormat: '2.6', currentSubmissionDate: '2026-11-02' });
  assert.equal(r.category, 'fha-compliance'); assert.equal(r.status, 'permitted');
});
test('pre-broad-production UAD 3.6 needs independently established beta context', () => assert.equal(evaluate({ currentSubmissionDate: '2026-09-30' }).status, 'undetermined'));
test('initial submission snapshot records case, standard, and submission date', () => {
  const r = evaluate({});
  assert.equal(r.context.originalFhaCaseNumber, base.fhaCaseNumber);
  assert.equal(r.context.originalReportFormat, '3.6');
  assert.equal(r.context.initialSubmissionDate, '2026-10-01');
});
test('chronology and mislabeled initial submissions do not qualify', () => {
  assert.equal(evaluate({ ...subsequent, initialSubmissionDate: '2026-10-02' }).status, 'undetermined');
  assert.equal(evaluate({ ...subsequent, submissionType: 'new' }).status, 'undetermined');
});
test('upload input cannot set an FHA mandate date', () => {
  const r = evaluate({ reportFormat: '2.6', currentSubmissionDate: '2026-11-02', mandatoryAdoptionDate: '2026-11-02' });
  assert.equal(r.status, 'permitted'); assert.equal(r.mandatoryAdoptionDate, null);
});
test('future server-owned mandate needs verified configuration and separate revision rules', () => {
  const context = () => normalizePolicyContext({ ...base, reportFormat: '2.6', currentSubmissionDate: '2027-06-28' });
  assert.equal(evaluateFhaSubmissionPolicy(context(), { ...FHA_PROFILE, mandatoryAdoptionDate: '2027-02-30', mandatoryAdoptionSource: 'test-fixture' }).status, 'undetermined');
  assert.equal(evaluateFhaSubmissionPolicy(context(), { ...FHA_PROFILE, mandatoryAdoptionDate: '2027-06-01' }).status, 'undetermined');
  const r = evaluateFhaSubmissionPolicy(context(), { ...FHA_PROFILE, mandatoryAdoptionDate: '2027-06-01', mandatoryAdoptionSource: 'test-fixture-only' });
  assert.equal(r.status, 'undetermined'); assert.equal(r.findings[0].code, 'FHA_FUTURE_POLICY_REVIEW');
});
test('FHA result is stored separately and does not inherit Fannie HBU failures or alter risk', () => {
  const parsed = { reportMetadata: { reportFormat: '3.6' }, highestAndBestUse: { primarilyResidential: false }, qualityScore: 21, recommendation: 'review' };
  attachPolicyReview(parsed, base, { ingestionPath: 'uad36-zip' });
  assert.equal(parsed.complianceReview.portal, 'FHA EAD'); assert.deepEqual(parsed.complianceReview.propertyFindings, []);
  assert.equal(parsed.analysisAudit.policyVersion, FHA_PROFILE.version); assert.equal(parsed.analysisAudit.hbuRuleVersion, null);
  assert.equal(parsed.qualityScore, 21); assert.equal(parsed.recommendation, 'review');
});
