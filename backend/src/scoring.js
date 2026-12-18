import { refinanceSubjectPriceNotApplicable } from './pdfExtractionValidation.js';
/* ============================================================================
 * CompCheck — Risk Scoring Engine v3
 *
 * Methodology: Weighted, field-specific flag scoring, normalized to 0–100.
 * This version combines the existing field-group architecture (which feeds the
 * Compare Homes UI) with the industry-aligned v2 methodology (weighted flags,
 * field-specific thresholds, Fair Housing integration, full explainability).
 *
 * DESIGN PRINCIPLES:
 *   1. Every threshold has a named source — Fannie Mae CU, USPAP, GSE.
 *   2. Every flag carries a plain-language explanation for audit trail output.
 *   3. Fair Housing language directly affects the risk score (not a separate
 *      track) — consistent with LL-2026-04 and the product's own positioning.
 *   4. The score is a RISK score: 0 = lowest risk, 100 = highest risk.
 *   5. Score and recommendation can never disagree — recommendation is derived
 *      purely from the normalized score, same as v1.
 *   6. The computeScore(result) signature is backward-compatible with all
 *      existing callers: queue.js, bulkPoller.js, recoverOrphanedBatch.js.
 *
 * WHAT CHANGED FROM V1 (the original scoring.js):
 *   - Field-specific thresholds replace the flat 10% rule for all fields.
 *     Gross adjustment now flags at 20/25% (Fannie Mae guideline), not 10%.
 *   - Fields are weighted differently — a net adjustment violation is worth
 *     more than a fireplace mismatch. V1 treated them as equal.
 *   - Fair Housing language flags now add penalty points to the risk score
 *     instead of being purely informational.
 *   - Score bands updated from (≤15/≤50/>50) to (≤39/≤69/>69) to better
 *     distribute the score range given the new weighted formula.
 *   - Every flag now carries an `explanation` string for audit trail output.
 *   - Per-comp scores are still averaged (not summed) across comps — the v1
 *     averaging approach is retained because summing would inflate scores for
 *     forms with more comparables, which is unfair to appraisers.
 *
 * BACKWARD COMPATIBILITY:
 *   computeScore(result) returns the same top-level shape as before:
 *   { score, recommendation, red, yellow, total, rp, yp, compScores }
 *   Additional fields (flags[], flagCounts, scoreExplanation, methodology)
 *   are additive and won't break existing callers.
 * ============================================================================ */


import { assessScoringEvidence } from './analysisAssessment.js';

// ─────────────────────────────────────────────────────────────
// SECTION 1 — FIELD GROUPS (unchanged from v1 — feeds Compare Homes UI)
// ─────────────────────────────────────────────────────────────
//
// ⚠️  DUPLICATE SCORING LOGIC — MUST BE KEPT IN SYNC WITH frontend/src/App.jsx
// FIELD_GROUPS, buildSubjectValues, computeCompScore, and diffLevel in this
// file are the AUTHORITATIVE scoring engine (this is what produces the
// stored analyses.result_json risk score). frontend/src/App.jsx has its own
// INDEPENDENT, simplified reimplementation of all four (not shared code, not
// imported) — used only for the Compare Homes table's local red/yellow
// highlighting and plainLanguageSummary() text. This split has already
// caused two real, independently-discovered bugs from the two copies
// drifting apart (see the frontend copy's own comment for the full list,
// most recently the netAdjustmentPct/grossAdjustmentPct blank-subject-guard
// bug fixed 2026-07-09 in both places). A future refactor to stop
// maintaining two copies should be seriously considered — e.g. a shared
// package, or having the frontend fetch/display the backend's already-
// computed per-comp scores instead of recomputing them locally. Not done
// here — but the next time a scoring bug is found in one copy, check the
// other.

export const FIELD_GROUPS = [
  { group: 'Transaction Info', fields: [
    { key: 'salePrice',                  label: 'Sale Price' },
    { key: 'dataSource',                 label: 'Data Source(s)' },
    { key: 'verificationSource',         label: 'Verification Source(s)' },
    { key: 'saleOrFinancingConcessions', label: 'Sale/Financing Concessions' },
    { key: 'dateOfSale',                 label: 'Date of Sale' },
    { key: 'timeAdjustment',             label: 'Time Adjustment' },
  ]},
  { group: 'Location & Site', fields: [
    { key: 'location',              label: 'Location' },
    { key: 'leasehold',             label: 'Leasehold' },
    { key: 'feeSimple',             label: 'Fee Simple' },
    { key: 'site',                  label: 'Site' },
    { key: 'view',                  label: 'View' },
    { key: 'designStyle',           label: 'Design (Style)' },
    // UAD 3.6 splits the legacy single Quality/Condition rating into
    // separate interior and exterior ratings (InteriorQualityRatingCode /
    // ExteriorQualityRatingCode / InteriorConditionRatingCode /
    // ExteriorConditionRatingCode — see uadMapping.js). computeScore()
    // backfills these from the legacy single qualityOfConstruction/condition
    // fields when a source (like PDF extraction) only provides one rating,
    // via backfillPairedRatingFields() below — so these are always present
    // by the time scoring runs, regardless of ingestion path.
    { key: 'interiorQuality',       label: 'Interior Quality' },
    { key: 'exteriorQuality',       label: 'Exterior Quality' },
    { key: 'interiorCondition',     label: 'Interior Condition' },
    { key: 'exteriorCondition',     label: 'Exterior Condition' },
    // Extracted by aiAnalysis.js (AI/PDF path) for both subject and comps
    // and was silently discarded before this — never in FIELD_GROUPS, so
    // never shown in Compare Homes and never scored. Not currently mapped
    // by uadMapping.js (hardcoded '' placeholder for both subject and comp
    // as of this change) — will display/score correctly once that mapping
    // is added, same "second front door" pattern as every other field here.
    { key: 'actualAge',             label: 'Actual Age (yrs)' },
  ]},
  { group: 'Above Grade', fields: [
    { key: 'roomCountTotal',    label: 'Room Count (Total)' },
    { key: 'aboveGradeBedrooms', label: 'Bedrooms' },
    { key: 'aboveGradeBaths',   label: 'Bathrooms' },
    { key: 'grossLivingArea',   label: 'Gross Liv. Area (sq ft)' },
  ]},
  { group: 'Below Grade & Features', fields: [
    { key: 'basementFinished',    label: 'Basement & Finished' },
    { key: 'roomsBelowGrade',     label: 'Rooms Below Grade' },
    { key: 'functionalUtility',   label: 'Functional Utility' },
    { key: 'heatingCooling',      label: 'Heating/Cooling' },
    { key: 'energyEfficientItems', label: 'Energy Efficient Items' },
    { key: 'garageCarport',       label: 'Garage/Carport' },
    { key: 'porchPatioDeck',      label: 'Porch/Patio/Deck' },
    { key: 'fireplace',           label: 'Fireplace' },
    { key: 'otherFeatures',       label: 'Other' },
  ]},
  { group: 'Value & Adjustments', fields: [
    { key: 'pricePerSqft',          label: 'Price per Sq Ft' },
    { key: 'netAdjustment',         label: 'Net Adjustment ($)' },
    { key: 'netAdjustmentPct',      label: 'Net Adjustment (%)' },
    { key: 'grossAdjustmentPct',    label: 'Gross Adjustment (%)' },
    { key: 'adjustedValue',         label: 'Adjusted Sale Price' },
    { key: 'dataSourceValue',       label: 'Data Source(s)' },
    { key: 'effectiveDateSource',   label: 'Effective Date of Data Source(s)' },
  ]},
];


// ─────────────────────────────────────────────────────────────
// SECTION 2 — FIELD-SPECIFIC THRESHOLDS
// Source cited for each — this is what makes the model defensible.
// These thresholds determine whether a field difference is minor (yellow)
// or major (red). Fields NOT listed here use DEFAULT_THRESHOLD.
// ─────────────────────────────────────────────────────────────

// For numeric fields: fraction of the subject value (e.g. 0.15 = 15%)
const NUMERIC_THRESHOLDS = {

  salePrice: {
    // Source: Fannie Mae Collateral Underwriter — sale price of comp vs. subject
    minor: 0.10,  // >= 10% → yellow
    major: 0.15,  // >= 15% → red
  },

  grossLivingArea: {
    // Source: USPAP guidance on physical comparability
    minor: 0.15,  // >= 15% → yellow
    major: 0.20,  // >= 20% → red
  },

  pricePerSqft: {
    // Derived from GLA + price — same tolerances as GLA
    minor: 0.15,
    major: 0.20,
  },

  netAdjustmentPct: {
    // Source: Fannie Mae guideline — net adjustments should not exceed 15% of sale price
    // This field arrives as a percentage string (e.g. "12%") — parsed as a fraction.
    minor: 0.10,  // >= 10% → yellow
    major: 0.15,  // >= 15% → red
  },

  grossAdjustmentPct: {
    // Source: Fannie Mae guideline — gross adjustments should not exceed 25% of sale price
    minor: 0.20,  // >= 20% → yellow
    major: 0.25,  // >= 25% → red
  },

  // All other numeric fields use the default (more lenient — these are
  // informational fields, not direct Fannie Mae guideline thresholds)
};

const DEFAULT_NUMERIC_THRESHOLD = { minor: 0.05, major: 0.10 };

// For ordinal/condition fields (C1–C6, Q1–Q6): number of rating steps apart.
// 'condition'/'qualityOfConstruction' (the legacy single-value fields) are
// kept here too — harmless, since they're no longer in FIELD_GROUPS so
// computeCompScore never iterates them, but keeping them means diffLevel()
// still classifies them correctly for any external caller that passes them
// directly (e.g. future code, or a test) rather than silently falling
// through to the generic/wrong comparison branch.
const ORDINAL_FIELD_KEYS = new Set([
  'condition', 'qualityOfConstruction',
  'interiorCondition', 'exteriorCondition', 'interiorQuality', 'exteriorQuality',
]);
const ORDINAL_THRESHOLDS = {
  minor: 1,  // 1 step apart → yellow
  major: 2,  // 2+ steps apart → red
};

// actualAge (years) — deliberately NOT run through the generic numeric-
// percentage path (NUMERIC_THRESHOLDS/DEFAULT_NUMERIC_THRESHOLD). A percent-
// of-subject-value comparison is the wrong model for age: it's oversensitive
// for young homes (a 20-year-old subject vs. a 21-year-old comp is a 5% diff
// — triggers DEFAULT_NUMERIC_THRESHOLD's minor band even though a 1-year gap
// is meaningless) and undersensitive for old ones (a 100-year-old subject vs.
// an 80-year-old comp is only 20%, when 20 actual years apart in construction
// era/system-replacement cycles is significant). Absolute year-gap thresholds
// (see diffLevel's dedicated actualAge branch) are the right model, same
// reasoning as why ORDINAL_FIELD_KEYS gets its own step-count branch instead
// of being forced through the percentage path.
const AGE_DIFF_THRESHOLDS = {
  minor: 5,   // >= 5 years apart → yellow
  major: 10,  // >= 10 years apart → red
};

// Fields that are evaluated against a FIXED regulatory threshold (see
// diffLevel's netAdjustmentPct/grossAdjustmentPct branch below), not a
// comp-vs-subject comparison — the subject property has no "net adjustment"
// concept at all, only comps do. buildSubjectValues() correctly leaves
// these '—' for the subject; computeCompScore must NOT let that blank
// subject placeholder gate them out the way it correctly does for genuine
// bilateral fields (see the CRITICAL BUG note on computeCompScore below).
const COMP_ONLY_THRESHOLD_FIELDS = new Set(['netAdjustmentPct', 'grossAdjustmentPct']);

// Fields that are categorical — any mismatch = red, regardless of degree
// (property type mismatch should never happen without explicit appraiser explanation)
const CATEGORICAL_MAJOR_KEYS = new Set(['feeSimple', 'leasehold']);


// ─────────────────────────────────────────────────────────────
// SECTION 3 — FIELD WEIGHTS
// Not all flag fields are equal. A net adjustment violation is a
// Fannie Mae hard guideline breach; a fireplace mismatch is minor context.
// Weights determine how many points a flag contributes to the raw score.
// Fields NOT in this table use DEFAULT_WEIGHT.
// ─────────────────────────────────────────────────────────────

const FIELD_WEIGHTS = {
  // High weight — direct Fannie Mae guidelines or core value fields
  salePrice:           { minor: 8,  major: 20 },
  netAdjustmentPct:    { minor: 6,  major: 15 },  // Fannie Mae hard limit
  grossAdjustmentPct:  { minor: 6,  major: 15 },  // Fannie Mae hard limit
  grossLivingArea:     { minor: 4,  major: 10 },  // Physical comparability
  pricePerSqft:        { minor: 3,  major: 8  },  // Derived value check

  // Medium weight — condition and quality directly affect value opinion.
  // Halved from the old single condition/qualityOfConstruction weight
  // (minor:5, major:12) since a mismatch can now fire on BOTH interior and
  // exterior independently — halving keeps the worst case (both axes wrong)
  // matching the original single-field worst case instead of doubling it.
  interiorCondition:   { minor: 3,  major: 6 },
  exteriorCondition:   { minor: 3,  major: 6 },
  interiorQuality:     { minor: 3,  major: 6 },
  exteriorQuality:     { minor: 3,  major: 6 },

  // High weight categorical — type mismatch is a serious appraiser error
  feeSimple:           { minor: 0,  major: 20 },
  leasehold:           { minor: 0,  major: 20 },

  // Always-major, comp-internal consistency check (not a comp-vs-subject
  // comparability judgment) — see adjustmentArithmeticMismatch below. Weighted
  // at least as high as our current highest-tier flags (salePrice/feeSimple,
  // 20) since it undermines confidence in the whole comp's numbers, not just
  // one field.
  adjustmentArithmeticMismatch: { minor: 0, major: 20 },

  // Lower weight — contextual fields
  location:            { minor: 2,  major: 5  },
  view:                { minor: 2,  major: 5  },
  site:                { minor: 2,  major: 5  },
  aboveGradeBedrooms:  { minor: 2,  major: 6  },
  aboveGradeBaths:     { minor: 2,  major: 6  },
  roomCountTotal:      { minor: 1,  major: 4  },
  garageCarport:       { minor: 2,  major: 5  },
  heatingCooling:      { minor: 1,  major: 3  },
  basementFinished:    { minor: 1,  major: 3  },
  // Low weight, same tier as heatingCooling/basementFinished — age
  // differences are contextually informative (older systems, dated finishes)
  // but not on their own a Fannie Mae guideline violation or a strong
  // comparability red flag the way sale price/GLA/adjustments are.
  actualAge:           { minor: 1,  major: 3  },
};

const DEFAULT_WEIGHT = { minor: 1, major: 3 };

// Fair Housing: highest severity — regulatory exposure, not just value risk
const FAIR_HOUSING_WEIGHT_PER_FLAG = 15; // coded-language / demographic-composition tier
// Economic-proxy language (unemployment rate, income level, school district, etc.) is
// weighted lower than direct coded language. Validation against real appraisals showed
// this category recurs as identical boilerplate market-conditions commentary across many
// reports from the same appraiser/market (e.g. "the unemployment rate in the area tends
// to run higher than the countywide norm" appearing verbatim on report after report). It
// is still flagged for every occurrence — nothing is hidden from the reviewer — but at
// full weight, boilerplate this common would push nearly every report from some markets
// into "reject" by default, which trains reviewers to stop reading Fair Housing flags
// altogether. Reduced weight keeps it visible without letting it dominate the score.
const FAIR_HOUSING_ECONOMIC_PROXY_WEIGHT = 5;
const FAIR_HOUSING_MAX_PENALTY = 30;


// ─────────────────────────────────────────────────────────────
// SECTION 4 — FAIR HOUSING TERMS & PATTERNS
// Terms and phrases that may indicate Fair Housing risk.
//
// IMPORTANT: This list is the AUTHORITATIVE source of Fair Housing
// detection. The AI model (aiAnalysis.js) should NOT be relied upon
// for Fair Housing flagging — its output is non-deterministic and
// will produce different findings on the same document across runs.
// All Fair Housing detection must happen HERE, against the raw
// extracted text, so results are reproducible and auditable.
//
// Sources:
//   - HUD Fair Housing Act (42 U.S.C. § 3604)
//   - CFPB fair lending examination procedures
//   - Fannie Mae Selling Guide B4-1.3-09 (neighborhood description)
//   - ECOA/Regulation B guidance
//   - FFIEC fair lending examination guidance
// ─────────────────────────────────────────────────────────────

// EXACT TERMS — flagged wherever they appear in any narrative text
const FAIR_HOUSING_TERMS = [
  // Neighborhood characterization with demographic connotation
  'transitional', 'changing neighborhood', 'integrated neighborhood',
  'homogeneous', 'diverse neighborhood', 'revitalizing',
  'gentrifying', 'up and coming', 'changing hands',
  'changing demographics', 'changing area',

  // Explicit desirability judgments
  'pride of ownership',
  'desirable neighborhood', 'highly desirable', 'most desirable',
  'undesirable', 'less desirable', 'least desirable',

  // Directional/trend language with potential demographic implication
  'declining neighborhood', 'deteriorating', 'established neighborhood',
  'improving area', 'urban area', 'suburban feel',

  // Social/economic conditions used as neighborhood proxies
  'high crime', 'crime-ridden', 'high drug', 'low income area',
  'low income neighborhood', 'welfare',
];

// PHRASE PATTERNS — these use substring matching with more context,
// catching real-world phrasings that a simple word list would miss.
// The statement "unemployment rate in the area tends to run higher
// than the countywide norm" is a real example of this category —
// it characterizes a neighborhood by economic conditions in a way
// that correlates with protected class demographics.
const FAIR_HOUSING_PATTERNS = [
  // Economic characterization of neighborhood (unemployment, poverty) — REDUCED WEIGHT.
  // This is the category that recurs as identical appraiser-template boilerplate; see note
  // on FAIR_HOUSING_ECONOMIC_PROXY_WEIGHT above.
  { pattern: 'unemployment', tier: 'economic-proxy', label: 'Economic neighborhood characterization', explanation: 'References neighborhood unemployment levels. Economic characterizations that correlate with protected-class demographics are flagged in fair lending guidance.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },
  { pattern: 'unemployment rate', tier: 'economic-proxy', label: 'Unemployment rate reference', explanation: 'Explicit reference to area unemployment rate. Statements characterizing neighborhood economic conditions may constitute fair lending risk per CFPB examination guidance.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },
  { pattern: 'poverty rate', tier: 'economic-proxy', label: 'Poverty rate reference', explanation: 'Explicit reference to area poverty rate. See unemployment rate note above.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },
  { pattern: 'income level', tier: 'economic-proxy', label: 'Income level characterization', explanation: 'References neighborhood income levels. May correlate with protected-class demographics.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },
  { pattern: 'lower income', tier: 'economic-proxy', label: 'Income level characterization', explanation: 'Characterizes area as lower income. May correlate with protected-class demographics.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },
  { pattern: 'below average income', tier: 'economic-proxy', label: 'Income level characterization', explanation: 'Characterizes area income as below average.', confidenceNote: 'This pattern often appears as standard market-conditions boilerplate rather than case-specific commentary. Flagged for review on every occurrence, but weighted lower than direct demographic language — confirm whether this is generic template text or genuinely tied to a characterization of this specific neighborhood.' },

  // School/neighborhood quality as proxy — REDUCED WEIGHT, same rationale.
  { pattern: 'school quality', tier: 'economic-proxy', label: 'School quality characterization', explanation: 'References neighborhood school quality, which may function as a proxy for neighborhood demographics.', confidenceNote: 'School references are common in standard neighborhood-description boilerplate. Flagged for review on every occurrence, but weighted lower than direct demographic language.' },
  { pattern: 'school district', tier: 'economic-proxy', label: 'School district reference', explanation: 'References school district in a characterization context.', confidenceNote: 'School references are common in standard neighborhood-description boilerplate. Flagged for review on every occurrence, but weighted lower than direct demographic language.' },

  // Racial/ethnic composition (direct) — FULL WEIGHT, high-confidence signal.
  { pattern: 'predominantly', label: 'Demographic composition language', explanation: 'Uses language describing predominant composition of the neighborhood, which directly implicates Fair Housing Act protections.' },
  { pattern: 'majority', label: 'Demographic composition language', explanation: 'Uses majority/minority framing in neighborhood description.' },
  { pattern: 'minority area', label: 'Demographic composition language', explanation: 'Direct demographic characterization of the neighborhood.' },

  // Property value trend language with demographic implication — FULL WEIGHT.
  { pattern: 'values are declining', label: 'Declining value characterization', explanation: 'Characterizes neighborhood as having declining values. When used with demographic context, may constitute redlining.' },
  { pattern: 'values have declined', label: 'Declining value characterization', explanation: 'See above.' },
  { pattern: 'values are increasing', label: 'Appreciation characterization', explanation: 'When framed in demographic context (gentrification), may implicate Fair Housing concerns.' },

  // Stability language — FULL WEIGHT.
  { pattern: 'neighborhood is in transition', label: 'Transition language', explanation: 'Classic coded language for demographic change in neighborhood.' },
  { pattern: 'area is changing', label: 'Transition language', explanation: 'May indicate demographic transition narrative.' },
  { pattern: 'area has been changing', label: 'Transition language', explanation: 'See above.' },
];

// WORD PROXIMITY PAIRS — individually-innocuous words that, when used close
// together, suggest coded neighborhood characterization (e.g. an appraiser
// writing "...urban location, some decline noted near the school..." rather
// than a flagged phrase verbatim). Distance is measured in words, not
// characters, so it survives punctuation/formatting differences.
const FAIR_HOUSING_PROXIMITY_WINDOW = 12; // words; configurable via scanFairHousingLanguage(result, window)

const FAIR_HOUSING_WORD_PAIRS = [
  { a: 'urban', b: 'decline', explanation: 'The terms "urban" and "decline" appear close together, a combination historically used as coded language for demographic change and associated with redlining risk.' },
  { a: 'urban', b: 'crime', explanation: 'The terms "urban" and "crime" appear close together, a combination that may function as a demographic proxy rather than a property-specific observation.' },
  { a: 'changing', b: 'neighborhood', explanation: 'The terms "changing" and "neighborhood" appear close together, a classic coded phrasing for demographic transition even when not written as one phrase.' },
  { a: 'transitional', b: 'area', explanation: 'The terms "transitional" and "area" appear close together, suggesting neighborhood-transition language that may implicate Fair Housing concerns.' },
  { a: 'diverse', b: 'declining', explanation: 'The terms "diverse" and "declining" appear close together, pairing a demographic descriptor with a negative value trend.' },
  { a: 'ethnic', b: 'undesirable', explanation: 'The terms "ethnic" and "undesirable" appear close together, directly pairing a demographic descriptor with a desirability judgment.' },
  { a: 'minority', b: 'risk', explanation: 'The terms "minority" and "risk" appear close together, pairing a demographic descriptor with a risk characterization.' },
  { a: 'immigrant', b: 'concern', explanation: 'The terms "immigrant" and "concern" appear close together, pairing a demographic descriptor with a negative characterization.' },
  { a: 'section 8', b: 'concern', explanation: 'The terms "Section 8" and "concern" appear close together. Housing-assistance status framed as a concern may implicate Fair Housing / source-of-income protections.' },
  { a: 'low income', b: 'safety', explanation: 'The terms "low income" and "safety" appear close together, pairing an economic descriptor with a safety characterization in a way that may function as a demographic proxy.' },
  { a: 'schools', b: 'declining', explanation: 'The terms "schools" and "declining" appear close together. School quality is a recognized proxy for neighborhood demographics under fair lending guidance.' },
  { a: 'crime', b: 'minority', explanation: 'The terms "crime" and "minority" appear close together, directly pairing a demographic descriptor with a crime characterization.' },
];


// ─────────────────────────────────────────────────────────────
// SECTION 5 — NORMALIZATION
// MAX_POSSIBLE_RAW_SCORE is the theoretical maximum if every weighted
// flag fires at 'major' on every field for 6 comparables, plus max FH penalty.
// This is intentionally conservative (high) so the 0-100 scale is meaningful —
// a score of 100 should represent a genuinely worst-case appraisal.
//
// Calculation:
//   Top weighted fields per comp: salePrice(20) + netAdj(15) + grossAdj(15) +
//     GLA(10) + condition(12) + quality(12) + feeSimple(20) + pricePerSqft(8) = 112
//   Medium+low fields (rough estimate): ~30 per comp
//   Total per comp: ~142 × 6 comps = 852
//   + Fair Housing max: 30
//   We cap at 600 as a practical ceiling (most forms have 3 comps, not 6,
//   and not every field will fire). This gives the score meaningful
//   granularity without requiring a worst-case 6-comp form to hit 100.
// ─────────────────────────────────────────────────────────────

const MAX_POSSIBLE_RAW_SCORE = 600;


// ─────────────────────────────────────────────────────────────
// SECTION 6 — SCORE BAND CLASSIFICATION
// Bands are set to match the "Looks Good / Worth a Closer Look /
// Needs Careful Review" labels shown in the UI and on reports.
// ─────────────────────────────────────────────────────────────

export function recFromScore(score) {
  if (score === null || score === undefined) return null;
  if (score > 69) return 'reject';   // Needs Careful Review
  if (score > 39) return 'review';   // Worth a Closer Look
  return 'approve';                  // Looks Good
}

function classifyScore(score) {
  const rec = recFromScore(score);
  if (rec === 'approve') return {
    label: 'Looks Good',
    recommendation: 'No significant risk flags identified. Standard review recommended.',
  };
  if (rec === 'review') return {
    label: 'Worth a Closer Look',
    recommendation: 'One or more risk indicators were identified. Reviewer should examine flagged items before proceeding.',
  };
  return {
    label: 'Needs Careful Review',
    recommendation: 'Multiple or significant risk indicators present. Detailed human review required before proceeding.',
  };
}


// ─────────────────────────────────────────────────────────────
// SECTION 7 — FIELD EVALUATION HELPERS
// ─────────────────────────────────────────────────────────────

const parseDollar = (s) => parseFloat((s || '').toString().replace(/[^0-9.]/g, '')) || 0;
const parseSqft   = (s) => parseFloat((s || '').toString().replace(/[^0-9.]/g, '')) || 0;
const parsePct    = (s) => parseFloat((s || '').toString().replace(/[^0-9.]/g, '')) / 100 || 0;

// Only scalar quantities may enter percentage arithmetic. Dates and packed
// UAD codes are not numbers simply because they contain digits.
const NUMERIC_COMPARISON_FIELDS = new Set(['salePrice', 'site', 'roomCountTotal',
  'aboveGradeBedrooms', 'grossLivingArea', 'pricePerSqft',
  'netAdjustment', 'adjustedValue']);
function scalarQuantity(value) {
  const match = String(value).trim().match(/^\$?\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:sq\.?\s*ft\.?|sqft|sf|\/sf)?$/i);
  return match ? Number(match[1].replaceAll(',', '')) : null;
}
function noFireplace(value) {
  return /^(?:0(?:\.0+)?|none|no|no fireplaces?)$/i.test(String(value).trim());
}

// Legacy UAD bath notation is full.half counts, never a decimal quantity.
function bathroomCounts(value) {
  const match = String(value).trim().match(/^(\d+)(?:\.(\d+))?$/);
  return match ? { full: Number(match[1]), half: Number(match[2] || 0) } : null;
}

// Unlike parseDollar (which strips sign along with $/,/etc, for magnitude-only
// comparisons), this preserves the sign — needed for arithmetic that actually
// depends on direction, e.g. salePrice + netAdjustment = adjustedValue. Also
// recognizes accounting-style negative notation ("($6,900)"), since that's a
// real formatting variant appraisal forms use.
const parseDollarSigned = (s) => {
  const str = (s || '').toString().trim();
  const negative = /^-/.test(str) || /^\(.*\)$/.test(str);
  const magnitude = parseFloat(str.replace(/[^0-9.]/g, '')) || 0;
  return negative ? -magnitude : magnitude;
};

/**
 * diffLevel — determine whether a comp field differs from the subject by
 * a meaningful amount, using field-specific thresholds.
 *
 * Returns: 'none' | 'minor' (yellow) | 'major' (red)
 *
 * This is the same function signature as v1 and is exported for the
 * Compare Homes UI to call directly.
 */
export const diffLevel = (compVal, compRaw, subVal, subRaw, fieldKey) => {
  // Handle backward-compatible 2-arg call: diffLevel(compVal, subVal, fieldKey)
  if (typeof compRaw === 'string' && typeof subVal === 'string' && fieldKey === undefined) {
    fieldKey = subVal;
    subVal = compRaw;
    subRaw = null;
    compRaw = null;
  }

  // Comp-only threshold fields (netAdjustmentPct/grossAdjustmentPct) are
  // compared against a fixed regulatory %, not the subject value — see the
  // CRITICAL BUG note on computeCompScore. A blank/placeholder subVal must
  // not gate them out here, same reasoning as computeCompScore's own guard.
  if (compVal == null || compVal === '' || compVal === '—') return 'none';
  if (!COMP_ONLY_THRESHOLD_FIELDS.has(fieldKey) && (subVal == null || subVal === '' || subVal === '—')) return 'none';

  if (fieldKey === 'aboveGradeBaths') {
    const c = bathroomCounts(compVal), s = bathroomCounts(subVal);
    if (c && s && c.full === s.full && c.half === s.half) return 'none';
    if (String(compVal).trim() === String(subVal).trim()) return 'none';
    // Contextual review only: no invented percentage or new count threshold.
    return 'minor';
  }
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (norm(compVal) === norm(subVal)) return 'none';
  if (fieldKey === 'fireplace' && noFireplace(compVal) && noFireplace(subVal)) return 'none';

  // Categorical — any mismatch = major
  if (CATEGORICAL_MAJOR_KEYS.has(fieldKey)) return 'major';

  // Basement — packed code, minor differences aren't meaningful
  if (fieldKey === 'basementFinished') return 'minor';

  // Ordinal / condition fields (C1–C6, Q1–Q6)
  if (ORDINAL_FIELD_KEYS.has(fieldKey)) {
    const cNum = parseInt(String(compVal).replace(/\D/g, ''), 10);
    const sNum = parseInt(String(subVal).replace(/\D/g, ''), 10);
    if (!isNaN(cNum) && !isNaN(sNum)) {
      const steps = Math.abs(cNum - sNum);
      if (steps >= ORDINAL_THRESHOLDS.major) return 'major';
      if (steps >= ORDINAL_THRESHOLDS.minor) return 'minor';
      return 'none';
    }
    return 'minor'; // strings differ but couldn't parse ordinal — treat as minor
  }

  // Actual age (years) — absolute year-gap comparison, not percentage-based.
  // See AGE_DIFF_THRESHOLDS above for why.
  if (fieldKey === 'actualAge') {
    const cAge = parseInt(String(compVal).replace(/\D/g, ''), 10);
    const sAge = parseInt(String(subVal).replace(/\D/g, ''), 10);
    if (!isNaN(cAge) && !isNaN(sAge)) {
      const diffYears = Math.abs(cAge - sAge);
      if (diffYears >= AGE_DIFF_THRESHOLDS.major) return 'major';
      if (diffYears >= AGE_DIFF_THRESHOLDS.minor) return 'minor';
      return 'none';
    }
    return 'minor'; // couldn't parse as a number — treat as minor, same as ordinal fallback
  }

  // Percentage fields — parse as fraction for threshold comparison
  if (fieldKey === 'netAdjustmentPct' || fieldKey === 'grossAdjustmentPct') {
    const cPct = parsePct(compVal);
    const thresholds = NUMERIC_THRESHOLDS[fieldKey] || DEFAULT_NUMERIC_THRESHOLD;
    if (cPct >= thresholds.major) return 'major';
    if (cPct >= thresholds.minor) return 'minor';
    return 'none';
  }

  // Numeric fields — percentage difference from subject
  const numC = NUMERIC_COMPARISON_FIELDS.has(fieldKey) ? scalarQuantity(compVal) : null;
  const numS = NUMERIC_COMPARISON_FIELDS.has(fieldKey) ? scalarQuantity(subVal) : null;
  if (numC !== null && numS !== null && numS > 0) {
    const diff = Math.abs(numC - numS) / numS;
    const thresholds = NUMERIC_THRESHOLDS[fieldKey] || DEFAULT_NUMERIC_THRESHOLD;
    if (diff >= thresholds.major) return 'major';
    if (diff >= thresholds.minor) return 'minor';
    return 'none';
  }

  // Text / categorical fallback — any non-matching string = minor
  return 'minor';
};

/**
 * Backward-compatible 3-arg wrapper for existing callers in the Compare Homes UI.
 * The UI calls diffLevel(compVal, subVal, fieldKey) — this keeps that working.
 */
export const diffLevelCompat = (compVal, subVal, fieldKey) =>
  diffLevel(compVal, null, subVal, null, fieldKey);


// ─────────────────────────────────────────────────────────────
// SECTION 8 — FAIR HOUSING SCANNER
// ─────────────────────────────────────────────────────────────

/**
 * wordIndexAtChar — number of whitespace-delimited words in text before
 * the given character offset. Used to convert character offsets from
 * String.indexOf into word-distance terms.
 */
function wordIndexAtChar(text, charIdx) {
  const before = text.slice(0, charIdx);
  const matches = before.match(/\S+/g);
  return matches ? matches.length : 0;
}

/**
 * findWordPositions — every word-index at which `term` occurs in `text`
 * (case-insensitive substring match; term may itself be multi-word, e.g.
 * "low income").
 */
function findWordPositions(text, lowerText, term) {
  const positions = [];
  const termLower = term.toLowerCase();
  let from = 0;
  let idx;
  while ((idx = lowerText.indexOf(termLower, from)) !== -1) {
    positions.push({ charIdx: idx, wordIdx: wordIndexAtChar(text, idx) });
    from = idx + termLower.length;
  }
  return positions;
}

/**
 * scanWordProximity — Two Word Distance Search. Flags pairs of individually
 * innocuous words/phrases that appear within `windowWords` words of each
 * other, catching coded language split across a sentence (e.g. "urban
 * location... some decline noted") that exact-phrase matching would miss.
 */
function scanWordProximity(source, windowWords, alreadyFlagged) {
  const flags = [];
  const { text, label } = source;
  if (!text) return flags;
  const lowerText = text.toLowerCase();

  for (const pair of FAIR_HOUSING_WORD_PAIRS) {
    const key = `proximity:${pair.a}+${pair.b}`;
    if (alreadyFlagged.has(key)) continue;

    const positionsA = findWordPositions(text, lowerText, pair.a);
    if (positionsA.length === 0) continue;
    const positionsB = findWordPositions(text, lowerText, pair.b);
    if (positionsB.length === 0) continue;

    let best = null;
    for (const pa of positionsA) {
      for (const pb of positionsB) {
        const dist = Math.abs(pa.wordIdx - pb.wordIdx);
        if (dist <= windowWords && (!best || dist < best.dist)) {
          best = { dist, start: Math.min(pa.charIdx, pb.charIdx), end: Math.max(pa.charIdx, pb.charIdx), evidenceEnd: Math.max(pa.charIdx + pair.a.length, pb.charIdx + pair.b.length) };
        }
      }
    }
    if (!best) continue;

    const context = text.substring(Math.max(0, best.start - 60), best.end + Math.max(pair.a.length, pair.b.length) + 60);
    flags.push({
      term: `${pair.a} … ${pair.b}`,
      label: 'Word proximity — coded language risk',
      source: label,
      context: context.trim(),
      detectionMethod: 'proximity-match',
      wordDistance: best.dist,
      explanation: `${pair.explanation} (found ${best.dist} word${best.dist === 1 ? '' : 's'} apart, within the ${windowWords}-word review window.)`,
      tier: 'coded-language',
      weight: FAIR_HOUSING_WEIGHT_PER_FLAG,
      confidenceNote: null,
      reviewStatus: 'potential Fair Housing review issue',
      evidence: { sourcePath: source.sourcePath || source.label, startOffset: best.start, endOffset: best.evidenceEnd, textBasis: resultTextBasis(source) },
    });
    alreadyFlagged.add(key);
  }

  return flags;
}

function resultTextBasis(source) { return source.sourcePath ? 'mapped source text' : 'normalized report text; PDF source verification required'; }

function scanFairHousingLanguage(result, proximityWindow = FAIR_HOUSING_PROXIMITY_WINDOW) {
  const flags = [];

  // Read from the new narrativeTexts field (populated verbatim by the AI)
  // AND fall back to the older field names for backward compatibility with
  // any results already stored in the database under the old prompt.
  const nt = result.narrativeTexts || {};
  const otherSections = Array.isArray(nt.otherNarrativeSections)
    ? nt.otherNarrativeSections
        .filter((s) => s && s.text)
        .map((s) => ({ label: s.sectionTitle || 'Addendum section', text: s.text, sourcePath: s.sourcePath }))
    : [];
  const textSources = [
    { label: 'Neighborhood description',      text: nt.neighborhoodDescription      || result.marketConditions?.neighborhoodDescription || '' },
    { label: 'Market conditions commentary',  text: nt.marketConditionsCommentary   || result.marketConditions?.commentary             || '' },
    { label: 'Improvements comments',         text: nt.improvementsComments          || '' },
    { label: 'Reconciliation comments',       text: nt.reconciliationComments        || result.reconciliation                          || '' },
    { label: 'Additional comments',           text: nt.additionalComments            || result.additionalComments                      || '' },
    ...otherSections,
    // allNarrativesCombined is the most reliable single source when present
    { label: 'Full narrative text',           text: nt.allNarrativesCombined         || result.narrativeText                           || '' },
  ];

  const alreadyFlagged = new Set(); // prevent double-flagging the same term across sources

  for (const source of textSources) {
    if (!source.text) continue;
    const lower = source.text.toLowerCase();

    // Pass 1 — exact term matching
    for (const term of FAIR_HOUSING_TERMS) {
      const key = `term:${term}`;
      if (alreadyFlagged.has(key)) continue;

      const idx = lower.indexOf(term.toLowerCase());
      if (idx !== -1) {
        const context = source.text.substring(Math.max(0, idx - 60), idx + term.length + 60);
        flags.push({
          term,
          label: 'Coded language / neighborhood characterization',
          source: source.label,
          context: context.trim(),
          detectionMethod: 'exact-match',
          explanation: `The term "${term}" was detected in the ${source.label.toLowerCase()}. This term may carry demographic connotations and is associated with Fair Housing risk. Requires reviewer attention.`,
          tier: 'coded-language',
          weight: FAIR_HOUSING_WEIGHT_PER_FLAG,
          confidenceNote: null,
          reviewStatus: 'potential Fair Housing review issue',
          evidence: { sourcePath: source.sourcePath || source.label, startOffset: idx, endOffset: idx + term.length, textBasis: resultTextBasis(source) },
        });
        alreadyFlagged.add(key);
      }
    }

    // Pass 2 — phrase pattern matching (catches multi-word and context-dependent phrases)
    for (const p of FAIR_HOUSING_PATTERNS) {
      const key = `pattern:${p.pattern}`;
      if (alreadyFlagged.has(key)) continue;

      const idx = lower.indexOf(p.pattern.toLowerCase());
      if (idx !== -1) {
        const context = source.text.substring(Math.max(0, idx - 60), idx + p.pattern.length + 60);
        flags.push({
          term: p.pattern,
          label: p.label,
          source: source.label,
          context: context.trim(),
          detectionMethod: 'pattern-match',
          explanation: p.explanation,
          tier: p.tier || 'coded-language',
          weight: p.tier === 'economic-proxy' ? FAIR_HOUSING_ECONOMIC_PROXY_WEIGHT : FAIR_HOUSING_WEIGHT_PER_FLAG,
          confidenceNote: p.confidenceNote || null,
          reviewStatus: 'potential Fair Housing review issue',
          evidence: { sourcePath: source.sourcePath || source.label, startOffset: idx, endOffset: idx + p.pattern.length, textBasis: resultTextBasis(source) },
        });
        alreadyFlagged.add(key);
      }
    }

    // Pass 3 — two-word distance search (proximity of otherwise-innocuous terms)
    flags.push(...scanWordProximity(source, proximityWindow, alreadyFlagged));
  }

  return flags;
}


// ─────────────────────────────────────────────────────────────
// SECTION 9 — SUBJECT VALUES BUILDER (unchanged from v1)
// ─────────────────────────────────────────────────────────────

/**
 * backfillPairedRatingFields — mutates obj in place so a legacy single
 * rating field and its interior/exterior split are always both present,
 * regardless of which ingestion path produced the data:
 *   - AI/PDF extraction (aiAnalysis.js) only ever produces the single
 *     legacy field (e.g. "condition": "C4") — the 1004 form itself only
 *     has one condition/quality rating, not separate interior/exterior.
 *   - UAD 3.6 XML (uadMapping.js) only ever produces the interior/exterior
 *     split (InteriorConditionRatingCode / ExteriorConditionRatingCode,
 *     etc.) — there is no single combined field in the source data.
 * Called for siteAndImprovements (subject) and each comp before scoring, so
 * neither computeCompScore nor any other downstream code has to know or
 * care which path a given report came from.
 */
function backfillPairedRatingFields(obj, singleKey, interiorKey, exteriorKey) {
  if (!obj) return;
  const single = obj[singleKey];
  const interior = obj[interiorKey];
  const exterior = obj[exteriorKey];
  if (single && !interior) obj[interiorKey] = single;
  if (single && !exterior) obj[exteriorKey] = single;
  if (!single && (interior || exterior)) {
    // Prefer exterior as the representative single value when only the
    // split is available — historically the one visible without entering
    // the home (e.g. a drive-by). Somewhat arbitrary; revisit if this ever
    // turns out to matter for anything that still reads the single field.
    obj[singleKey] = exterior || interior;
  }
}

function backfillConditionQualityFields(result) {
  backfillPairedRatingFields(result.siteAndImprovements, 'condition', 'interiorCondition', 'exteriorCondition');
  backfillPairedRatingFields(result.siteAndImprovements, 'quality', 'interiorQuality', 'exteriorQuality');
  for (const comp of result.salesComparison?.comps || []) {
    backfillPairedRatingFields(comp, 'condition', 'interiorCondition', 'exteriorCondition');
    backfillPairedRatingFields(comp, 'qualityOfConstruction', 'interiorQuality', 'exteriorQuality');
  }
}

function buildSubjectValues(result) {
  const si = result.siteAndImprovements || {};
  const av = result.salesComparison?.appraisedValue || '';
  const gl = si.grossLivingArea || '';
  const v = parseDollar(av), g = parseSqft(gl);
  const sc = result.salesComparison || {};
  const pdf = !!result._pdfValidation;
  // New PDF grid references never fall back to unrelated source sections.
  // Preserve legacy/XML behavior when no PDF marker or explicit field exists.
  const grid = (key, legacy) => (pdf || Object.hasOwn(sc, key)) ? (sc[key] || '—') : legacy;
  return {
    salePrice: grid('subjectSalePrice', av),
    dataSource: '—', verificationSource: '—', saleOrFinancingConcessions: '—',
    dateOfSale: result.appraiser?.effectiveDate || '—', timeAdjustment: '—',
    location: result.salesComparison?.subjectLocation || '—',
    leasehold: '—', feeSimple: result.subject?.propertyRights || '—',
    site: si.lotSize || '—',
    view: result.salesComparison?.subjectView || '—',
    designStyle: result.salesComparison?.subjectDesignStyle || '—',
    qualityOfConstruction: si.quality || '—', condition: si.condition || '—',
    interiorQuality: si.interiorQuality || '—', exteriorQuality: si.exteriorQuality || '—',
    interiorCondition: si.interiorCondition || '—', exteriorCondition: si.exteriorCondition || '—',
    actualAge: si.actualAge || '—',
    roomCountTotal: si.roomCountTotal || '—',
    aboveGradeBedrooms: si.bedrooms || '—', aboveGradeBaths: si.bathrooms || '—',
    grossLivingArea: gl, basementFinished: result.salesComparison?.subjectBasementFinished || si.basement || '—',
    roomsBelowGrade: si.roomsBelowGrade || '—',
    functionalUtility: si.functionalUtility || '—',
    heatingCooling: grid('subjectHeatingCooling', si.heatingCooling || '—'),
    energyEfficientItems: result.salesComparison?.subjectEnergyEfficientItems || si.energyEfficientItems || '—',
    garageCarport: grid('subjectGarageCarport', si.garage || '—'),
    porchPatioDeck: si.porchPatioDeck || '—',
    fireplace: si.fireplace ?? '—',
    otherFeatures: grid('subjectOtherFeatures', si.otherFeatures || '—'),
    pricePerSqft: pdf && refinanceSubjectPriceNotApplicable(result) ? '—' : grid('subjectPricePerSqft', (v && g) ? `$${(v / g).toFixed(0)}/sf` : '—'),
    netAdjustment: '—', netAdjustmentPct: '—', grossAdjustmentPct: '—',
    adjustedValue: av, dataSourceValue: result.salesComparison?.subjectDataSourceValue || '—',
    effectiveDateSource: result.salesComparison?.subjectEffectiveDateSource || '—',
  };
}

function getAllFields() {
  return FIELD_GROUPS.flatMap((g) => g.fields);
}


// ─────────────────────────────────────────────────────────────
// SECTION 10 — PER-COMP SCORING
// ─────────────────────────────────────────────────────────────

const ADJUSTMENT_ARITHMETIC_TOLERANCE_CENTS = 500; // $5 — rounding/display slack, not a real tolerance for the underlying math

/**
 * checkAdjustmentArithmetic — comp-internal consistency check, not a
 * comp-vs-subject comparability judgment: does salePrice + netAdjustment
 * actually equal adjustedValue for THIS comp's own numbers?
 *
 * This exists specifically to catch a dropped/flipped sign on netAdjustment
 * (see the SYSTEM_PROMPT's explicit sign-preservation instruction in
 * aiAnalysis.js) — magnitude-based flagging elsewhere (diffLevel's use of
 * parsePct) is sign-agnostic by construction, so it cannot detect this.
 * Arithmetic is the one place a sign error is guaranteed to surface as a
 * checkable mismatch.
 *
 * Labeled/categorized as "verify" rather than a confirmed defect: legitimate
 * supplemental adjustments not captured in the simple netAdjustment field
 * could also trigger this, and there's no production data yet on the real
 * false-positive rate. It always flags — nothing is hidden — but the label
 * and category are intentionally softer than a confirmed threshold
 * violation, asking for a second look rather than asserting the comp is bad.
 */
function checkAdjustmentArithmetic(comp) {
  if (!comp.salePrice || !comp.netAdjustment || !comp.adjustedValue) return null; // insufficient data — don't guess

  const salePrice = parseDollar(comp.salePrice);
  const netAdjustment = parseDollarSigned(comp.netAdjustment);
  const adjustedValue = parseDollar(comp.adjustedValue);
  if (!salePrice || !adjustedValue) return null;

  const expected = salePrice + netAdjustment;
  const diffCents = Math.abs(expected - adjustedValue) * 100;
  if (diffCents <= ADJUSTMENT_ARITHMETIC_TOLERANCE_CENTS) return null;

  const w = FIELD_WEIGHTS.adjustmentArithmeticMismatch;
  return {
    field: 'Verify: Adjustment Arithmetic',
    fieldKey: 'adjustmentArithmeticMismatch',
    category: 'verify',
    severity: 'red',
    subjectValue: '—',
    compValue: `Sale $${salePrice.toLocaleString()} + Adj $${netAdjustment.toLocaleString()} = $${expected.toLocaleString()}, but Adjusted Sale Price shows $${adjustedValue.toLocaleString()}`,
    points: w.major,
    explanation: `Verify: This comp's own numbers don't reconcile — sale price ($${salePrice.toLocaleString()}) plus net adjustment ($${netAdjustment.toLocaleString()}) should equal the adjusted sale price ($${expected.toLocaleString()}), but the form shows $${adjustedValue.toLocaleString()}. This often indicates a sign error on the net adjustment (e.g. a "-" was dropped or misread) — worth confirming against the original form before relying on this comp, rather than a confirmed defect.`,
  };
}

/**
 * computeCompScore — score ONE comparable against the subject.
 *
 * Returns the same shape as v1 (score, red, yellow, total, rp, yp)
 * plus a new `flags` array with per-field explanations.
 *
 * Score formula: sum of field weights for all flags on this comp,
 * normalized to 0–100 using the field-level ceiling for one comp.
 *
 * FIXED 2026-07-09 — CRITICAL BUG, live since the first commit: the field
 * loop below used to skip a field whenever EITHER side was '—', including
 * the subject side. buildSubjectValues() correctly hardcodes
 * netAdjustmentPct/grossAdjustmentPct/netAdjustment to '—' for the subject
 * (it has no such concept) — but that meant these two Fannie Mae
 * hard-guideline checks (net adjustment >15%, gross adjustment >25%) were
 * NEVER evaluated for ANY report, on either ingestion path, because
 * diffLevel's threshold-based special case for them (compares the comp's
 * own value against a fixed regulatory %, not against the subject) was
 * unreachable — the blank-subject guard fired first and skipped the field
 * before diffLevel was ever called. Confirmed live: a comp with 40% net /
 * 60% gross adjustment scored 0/"approve" with zero flags. See
 * crossPathEquivalence.test.js for the regression test.
 */
export function computeCompScore(comp, subjectValues, allFields) {
  let rawScore = 0;
  let red = 0, yellow = 0, total = 0;
  const flags = [];

  for (const f of allFields) {
    const s = subjectValues[f.key] ?? '—';
    const c = comp[f.key] ?? '—';
    // Comp-only threshold fields (netAdjustmentPct/grossAdjustmentPct) are
    // compared against a fixed regulatory %, not the subject value — a
    // blank subject placeholder must not gate them out. Every other field
    // is a genuine bilateral comp-vs-subject comparison and still requires
    // both sides present.
    const isCompOnlyThresholdField = COMP_ONLY_THRESHOLD_FIELDS.has(f.key);
    if (c === '—' || c === '') continue;
    if (!isCompOnlyThresholdField && (s === '—' || s === '')) continue;
    total++;

    const level = diffLevelCompat(c, s, f.key);
    if (level === 'none') continue;

    const w = FIELD_WEIGHTS[f.key] || DEFAULT_WEIGHT;
    const isMinor = level === 'minor';

    if (!isMinor) red++;
    else yellow++;

    const points = isMinor ? w.minor : w.major;
    rawScore += points;

    flags.push({
      field: f.label,
      fieldKey: f.key,
      severity: isMinor ? 'yellow' : 'red',
      subjectValue: s,
      compValue: c,
      points,
      explanation: buildFieldExplanation(f.key, f.label, s, c, level),
    });
  }

  const arithmeticFlag = checkAdjustmentArithmetic(comp);
  if (arithmeticFlag) {
    total++;
    red++;
    rawScore += arithmeticFlag.points;
    flags.push(arithmeticFlag);
  }

  // Normalize per-comp score to 0–100 using a per-comp ceiling
  // (roughly 1/6th of MAX_POSSIBLE_RAW_SCORE for a 3-comp average scenario)
  const PER_COMP_CEILING = 100;
  const score = Math.max(0, Math.min(100, Math.round((rawScore / PER_COMP_CEILING) * 100)));

  return {
    score,
    rawScore,
    red, yellow, total,
    rp: total > 0 ? red / total : 0,
    yp: total > 0 ? yellow / total : 0,
    flags,
  };
}

function buildFieldExplanation(fieldKey, fieldLabel, subjectVal, compVal, level) {
  const severity = level === 'major' ? 'Red flag' : 'Yellow flag';

  if (fieldKey === 'aboveGradeBaths') {
    const s = bathroomCounts(subjectVal), c = bathroomCounts(compVal);
    const describe = (b, raw) => b ? `${b.full} full / ${b.half} half (${raw})` : `"${raw}"`;
    return `${severity}: Bathrooms — subject has ${describe(s, subjectVal)}, comparable has ${describe(c, compVal)}. Review full and half bathroom counts separately; no percentage difference is inferred.`;
  }

  if (fieldKey === 'netAdjustmentPct') {
    const pct = parsePct(compVal);
    return `${severity}: Net adjustment is ${(pct * 100).toFixed(1)}% of the comparable sale price. Fannie Mae guideline: net adjustments should not exceed 15%.`;
  }
  if (fieldKey === 'grossAdjustmentPct') {
    const pct = parsePct(compVal);
    return `${severity}: Gross adjustment is ${(pct * 100).toFixed(1)}% of the comparable sale price. Fannie Mae guideline: gross adjustments should not exceed 25%.`;
  }
  if (ORDINAL_FIELD_KEYS.has(fieldKey)) {
    const sNum = parseInt(String(subjectVal).replace(/\D/g, ''), 10);
    const cNum = parseInt(String(compVal).replace(/\D/g, ''), 10);
    const steps = Math.abs(sNum - cNum);
    return `${severity}: ${fieldLabel} — subject is ${subjectVal}, comparable is ${compVal} (${steps} rating step${steps !== 1 ? 's' : ''} apart). A difference of 2+ steps indicates a meaningful comparability gap.`;
  }
  if (CATEGORICAL_MAJOR_KEYS.has(fieldKey)) {
    return `${severity}: ${fieldLabel} mismatch — subject is ${subjectVal}, comparable is ${compVal}. This type of mismatch requires explicit explanation in the appraisal report.`;
  }
  if (fieldKey === 'actualAge') {
    const gap = Math.abs(parseInt(String(compVal), 10) - parseInt(String(subjectVal), 10));
    return `${severity}: Actual age differs by ${gap} years (${subjectVal} vs. ${compVal}). Threshold: yellow ≥ ${AGE_DIFF_THRESHOLDS.minor} years, red ≥ ${AGE_DIFF_THRESHOLDS.major} years.`;
  }
  if (fieldKey === 'dateOfSale' || fieldKey === 'effectiveDateSource') {
    return `${severity}: ${fieldLabel} — subject reference is "${subjectVal}", comparable is "${compVal}". Review the source dates/status; no percentage difference or sale-age threshold is inferred.`;
  }
  // Numeric — compute and report the percentage difference
  const numS = NUMERIC_COMPARISON_FIELDS.has(fieldKey) ? scalarQuantity(subjectVal) : null;
  const numC = NUMERIC_COMPARISON_FIELDS.has(fieldKey) ? scalarQuantity(compVal) : null;
  if (numS > 0 && numC > 0) {
    const diff = Math.round(Math.abs(numC - numS) / numS * 100);
    const t = NUMERIC_THRESHOLDS[fieldKey] || DEFAULT_NUMERIC_THRESHOLD;
    return `${severity}: ${fieldLabel} differs by ${diff}% from the subject (${subjectVal} vs. ${compVal}). Threshold: yellow ≥ ${t.minor * 100}%, red ≥ ${t.major * 100}%.`;
  }
  return `${severity}: ${fieldLabel} — subject is "${subjectVal}", comparable is "${compVal}".`;
}


// ─────────────────────────────────────────────────────────────
// SECTION 11 — MAIN SCORING FUNCTION
// This is the single export called by queue.js and bulkPoller.js.
// ─────────────────────────────────────────────────────────────

/**
 * computeScore — the top-level function.
 *
 * @param {object} result — the full parsed appraisal JSON from aiAnalysis.js
 * @returns {object} — backward-compatible result shape plus new audit fields
 */
export function computeScore(result, options = {}) {
  const assessment = assessScoringEvidence(result);
  if (options.validationIssues?.length) {
    assessment.issues.push(...options.validationIssues.map(reason => ({ field: 'pdfExtraction', reason })));
    assessment.status = 'insufficient-data';
    assessment.message = 'Insufficient or inconsistent extraction evidence — source review required. No risk score was produced.';
  }
  if (assessment.status !== 'ready') {
    const fairHousingFlags = scanFairHousingLanguage(result || {});
    return { score: null, recommendation: 'review', assessment,
      red: 0, yellow: 1, total: 0, rp: 0, yp: 0, compScores: [], subjectValues: buildSubjectValues(result || {}),
      flags: [{ field: 'Document completeness', fieldKey: 'insufficientData', severity: 'yellow', points: 0,
        explanation: assessment.message, evidence: assessment.issues }], fairHousingFlags,
      flagCounts: { red: 0, yellow: 1, fh: fairHousingFlags.length, total: 1 },
      scoreExplanation: 'This report could not be meaningfully scored. Human review is required. ' + assessment.message,
      methodology: { version: 'v3', fairHousingPenaltyApplied: 0, compsEvaluated: 0, scoringStatus: 'insufficient-data' } };
  }
  const proximityWindow = options.proximityWindow ?? FAIR_HOUSING_PROXIMITY_WINDOW;
  // Must run before buildSubjectValues()/computeCompScore() below — see
  // backfillPairedRatingFields' comment for why both the legacy single
  // condition/quality fields and the interior/exterior split need to be
  // present regardless of which ingestion path (AI/PDF vs UAD 3.6) produced
  // this result.
  backfillConditionQualityFields(result);
  const comps = result.salesComparison?.comps || [];
  const subjectValues = buildSubjectValues(result);
  const allFields = getAllFields();

  // ── Per-comp scoring ─────────────────────────────────────
  const compScores = comps.map((comp, i) => {
    const cs = computeCompScore(comp, subjectValues, allFields);
    return {
      ...cs,
      compNumber: comp.compNumber || i + 1,
      address: comp.address || '',
    };
  });

  // ── Average across comps (same as v1 — not summed) ───────
  // Averaging is deliberate: summing would unfairly penalize forms with
  // more comparables, since adding a 4th or 5th comp shouldn't make the
  // overall score worse by definition.
  const validScores = compScores.filter((cs) => cs.total > 0);
  const avgCompScore = validScores.length > 0
    ? Math.round(validScores.reduce((sum, cs) => sum + cs.score, 0) / validScores.length)
    : 0;

  // ── Totals for backward-compatible top-level fields ──────
  const totalRed    = compScores.reduce((s, cs) => s + cs.red, 0);
  const totalYellow = compScores.reduce((s, cs) => s + cs.yellow, 0);
  const totalFields = compScores.reduce((s, cs) => s + cs.total, 0);

  // ── Fair Housing scan ────────────────────────────────────
  // Penalty sums each flag's own weight (economic-proxy language is weighted
  // lower than direct coded language — see FAIR_HOUSING_ECONOMIC_PROXY_WEIGHT)
  // rather than a flat count × weight, so recurring boilerplate market
  // commentary doesn't dominate the score the way a flat per-flag weight would.
  const fhFlags = scanFairHousingLanguage(result, proximityWindow);
  const fhPenalty = Math.min(FAIR_HOUSING_MAX_PENALTY, fhFlags.reduce((sum, f) => sum + (f.weight ?? FAIR_HOUSING_WEIGHT_PER_FLAG), 0));

  // ── Final score ──────────────────────────────────────────
  // Apply Fair Housing penalty on top of the averaged comp score.
  // Fair Housing is not averaged (it applies once to the whole report,
  // not per-comp) — it directly affects the normalized score.
  let finalScore = Math.min(100, avgCompScore + fhPenalty);

  // ── Direct coded-language floor ───────────────────────────
  // FAIR_HOUSING_MAX_PENALTY (30) is below the "review" threshold (>39), so a
  // report with a clean comp set but genuine coded/demographic language (full
  // "coded-language" tier, e.g. "predominantly", "minority area") could still
  // land in "approve" — the flags would be visible, but the headline
  // recommendation would say the report looks fine, which undermines the
  // point of flagging it in the first place. Any direct coded-language flag
  // (not the lower-confidence economic-proxy tier) floors the score so the
  // recommendation can never be "approve", while still keeping recommendation
  // purely derived from score for scoreable data.
  const hasDirectCodedLanguage = fhFlags.some((f) => (f.tier || 'coded-language') === 'coded-language');
  if (hasDirectCodedLanguage && finalScore <= 39) {
    finalScore = 40;
  }

  // ── Classification ───────────────────────────────────────
  const band = classifyScore(finalScore);
  const recommendation = recFromScore(finalScore) || 'review';

  // ── Collect all flags for audit trail ────────────────────
  const allCompFlags = compScores.flatMap((cs) =>
    cs.flags.map((f) => ({ ...f, comp: cs.compNumber, compAddress: cs.address }))
  );
  const allFhFlags = fhFlags.map((f) => ({
    field: 'Fair Housing language',
    fieldKey: 'fairHousingLanguage',
    // Economic-proxy language (recurring boilerplate market commentary) shows as
    // yellow (needs review) rather than red (urgent) so reviewers can visually
    // triage it separately from direct coded/demographic language, without it
    // being hidden or omitted from the report.
    severity: f.tier === 'economic-proxy' ? 'yellow' : 'red',
    comp: null,
    term: f.term,
    source: f.source,
    context: f.context,
    points: f.weight ?? FAIR_HOUSING_WEIGHT_PER_FLAG,
    explanation: f.explanation,
    tier: f.tier,
    confidenceNote: f.confidenceNote,
    reviewStatus: f.reviewStatus,
    evidence: f.evidence,
    detectionMethod: f.detectionMethod,
  }));

  const allFlags = [...allCompFlags, ...allFhFlags];

  return {
    assessment,
    // ── Backward-compatible fields (same shape as v1) ──────
    score: finalScore,
    recommendation,
    red: totalRed + allFhFlags.filter((f) => f.severity === 'red').length,
    yellow: totalYellow + allFhFlags.filter((f) => f.severity === 'yellow').length,
    total: totalFields,
    rp: totalFields > 0 ? totalRed / totalFields : 0,
    yp: totalFields > 0 ? totalYellow / totalFields : 0,
    compScores,

    // ── New fields (additive, won't break existing callers) ─
    flagCounts: {
      red:    allFlags.filter((f) => f.severity === 'red').length,
      yellow: allFlags.filter((f) => f.severity === 'yellow').length,
      fh:     fhFlags.length,
      total:  allFlags.length,
    },
    flags: allFlags,
    fairHousingFlags: fhFlags,
    // Exposed so the frontend's Compare Homes table can render the exact
    // subject-side values this scoring run actually used, instead of
    // maintaining its own independent buildSubjectValues() copy just for
    // display — see App.jsx's "DUPLICATE SCORING LOGIC" comment for the
    // 2026-07-15 decision to have the frontend consume this instead of
    // recomputing it.
    subjectValues,
    scoreExplanation: buildScoreExplanation(finalScore, avgCompScore, fhPenalty, allFlags, fhFlags),
    methodology: {
      version: 'v3',
      formula: 'Weighted flag scoring, averaged across comparables, with Fair Housing penalty. Normalized to 0–100.',
      thresholdSource: 'Fannie Mae CU guidelines, USPAP, GSE standards.',
      maxPossibleRawScore: MAX_POSSIBLE_RAW_SCORE,
      fairHousingPenaltyApplied: fhPenalty,
      compsEvaluated: validScores.length,
    },
  };
}


// ─────────────────────────────────────────────────────────────
// SECTION 11B — BIAS ANALYSIS BUILDER (shared by real-time queue.js
// and bulk bulkPoller.js — do not duplicate this logic in either caller)
//
// The AI is instructed to always leave biasAnalysis as riskLevel:"none" —
// this is what turns the deterministic scanner's own findings (from
// computeScore's fairHousingFlags) into the biasAnalysis shape the frontend
// reads. riskLevel is tier-aware: a report with only lower-confidence
// economic-proxy flags (recurring boilerplate) should not read the same as
// one with direct coded/demographic language.
// ─────────────────────────────────────────────────────────────

export function buildBiasAnalysis(scoreDetail) {
  const fhFlags = scoreDetail.fairHousingFlags || [];
  const hasDirectCodedLanguage = fhFlags.some((f) => (f.tier || 'coded-language') === 'coded-language');

  let riskLevel = 'none';
  if (hasDirectCodedLanguage) riskLevel = 'high';
  else if (fhFlags.length > 0) riskLevel = 'medium'; // economic-proxy only

  return {
    riskLevel,
    findings: fhFlags.map((f) => ({
      quote: f.context || f.term,
      category: f.label || 'Fair Housing language',
      explanation: f.explanation,
      tier: f.tier || 'coded-language',
      confidenceNote: f.confidenceNote || null,
      source: f.source,
      evidence: f.evidence,
      reviewStatus: 'potential Fair Housing review issue',
    })),
    summary: fhFlags.length > 0
      ? fhFlags.length + ' Fair Housing indicator(s) detected by CompCheck deterministic scoring engine.'
      : 'No Fair Housing indicators detected.',
  };
}


// ─────────────────────────────────────────────────────────────
// SECTION 12 — AUDIT TRAIL EXPLANATION BUILDER
// Plain-language explanation of how the score was reached.
// This is what goes in the audit log and lender report.
// ─────────────────────────────────────────────────────────────

function buildScoreExplanation(finalScore, avgCompScore, fhPenalty, allFlags, fhFlags) {
  const redFlags    = allFlags.filter((f) => f.severity === 'red' && f.fieldKey !== 'fairHousingLanguage');
  const yellowFlags = allFlags.filter((f) => f.severity === 'yellow' && f.fieldKey !== 'fairHousingLanguage');

  const directFhFlags   = fhFlags.filter((f) => (f.tier || 'coded-language') === 'coded-language');
  const proxyFhFlags     = fhFlags.filter((f) => f.tier === 'economic-proxy');

  let explanation = `Risk score: ${finalScore}/100. `;

  if (fhPenalty > 0) {
    explanation += `Includes a ${fhPenalty}-point Fair Housing penalty (${fhFlags.length} flagged term${fhFlags.length !== 1 ? 's' : ''} detected). Base score before penalty: ${avgCompScore}/100. `;
  }

  if (allFlags.length === 0) {
    explanation += 'No risk flags were identified across all evaluated fields.';
    return explanation;
  }

  if (redFlags.length > 0) {
    explanation += `${redFlags.length} red flag${redFlags.length !== 1 ? 's' : ''} (major risk indicators): `;
    explanation += redFlags.map((f) => `${f.field}${f.comp ? ` (Comp ${f.comp})` : ''}`).join(', ') + '. ';
  }

  if (yellowFlags.length > 0) {
    explanation += `${yellowFlags.length} yellow flag${yellowFlags.length !== 1 ? 's' : ''} (minor risk indicators): `;
    explanation += yellowFlags.map((f) => `${f.field}${f.comp ? ` (Comp ${f.comp})` : ''}`).join(', ') + '. ';
  }

  // Direct coded/demographic language and lower-confidence economic-proxy
  // language (recurring market-conditions boilerplate) are called out
  // separately so a reviewer reading this text gets the same distinction
  // the score/severity already reflects, instead of one flat list that
  // reads identically regardless of confidence.
  if (directFhFlags.length > 0) {
    explanation += `Fair Housing language flagged (direct/high-confidence): ${directFhFlags.map((f) => `"${f.term}"`).join(', ')}. `;
  }
  if (proxyFhFlags.length > 0) {
    explanation += `Fair Housing language flagged (economic-proxy, lower confidence — often recurring market-conditions boilerplate rather than case-specific commentary; confirm before treating as high-priority): ${proxyFhFlags.map((f) => `"${f.term}"`).join(', ')}. `;
  }

  explanation += 'All flags are surfaced for human reviewer determination. CompCheck does not make lending decisions and this output is a decision-support tool only.';
  return explanation;
}


// ─────────────────────────────────────────────────────────────
// SECTION 13 — ADDITIONAL EXPORTS
// ─────────────────────────────────────────────────────────────

export {
  NUMERIC_THRESHOLDS,
  ORDINAL_THRESHOLDS,
  FIELD_WEIGHTS,
  FAIR_HOUSING_TERMS,
  FAIR_HOUSING_WORD_PAIRS,
  FAIR_HOUSING_PROXIMITY_WINDOW,
  MAX_POSSIBLE_RAW_SCORE,
  classifyScore,
  scanFairHousingLanguage,
  buildSubjectValues,
  buildFieldExplanation,
  checkAdjustmentArithmetic,
  parseDollarSigned,
};
