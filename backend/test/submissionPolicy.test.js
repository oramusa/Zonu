import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSubmissionPolicy as evaluate, normalizePolicyContext, transitionPhase, UNKNOWN_EXCEPTION_MESSAGE } from '../src/submissionPolicy.js';

const base = { gse: 'fannieMae', reportFormat: '2.6', submissionType: 'new', currentSubmissionDate: '2026-11-02', sellerExceptions: { fannieMae: 'none', freddieMac: 'none' } };
const check = (extra) => evaluate({ ...base, ...extra });
const revision = { submissionType: 'resubmission', initialSubmissionDate: '2026-11-01', originalReportFormat: '2.6', documentFileId: '1001', originalDocumentFileId: '1001' };

test('pre-November 2 UAD 2.6 is permitted', () => assert.equal(check({ currentSubmissionDate: '2026-11-01' }).status, 'permitted'));
test('new legacy submission on mandate without exception is not permitted', () => assert.equal(check({}).status, 'not-permitted'));
test('approved direct Seller exception permits new UAD 2.6', () => assert.equal(check({ sellerExceptions: { fannieMae: 'approved' } }).status, 'permitted'));
test('unknown exception stays undetermined with required wording', () => {
  const result = check({ sellerExceptions: {} });
  assert.equal(result.status, 'undetermined'); assert.equal(result.findings[0].message, UNKNOWN_EXCEPTION_MESSAGE);
});
test('Fannie approval never grants a Freddie exception', () => {
  const sellerExceptions = { fannieMae: 'approved', freddieMac: 'none' };
  assert.equal(check({ sellerExceptions }).status, 'permitted');
  assert.equal(check({ gse: 'freddieMac', sellerExceptions }).status, 'not-permitted');
  assert.equal(check({ gse: 'freddieMac', sellerExceptions: { fannieMae: 'approved' } }).status, 'undetermined');
});
test('February 28 has no sentinel consequence; March 1 has GSE-specific reduced functionality', () => {
  const sellerExceptions = { fannieMae: 'approved', freddieMac: 'approved' };
  assert.equal(check({ currentSubmissionDate: '2027-02-28', sellerExceptions }).consequence, null);
  for (const [gse, score] of [['fannieMae', 999], ['freddieMac', 99]]) {
    const r = check({ gse, currentSubmissionDate: '2027-03-01', sellerExceptions });
    assert.equal(r.status, 'permitted'); assert.equal(r.consequence.expectedGseRiskScore, score);
    assert.equal(r.consequence.valueRepresentationWarrantyReliefEligible, false);
  }
});
test('May 19 permits approved exception; May 20 bars new legacy despite approval', () => {
  const sellerExceptions = { fannieMae: 'approved' };
  assert.equal(check({ currentSubmissionDate: '2027-05-19', sellerExceptions }).status, 'permitted');
  assert.equal(check({ currentSubmissionDate: '2027-05-20', sellerExceptions }).status, 'not-permitted');
});
test('qualifying pre-mandate legacy resubmission survives May 20 through June 27 without exception', () => {
  for (const currentSubmissionDate of ['2026-11-02', '2027-05-20', '2027-06-27']) assert.equal(check({ ...revision, currentSubmissionDate }).status, 'permitted');
});
test('post-mandate original revision requires its own GSE exception', () => {
  const context = { ...revision, initialSubmissionDate: '2027-05-19', currentSubmissionDate: '2027-06-27' };
  assert.equal(check(context).status, 'not-permitted');
  assert.equal(check({ ...context, sellerExceptions: { fannieMae: 'approved' } }).status, 'permitted');
  assert.equal(check({ ...context, sellerExceptions: {} }).status, 'undetermined');
});
test('June 28 retires new and resubmitted UAD 2.6 regardless of exception', () => {
  for (const extra of [{}, revision]) assert.equal(check({ ...extra, currentSubmissionDate: '2027-06-28', sellerExceptions: { fannieMae: 'approved' } }).status, 'not-permitted');
});
test('format mixing under same identifier prohibited in both directions', () => {
  for (const [reportFormat, originalReportFormat] of [['3.6', '2.6'], ['2.6', '3.6']]) assert.equal(check({ ...revision, reportFormat, originalReportFormat }).status, 'not-permitted');
});
test('revision with missing or changed identifier is not asserted compliant', () => {
  assert.equal(check({ ...revision, documentFileId: null }).status, 'undetermined');
  assert.equal(check({ ...revision, documentFileId: 'different' }).status, 'undetermined');
});
test('UAD 3.6 transition is permitted even after legacy retirement', () => assert.equal(check({ reportFormat: '3.6', currentSubmissionDate: '2027-06-28' }).status, 'permitted'));
test('PDF alone, effective date, and absent GSE do not establish submission context', () => {
  for (const extra of [{ reportFormat: null }, { currentSubmissionDate: null, appraisalEffectiveDate: '2026-10-01' }, { gse: null }, { submissionType: null }]) assert.equal(check(extra).status, 'undetermined');
});
test('invalid dates and conflicting chronology cannot qualify', () => {
  for (const date of ['2027-02-29', '2026-11-02T00:00:00Z', 'bad']) assert.throws(() => check({ currentSubmissionDate: date }));
  assert.equal(check({ ...revision, initialSubmissionDate: '2026-11-03' }).status, 'undetermined');
  assert.equal(check({ initialSubmissionDate: '2026-11-01' }).status, 'undetermined');
});
test('context parser does not accept boolean approval, AI fields, or appraiser certification', () => {
  const context = normalizePolicyContext({ sellerExceptions: { fannieMae: true }, appraiserException: true, qualityScore: 0 });
  assert.equal(context.sellerExceptions.fannieMae, 'unknown'); assert.equal(context.qualityScore, undefined);
  assert.throws(() => normalizePolicyContext('{bad'));
});
test('phase boundary dates use calendar days', () => {
  for (const [date, phase] of [['2026-11-01', 'pre-mandate'], ['2026-11-02', 'exception'], ['2027-03-01', 'reduced-functionality'], ['2027-05-20', 'pipeline-revisions'], ['2027-06-28', 'retired']]) assert.equal(transitionPhase(date), phase);
});
