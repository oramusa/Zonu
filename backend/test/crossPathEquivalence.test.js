/* ============================================================================
 * backend/test/crossPathEquivalence.test.js
 *
 * ⚠️  IF YOU CHANGED scoring.js, aiAnalysis.js's SYSTEM_PROMPT schema, OR
 *     uadMapping.js — RUN THIS FILE. ⚠️
 *
 * The AI/PDF path (aiAnalysis.js) and the UAD 3.6 XML path (uadMapping.js)
 * are two independently-implemented extraction pipelines that both feed the
 * SAME computeScore(). Each has its own regression suite (aiAnalysis.test.js,
 * uadMapping.test.js) proving it correctly does what IT does — neither
 * proves the two paths produce comparable risk scores for the same
 * underlying real-world property, which is the actual product promise
 * (a bank shouldn't get a different risk verdict depending on whether their
 * appraisal arrived as a PDF or as UAD 3.6 XML). This file tests THAT.
 *
 * Companion to uadFieldCoverage.test.js, which proves WHICH fields diverge;
 * this file proves WHAT HAPPENS TO THE SCORE when they do.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore } from '../src/scoring.js';

// Minimal, hand-built "paired fixture" helper — NOT the real UAD mapper or
// AI extraction output, just enough of each shape to exercise computeScore
// the way each path actually would. Real UAD-shape correctness lives in
// uadMapping.test.js against the actual sample fixture; this file is about
// the RELATIONSHIP between the two shapes, not either one's correctness.
function baseReport(overrides = {}) {
  const report = {
    salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000' }] },
    siteAndImprovements: {}, narrativeTexts: {}, ...overrides,
  };
  // Neutral area evidence keeps these tests about their original rating,
  // adjustment and Fair Housing differences, rather than incomplete input.
  report.siteAndImprovements = { grossLivingArea: '2000', ...report.siteAndImprovements };
  report.salesComparison.comps = report.salesComparison.comps.map(comp => ({ grossLivingArea: '2000', ...comp }));
  return report;
}

describe('cross-path equivalence — clean, fully matching comp', () => {
  test('AI-style (single condition/quality) and UAD-style (matching interior/exterior) score identically', () => {
    const aiStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', condition: 'C4', qualityOfConstruction: 'Q4', grossLivingArea: '2000' }] },
      siteAndImprovements: { condition: 'C4', quality: 'Q4', grossLivingArea: '2000' },
    }));
    const uadStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4', grossLivingArea: '2000' }] },
      siteAndImprovements: { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4', grossLivingArea: '2000' },
    }));
    assert.equal(aiStyle.score, uadStyle.score);
    assert.equal(aiStyle.recommendation, uadStyle.recommendation);
    assert.equal(aiStyle.score, 0);
  });
});

describe('cross-path equivalence — uniform condition/quality mismatch', () => {
  // A source that only has ONE rating (AI/PDF) can only ever express "fully
  // matches" or "fully mismatches" — never a partial split. This is the
  // case where that's fine: both interior and exterior are ACTUALLY wrong
  // on the real property, so the AI path's backfill (same value copied to
  // both axes) happens to be accurate, and both paths should score the same.
  test('subject C4/Q4 vs comp C6/Q6, wrong on both axes — same score either way', () => {
    const aiStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', condition: 'C6', qualityOfConstruction: 'Q6' }] },
      siteAndImprovements: { condition: 'C4', quality: 'Q4' },
    }));
    const uadStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', interiorCondition: 'C6', exteriorCondition: 'C6', interiorQuality: 'Q6', exteriorQuality: 'Q6' }] },
      siteAndImprovements: { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' },
    }));
    assert.equal(aiStyle.score, uadStyle.score);
  });
});

describe('cross-path equivalence — axis-specific mismatch (a real UAD-only capability)', () => {
  // THIS is the case the AI/PDF path structurally cannot represent: interior
  // matches (C4=C4) but exterior doesn't (C4 vs C6) — a real, common
  // scenario (e.g. fresh exterior paint, dated interior, or vice versa).
  // Not a bug to fix — a documented capability gap to keep visible. The
  // closest an AI-shaped fixture can get is "as if" using the single legacy
  // field, which necessarily collapses to either the fully-match or
  // fully-mismatch case above. This test asserts the UAD-native partial
  // case scores STRICTLY BETWEEN those two — proving the split fields are
  // actually distinguishing partial mismatches, not just working by luck.
  test('interior-only-match scores strictly between the clean and uniform-mismatch cases', () => {
    const partialMismatch = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', interiorCondition: 'C4', exteriorCondition: 'C6', interiorQuality: 'Q4', exteriorQuality: 'Q4' }] },
      siteAndImprovements: { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' },
    }));
    const cleanMatch = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' }] },
      siteAndImprovements: { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' },
    }));
    const uniformMismatch = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', interiorCondition: 'C6', exteriorCondition: 'C6', interiorQuality: 'Q6', exteriorQuality: 'Q6' }] },
      siteAndImprovements: { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' },
    }));
    assert.ok(partialMismatch.score > cleanMatch.score);
    assert.ok(partialMismatch.score < uniformMismatch.score);
  });
});

describe('cross-path equivalence — adjustment threshold boundary (Fannie Mae 15%/25%)', () => {
  // FIXED 2026-07-09 — writing this test originally surfaced a critical,
  // pre-existing bug (live since the first commit, affecting BOTH ingestion
  // paths equally): buildSubjectValues() correctly hardcodes
  // subjectValues.netAdjustmentPct/grossAdjustmentPct to '—' for the subject
  // (it has no such concept), but two independent blank-guards — one in
  // computeCompScore's field loop, one inside diffLevel() itself — both
  // gated on the subject side being non-blank, making these two Fannie Mae
  // hard-guideline checks (net adjustment >15%, gross adjustment >25%)
  // unreachable for any report. Both guards now carve out an exception for
  // COMP_ONLY_THRESHOLD_FIELDS (see scoring.js). These tests assert the
  // CORRECT behavior now that it's fixed.
  test('40%/60% adjustment flags major/red identically regardless of source shape', () => {
    const aiStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', netAdjustmentPct: '40%', grossAdjustmentPct: '60%' }] },
    }));
    const uadStyle = computeScore(baseReport({
      // UAD path computes this percentage itself (see uadMapping.js) —
      // fixture supplies the already-computed string, same as the AI path
      // would, since computeScore itself doesn't care how it got there.
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', netAdjustmentPct: '40%', grossAdjustmentPct: '60%' }] },
    }));
    assert.equal(aiStyle.score, uadStyle.score);
    const flagA = aiStyle.flags.find((f) => f.fieldKey === 'netAdjustmentPct');
    const flagU = uadStyle.flags.find((f) => f.fieldKey === 'netAdjustmentPct');
    assert.equal(flagA.severity, 'red');
    assert.equal(flagU.severity, 'red');
    assert.equal(aiStyle.flags.find((f) => f.fieldKey === 'grossAdjustmentPct').severity, 'red');
    assert.equal(uadStyle.flags.find((f) => f.fieldKey === 'grossAdjustmentPct').severity, 'red');
  });

  test('a clean adjustment (well under threshold) produces no flag', () => {
    const sd = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', netAdjustmentPct: '5%', grossAdjustmentPct: '10%' }] },
    }));
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'netAdjustmentPct' || f.fieldKey === 'grossAdjustmentPct'));
  });

  test('minor band (10-15% net, 20-25% gross) flags yellow, not red', () => {
    const sd = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000', netAdjustmentPct: '12%', grossAdjustmentPct: '22%' }] },
    }));
    assert.equal(sd.flags.find((f) => f.fieldKey === 'netAdjustmentPct').severity, 'yellow');
    assert.equal(sd.flags.find((f) => f.fieldKey === 'grossAdjustmentPct').severity, 'yellow');
  });
});

describe('cross-path equivalence — Fair Housing language regardless of narrative structure', () => {
  // AI path: named field. UAD path: generic otherNarrativeSections entry
  // with an unrelated category label (matching how real UAD commentary is
  // structured — see uadMapping.js structural difference #3). Same
  // underlying language should be caught identically either way.
  const codedPhrase = 'This is a predominantly minority area.';

  test('coded language in a named AI field vs. a generic UAD commentary block scores identically', () => {
    const aiStyle = computeScore(baseReport({
      narrativeTexts: { neighborhoodDescription: codedPhrase },
    }));
    const uadStyle = computeScore(baseReport({
      narrativeTexts: { otherNarrativeSections: [{ sectionTitle: 'Market', text: codedPhrase }] },
    }));
    assert.equal(aiStyle.score, uadStyle.score);
    assert.equal(aiStyle.recommendation, uadStyle.recommendation);
    assert.ok(aiStyle.flags.some((f) => f.fieldKey === 'fairHousingLanguage'));
    assert.ok(uadStyle.flags.some((f) => f.fieldKey === 'fairHousingLanguage'));
  });
});

describe('cross-path equivalence — noUsableData guard fires identically from both directions', () => {
  test('zero comps yields unscored review whether the empty result looks AI-shaped or UAD-shaped', () => {
    const aiStyle = computeScore({ salesComparison: { appraisedValue: '', comps: [] }, narrativeTexts: {} });
    const uadStyle = computeScore({ salesComparison: { appraisedValue: '', comps: [] }, siteAndImprovements: {}, narrativeTexts: {} });
    assert.equal(aiStyle.score, null);
    assert.equal(uadStyle.score, null);
    assert.equal(aiStyle.recommendation, uadStyle.recommendation);
  });
});

describe('cross-path equivalence — KNOWN, DOCUMENTED coverage-gap divergence (quantified)', () => {
  // This test does NOT assert equivalence — it asserts and QUANTIFIES the
  // opposite, on purpose. See uadFieldCoverage.test.js and uadMapping.js's
  // module header for the full explanation. As of 2026-07-09, uadMapping.js
  // covers 23/36 FIELD_GROUPS keys (up from 11/36) — the gap has SHRUNK, not
  // disappeared. (Denominator became 23/37 on 2026-07-27 when actualAge was
  // added as a newly-scored, still-UAD-unmapped field — same gap, bigger
  // FIELD_GROUPS list.) This test's field selection was updated to use only
  // fields still genuinely unmapped after that pass (functionalUtility,
  // garageCarport, roomsBelowGrade — see uadMapping.js's coverage-gap-
  // closure comment for why roomsBelowGrade specifically was excluded
  // despite being investigated: real xPath exists, but comp-level ROOMS
  // data in our one sample is too sparse to count reliably). heatingCooling
  // and fireplace were REMOVED from this test's field list — they're real
  // UAD capabilities now, using them here would overstate the current gap.
  test('identical real-world mismatches score differently when several are on UAD-unmapped fields', () => {
    const sharedComp = { compNumber: 1, salePrice: '300000', interiorCondition: 'C6', exteriorCondition: 'C6', interiorQuality: 'Q6', exteriorQuality: 'Q6' };
    const sharedSubject = { interiorCondition: 'C4', exteriorCondition: 'C4', interiorQuality: 'Q4', exteriorQuality: 'Q4' };

    // AI-shaped: the SAME condition/quality mismatch, PLUS mismatches on
    // fields uadMapping.js still doesn't populate (functionalUtility,
    // garageCarport, roomsBelowGrade) — representing a real property where
    // the appraiser's PDF documents all of these, but the UAD mapper
    // (today) still can't see them.
    const aiStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [{
        ...sharedComp, condition: 'C6', qualityOfConstruction: 'Q6', // legacy fields, ignored once interior/exterior present
        garageCarport: 'None', functionalUtility: 'Poor', roomsBelowGrade: '0',
      }] },
      siteAndImprovements: { ...sharedSubject, garageCarport: '2 Car Attached', functionalUtility: 'Average', roomsBelowGrade: '3' },
    }));

    // UAD-shaped: identical condition/quality mismatch, but the other real
    // mismatches are simply invisible (blank on both sides -> skipped by
    // computeCompScore's field loop), matching uadMapping.js's actual
    // current output shape (verified against the real fixture — see
    // uadMapping.test.js's "roomsBelowGrade is deliberately still blank" test).
    const uadStyle = computeScore(baseReport({
      salesComparison: { appraisedValue: '300000', comps: [sharedComp] },
      siteAndImprovements: sharedSubject,
    }));

    assert.ok(
      uadStyle.score < aiStyle.score,
      `Expected UAD-sourced score (${uadStyle.score}) to be lower than the AI-sourced score ` +
      `(${aiStyle.score}) for the same underlying mismatches — if this fails because they're now ` +
      `EQUAL, uadMapping.js's coverage has caught up further and this test (and its comment) should ` +
      `be updated to reflect that, not silently changed to pass.`
    );
  });
});
