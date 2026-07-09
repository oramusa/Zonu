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
import { computeScore, recFromScore, scanFairHousingLanguage, diffLevel, buildBiasAnalysis } from '../src/scoring.js';

function cleanReport(overrides = {}) {
  return {
    salesComparison: {
      appraisedValue: '100000',
      comps: [{ compNumber: 1, salePrice: '100000' }],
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
  test('zero comps forces score 100 / reject, with an explanatory flag', () => {
    const sd = computeScore({ salesComparison: { appraisedValue: '', comps: [] } });
    assert.equal(sd.score, 100);
    assert.equal(sd.recommendation, 'reject');
    assert.ok(sd.flags.some((f) => f.fieldKey === 'insufficientData'));
  });

  test('comps present but no appraised value also triggers the guard', () => {
    const sd = computeScore({ salesComparison: { appraisedValue: '', comps: [{ compNumber: 1, salePrice: '100000' }] } });
    assert.equal(sd.score, 100);
    assert.equal(sd.recommendation, 'reject');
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
      salesComparison: { comps: [{ compNumber: 1, salePrice: '100000' }], appraisedValue: '100000' },
      narrativeTexts: { neighborhoodDescription: 'This is a predominantly minority area. The unemployment rate in the area tends to run higher than the countywide norm.' },
    });
    assert.match(sd.scoreExplanation, /direct\/high-confidence/);
    assert.match(sd.scoreExplanation, /economic-proxy, lower confidence/);
  });
});
