/* ============================================================================
 * backend/test/scoring.test.js
 *
 * Regression tests for the deterministic scoring engine (scoring.js). These
 * lock in behavior found and fixed during the 2026-07 validation pass against
 * real 1004 PDFs — run these before touching scoring.js so a future change
 * can't silently reintroduce a bug that was already found and fixed once.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore, recFromScore, scanFairHousingLanguage, diffLevel, diffLevelCompat, buildBiasAnalysis, buildFieldExplanation, checkAdjustmentArithmetic, parseDollarSigned, computeCompScore } from '../src/scoring.js';

function cleanReport(overrides = {}) {
  return {
    siteAndImprovements: { grossLivingArea: '1000' },
    salesComparison: {
      appraisedValue: '100000',
      comps: [{ compNumber: 1, salePrice: '100000', grossLivingArea: '1000' }],
    },
    narrativeTexts: { neighborhoodDescription: 'A quiet, well-maintained street.' },
    ...overrides,
  };
}

describe('recFromScore band boundaries', () => {
  test('null/undefined score returns null', () => {
    assert.equal(recFromScore(null), null);
    assert.equal(recFromScore(undefined), null);
  });

  test('39 and below is approve', () => {
    assert.equal(recFromScore(0), 'approve');
    assert.equal(recFromScore(39), 'approve');
  });

  test('40-69 is review', () => {
    assert.equal(recFromScore(40), 'review');
    assert.equal(recFromScore(69), 'review');
  });

  test('above 69 is reject', () => {
    assert.equal(recFromScore(70), 'reject');
    assert.equal(recFromScore(100), 'reject');
  });
});

describe('computeScore — insufficient-data guard', () => {
  // Regression test for: empty/blank-template documents (0 comps) previously
  // scored 0 ("lowest risk") and showed recommendation "approve", because
  // computeScore only derives risk from comp-vs-subject field diffs — no
  // comps meant nothing to diff. Found via the "Form 1004 empty.pdf" fixture.
  test('zero comps yields unscored review, with an explanatory flag', () => {
    const sd = computeScore({ salesComparison: { appraisedValue: '', comps: [] } });
    assert.equal(sd.score, null);
    assert.equal(sd.recommendation, 'review');
    assert.ok(sd.flags.some((f) => f.fieldKey === 'insufficientData'));
  });

  test('comps present but no appraised value also triggers the guard', () => {
    const sd = computeScore({ salesComparison: { appraisedValue: '', comps: [{ compNumber: 1, salePrice: '100000' }] } });
    assert.equal(sd.score, null);
    assert.equal(sd.recommendation, 'review');
  });

  test('a normal report with real data is unaffected by the guard', () => {
    const sd = computeScore(cleanReport());
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
    assert.equal(sd.recommendation, 'approve');
  });
});

describe('computeScore — Fair Housing tiering and calibration floor', () => {
  // Regression test for: recurring appraiser-template boilerplate (e.g. "the
  // unemployment rate in the area tends to run higher than the countywide
  // norm") triggered full-weight Fair Housing flags on nearly every report
  // from certain markets, risking reviewers tuning out real flags. Economic-
  // proxy language should still be flagged, but at reduced weight/severity.
  test('economic-proxy language alone does not force "review"', () => {
    const sd = computeScore(cleanReport({
      narrativeTexts: { neighborhoodDescription: 'The unemployment rate in the area tends to run higher than the countywide norm.' },
    }));
    assert.equal(sd.recommendation, 'approve');
    const fhFlag = sd.flags.find((f) => f.fieldKey === 'fairHousingLanguage');
    assert.equal(fhFlag.severity, 'yellow');
    assert.equal(fhFlag.points, 5);
  });

  // Regression test for: a report with a clean comp set (avgCompScore near 0)
  // but genuine coded/demographic language could still net a score under 40
  // and show recommendation "approve" — since FAIR_HOUSING_MAX_PENALTY (30) is
  // below the "review" threshold (>39). Direct coded-language flags must
  // always push the recommendation to at least "review", never "approve".
  test('direct coded-language always floors recommendation to at least review', () => {
    const sd = computeScore(cleanReport({
      narrativeTexts: { neighborhoodDescription: 'This is a predominantly minority area that is in transition.' },
    }));
    assert.notEqual(sd.recommendation, 'approve');
    assert.ok(sd.score >= 40);
    const fhFlag = sd.flags.find((f) => f.fieldKey === 'fairHousingLanguage' && f.term === 'predominantly');
    assert.equal(fhFlag.severity, 'red');
    assert.equal(fhFlag.points, 15);
  });
});

describe('scanFairHousingLanguage detection passes', () => {
  test('exact-term match is found with correct source label', () => {
    const flags = scanFairHousingLanguage({ narrativeTexts: { neighborhoodDescription: 'A gentrifying block near downtown.' } });
    assert.ok(flags.some((f) => f.term === 'gentrifying' && f.detectionMethod === 'exact-match'));
  });

  test('word-proximity match fires within the window', () => {
    const flags = scanFairHousingLanguage({
      narrativeTexts: { allNarrativesCombined: 'The subject is in an urban setting that has shown some decline recently near downtown.' },
    });
    assert.ok(flags.some((f) => f.detectionMethod === 'proximity-match' && f.term.includes('urban')));
  });

  test('word-proximity does NOT fire when terms are far apart', () => {
    const farText = 'urban ' + Array(30).fill('filler').join(' ') + ' decline';
    const flags = scanFairHousingLanguage({ narrativeTexts: { allNarrativesCombined: farText } });
    assert.ok(!flags.some((f) => f.detectionMethod === 'proximity-match'));
  });

  test('otherNarrativeSections entries are scanned with their own section as source', () => {
    const flags = scanFairHousingLanguage({
      narrativeTexts: {
        otherNarrativeSections: [{ sectionTitle: 'Site Comments', text: 'Neighborhood is in transition and values are declining.' }],
      },
    });
    assert.ok(flags.some((f) => f.source === 'Site Comments'));
  });
});

describe('diffLevel field comparison', () => {
  test('identical values are "none"', () => {
    assert.equal(diffLevel('C3', 'C3', 'condition'), 'none');
  });

  test('categorical mismatch is always "major"', () => {
    assert.equal(diffLevel('Fee Simple', 'Leasehold', 'feeSimple'), 'major');
  });

  test('numeric field within minor threshold', () => {
    // salePrice minor/major thresholds — a small percentage difference should be "minor" or "none", not "major"
    assert.notEqual(diffLevel('101000', '100000', 'salePrice'), 'major');
  });
});

describe('diffLevel — net adjustment sign/polarity does not affect flagging', () => {
  // Regression coverage for: the SYSTEM_PROMPT treats a dropped adjustment
  // sign as a serious extraction error. parsePct() (scoring.js) strips
  // everything but digits/dot via /[^0-9.]/, which incidentally also strips
  // any minus sign — so magnitude-based threshold flagging is already
  // sign-agnostic today. These tests lock that in, so a future "fix" to
  // parsePct that starts respecting sign doesn't silently break the
  // `cPct >= thresholds.major` comparison (a negative cPct would never be
  // >= a positive threshold, which would stop flagging negative adjustments
  // entirely — a much worse regression than the one being guarded against).

  test('a large negative net adjustment is flagged "major", same as an equivalent positive one', () => {
    // netAdjustmentPct major threshold is 15% (Fannie Mae guideline) — 22%
    // magnitude should flag major regardless of sign.
    assert.equal(diffLevelCompat('-22%', 'n/a', 'netAdjustmentPct'), 'major');
  });

  test('the equivalent positive-signed value produces the identical flag', () => {
    assert.equal(diffLevelCompat('22%', 'n/a', 'netAdjustmentPct'), diffLevelCompat('-22%', 'n/a', 'netAdjustmentPct'));
  });

  test('buildFieldExplanation reports the magnitude, never a negative percentage', () => {
    const explanation = buildFieldExplanation('netAdjustmentPct', 'Net Adjustment (%)', 'n/a', '-22%', 'major');
    assert.match(explanation, /22\.0%/);
    assert.doesNotMatch(explanation, /-22/);
  });

  test('negative zero and positive zero both classify as "none" (no false flag from sign alone)', () => {
    assert.equal(diffLevelCompat('-0%', 'n/a', 'netAdjustmentPct'), 'none');
    assert.equal(diffLevelCompat('0%', 'n/a', 'netAdjustmentPct'), 'none');
  });

  test('malformed sign/stray-character input does not throw and still flags on magnitude', () => {
    // Real-world extraction noise: a double-negative or a misplaced minus
    // sign shouldn't crash the scorer — parsePct's digit-only regex should
    // still recover the "22" magnitude from either.
    assert.doesNotThrow(() => diffLevelCompat('--22%', 'n/a', 'netAdjustmentPct'));
    assert.equal(diffLevelCompat('--22%', 'n/a', 'netAdjustmentPct'), 'major');
    assert.doesNotThrow(() => diffLevelCompat('22-%', 'n/a', 'netAdjustmentPct'));
    assert.equal(diffLevelCompat('22-%', 'n/a', 'netAdjustmentPct'), 'major');
  });
});

describe('parseDollarSigned', () => {
  test('preserves a leading minus sign', () => {
    assert.equal(parseDollarSigned('-6900'), -6900);
  });

  test('preserves sign through $ and comma formatting', () => {
    assert.equal(parseDollarSigned('-$6,900'), -6900);
  });

  test('recognizes accounting-style parenthetical negatives', () => {
    assert.equal(parseDollarSigned('($6,900)'), -6900);
  });

  test('positive values are unaffected', () => {
    assert.equal(parseDollarSigned('$6,900'), 6900);
    assert.equal(parseDollarSigned('6900'), 6900);
  });

  test('empty/missing input returns 0, not NaN', () => {
    assert.equal(parseDollarSigned(''), 0);
    assert.equal(parseDollarSigned(undefined), 0);
  });
});

describe('checkAdjustmentArithmetic — comp-internal consistency ("verify" flag, #9)', () => {
  // This is the one check that can actually catch a dropped/flipped sign on
  // netAdjustment — diffLevel's magnitude-based flagging (parsePct) is
  // sign-agnostic by construction and blind to it (see the sibling describe
  // block above). This checks the arithmetic instead: salePrice +
  // netAdjustment should equal adjustedValue for THIS comp's own numbers.

  test('consistent arithmetic (correct sign) produces no flag', () => {
    const comp = { salePrice: '100000', netAdjustment: '-6900', adjustedValue: '93100' };
    assert.equal(checkAdjustmentArithmetic(comp), null);
  });

  test('a dropped negative sign on netAdjustment is caught as a mismatch', () => {
    // Should have been "-6900" (adjustedValue 93100); sign was dropped.
    const comp = { salePrice: '100000', netAdjustment: '6900', adjustedValue: '93100' };
    const flag = checkAdjustmentArithmetic(comp);
    assert.ok(flag);
    assert.equal(flag.severity, 'red');
    assert.equal(flag.fieldKey, 'adjustmentArithmeticMismatch');
  });

  test('flag is labeled/categorized distinctly as "verify", not a confirmed defect', () => {
    const comp = { salePrice: '100000', netAdjustment: '6900', adjustedValue: '93100' };
    const flag = checkAdjustmentArithmetic(comp);
    assert.equal(flag.field, 'Verify: Adjustment Arithmetic');
    assert.equal(flag.category, 'verify');
    assert.match(flag.explanation, /^Verify:/);
    assert.match(flag.explanation, /rather than a confirmed defect/);
  });

  test('flag weight is at least as high as the current highest-tier flags (20)', () => {
    const comp = { salePrice: '100000', netAdjustment: '6900', adjustedValue: '93100' };
    const flag = checkAdjustmentArithmetic(comp);
    assert.ok(flag.points >= 20);
  });

  test('small rounding differences within tolerance do not flag', () => {
    // $2 gap — within the $5 tolerance for rounding/display slack.
    const comp = { salePrice: '100000', netAdjustment: '-6900', adjustedValue: '93102' };
    assert.equal(checkAdjustmentArithmetic(comp), null);
  });

  test('a gap just outside tolerance does flag', () => {
    const comp = { salePrice: '100000', netAdjustment: '-6900', adjustedValue: '93110' };
    assert.ok(checkAdjustmentArithmetic(comp));
  });

  test('missing salePrice, netAdjustment, or adjustedValue skips the check rather than guessing', () => {
    assert.equal(checkAdjustmentArithmetic({ netAdjustment: '-6900', adjustedValue: '93100' }), null);
    assert.equal(checkAdjustmentArithmetic({ salePrice: '100000', adjustedValue: '93100' }), null);
    assert.equal(checkAdjustmentArithmetic({ salePrice: '100000', netAdjustment: '-6900' }), null);
  });

  test('computeCompScore includes the verify flag and counts it as red', () => {
    const comp = { compNumber: 1, salePrice: '100000', netAdjustment: '6900', adjustedValue: '93100' };
    const cs = computeCompScore(comp, { salePrice: '100000' }, []);
    assert.ok(cs.flags.some((f) => f.fieldKey === 'adjustmentArithmeticMismatch'));
    assert.equal(cs.red, 1);
  });

  test('computeCompScore does not add the flag when arithmetic is consistent', () => {
    const comp = { compNumber: 1, salePrice: '100000', netAdjustment: '-6900', adjustedValue: '93100' };
    const cs = computeCompScore(comp, { salePrice: '100000' }, []);
    assert.ok(!cs.flags.some((f) => f.fieldKey === 'adjustmentArithmeticMismatch'));
  });
});

describe('buildBiasAnalysis — shared by queue.js and bulkPoller.js', () => {
  // Regression test for: bulkPoller.js never rebuilt biasAnalysis from the
  // deterministic scanner's findings at all (it just read the AI's own
  // default riskLevel:"none"), meaning bulk-uploaded reports could never
  // surface real Fair Housing findings. Both callers now share this one
  // function instead of duplicating (and potentially diverging on) the logic.
  function report(text) {
    return {
      salesComparison: { comps: [{ compNumber: 1, salePrice: '100000' }], appraisedValue: '100000' },
      narrativeTexts: { neighborhoodDescription: text },
    };
  }

  test('no Fair Housing flags -> riskLevel "none"', () => {
    const ba = buildBiasAnalysis(computeScore(report('A quiet, well-maintained street.')));
    assert.equal(ba.riskLevel, 'none');
    assert.equal(ba.findings.length, 0);
  });

  // Economic-proxy-only (recurring boilerplate) must NOT read as "high" —
  // that would reintroduce the exact alert-fatigue problem the tiering fix
  // was built to solve, just at this later serialization step.
  test('economic-proxy-only flags -> riskLevel "medium", not "high"', () => {
    const ba = buildBiasAnalysis(computeScore(report('The unemployment rate in the area tends to run higher than the countywide norm.')));
    assert.equal(ba.riskLevel, 'medium');
    assert.ok(ba.findings.length > 0);
    assert.ok(ba.findings.every((f) => f.tier === 'economic-proxy'));
  });

  test('direct coded-language flags -> riskLevel "high"', () => {
    const ba = buildBiasAnalysis(computeScore(report('This is a predominantly minority area.')));
    assert.equal(ba.riskLevel, 'high');
    assert.ok(ba.findings.some((f) => f.tier === 'coded-language'));
  });

  test('findings carry tier and confidenceNote through for downstream consumers', () => {
    const ba = buildBiasAnalysis(computeScore(report('The unemployment rate in the area tends to run higher than the countywide norm.')));
    assert.ok(ba.findings[0].confidenceNote && ba.findings[0].confidenceNote.length > 0);
  });
});

describe('computeScore.scoreExplanation — audit trail text', () => {
  // Regression test for: the insufficientData flag/score-100 override had no
  // clear explanation in the audit trail text — a reader would just see a
  // number with no context on why. The explanation must make this legible.
  test('insufficient-data case has a clear, specific explanation', () => {
    const sd = computeScore({ salesComparison: { appraisedValue: '', comps: [] } });
    assert.match(sd.scoreExplanation, /could not be meaningfully scored/);
    assert.match(sd.scoreExplanation, /Human review is required/);
  });

  // Regression test for: the explanation text listed all Fair Housing flags
  // in one undifferentiated list, losing the direct-vs-economic-proxy
  // distinction that the score/severity already reflect.
  test('direct and economic-proxy Fair Housing language are explained separately', () => {
    const sd = computeScore({
      siteAndImprovements: { grossLivingArea: '1000' },
      salesComparison: { comps: [{ compNumber: 1, salePrice: '100000', grossLivingArea: '1000' }], appraisedValue: '100000' },
      narrativeTexts: { neighborhoodDescription: 'This is a predominantly minority area. The unemployment rate in the area tends to run higher than the countywide norm.' },
    });
    assert.match(sd.scoreExplanation, /direct\/high-confidence/);
    assert.match(sd.scoreExplanation, /economic-proxy, lower confidence/);
  });
});
