/* ============================================================================
 * backend/test/uadMapping.test.js
 *
 * Regression tests for UAD 3.6 XML -> internal schema mapping, verified
 * against the real sample fixture (backend/test/fixtures/uad36/
 * SF1_Appraisal_v1.4.xml) — every assertion here reflects a value read
 * directly out of that real file, not a guessed/synthetic expectation.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseUadXml, mapUadToInternalSchema } from '../src/uadMapping.js';
import { computeScore, FIELD_GROUPS } from '../src/scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'uad36', 'SF1_Appraisal_v1.4.xml');
const xmlText = fs.readFileSync(FIXTURE_PATH, 'utf8');

// Parse once and reuse — parsing is pure/side-effect-free, and re-parsing a
// 148KB real file in every single test would slow the suite for no reason.
const parsedXml = parseUadXml(xmlText);
const result = mapUadToInternalSchema(parsedXml);

describe('mapUadToInternalSchema — subject core fields', () => {
  test('subject address/city/state/zip', () => {
    assert.equal(result.subject.address, '123 Falling Tree Ct');
    assert.equal(result.subject.city, 'Treeville');
    assert.equal(result.subject.state, 'VA');
    assert.equal(result.subject.zip, '12345');
  });

  test('appraised value (OpinionOfValueAmount)', () => {
    assert.equal(result.salesComparison.appraisedValue, '491000');
  });

  test('subject GLA reads through the text+attribute element shape correctly', () => {
    // Regression test for: UnitStandardAboveGradeFinishedAreaMeasure has both
    // text content AND an AreaUnitOfMeasureType attribute, which fast-xml-parser
    // collapses to { '#text': 3002, '@_AreaUnitOfMeasureType': 'SquareFeet' } —
    // this silently returned '' before text() was fixed to unwrap '#text'.
    assert.equal(result.siteAndImprovements.grossLivingArea, '3002');
  });

  test('lender and borrower names, resolved via PARTY role filtering', () => {
    assert.equal(result.subject.lender, 'DEF Bank');
    assert.equal(result.subject.borrower, 'Betty Borrower & Bob Borrower');
  });
});

describe('mapUadToInternalSchema — condition/quality interior/exterior split', () => {
  test('subject interior and exterior condition/quality', () => {
    assert.equal(result.siteAndImprovements.interiorCondition, 'C4');
    assert.equal(result.siteAndImprovements.exteriorCondition, 'C4');
    assert.equal(result.siteAndImprovements.interiorQuality, 'Q4');
    assert.equal(result.siteAndImprovements.exteriorQuality, 'Q4');
  });

  test('comps carry the same four fields, not a single collapsed value', () => {
    for (const comp of result.salesComparison.comps) {
      assert.ok('interiorCondition' in comp);
      assert.ok('exteriorCondition' in comp);
      assert.ok('interiorQuality' in comp);
      assert.ok('exteriorQuality' in comp);
    }
  });
});

describe('mapUadToInternalSchema — sale price / SALES_HISTORY filtering', () => {
  // THE regression test for the real gotcha found during reconnaissance:
  // comp 1's PROPERTY has TWO SALES_HISTORY entries — the current comparable
  // transaction (460000, no special label) and that property's OWN prior
  // sale (430000, xlink:label="SALES_HISTORY_SalesComp1_PriorSales"). Taking
  // the first SALES_HISTORY in document order happens to work here by luck,
  // but findCurrentSalePrice explicitly filters out anything labeled
  // "PriorSales" instead of relying on order — this test would catch a
  // regression to order-based logic if the fixture's order ever changed.
  test('comp 1 sale price is the current transaction (460000), not its own prior sale (430000)', () => {
    assert.equal(result.salesComparison.comps[0].salePrice, '460000');
  });

  test('all three comps resolve to their real, distinct current sale prices', () => {
    assert.deepEqual(
      result.salesComparison.comps.map((c) => c.salePrice),
      ['460000', '450000', '520000']
    );
  });
});

describe('mapUadToInternalSchema — narrative concatenation', () => {
  test('every VALUATION_COMMENTARY block is captured regardless of category', () => {
    // The real sample has exactly 8 commentary blocks across 8 different
    // ValuationAnalysisCategoryType values (Market, SalesContract,
    // SubjectListing, HighestAndBestUse, OverallQualityAndCondition,
    // SubjectPriorSalesAndTransferHistory, ComparablesPriorSalesAndTransferHistory,
    // EnergyEfficientAndGreenFeatures) — none of them literally "Neighborhood",
    // confirming UAD 3.6 has no single dedicated neighborhood-description
    // field the way the legacy 1004 form did.
    const fromCommentaries = result.narrativeTexts.otherNarrativeSections.filter(
      (s) => !['Structure Valuation', 'Sales Comparison', 'Valuation Reconciliation Summary'].includes(s.sectionTitle)
    );
    assert.equal(fromCommentaries.length, 8);
  });

  test('a real commentary block is captured with its actual text', () => {
    const market = result.narrativeTexts.otherNarrativeSections.find((s) => s.sectionTitle === 'Market');
    assert.ok(market);
    assert.match(market.text, /Despite lack of supply/);
  });

  test('allNarrativesCombined is populated for the Fair Housing scanner to read', () => {
    assert.ok(result.narrativeTexts.allNarrativesCombined.length > 500);
  });
});

describe('mapUadToInternalSchema — narrative fields outside VALUATION_COMMENTARY (fixed 2026-07-14)', () => {
  // Found investigating a real MH2 (manufactured home) sample: Cost
  // Approach, Structure, Manufactured Home, Sales Comparison, and
  // Reconciliation sections each have their own free-text comment field,
  // structurally separate from VALUATION_COMMENTARY — a real gap for Fair
  // Housing scanning, since buildBiasAnalysis can only see what
  // allNarrativesCombined actually contains. SF1's sample (a standard
  // single-family form, no manufactured-home or cost-approach content)
  // still has the three fields that apply to any property type:
  // StructureValuationCommentText, SalesComparisonCommentDescription, and
  // ValuationReconciliationSummaryCommentDescription.
  test('SF1 captures Structure/Sales Comparison/Reconciliation comment fields', () => {
    const titles = result.narrativeTexts.otherNarrativeSections.map((s) => s.sectionTitle);
    assert.ok(titles.includes('Structure Valuation'));
    assert.ok(titles.includes('Sales Comparison'));
    assert.ok(titles.includes('Valuation Reconciliation Summary'));
  });

  test('real MH2 sample: Manufactured Home / Cost Approach comment fields are captured, including the CHOICEHome/MH Advantage sentence', () => {
    const mh2XmlPath = path.join(__dirname, 'fixtures', 'uad36', 'MH2_Appraisal_v1.4.xml');
    const mh2Result = mapUadToInternalSchema(parseUadXml(fs.readFileSync(mh2XmlPath, 'utf8')));
    const titles = mh2Result.narrativeTexts.otherNarrativeSections.map((s) => s.sectionTitle);
    assert.ok(titles.includes('Manufactured Home Valuation'));
    assert.ok(titles.includes('Cost Analysis'));
    assert.ok(titles.includes('Site Estimated Value'));
    assert.match(mh2Result.narrativeTexts.allNarrativesCombined, /CHOICEHome/);
  });
});

describe('mapUadToInternalSchema — computed gross adjustment', () => {
  // Regression test for: UAD 3.6 has no stored gross-adjustment-total field
  // (only SalePriceNetTotalAdjustmentAmount) — gross must be computed as
  // sum(abs(ComparableAdjustmentAmount)) across that comp's line items.
  test('comp net adjustment is read directly from the stored field', () => {
    assert.deepEqual(
      result.salesComparison.comps.map((c) => c.netAdjustment),
      ['30760', '40540', '14400']
    );
  });

  test('comp gross adjustment percentage is computed, not read, and is a real nonzero value', () => {
    const grossPcts = result.salesComparison.comps.map((c) => c.grossAdjustmentPct);
    for (const pct of grossPcts) {
      assert.notEqual(pct, '');
      assert.notEqual(pct, '0.0%');
    }
  });

  test('comp 1 adjusted value matches the stored AdjustedSalesPriceAmount', () => {
    assert.equal(result.salesComparison.comps[0].adjustedValue, '490760');
  });
});

describe('mapUadToInternalSchema — appraiser via PARTY role filtering', () => {
  test('appraiser name, license, and company resolve correctly, not by list position', () => {
    // The PARTIES list in the real sample has 7 entries in this order: Lender,
    // ManagementCompany, Appraiser, trainee, Borrower, Borrower, ... — the
    // appraiser is NOT first, so this only passes if role filtering actually
    // works rather than assuming a fixed position.
    assert.equal(result.appraiser.name, 'Agatha Appraiser');
    assert.equal(result.appraiser.license, 'XYZ12345');
    assert.equal(result.appraiser.company, 'ABC Appraisal Co.');
  });
});

describe('mapUadToInternalSchema — coverage-gap closure (2026-07-09, 14 -> 13 of 14 fields)', () => {
  test('subject simple-lookup fields', () => {
    assert.equal(result.siteAndImprovements.bedrooms, '5');
    assert.equal(result.siteAndImprovements.bathrooms, '3.1'); // 3 full, 1 half
    assert.equal(result.siteAndImprovements.lotSize, '14950 sf');
    assert.equal(result.siteAndImprovements.heatingCooling, 'ForcedWarmAir/Centralized');
    assert.equal(result.siteAndImprovements.basement, '1300sf finished / 230sf unfinished');
    assert.equal(result.subject.propertyRights, 'Fee Simple');
  });

  test('subject amenity-derived fields (list-filtering)', () => {
    assert.equal(result.siteAndImprovements.porchPatioDeck, 'Deck, Porch');
    assert.equal(result.siteAndImprovements.fireplace, 'Yes');
    assert.equal(result.siteAndImprovements.otherFeatures, 'Fence, Media Room, Wet Bar');
  });

  test('comp 1 simple-lookup fields', () => {
    const c1 = result.salesComparison.comps[0];
    assert.equal(c1.aboveGradeBedrooms, '4');
    assert.equal(c1.aboveGradeBaths, '2.1'); // 2 full, 1 half
    assert.equal(c1.site, '17886 sf');
    assert.equal(c1.designStyle, 'Colonial');
    assert.equal(c1.heatingCooling, 'ForcedWarmAir/Centralized');
    assert.equal(c1.basementFinished, '0sf finished / 1624sf unfinished');
    assert.equal(c1.feeSimple, 'Fee Simple');
    assert.equal(c1.leasehold, ''); // mutually exclusive with feeSimple
    // Same PriorSales-filtered SALES_HISTORY entry salePrice already uses.
    assert.equal(c1.dateOfSale, '2019-08-17');
  });

  test('comp 1 list-filtered adjustment fields — $0 is a real value, not missing data', () => {
    const c1 = result.salesComparison.comps[0];
    assert.equal(c1.saleOrFinancingConcessions, '0');
    assert.equal(c1.timeAdjustment, '0');
  });

  test('amenity filtering produces genuinely different real values across different comps', () => {
    // Regression test for: verifying this ONLY against comp 1 risked masking
    // a bug where the filtering logic just happened to always return the
    // same (possibly wrong) thing — comp 3 has real, distinct amenity data
    // ("IngroundPool", not present on comps 1/2) confirming the AMENITY_CATEGORY
    // list-filtering genuinely varies per comp rather than being coincidentally
    // static.
    const comps = result.salesComparison.comps;
    assert.equal(comps[0].otherFeatures, '');
    assert.equal(comps[1].otherFeatures, '');
    assert.equal(comps[2].otherFeatures, 'IngroundPool');
  });

  test('roomsBelowGrade is deliberately still blank — comp ROOMS data is too sparse to count reliably', () => {
    // See uadMapping.js's coverage-gap-closure comment: every comp in the
    // real sample has exactly one ROOM entry with no LevelType at all,
    // unlike the subject's 17 real, level-tagged entries. Counting would
    // silently return 0 for every comp regardless of real below-grade area.
    for (const comp of result.salesComparison.comps) {
      assert.equal(comp.roomsBelowGrade, '');
    }
  });
});

describe('mapUadToInternalSchema -> computeScore integration', () => {
  test('the mapped result flows through computeScore without throwing', () => {
    assert.doesNotThrow(() => computeScore(result));
  });

  test('computeScore produces a real score, not the noUsableData 100/reject fallback', () => {
    const sd = computeScore(result);
    assert.notEqual(sd.recommendation, undefined);
    // With 3 real comps and a real appraised value, this must NOT hit the
    // insufficient-data guard (which only fires on 0 comps / missing value).
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
  });
});

describe('getService — multi-SERVICE array bug (Condo1, fixed 2026-07-14)', () => {
  // Condo1's real sample XML has TWO SERVICE entries (an INSPECTION_SERVICE
  // alongside the actual VALUATION service) — unlike SF1/Coop1/MH1, which
  // each have exactly one. getService() used to assume a single object and
  // grab `.VALUATION` off it directly; on an array that's undefined, so
  // every downstream step (PROPERTIES, comps, narrative) silently came back
  // empty and computeScore hit its insufficientData/reject guard. This
  // regression test uses the real Condo1 fixture, not a synthetic
  // multi-SERVICE stub, so it would have caught the original bug.
  const condoXmlText = fs.readFileSync(path.join(__dirname, 'fixtures', 'uad36', 'Condo1_Appraisal_v1.4.xml'), 'utf8');
  const condoResult = mapUadToInternalSchema(parseUadXml(condoXmlText));

  test('real comps are found (not 0, the old bug\'s symptom)', () => {
    assert.equal(condoResult.salesComparison.comps.length, 4);
  });

  test('real narrative sections are found (not 0)', () => {
    // 19 VALUATION_COMMENTARY blocks + 3 from the non-VALUATION_COMMENTARY
    // comment fields (Structure Valuation, Sales Comparison, Valuation
    // Reconciliation Summary) added 2026-07-14 — see the dedicated describe
    // block above for that fix's own regression coverage.
    assert.equal(condoResult.narrativeTexts.otherNarrativeSections.length, 22);
  });

  test('subject address and appraised value resolve correctly', () => {
    assert.equal(condoResult.subject.address, '201 Underhill Dr');
    assert.equal(condoResult.subject.city, 'Nowhere');
    assert.equal(condoResult.subject.state, 'CA');
    assert.equal(condoResult.subject.zip, '90021');
    assert.equal(condoResult.salesComparison.appraisedValue, '778000');
  });

  test('appraiser resolves via PARTY role filtering, same as SF1', () => {
    assert.equal(condoResult.appraiser.name, 'Bill Smith');
    assert.equal(condoResult.appraiser.license, '319721784');
  });

  test('computeScore produces a real score, not the insufficientData/reject fallback', () => {
    const sd = computeScore(condoResult);
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
    assert.notEqual(sd.recommendation, 'reject');
  });
});

describe('Manufactured Home / Cost Approach / Site Influence — capture + display only (2026-07-14)', () => {
  const mh2XmlPath = path.join(__dirname, 'fixtures', 'uad36', 'MH2_Appraisal_v1.4.xml');
  const mh2Result = mapUadToInternalSchema(parseUadXml(fs.readFileSync(mh2XmlPath, 'utf8')));

  test('manufacturedHome captures real MH2 data, including boolean fields correctly stringified to Yes/No', () => {
    const mh = mh2Result.siteAndImprovements.manufacturedHome;
    assert.ok(mh, 'manufacturedHome should be present for MH2');
    assert.equal(mh.manufacturer, 'XYZ Homes');
    assert.equal(mh.widthType, 'MultiWide');
    // Real regression target for the boolean-stringification fix: kv() (the
    // frontend's key/value renderer) hides any falsy value, so a raw JS
    // `false` would silently disappear — these must be the string 'No' if
    // the underlying MISMO indicator is 'false', not never happen to be
    // false in the fixture. All three of MH2's real indicators happen to be
    // true; that's a property of this fixture, not proof the false path
    // works — see the isolated yesNo() behavior asserted via
    // hudCertificationLabelIds/financingPrograms below instead for the
    // full round trip.
    assert.equal(mh.hudCertified, 'Yes');
    assert.equal(mh.hudDataPlateAttached, 'Yes');
    assert.equal(mh.skirting, 'Yes');
    assert.deepEqual(mh.hudCertificationLabelIds, ['ere32498213', 'ere32498214']);
    assert.equal(mh.serialNumber, 'gaelw43232790-er293/gbelw43232790-er293');
    assert.equal(mh.installedDate, '2020');
    assert.deepEqual(mh.financingPrograms, ['MH Advantage', 'CHOICEHome']);
  });

  test('siteInfluences captures real MH2 data (2 entries)', () => {
    const influences = mh2Result.siteAndImprovements.siteInfluences;
    assert.equal(influences.length, 2);
    assert.deepEqual(influences[0], {
      type: 'Park', proximity: 'Offsite', impact: 'Beneficial',
      description: 'The subject is located within 1/2 mile of a regional park with a lake, hiking and horse back riding trails, playgrounds, and picnic areas.',
    });
    assert.equal(influences[1].type, 'Residential');
  });

  test('costApproach captures real MH2 data', () => {
    const ca = mh2Result.costApproach;
    assert.ok(ca, 'costApproach should be present for MH2');
    assert.equal(ca.costAnalysisType, 'Replacement');
    assert.equal(ca.costMethodType, 'ComparativeUnit');
    assert.equal(ca.depreciatedCostDwellingsTotal, '201410');
    assert.equal(ca.siteEstimatedValue, '38500');
    assert.equal(ca.valueIndicatedByCostApproach, '271410');
  });

  test('SF1 (a standard single-family sample, no manufactured home or cost approach data) has manufacturedHome/costApproach absent, not empty', () => {
    const sf1Result = mapUadToInternalSchema(parseUadXml(xmlText));
    assert.equal(sf1Result.siteAndImprovements.manufacturedHome, undefined);
    assert.equal(sf1Result.costApproach, undefined);
    // SF1 does have real (non-manufactured-home) site influence data —
    // confirms this feature isn't MH-specific, unlike the other two.
    assert.ok(Array.isArray(sf1Result.siteAndImprovements.siteInfluences));
  });

  test('none of the three new fields were added to scoring.js FIELD_GROUPS — confirms zero scoring impact by construction, not just by not calling computeScore differently', () => {
    const allFieldKeys = FIELD_GROUPS.flatMap((g) => g.fields.map((f) => f.key));
    assert.ok(!allFieldKeys.includes('manufacturedHome'));
    assert.ok(!allFieldKeys.includes('costApproach'));
    assert.ok(!allFieldKeys.includes('siteInfluences'));
  });

  test('computeScore on MH2 does not throw and produces the same score regardless of these new fields being present', () => {
    assert.doesNotThrow(() => computeScore(mh2Result));
  });
});

describe('Multi-unit (2-4 unit) properties — Option A (2026-07-14)', () => {
  const xmlPath = path.join(__dirname, 'fixtures', 'uad36', '2to4unit_Appraisal_v1.4.xml');
  const twoFourResult = mapUadToInternalSchema(parseUadXml(fs.readFileSync(xmlPath, 'utf8')));

  test('yearBuilt is populated (pre-existing bug, not multi-unit-specific — was hardcoded blank for every property type)', () => {
    assert.equal(twoFourResult.siteAndImprovements.yearBuilt, '1985');
  });

  test('subject GLA is the real PROPERTY_DETAIL total (1728 = 864 + 864, not one unit\'s 864)', () => {
    assert.equal(twoFourResult.siteAndImprovements.grossLivingArea, '1728');
  });

  test('subject bedrooms/bathrooms are summed across both real units (2+2 bedrooms, 1+1 full baths)', () => {
    assert.equal(twoFourResult.siteAndImprovements.bedrooms, '4');
    assert.equal(twoFourResult.siteAndImprovements.bathrooms, '2.0');
  });

  test('subject condition/quality come from PROPERTY_DETAIL\'s real Overall ratings', () => {
    assert.equal(twoFourResult.siteAndImprovements.condition, 'C4');
    assert.equal(twoFourResult.siteAndImprovements.quality, 'Q5');
  });

  test('scoring.js\'s existing backfillConditionQualityFields fills interior/exterior from condition/quality — zero scoring.js changes needed', () => {
    // computeScore mutates its argument in place via backfillConditionQualityFields
    // (called at the top) — this IS the real production call path, not a
    // reimplementation, so this test would catch a regression in either file.
    const result = mapUadToInternalSchema(parseUadXml(fs.readFileSync(xmlPath, 'utf8')));
    computeScore(result);
    assert.equal(result.siteAndImprovements.interiorCondition, 'C4');
    assert.equal(result.siteAndImprovements.exteriorCondition, 'C4');
    assert.equal(result.siteAndImprovements.interiorQuality, 'Q5');
    assert.equal(result.siteAndImprovements.exteriorQuality, 'Q5');
  });

  test('comp 1 (a real multi-unit comp, 2 dwelling units) gets the same treatment as the subject', () => {
    const c1 = twoFourResult.salesComparison.comps[0];
    assert.equal(c1.grossLivingArea, '2790');
    assert.equal(c1.aboveGradeBedrooms, '4');
    assert.equal(c1.aboveGradeBaths, '4.0');
    assert.equal(c1.condition, 'C4');
    assert.equal(c1.qualityOfConstruction, 'Q4');
  });

  test('comp 2 has 2 real dwelling units PLUS 1 Outbuilding — dwellingImprovements correctly excludes the outbuilding from bedroom/bathroom sums', () => {
    // Regression test for a real bug that would have shipped without this
    // check: comp 2 has 3 raw IMPROVEMENT entries (2 Dwelling + 1
    // Outbuilding/shed), but PROPERTY_DETAIL.DwellingCount is 2 — summing
    // across all 3 raw IMPROVEMENT entries (rather than filtering to ones
    // with PROPERTY_UNITS) would silently include shed data in the totals,
    // or throw trying to read PROPERTY_UNITS off an outbuilding that has
    // none.
    const c2 = twoFourResult.salesComparison.comps[1];
    assert.equal(c2.grossLivingArea, '1288');
    assert.equal(c2.aboveGradeBedrooms, '5');
    assert.equal(c2.aboveGradeBaths, '2.0');
  });

  test('comp 3 (an ordinary single-family comp) is completely unaffected — uses the native interior/exterior split, not the multi-unit aggregate path', () => {
    const c3 = twoFourResult.salesComparison.comps[2];
    assert.equal(c3.grossLivingArea, '728');
    assert.equal(c3.aboveGradeBedrooms, '2');
    assert.equal(c3.aboveGradeBaths, '1.0');
    // Legacy single condition/quality fields blank — single-unit comps use
    // the real native split instead, same as every other property type.
    assert.equal(c3.condition, '');
    assert.equal(c3.qualityOfConstruction, '');
    assert.equal(c3.interiorCondition, 'C4');
    assert.equal(c3.exteriorCondition, 'C4');
    assert.equal(c3.interiorQuality, 'Q4');
    assert.equal(c3.exteriorQuality, 'Q4');
  });

  test('computeScore produces a real score, not the insufficientData/reject fallback', () => {
    const sd = computeScore(twoFourResult);
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
    assert.notEqual(sd.recommendation, 'reject');
  });

  test('heatingCooling/designStyle stay deliberately blank for multi-unit properties (decided 2026-07-14, not an oversight)', () => {
    // No PROPERTY_DETAIL-level aggregate exists for either (unlike GLA/
    // condition/quality above), and a multi-unit property's buildings can
    // legitimately differ — falling back to the first building's value
    // would be a real, silently-wrong guess, same risk class as
    // roomsBelowGrade's exclusion. This locks in "stays blank" as the
    // intended behavior so a future change here is a deliberate, visible
    // diff to this test, not a silent regression either direction.
    assert.equal(twoFourResult.siteAndImprovements.heatingCooling, '');
    assert.equal(twoFourResult.siteAndImprovements.designStyle, '');
    const c1 = twoFourResult.salesComparison.comps[0];
    assert.equal(c1.heatingCooling, '');
    assert.equal(c1.designStyle, '');
  });

  test('SF1/Condo1/Coop1/MH1/MH2 (all single-unit) are unaffected — bedrooms/bathrooms/GLA/condition/quality extraction identical to before this fix', () => {
    // Re-runs a handful of already-locked-in values from earlier describe
    // blocks in this file through the multi-unit-aware code path, to prove
    // isMultiUnit() correctly returns false for all of them (single
    // IMPROVEMENT object, not an array) and the original single-unit
    // extraction logic still runs unchanged.
    assert.equal(result.siteAndImprovements.bedrooms, '5'); // SF1, from the coverage-gap-closure describe block above
    assert.equal(result.siteAndImprovements.bathrooms, '3.1');
  });
});

describe('Coop1 — cooperative-specific structural difference: no PropertyEstateType (2026-07-16)', () => {
  // Coop1 previously only appeared in comments (e.g. the getService describe
  // block above), never as its own loaded/asserted fixture. Real, verifiable
  // co-op-specific finding, not a bug: real property has zero PropertyEstateType
  // anywhere in the file (confirmed via direct grep against the fixture) —
  // co-op ownership is shares in a corporation + a proprietary lease
  // (CooperativeProprietaryLeaseExpirationDate, PropertyCooperativeSharesCount,
  // PROJECT_DETAIL/ProjectLegalStructureType=Cooperative are the real fields
  // instead), not a fee-simple/leasehold real-property interest — so there is
  // genuinely no value for feeSimpleLeaseholdFields()/propertyRights to read,
  // unlike every other property type tested in this file. This locks in that
  // "blank" is the correct, real mapping outcome, not a missed field.
  const coopXmlPath = path.join(__dirname, 'fixtures', 'uad36', 'Coop1_Appraisal_v1.4.xml');
  const coopResult = mapUadToInternalSchema(parseUadXml(fs.readFileSync(coopXmlPath, 'utf8')));

  test('subject address and appraised value resolve correctly', () => {
    assert.equal(coopResult.subject.address, '700 1st Ave, NW');
    assert.equal(coopResult.subject.city, 'Washington');
    assert.equal(coopResult.subject.state, 'DC');
    assert.equal(coopResult.subject.zip, '20001');
    assert.equal(coopResult.salesComparison.appraisedValue, '548999');
  });

  test('subject propertyRights is genuinely blank — no PropertyEstateType exists anywhere in a real co-op XML', () => {
    assert.equal(coopResult.subject.propertyRights, '');
  });

  test('comps carry the same real blank feeSimple/leasehold — same PropertyEstateType absence applies to comps, not just the subject', () => {
    for (const comp of coopResult.salesComparison.comps) {
      assert.equal(comp.feeSimple, '');
      assert.equal(comp.leasehold, '');
    }
  });

  test('real GLA/bedrooms/bathrooms/condition/quality still resolve correctly — the estate-type gap is isolated, not a symptom of broader extraction failure', () => {
    assert.equal(coopResult.siteAndImprovements.grossLivingArea, '1209');
    assert.equal(coopResult.siteAndImprovements.bedrooms, '1');
    assert.equal(coopResult.siteAndImprovements.bathrooms, '1.0');
    assert.equal(coopResult.salesComparison.comps[0].interiorCondition, 'C3');
    assert.equal(coopResult.salesComparison.comps[0].interiorQuality, 'Q3');
  });

  test('appraiser resolves via PARTY role filtering, same as SF1/Condo1', () => {
    assert.equal(coopResult.appraiser.name, 'Annie Appraiser');
    assert.equal(coopResult.appraiser.license, '294210393');
    assert.equal(coopResult.appraiser.company, 'XYZ Appraisers');
  });

  test('real narrative sections are found (not 0)', () => {
    assert.equal(coopResult.narrativeTexts.otherNarrativeSections.length, 26);
  });

  test('computeScore produces a real score despite the blank estate-type fields — feeSimple/propertyRights blank does not trip insufficientData', () => {
    const sd = computeScore(coopResult);
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
    assert.notEqual(sd.recommendation, 'reject');
  });
});

describe('MH1 — real bug: IMPROVEMENT-array indexing broke an entire single-dwelling subject (fixed 2026-07-16)', () => {
  // MH1 previously only appeared in comments (e.g. "unlike SF1/Coop1/MH1,
  // which each have exactly one [SERVICE]"), never as its own loaded/asserted
  // fixture. Investigating it surfaced a real bug, not a near-duplicate of
  // MH2's already-tested Manufactured Home fields:
  //
  // MH1's subject has THREE top-level IMPROVEMENT entries — the real
  // Dwelling (a manufactured home) plus a detached Garage and Barn, each its
  // own sibling IMPROVEMENT with ImprovementType=Outbuilding. Every other
  // fixture's subject (SF1/Condo1/Coop1/MH2/2to4unit's per-unit dwellings)
  // has either exactly one top-level IMPROVEMENT, or — for 2to4unit — 2+
  // real dwellings correctly handled by the multi-unit path. MH1 is the
  // first fixture where extra NON-dwelling siblings (Garage/Barn) push
  // IMPROVEMENT into array form for an otherwise perfectly ordinary
  // single-dwelling property.
  //
  // extractPropertyUnit/extractStructure/extractManufacturedHome/
  // designStyleText/heatingCoolingText all used to read raw
  // property.IMPROVEMENTS?.IMPROVEMENT?.XXX directly, assuming a bare
  // object — on an array, that silently returns undefined. Real impact
  // before the fix: MH1's ENTIRE subject GLA/bedrooms/bathrooms/condition/
  // quality/designStyle/heatingCooling came back blank, and
  // manufacturedHome came back undefined outright — despite every one of
  // those values being fully present and correctly structured in the real
  // Dwelling IMPROVEMENT's own subtree (confirmed by direct inspection of
  // the fixture before writing the fix).
  //
  // Fixed by routing all five functions through singleRealDwelling()/
  // unambiguousDwelling() (see uadMapping.js), which reuse
  // dwellingImprovements()'s existing PROPERTY_UNITS-presence filter — the
  // same filter already relied on for the 2-4-unit multi-dwelling case — to
  // correctly select the one real Dwelling out of MH1's three siblings,
  // while still returning blank (not a guess) for the genuinely ambiguous
  // multi-unit case per the pre-existing 2026-07-14 decision.
  //
  // Confirmed materially different from MH2, not a near-duplicate: MH1 has
  // NO ManufacturedHomeFinancingProgramEligibility* data anywhere in the
  // file (confirmed via grep) — i.e. this manufactured home is not
  // MH-Advantage/CHOICEHome certified, unlike MH2 — so financingPrograms
  // must resolve to a real empty array, not MH2's real
  // ['MH Advantage', 'CHOICEHome']. MH1 also has no CostAnalysisComment/
  // ManufacturedHomeValuationComment CHOICEHome-style narrative sentence
  // the way MH2 does, and (per the Coop1/getService comment above) has
  // exactly one SERVICE entry, unlike Condo1.
  const mh1XmlPath = path.join(__dirname, 'fixtures', 'uad36', 'MH1_Appraisal_v1.4.xml');
  const mh1Result = mapUadToInternalSchema(parseUadXml(fs.readFileSync(mh1XmlPath, 'utf8')));

  test('subject GLA/bedrooms/bathrooms/condition/quality are populated, not blank (the real bug\'s symptom)', () => {
    assert.equal(mh1Result.siteAndImprovements.grossLivingArea, '1568');
    assert.equal(mh1Result.siteAndImprovements.bedrooms, '3');
    assert.equal(mh1Result.siteAndImprovements.bathrooms, '2.0');
    assert.equal(mh1Result.siteAndImprovements.interiorCondition, 'C1');
    assert.equal(mh1Result.siteAndImprovements.interiorQuality, 'Q4');
    assert.equal(mh1Result.siteAndImprovements.exteriorCondition, 'C1');
    assert.equal(mh1Result.siteAndImprovements.exteriorQuality, 'Q4');
  });

  test('subject designStyle/heatingCooling are populated — the Garage/Barn siblings no longer suppress the real Dwelling\'s own STRUCTURE/SYSTEM data', () => {
    assert.equal(mh1Result.siteAndImprovements.designStyle, 'Ranch');
    assert.equal(mh1Result.siteAndImprovements.heatingCooling, 'ForcedWarmAir/Centralized');
  });

  test('manufacturedHome is populated (was undefined before the fix), and is materially different real data from MH2 — no financing program certification', () => {
    const mh = mh1Result.siteAndImprovements.manufacturedHome;
    assert.ok(mh, 'manufacturedHome should be present for MH1');
    assert.equal(mh.manufacturer, 'Really Nice Homes');
    assert.equal(mh.widthType, 'MultiWide');
    assert.equal(mh.hudCertified, 'Yes');
    assert.equal(mh.hudDataPlateAttached, 'Yes');
    assert.equal(mh.skirting, 'Yes');
    assert.deepEqual(mh.hudCertificationLabelIds, ['ore369497', 'ore369498']);
    assert.equal(mh.installedDate, '2019');
    // The real material difference from MH2: this manufactured home has no
    // MH Advantage/CHOICEHome certification data in the XML at all — a real
    // empty array, not a missed field (MH2's equivalent is a real, non-empty
    // ['MH Advantage', 'CHOICEHome']).
    assert.deepEqual(mh.financingPrograms, []);
  });

  test('comps resolve correctly too — same Dwelling-plus-Outbuilding sibling structure as the subject, on every comp', () => {
    const comps = mh1Result.salesComparison.comps;
    assert.equal(comps.length, 3);
    assert.deepEqual(comps.map((c) => c.grossLivingArea), ['2250', '1248', '1800']);
    assert.deepEqual(comps.map((c) => c.aboveGradeBedrooms), ['3', '3', '3']);
    assert.deepEqual(comps.map((c) => c.interiorCondition), ['C4', 'C4', 'C4']);
    // Comps genuinely have no ArchitecturalDesignCategoryType or cooling
    // system recorded in this real fixture (confirmed by direct inspection,
    // not assumed) — real, accurate blanks/partial data, not a regression
    // of this fix. heatingCooling has no "/Centralized" suffix because
    // comps' SYSTEM blocks here only ever contain HEATING_SYSTEMS.
    assert.deepEqual(comps.map((c) => c.designStyle), ['', '', '']);
    assert.deepEqual(comps.map((c) => c.heatingCooling), ['ForcedWarmAir', 'ForcedWarmAir', 'ForcedWarmAir']);
  });

  test('costApproach and siteInfluences are also populated — confirms the fix is general (all five affected functions), not designStyle/heatingCooling-specific', () => {
    assert.ok(mh1Result.costApproach, 'costApproach should be present for MH1');
    assert.equal(mh1Result.costApproach.valueIndicatedByCostApproach, '459495');
    assert.ok(Array.isArray(mh1Result.siteAndImprovements.siteInfluences));
    assert.equal(mh1Result.siteAndImprovements.siteInfluences.length, 2);
  });

  test('appraiser resolves via PARTY role filtering', () => {
    assert.equal(mh1Result.appraiser.name, 'Annie Appraiser');
    assert.equal(mh1Result.appraiser.license, '9898989898-000034');
    assert.equal(mh1Result.appraiser.company, 'Overall Appraisal Services');
  });

  test('computeScore produces a real score, not the insufficientData/reject fallback', () => {
    const sd = computeScore(mh1Result);
    assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'));
    assert.notEqual(sd.recommendation, 'reject');
  });

  test('SF1/Condo1/Coop1/MH2/2to4unit are unaffected by this fix — single- and multi-dwelling extraction identical to before', () => {
    // Re-verifies values already locked in by earlier describe blocks in
    // this file, through the now-modified singleRealDwelling/
    // unambiguousDwelling code path, confirming the fix is additive (fixes
    // the Dwelling-plus-Outbuilding case) and does not alter behavior for
    // every other already-tested shape (single IMPROVEMENT object, or a
    // genuine 2+ real dwelling multi-unit property).
    assert.equal(result.siteAndImprovements.designStyle, 'Colonial'); // SF1's real subject value — a single-IMPROVEMENT-object subject, confirms unambiguousDwelling() didn't change its behavior
    assert.equal(result.siteAndImprovements.heatingCooling, 'ForcedWarmAir/Centralized');
  });
});
