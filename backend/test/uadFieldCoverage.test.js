/* ============================================================================
 * backend/test/uadFieldCoverage.test.js
 *
 * FIELD-COVERAGE PARITY AUDIT — not a correctness test for the fields that
 * ARE mapped (uadMapping.test.js already covers that). This test exists to
 * make a specific, currently-live risk visible and intentional instead of
 * silently drifting:
 *
 *   computeCompScore()'s field loop SKIPS any field where either the
 *   subject or comp value is blank ('—'/''). rawScore is a literal SUM of
 *   mismatch points, NOT normalized by how many fields were actually
 *   checked. uadMapping.js currently populates only a fraction of
 *   FIELD_GROUPS' keys — every field it leaves blank is one FEWER
 *   opportunity for a UAD-sourced comp to accumulate any risk points at
 *   all, compared to an AI/PDF-sourced comp for the exact same real
 *   property. That means UAD-sourced reports are structurally biased
 *   toward LOWER (falsely "safer") risk scores today — not a hypothetical,
 *   a fact about the current mapping's coverage.
 *
 * This test doesn't fix that (deliberately — see CLAUDE.md / the 2026-07-09
 * cross-path equivalence design discussion for why coverage decisions are
 * made deliberately, not silently). It does two things:
 *
 *   1. Locks in the CURRENT coverage state (which keys are mapped vs.
 *      blank) against the real sample fixture, so any change to either
 *      FIELD_GROUPS or uadMapping.js's coverage is a visible, reviewed
 *      diff in this file — not a silent shift in what gets scored.
 *   2. Fails loudly if a FIELD_GROUPS key exists that this test doesn't
 *      know about (i.e. isn't in EITHER the mapped or blank list below) —
 *      catching the exact failure mode this test was written to prevent:
 *      someone adding a new FIELD_GROUPS entry without a corresponding
 *      UAD mapping decision.
 *
 * See uadMapping.js's field-by-field comments for the investigation into
 * which blank fields are genuinely mappable from UAD 3.6 data we already
 * have vs. structurally absent from the redesigned format.
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { FIELD_GROUPS } from '../src/scoring.js';
import { parseUadXml, mapUadToInternalSchema } from '../src/uadMapping.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'uad36', 'SF1_Appraisal_v1.4.xml');
const xmlText = fs.readFileSync(FIXTURE_PATH, 'utf8');
const result = mapUadToInternalSchema(parseUadXml(xmlText));

const ALL_FIELD_KEYS = FIELD_GROUPS.flatMap((g) => g.fields.map((f) => f.key));

// ── Comp-level coverage (as of 2026-07-09, closed from 11/36 to 23/36) ──
// Update these two lists deliberately whenever uadMapping.js's coverage
// changes. Moving a key from BLANK to MAPPED is a good thing — do it here
// as part of that change, not as an incidental side effect discovered by a
// failing test.
const COMP_MAPPED = new Set([
  'salePrice', 'grossLivingArea', 'pricePerSqft',
  'netAdjustment', 'netAdjustmentPct', 'grossAdjustmentPct', 'adjustedValue',
  'interiorCondition', 'exteriorCondition', 'interiorQuality', 'exteriorQuality',
  // Added 2026-07-09 — simple lookups:
  'aboveGradeBedrooms', 'aboveGradeBaths', 'dateOfSale', 'site', 'view',
  'designStyle', 'heatingCooling', 'basementFinished', 'feeSimple',
  // Added 2026-07-09 — list-filtering (AMENITY / COMPARABLE_ADJUSTMENT):
  'porchPatioDeck', 'saleOrFinancingConcessions', 'timeAdjustment',
]);
// fireplace, leasehold, and otherFeatures are IMPLEMENTED (real mapping
// code, verified working — comp 3 in this same fixture has real
// otherFeatures data: "IngroundPool") but happen to be genuinely empty for
// comp 1 specifically (no fireplace amenity, Fee Simple not Leasehold) —
// this audit measures comp 1's actual real-world values, same as it always
// has, not "does mapping code exist". Real absence of a value is a
// different thing from an unmapped field; both currently show as blank
// here for comp 1, worth remembering when reading this list.
const COMP_BLANK = new Set([
  'dataSource', 'verificationSource', 'location', 'leasehold',
  'roomCountTotal', 'roomsBelowGrade', 'functionalUtility',
  'energyEfficientItems', 'garageCarport', 'fireplace', 'otherFeatures',
  'dataSourceValue', 'effectiveDateSource',
  // Added 2026-07-27 — actualAge newly added to FIELD_GROUPS (was previously
  // extracted by aiAnalysis.js but silently discarded, never scored). Still
  // a hardcoded '' placeholder in uadMapping.js for both subject and comp —
  // genuinely unmapped, not yet implemented, tracked here same as any other
  // known gap.
  'actualAge',
]);

// ── Subject-level coverage (as of 2026-07-09, closed from 5/36 to 11/36) ─
// Deliberately smaller than the comp list — some FIELD_GROUPS keys
// (salePrice, netAdjustment*, adjustedValue, pricePerSqft, dataSourceValue,
// effectiveDateSource, dataSource, verificationSource, saleOrFinancingConcessions,
// timeAdjustment) are comp-only concepts by definition and can never apply
// to the subject regardless of mapping effort — not counted as a "gap"
// here, just not applicable.
const SUBJECT_NOT_APPLICABLE = new Set([
  'salePrice', 'netAdjustment', 'netAdjustmentPct', 'grossAdjustmentPct',
  'adjustedValue', 'pricePerSqft', 'dataSourceValue', 'effectiveDateSource',
  'dataSource', 'verificationSource', 'saleOrFinancingConcessions', 'timeAdjustment',
]);
const SUBJECT_MAPPED = new Set([
  'grossLivingArea', 'interiorCondition', 'exteriorCondition', 'interiorQuality', 'exteriorQuality',
  // Added 2026-07-09. NOTE: view and designStyle are real, extractable UAD
  // data (included here since the SUBJECT object genuinely has them) — but
  // scoring.js's buildSubjectValues hardcodes the SCORED subject value for
  // both to '—' regardless of ingestion path (a pre-existing characteristic
  // predating UAD work — the AI/PDF extraction schema has no
  // siteAndImprovements.view/designStyle either). They show here as
  // "mapped" (real data exists, useful for Compare Homes UI display) but
  // do NOT reduce the coverage-gap scoring bias the way the others do,
  // since neither path can ever score them. See crossPathEquivalence.test.js.
  'heatingCooling', 'porchPatioDeck', 'fireplace', 'otherFeatures',
  'designStyle', 'view',
]);

describe('UAD field-coverage parity audit — comp-level', () => {
  test('every FIELD_GROUPS key is accounted for in either COMP_MAPPED or COMP_BLANK', () => {
    const untracked = ALL_FIELD_KEYS.filter((k) => !COMP_MAPPED.has(k) && !COMP_BLANK.has(k));
    assert.deepEqual(
      untracked, [],
      `New FIELD_GROUPS key(s) added without a UAD mapping decision: ${untracked.join(', ')}. ` +
      `Either map them in uadMapping.js and add to COMP_MAPPED, or add to COMP_BLANK with a ` +
      `reason (mappable-but-not-done vs. no UAD 3.6 equivalent).`
    );
  });

  test('COMP_MAPPED and COMP_BLANK together cover exactly FIELD_GROUPS (no overlap, no gaps)', () => {
    assert.equal(COMP_MAPPED.size + COMP_BLANK.size, ALL_FIELD_KEYS.length);
    for (const k of COMP_MAPPED) assert.ok(!COMP_BLANK.has(k), `${k} listed in both sets`);
  });

  test('locks in which fields are ACTUALLY populated for a real UAD comp (comp 1)', () => {
    const comp = result.salesComparison.comps[0];
    const actuallyMapped = new Set(ALL_FIELD_KEYS.filter((k) => comp[k] !== undefined && comp[k] !== ''));
    assert.deepEqual(
      [...actuallyMapped].sort(), [...COMP_MAPPED].sort(),
      'Actual mapped-field set for comp 1 no longer matches COMP_MAPPED — either uadMapping.js\'s ' +
      'coverage changed (update COMP_MAPPED/COMP_BLANK above to match) or something regressed ' +
      '(a previously-mapped field went blank).'
    );
  });

  test('current coverage is 23/37 (~62%) — this number should only ever go up, and only deliberately', () => {
    // Denominator moved 36→37 because actualAge is a newly-scored FIELD_GROUPS
    // key (2026-07-27), not because coverage regressed — COMP_MAPPED.size is
    // unchanged at 23; actualAge landed in COMP_BLANK, same as any other
    // known-but-not-yet-mapped field.
    assert.equal(COMP_MAPPED.size, 23);
    assert.equal(ALL_FIELD_KEYS.length, 37);
  });
});

describe('UAD field-coverage parity audit — subject-level', () => {
  test('every FIELD_GROUPS key is accounted for in SUBJECT_MAPPED, SUBJECT_NOT_APPLICABLE, or genuinely blank', () => {
    const si = result.siteAndImprovements;
    const genuinelyBlank = ALL_FIELD_KEYS.filter(
      (k) => !SUBJECT_MAPPED.has(k) && !SUBJECT_NOT_APPLICABLE.has(k)
    );
    // Every key in this category should actually be blank on the subject —
    // if one of them has a real value, it was mapped without updating
    // SUBJECT_MAPPED above (same "make it visible" failure mode as the
    // comp-level test).
    for (const k of genuinelyBlank) {
      assert.ok(
        si[k] === undefined || si[k] === '',
        `${k} has a real subject value (${JSON.stringify(si[k])}) but isn't in SUBJECT_MAPPED — update the list above.`
      );
    }
  });

  test('locks in which fields are ACTUALLY populated for the real subject property', () => {
    const si = result.siteAndImprovements;
    const actuallyMapped = new Set(ALL_FIELD_KEYS.filter((k) => si[k] !== undefined && si[k] !== '' && !SUBJECT_NOT_APPLICABLE.has(k)));
    assert.deepEqual([...actuallyMapped].sort(), [...SUBJECT_MAPPED].sort());
  });
});
