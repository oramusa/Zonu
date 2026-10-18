import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { evaluateHighestAndBestUse as evaluateHbu, attachPolicyReview } from '../src/policyReview.js';
import { parseUadXml, mapUadToInternalSchema } from '../src/uadMapping.js';
import { computeScore, buildBiasAnalysis } from '../src/scoring.js';

const supported = { legallyPermissible: true, physicallyPossible: true, financiallyFeasible: false, maximallyProductive: false,
  presentUseIsHighestAndBestUse: false, residentialHighestAndBestUse: true, primarilyResidential: true,
  commentary: 'Residential redevelopment is financially feasible and maximally productive; present residential improvements have obsolescence.' };
const sample = name => mapUadToInternalSchema(parseUadXml(fs.readFileSync(new URL(`fixtures/uad36/${name}_Appraisal_v1.4.xml`, import.meta.url), 'utf8')));

test('missing PDF provenance stays unknown while XML paths retain deterministic provenance', () => {
  for (const ingestionPath of ['legacy-pdf', 'bulk-pdf']) {
    const parsed = attachPolicyReview({}, {}, { ingestionPath });
    assert.equal(parsed.analysisAudit.extraction.method, 'unknown');
    assert.equal(parsed.analysisAudit.extraction.mappingVersion, undefined);
    assert.ok(parsed.analysisAudit.extraction.evidenceQuality.includes('original PDF'));
  }
  for (const ingestionPath of ['uad36-zip', 'bulk-uad36-zip']) {
    assert.equal(attachPolicyReview({}, {}, { ingestionPath }).analysisAudit.extraction.method, 'deterministic-xml');
  }
  const audit = { method: 'probabilistic-ai-extraction', model: 'synthetic-model', auditRecordedAt: '2026-10-18T00:00:00Z' };
  assert.deepEqual(attachPolicyReview({ extractionAudit: audit }).analysisAudit.extraction, audit);
});

test('present use differs from supported residential HBU without flagging difference', () => assert.deepEqual(evaluateHbu(supported, '3.6'), []));
test('primary nonresidential use flagged with source evidence', () => {
  const findings = evaluateHbu({ ...supported, primarilyResidential: false, sources: { primarilyResidential: 'SubjectProperty/PROPERTY_USE_SUMMARY/PropertyPrimarilyResidentialUseIndicator' } }, '3.6');
  assert.equal(findings[0].code, 'PRIMARY_NONRESIDENTIAL_USE');
  assert.ok(findings[0].evidence.some(e => e.value === false && e.source.endsWith('PropertyPrimarilyResidentialUseIndicator')));
});
test('unsupported HBU conclusion flagged without inventing a residential conclusion', () => {
  assert.ok(evaluateHbu({ ...supported, commentary: '' }, '3.6').some(f => f.code === 'HBU_SUPPORT_REQUIRED'));
  assert.ok(evaluateHbu({}, '3.6').some(f => f.code === 'HBU_RESIDENTIAL_UNCONFIRMED'));
});
test('positive present-use HBU conclusion conflicts with a negative test', () => assert.ok(evaluateHbu({ ...supported, presentUseIsHighestAndBestUse: true }, '3.6').some(f => f.code === 'HBU_INCONSISTENT')));
test('all positive present-use tests conflict with a negative final conclusion', () => assert.ok(evaluateHbu({ ...supported, financiallyFeasible: true, maximallyProductive: true }, '3.6').some(f => f.code === 'HBU_INCONSISTENT')));
test('UAD 3.6 HBU rules never apply to legacy reports', () => assert.deepEqual(evaluateHbu({ primarilyResidential: false }, '2.6'), []));
test('verified sample HBU paths preserve true/false/null and commentary', () => {
  const parsed = sample('MH1');
  assert.equal(parsed.highestAndBestUse.primarilyResidential, true);
  assert.equal(parsed.highestAndBestUse.legallyPermissible, true);
  assert.equal(parsed.highestAndBestUse.residentialHighestAndBestUse, null);
  assert.ok(parsed.highestAndBestUse.commentary);
});
test('proposed FHA planning profile stays disabled and has no production scoring effect', () => {
  const profile = JSON.parse(fs.readFileSync(new URL('../policy/fha-mpr-proposed.json', import.meta.url)));
  assert.equal(profile.status, 'Proposed'); assert.equal(profile.enforcement, 'Disabled');
  for (const rule of profile.rules) { assert.equal(rule.status, 'Proposed'); assert.equal(rule.enforcement, 'Disabled'); assert.equal(rule.effectiveDate, 'Pending final FHA policy'); }
  const parsed = sample('SF1'); const before = computeScore(parsed);
  parsed._scoreDetail = before;
  attachPolicyReview(parsed, { loanProgram: 'FHA' }, { ingestionPath: 'uad36-zip' });
  assert.deepEqual(computeScore(parsed), before);
  assert.equal(parsed.analysisAudit.configuration.fhaProposedRules, 'disabled');
});
test('GSE compliance stays separate from risk and preserves all six sample scores', () => {
  for (const name of ['SF1', 'Condo1', 'Coop1', 'MH1', 'MH2', '2to4unit']) {
    const parsed = sample(name); const before = computeScore(structuredClone(parsed));
    parsed._scoreDetail = before; parsed.qualityScore = before.score; parsed.recommendation = before.recommendation;
    attachPolicyReview(parsed, { gse: 'fannieMae', currentSubmissionDate: '2027-06-28', submissionType: 'new', reportFormat: '2.6' }, { ingestionPath: 'uad36-zip' });
    assert.equal(parsed.complianceReview.context.reportFormat, '3.6');
    assert.deepEqual(computeScore(parsed), before); assert.equal(parsed.qualityScore, before.score);
    assert.equal(parsed.recommendation, before.recommendation); assert.equal(parsed.analysisAudit.scoringSourceSha256.length, 64);
  }
});
test('Fair Housing flags include neutral status, exact text and location without weight changes', () => {
  const parsed = sample('SF1');
  parsed.narrativeTexts = { otherNarrativeSections: [{ sectionTitle: 'Market', sourcePath: 'VALUATION_COMMENTARY[0]/ValuationCommentText', text: 'This is a desirable neighborhood.' }] };
  const score = computeScore(parsed);
  const flags = score.flags.filter(f => f.fieldKey === 'fairHousingLanguage');
  assert.ok(flags.length);
  for (const flag of flags) {
    assert.equal(flag.reviewStatus, 'potential Fair Housing review issue');
    assert.equal(flag.evidence.sourcePath, 'VALUATION_COMMENTARY[0]/ValuationCommentText');
    assert.ok(flag.context.includes(flag.term)); assert.ok(flag.evidence.endOffset > flag.evidence.startOffset);
  }
  assert.equal(buildBiasAnalysis(score).findings[0].source, 'Market');
});
test('legacy PDF standard remains unknown unless user supplies context', () => {
  const parsed = { _scoreDetail: { score: 1 } };
  attachPolicyReview(parsed);
  assert.equal(parsed.complianceReview.status, 'undetermined');
  assert.equal(parsed.analysisAudit.reportMetadata.reportFormat, null);
});

test('AI output cannot establish report format or override user submission context', () => {
  const parsed = { reportMetadata: { reportFormat: '3.6' }, highestAndBestUse: supported };
  attachPolicyReview(parsed, { reportFormat: '2.6', gse: 'fannieMae', currentSubmissionDate: '2026-11-02', submissionType: 'new', sellerExceptions: { fannieMae: 'none' } });
  assert.equal(parsed.complianceReview.status, 'not-permitted');
  assert.equal(parsed.analysisAudit.reportMetadata.reportFormat, '2.6');
  assert.deepEqual(parsed.complianceReview.propertyFindings, []);
});
