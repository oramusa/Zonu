import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { evaluateSubmissionPolicy, normalizePolicyContext } from './submissionPolicy.js';
import { evaluateFannieMaeComparablePolicy } from './fannieMaeComparablePolicy.js';

export const REVIEW_NOTICE = 'Decision support only. Human review of source evidence is required; recommendations are not automatic loan approval or rejection decisions.';
const scoringHash = createHash('sha256').update(readFileSync(new URL('./scoring.js', import.meta.url))).digest('hex');

// Evidence is mapped only from the repository's Appendix D-1 sample fields.
// Explicit residential HBU/present-use conclusions are not inferred from text.
export function evaluateHighestAndBestUse(evidence, reportFormat) {
  if (reportFormat !== '3.6') return [];
  const hbu = evidence || {};
  const findings = [];
  const add = (code, message, fields) => findings.push({ code, message, category: 'gse-compliance', severity: 'review',
    evidence: fields.map(field => ({ field, value: hbu[field] ?? null, source: hbu.sources?.[field] || 'Reviewer-supplied conclusion; XML mapping not established' })),
    humanReviewRequired: true });
  const tests = ['legallyPermissible', 'physicallyPossible', 'financiallyFeasible', 'maximallyProductive'];
  if (hbu.primarilyResidential === false || hbu.residentialHighestAndBestUse === false || hbu.nonresidentialUseSubordinate === false) {
    add('PRIMARY_NONRESIDENTIAL_USE', 'Potential property eligibility issue: highest and best use must be residential and nonresidential use subordinate. Confirm the applicable investor requirements.', ['primarilyResidential', 'residentialHighestAndBestUse', 'nonresidentialUseSubordinate']);
  }
  if (hbu.presentUseIsHighestAndBestUse === true && tests.some(field => hbu[field] === false)) {
    add('HBU_INCONSISTENT', 'The report says present use is highest and best use, but at least one of the four HBU tests is negative. Review the conflicting source fields.', ['presentUseIsHighestAndBestUse', ...tests]);
  }
  if (hbu.presentUseIsHighestAndBestUse === false && tests.every(field => hbu[field] === true)) {
    add('HBU_INCONSISTENT', 'All four reported present-use HBU tests are positive, but the report says present use is not highest and best use. Review the conflicting source fields and commentary.', ['presentUseIsHighestAndBestUse', ...tests, 'commentary']);
  }
  if (tests.some(field => typeof hbu[field] !== 'boolean') || typeof hbu.presentUseIsHighestAndBestUse !== 'boolean' ||
      (hbu.presentUseIsHighestAndBestUse === false && !hbu.commentary?.trim())) {
    add('HBU_SUPPORT_REQUIRED', 'Review the HBU tests and supporting commentary. A difference between present use and residential highest and best use is not itself a failure.', [...tests, 'presentUseIsHighestAndBestUse', 'commentary']);
  }
  if (typeof hbu.residentialHighestAndBestUse !== 'boolean') {
    add('HBU_RESIDENTIAL_UNCONFIRMED', 'Residential HBU is not independently established by the mapped indicators. Review the HBU commentary; no conclusion is inferred automatically.', ['commentary']);
  }
  return findings;
}

export function attachPolicyReview(parsed, input = {}, { ingestionPath = 'legacy-pdf', packageFindings = [] } = {}) {
  const context = normalizePolicyContext(input);
  // XML detection takes precedence over a user-supplied format claim.
  const detectedMetadata = ingestionPath.includes('uad36-zip') ? parsed.reportMetadata : null;
  if (detectedMetadata?.reportFormat) context.reportFormat = detectedMetadata.reportFormat;
  const fannieMaeComparableReview = evaluateFannieMaeComparablePolicy(parsed,context,{ingestionPath});
  parsed.complianceReview = {
    ...evaluateSubmissionPolicy(context),
    propertyFindings: context.programProfile === 'fha' ? [] : evaluateHighestAndBestUse(detectedMetadata ? parsed.highestAndBestUse : null, context.reportFormat),
    packageFindings, scoringImpact: 'none',
    ...(fannieMaeComparableReview ? {fannieMaeComparableReview} : {}),
  };
  parsed.analysisAudit = {
    processedAt: new Date().toISOString(), ingestionPath,
    policyVersion: parsed.complianceReview.version, scoringVersion: parsed._scoreDetail?.methodology?.version || 'v3',
    hbuRuleVersion: context.programProfile === 'fha' ? null : 'uad36-hbu-consistency-2026-10-12-v2',
    scoringSourceSha256: scoringHash,
    extraction: parsed.extractionAudit || (ingestionPath.includes('uad36-zip')
      ? { method: 'deterministic-xml', mappingVersion: 'uad36-mapping-policy-v1', model: null }
      : { method: 'unknown', model: null, evidenceQuality: 'Extraction provenance was not recorded; verify against the original PDF.' }),
    reportMetadata: detectedMetadata || { reportFormat: context.reportFormat, detection: context.reportFormat ? 'user-supplied; not independently verified' : 'unknown PDF standard' },
    configuration: { policyEnforcement: 'advisory', scoreWeightsChanged: false, humanReviewRequired: true, fhaProposedRules: 'disabled' },
    notice: REVIEW_NOTICE,
  };
  return parsed;
}
