// Advisory UCDP transition checks, independent of AppraisalIQ scoring.
// Source: joint GSE announcement 2026-09-30, UCDP FAQ (see docs/policy-audit.md).
import { evaluateFhaSubmissionPolicy } from './fhaSubmissionPolicy.js';
export const POLICY_VERSION = 'uad-transition-2026-09-30-v1';
export const UNKNOWN_EXCEPTION_MESSAGE = 'UAD 2.6 is permitted after November 2, 2026 only in qualifying circumstances. Confirm the Seller’s applicable GSE exception and investor requirements.';
const GSES = ['fannieMae', 'freddieMac'];
const FORMATS = ['2.6', '3.6'];

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}

// Explicit allowlist: never persist arbitrary client input, or trust an AI
// extraction to supply submission dates, exceptions, or a report standard.
export function normalizePolicyContext(value = {}) {
  let input = value;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { throw new Error('policyContext must be valid JSON.'); }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('policyContext must be an object.');
  const date = (key) => {
    if (!input[key]) return null;
    const result = validDate(input[key]);
    if (!result) throw new Error(key + ' must be a valid YYYY-MM-DD date.');
    return result;
  };
  const label = (key) => typeof input[key] === 'string' ? input[key].trim().slice(0, 200) : null;
  return {
    programProfile: input.programProfile === 'fha' || /^(FHA|FHA Title II|FHA HECM|HECM)$/i.test(label('loanProgram') || '') ? 'fha' : 'gse',
    fhaLoanProgram: ['titleII', 'hecm'].includes(input.fhaLoanProgram) ? input.fhaLoanProgram : null,
    fhaCaseNumber: label('fhaCaseNumber'), originalFhaCaseNumber: label('originalFhaCaseNumber'),
    gse: GSES.includes(input.gse) ? input.gse : null,
    investor: label('investor'), loanProgram: label('loanProgram'),
    reportFormat: FORMATS.includes(input.reportFormat) ? input.reportFormat : null,
    originalReportFormat: FORMATS.includes(input.originalReportFormat) ? input.originalReportFormat : null,
    initialSubmissionDate: date('initialSubmissionDate'), currentSubmissionDate: date('currentSubmissionDate'),
    submissionType: ['new', 'resubmission'].includes(input.submissionType) ? input.submissionType : null,
    documentFileId: label('documentFileId'), originalDocumentFileId: label('originalDocumentFileId'),
    sellerExceptions: Object.fromEntries(GSES.map(gse => [gse, ['approved', 'none'].includes(input.sellerExceptions?.[gse]) ? input.sellerExceptions[gse] : 'unknown'])),
  };
}

export function transitionPhase(date) {
  if (!validDate(date)) return 'unknown';
  if (date < '2026-11-02') return 'pre-mandate';
  if (date < '2027-03-01') return 'exception';
  if (date < '2027-05-20') return 'reduced-functionality';
  if (date < '2027-06-28') return 'pipeline-revisions';
  return 'retired';
}

export function evaluateSubmissionPolicy(input = {}) {
  const context = normalizePolicyContext(input);
  if (context.programProfile === 'fha') return evaluateFhaSubmissionPolicy(context);
  const { gse, reportFormat, currentSubmissionDate: date, submissionType, initialSubmissionDate: initial } = context;
  const phase = transitionPhase(date);
  const findings = [];
  const finish = (status, code, message, consequence = null) => ({
    version: POLICY_VERSION, category: 'gse-compliance', scope: 'UCDP format transition only',
    status, phase, gse, context, findings: [...findings, { code, message }], consequence,
    advisoryOnly: true, humanReviewRequired: true,
  });
  if (!gse || !reportFormat || !date || !submissionType) {
    return finish('undetermined', 'CONTEXT_REQUIRED', reportFormat === '2.6' && date >= '2026-11-02'
      ? UNKNOWN_EXCEPTION_MESSAGE : 'Confirm the applicable GSE, report format, UCDP submission date, and submission type. A PDF or appraisal effective date does not establish UCDP submission context.');
  }
  if (initial && initial > date) return finish('undetermined', 'INVALID_CHRONOLOGY', 'Initial UCDP submission date cannot follow the current submission date.');
  if (submissionType === 'new' && initial && initial !== date) return finish('undetermined', 'CONFLICTING_CONTEXT', 'A new submission cannot have a different prior initial submission date. Confirm whether this is a resubmission.');
  if (context.originalReportFormat && context.originalReportFormat !== reportFormat && context.documentFileId && context.documentFileId === context.originalDocumentFileId) {
    return finish('not-permitted', 'MIXED_FORMAT', 'Do not mix UAD 2.6 and UAD 3.6 under the same Document File Identifier.');
  }
  if (submissionType === 'resubmission') {
    if (!initial || !context.originalReportFormat || !context.documentFileId || !context.originalDocumentFileId) {
      return finish('undetermined', 'REVISION_EVIDENCE_REQUIRED', 'Confirm the initial submission date, original report format, and matching current/original Document File Identifiers.');
    }
    if (context.documentFileId !== context.originalDocumentFileId) return finish('undetermined', 'IDENTIFIER_MISMATCH', 'The identifiers differ; qualifying resubmission status is not established. Evaluate the actual new submission workflow.');
  }
  if (reportFormat === '3.6') return finish('permitted', 'UAD36_FORMAT', 'UAD 3.6 satisfies the transition format requirement only; schema, investor, loan-program, and property eligibility still require review.');
  if (phase === 'retired') return finish('not-permitted', 'UAD26_RETIRED', 'Beginning June 28, 2027, UCDP no longer processes UAD 2.6, including resubmissions. Local legacy analysis remains available.');
  if (phase === 'pre-mandate') return finish('permitted', 'PRE_MANDATE', 'UAD 2.6 is permitted before November 2, 2026, subject to applicable investor requirements.');

  const revision = submissionType === 'resubmission';
  const exception = context.sellerExceptions[gse];
  if (phase === 'pipeline-revisions' && !revision) return finish('not-permitted', 'NEW_UAD26_CLOSED', 'Beginning May 20, 2027, all new UCDP submissions must use UAD 3.6.');
  if (revision && initial >= '2027-05-20') return finish('not-permitted', 'INVALID_ORIGINAL_DATE', 'A qualifying UAD 2.6 resubmission must refer to a report initially submitted before May 20, 2027.');
  // A valid pre-mandate legacy pipeline revision does not need an exception.
  if (!(revision && initial < '2026-11-02')) {
    if (exception === 'unknown') return finish('undetermined', 'SELLER_EXCEPTION_UNKNOWN', UNKNOWN_EXCEPTION_MESSAGE);
    if (exception === 'none') return finish('not-permitted', 'SELLER_EXCEPTION_REQUIRED', 'This workflow requires the direct Seller’s applicable exception from this GSE. Appraisers and AMCs do not independently receive the exception.');
  }
  const reduced = phase === 'reduced-functionality';
  const consequence = reduced ? {
    tool: gse === 'fannieMae' ? 'Collateral Underwriter' : 'Loan Collateral Advisor',
    expectedGseRiskScore: gse === 'fannieMae' ? 999 : 99,
    valueRepresentationWarrantyReliefEligible: false,
  } : null;
  return finish('permitted', revision ? 'QUALIFYING_RESUBMISSION' : 'SELLER_EXCEPTION', reduced
    ? 'UAD 2.6 receives reduced GSE collateral-review functionality. These loans are not eligible for applicable collateral representations-and-warranties relief for value. The displayed GSE sentinel score is not an AppraisalIQ risk score.'
    : 'UAD 2.6 is permitted in this qualifying workflow, subject to applicable investor requirements.', consequence);
}
