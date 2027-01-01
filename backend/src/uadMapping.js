/* ============================================================================
 * backend/src/uadMapping.js
 *
 * UAD 3.6 XML -> internal schema mapping. Verified against a real sample
 * (backend/test/fixtures/uad36/SF1_Appraisal_v1.4.xml) and the official
 * Appendix G-1 cross-reference guide (backend/test/fixtures/uad36/
 * cross_reference_guide.csv) — see backend/test/uadMapping.test.js for the
 * regression tests locking in each of these xPaths against that real data.
 *
 * Output shape matches aiAnalysis.js's extraction shape closely enough to
 * flow through the exact same downstream pipeline unchanged (computeScore ->
 * buildBiasAnalysis -> saveResult in queue.js) — see CLAUDE.md's UAD 3.6
 * reconnaissance notes for why that boundary was chosen. qualityScore/
 * recommendation/biasAnalysis are left as the same stub defaults
 * aiAnalysis.js uses; those are always computed downstream by scoring.js,
 * never by the extraction step itself.
 *
 * KNOWN STRUCTURAL DIFFERENCES FROM THE PDF/AI EXTRACTION PATH (flagged
 * during reconnaissance, all handled below):
 *   1. Quality/condition are split into interior + exterior ratings in UAD
 *      3.6, not a single value — scoring.js's backfillConditionQualityFields
 *      reconciles this with the legacy single-field shape the AI path uses.
 *   2. Each comp's SALES_HISTORY can contain multiple entries (the current
 *      comparable transaction AND that property's own prior sale history) —
 *      must filter out entries whose xlink:label contains "PriorSales",
 *      not just take the first one (see selectCurrentSale below).
 *   3. All narrative text lives in repeated VALUATION_COMMENTARY blocks
 *      tagged with a category enum, not five distinctly-named fields — every
 *      block is scanned regardless of category, same as otherNarrativeSections
 *      already does for the AI path.
 *   4. There is no stored gross-adjustment-total field — only net. Gross
 *      must be computed as sum(abs(ComparableAdjustmentAmount)) across that
 *      comp's COMPARABLE_ADJUSTMENT line items.
 *   5. PARTY entries (appraiser/lender/borrower/etc.) are one generic list
 *      distinguished only by ROLES/ROLE/ROLE_DETAIL/PartyRoleType — never
 *      assume position/count, always filter by role.
 *
 * FIELD COVERAGE: only 11 of 36 FIELD_GROUPS keys are mapped as of
 * 2026-07-09 (see backend/test/uadFieldCoverage.test.js for the enforced,
 * living record of exactly which — that test fails loudly if this drifts
 * without a deliberate update). This is a KNOWN, currently-live gap: since
 * computeCompScore skips any field blank on either side, and rawScore isn't
 * normalized by fields-checked, UAD-sourced comps have structurally fewer
 * chances to accumulate risk points than AI/PDF-sourced comps for the same
 * real property. Investigation findings on closing it (2026-07-09), from
 * the real sample + Appendix G-1 — NOT implemented yet, pending a decision
 * on how much to close now vs. accept as documented scope:
 *
 *   CONFIRMED MAPPABLE (real xPath + real non-null value verified in the
 *   sample) — straightforward, same nested-lookup pattern already used:
 *     - aboveGradeBedrooms/aboveGradeBaths: PROPERTY_UNIT_DETAIL/BedroomCount,
 *       FullBathroomCount + HalfBathroomCount
 *     - dateOfSale: SALES_HISTORY/OwnershipTransferDate (same container/same
 *       PriorSales filtering as salePrice — sits right next to the field
 *       already being read)
 *     - site (comp + subject): SITE/SITE_SIZE_LAYOUT/LotSizeAreaMeasure
 *     - view: SITE/SITE_VIEWS/SITE_VIEW/ViewType (+ ViewRangeType)
 *     - designStyle: STRUCTURE/ARCHITECTURAL_DESIGN/ArchitecturalDesignCategoryType
 *     - heatingCooling: SYSTEM/HEATING_SYSTEMS + COOLING_SYSTEMS (two enums,
 *       combine like the legacy packed "GFWA/C Air" convention)
 *     - basementFinished: PROPERTY_UNIT_AREA's UnitStandardBelowGradeFinishedAreaMeasure
 *       + UnitBelowGradeUnfinishedAreaMeasure (same container as GLA)
 *     - feeSimple/leasehold: PROPERTY_DETAIL/PropertyEstateType (one enum,
 *       "FeeSimple"/"Leasehold", maps to both legacy keys — mutually exclusive)
 *
 *   CONFIRMED MAPPABLE, but a genuinely different implementation pattern
 *   (filter/aggregate a repeating list by type, not a direct nested lookup —
 *   real added engineering effort, not blocked by missing data):
 *     - fireplace / porchPatioDeck / otherFeatures: AMENITIES/AMENITY list,
 *       filter by AmenityType (IndoorFireplace / Porch|Patio|Deck / Other +
 *       AmenityTypeOtherDescription) — confirmed real entries in the sample
 *       ("Media Room", "Wet Bar", "Porch", "Deck", "IndoorFireplace")
 *     - timeAdjustment / saleOrFinancingConcessions: COMPARABLE_ADJUSTMENT
 *       list, filter by ComparableAdjustmentType == 'SaleDate' / 'SalesConcessions'
 *       — same list gross adjustment already sums, just filtered instead of
 *       summed-all — confirmed both enum values present in the sample
 *     - roomsBelowGrade: ROOMS/ROOM entries filtered by LevelType starting
 *       with "BelowGrade", count them — confirmed real entries in the sample
 *
 *   REAL xPATH IN THE CSV, NOT YET CONFIRMED WITH NON-NULL DATA IN OUR ONE
 *   SAMPLE (may be legitimately optional/scenario-dependent — worth checking
 *   against a second real sample before implementing):
 *     - roomCountTotal: INTERIOR_ROOM_SUMMARY/TotalRoomCount (CSV-confirmed
 *       xPath, container not present in this particular scenario)
 *     - garageCarport: CSV references a VehicleStorage-related container/
 *       ValuationAnalysisCategoryType, but this sample's subject has no
 *       populated space-count data (only a boolean defects indicator) —
 *       couldn't confirm the real field shape from this sample alone
 *
 *   HARDER / NOT CLEANLY 1:1 (real xPath exists but requires either tracing
 *   an xlink RELATIONSHIP graph, or synthesizing from multiple unrelated
 *   fields — genuinely more design work, not a quick win):
 *     - dataSource / verificationSource / dataSourceValue / effectiveDateSource:
 *       DATA_SOURCE is a shared top-level list referenced via
 *       xlink:arcrole RELATIONSHIP edges (not direct containment) — which
 *       DATA_SOURCE applies to which fact requires graph-tracing, not a
 *       nested lookup like everything above
 *     - functionalUtility / energyEfficientItems: no single dedicated field
 *       found: functionalUtility has no clear equivalent located yet;
 *       energyEfficientItems' closest analog is a VALUATION_COMMENTARY
 *       category (already captured in narrative text) plus scattered
 *       STRUCTURE_COMPONENT window/HERS-score details — synthesizing a
 *       short legacy-style value ("Standard"/"None") from those would be a
 *       judgment call, not an extraction
 *     - location: legacy 1004's field is a compact code (urban/suburban/
 *       rural, adjacency); closest real candidate is
 *       SITE_INFLUENCES/SITE_INFLUENCE/SiteInfluenceType ("Residential" in
 *       the sample), but that doesn't cleanly capture the legacy field's
 *       full semantics — partial equivalent at best
 * ============================================================================ */
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { attachCombinedNarrative } from './aiAnalysis.js';

// Elements that repeat in real UAD 3.6 files (confirmed against the sample)
// must always parse to arrays, even when only one instance is present in a
// given file — otherwise code that does `.map()`/`.find()` on them breaks
// the moment a file happens to have exactly one PROPERTY, one PARTY, etc.
const ALWAYS_ARRAY = new Set([
  'PROPERTY', 'COMPARABLE', 'COMPARABLE_ADJUSTMENT', 'VALUATION_COMMENTARY',
  'PARTY', 'ROLE', 'SALES_HISTORY', 'LICENSE', 'DESIGNATION', 'DATA_SOURCE',
  'PROPERTY_UNIT',
]);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  isArray: (name) => ALWAYS_ARRAY.has(name),
});

export function parseUadXml(xmlString) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xmlString)) throw new Error('XML document type/entity declarations are not supported.');
  const validation = XMLValidator.validate(xmlString);
  if (validation !== true) throw new Error('Malformed XML: ' + validation.err.msg);
  return parser.parse(xmlString);
}

export function detectUadReportMetadata(parsed) {
  const model = text(parsed.MESSAGE?.['@_MISMOReferenceModelIdentifier']);
  const analysis = getValuationAnalysis(getService(parsed));
  const subject = arr(analysis.PROPERTIES?.PROPERTY).find(p => text(p['@_ValuationUseType']) === 'SubjectProperty');
  return { reportFormat: model.startsWith('3.6.') && subject ? '3.6' : null,
    mismoReferenceModelIdentifier: model || null,
    detection: 'MISMO model identifier and supported subject valuation structure; not subschema validation',
    schemaValidated: false };
}

function extractHighestAndBestUse(property, analysis) {
  const hbu = property.SITE?.HIGHEST_AND_BEST_USE || {};
  const use = property.PROPERTY_USE_SUMMARY || {};
  const boolean = value => value === true || value === 'true' ? true : value === false || value === 'false' ? false : null;
  const fields = { legallyPermissible: 'LegallyPermissibleIndicator', physicallyPossible: 'PhysicallyPossibleIndicator',
    financiallyFeasible: 'FinanciallyFeasibleIndicator', maximallyProductive: 'MaximallyProductiveIndicator',
    presentUseIsHighestAndBestUse: 'SiteHighestBestUseIndicator' };
  const result = { sources: {} };
  for (const [key, field] of Object.entries(fields)) {
    result[key] = boolean(hbu[field]);
    result.sources[key] = 'SubjectProperty/SITE/HIGHEST_AND_BEST_USE/' + field;
  }
  result.primarilyResidential = boolean(use.PropertyPrimarilyResidentialUseIndicator);
  result.sources.primarilyResidential = 'SubjectProperty/PROPERTY_USE_SUMMARY/PropertyPrimarilyResidentialUseIndicator';
  result.nonResidentialUseDescription = text(use.NonResidentialUseDescription);
  result.commentary = arr(analysis.VALUATION_REPORT?.VALUATION_COMMENTARIES?.VALUATION_COMMENTARY)
    .filter(c => text(c.ValuationAnalysisCategoryType) === 'HighestAndBestUse')
    .map(c => text(c.ValuationCommentText)).filter(Boolean).join('\n');
  result.sources.commentary = 'VALUATION_REPORT/VALUATION_COMMENTARIES/VALUATION_COMMENTARY[ValuationAnalysisCategoryType=HighestAndBestUse]/ValuationCommentText';
  // The existing samples do not establish standalone present-use/HBU type
  // paths. Do not guess them or infer residential HBU from a boolean above.
  result.residentialHighestAndBestUse = null;
  return result;
}

function arr(x) {
  if (x == null) return [];
  return Array.isArray(x) ? x : [x];
}

function text(x) {
  // fast-xml-parser gives plain strings/numbers for simple text-only nodes,
  // but an element with BOTH text content AND an attribute (e.g.
  // <UnitStandardAboveGradeFinishedAreaMeasure AreaUnitOfMeasureType="SquareFeet">3002</...>)
  // parses to { '#text': 3002, '@_AreaUnitOfMeasureType': 'SquareFeet' } —
  // this bit us for real during development (GLA and proximity both use
  // this shape) — must unwrap '#text' rather than treating any object as
  // empty, or these fields silently come back blank.
  if (x == null) return '';
  if (typeof x === 'object') return '#text' in x ? String(x['#text']) : '';
  return String(x);
}

function attr(x, attrName) {
  if (x && typeof x === 'object' && x['@_' + attrName] != null) return String(x['@_' + attrName]);
  return '';
}

// ── Navigate to the two roots everything else hangs off of ────────────────
// Both paths are constant across every UAD 3.6 file (confirmed in the
// sample) — a single appraisal message always has exactly one of each
// container in this chain, so firstOf-style unwrapping (not ALWAYS_ARRAY) is
// correct here, unlike PROPERTY/PARTY/etc. which genuinely repeat.

// CRITICAL BUG, FOUND AND FIXED 2026-07-14: SERVICE isn't always a single
// object. Real Condo1 sample data has TWO SERVICE entries (an
// INSPECTION_SERVICE alongside the actual VALUATION service) — the same
// "one file happens to have exactly one X" trap ALWAYS_ARRAY exists to
// prevent elsewhere in this file, just missed here. `deal?.SERVICES?.SERVICE`
// on an array has no `.VALUATION` property, so getValuationAnalysis silently
// returned {} for Condo1, cascading to zero PROPERTIES, zero comps, zero
// narrative, and computeScore's insufficientData/reject guard firing —
// while SF1/Coop1/MH1 (each with exactly one SERVICE) worked fine,
// masking this for a long time. Fixed by treating SERVICE as always a list
// and selecting the entry that actually has VALUATION, not just the first.
function getServices(parsed) {
  const message = parsed.MESSAGE || {};
  const documentSet = message.DOCUMENT_SETS?.DOCUMENT_SET;
  const document = documentSet?.DOCUMENTS?.DOCUMENT;
  const dealSet = document?.DEAL_SETS?.DEAL_SET;
  const deal = dealSet?.DEALS?.DEAL;
  return arr(deal?.SERVICES?.SERVICE);
}

function getService(parsed) {
  const services = getServices(parsed);
  return services.find((s) => s.VALUATION) || services[0] || {};
}

function getValuationAnalysis(service) {
  return service.VALUATION?.VALUATION_RESPONSE?.VALUATION_ANALYSES?.VALUATION_ANALYSIS || {};
}

// ── PARTY / role filtering (structural difference #5) ──────────────────────

function partyName(party) {
  if (party.INDIVIDUAL) {
    const n = party.INDIVIDUAL.NAME || {};
    return [text(n.FirstName), text(n.MiddleName), text(n.LastName), text(n.SuffixName)]
      .filter(Boolean).join(' ');
  }
  if (party.LEGAL_ENTITY) {
    return text(party.LEGAL_ENTITY.LEGAL_ENTITY_DETAIL?.FullName);
  }
  return '';
}

// Finds the first PARTY with a ROLE whose PartyRoleType matches roleType.
// Returns { party, role } or null — never assumes position/count in the
// PARTY list, always filters by role, per structural difference #5.
function findPartyByRole(parties, roleType) {
  for (const party of parties) {
    for (const role of arr(party.ROLES?.ROLE)) {
      if (text(role.ROLE_DETAIL?.PartyRoleType) === roleType) return { party, role };
    }
  }
  return null;
}

function findAllPartiesByRole(parties, roleType) {
  const results = [];
  for (const party of parties) {
    for (const role of arr(party.ROLES?.ROLE)) {
      if (text(role.ROLE_DETAIL?.PartyRoleType) === roleType) results.push({ party, role });
    }
  }
  return results;
}

// ── Sale price (structural difference #2) ───────────────────────────────

// Appendix A cross-reference: 1800.0342 / 1800.0272 / 1800.0273
// describe the most recent sale date, amount and Sale transfer type.
// Prior history has separate labelled records (0800.0038). Require both
// an unambiguous record role and chronology; do not use position, price
// arithmetic, or the spelling of a vendor-generated prior-history label.
function selectCurrentSale(property, listingStatus) {
  const histories=arr(property.SALES_HISTORIES?.SALES_HISTORY);
  const entries=histories.map((record,index)=>({record,index,date:text(record.OwnershipTransferDate),label:text(record['@_xlink:label'])}));
  const unlabeled=entries.filter(e=>!e.label);
  const unknownLabel=entries.some(e=>e.label&&!/^SALES_HISTORY_/i.test(e.label));
  const no=(status='unverified')=>({status,count:unlabeled.length,amount:null,date:null,index:null});
  if(['Active','Pending'].includes(listingStatus))
    return unlabeled.length===0&&!unknownLabel?no('not_applicable'):no();
  if(listingStatus!=='SettledSale'||unlabeled.length!==1||unknownLabel)return no();
  const current=unlabeled[0];
  const validDate=date=>{
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
    const parsed=new Date(date+'T00:00:00Z');
    return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===date;
  };
  if(!entries.every(e=>validDate(e.date))||entries.some(e=>e!==current&&e.date>=current.date))return no();
  const amount=text(current.record.OwnershipTransferTransactionAmount);
  if(text(current.record.OwnershipTransferTransactionType)!=='Sale'||!/^\d{1,14}(?:\.\d{1,2})?$/.test(amount)||Number(amount)<=0)return no();
  return {status:'verified',count:1,amount,date:current.date,index:current.index+1};
}

// ── Narrative (structural difference #3) ────────────────────────────────

// Scans every VALUATION_COMMENTARY block regardless of category — same
// "scan everything" approach otherNarrativeSections already uses for the
// AI/PDF path (see aiAnalysis.js's prompt rule 6). UAD 3.6 has no field
// literally called "Neighborhood Description"; coded/demographic language
// could land in ANY category the appraiser chose to write in, so narrowing
// to specific categories here would risk silently missing Fair Housing
// language that the scanner needs to see.
function extractNarrativeSections(valuationAnalysis) {
  const commentaries = arr(valuationAnalysis.VALUATION_REPORT?.VALUATION_COMMENTARIES?.VALUATION_COMMENTARY);
  const fromCommentaries = commentaries
    .map((c, index) => ({
      sectionTitle: text(c.ValuationAnalysisCategoryType) || 'Commentary',
      text: text(c.ValuationCommentText),
      sourcePath: `VALUATION_REPORT/VALUATION_COMMENTARIES/VALUATION_COMMENTARY[${index}]/ValuationCommentText`,
    }))
    .filter((s) => s.text);

  return fromCommentaries.concat(extractOtherCommentFields(valuationAnalysis));
}

// Found 2026-07-14 investigating a real MH2 (manufactured home) sample:
// VALUATION_COMMENTARY isn't the only place UAD 3.6 puts real appraiser-
// authored narrative. Cost Approach, Structure, Manufactured Home, Sales
// Comparison, and Reconciliation sections each have their own free-text
// comment field, structurally nested wherever that section lives (not
// under VALUATION_COMMENTARIES) — e.g. a real sentence found in MH2:
// "Subject meets requirements for CHOICEHome(R) and MH Advantage..." lives
// in STRUCTURE_DETAIL/StructureValuationCommentText, which the scan above
// never visits. That's a real gap for Fair Housing scanning specifically,
// not just a display gap: buildBiasAnalysis can only find what
// narrativeTexts.allNarrativesCombined actually contains.
//
// Rather than hand-tracing each field's exact parent path (fragile — a
// future property-type sample could nest these one level differently, or
// UAD 3.6 could add more such fields later), this walks the whole
// valuationAnalysis tree looking for these specific tag names by name,
// wherever they occur. Deliberately NOT a blanket "any tag ending in
// CommentText/CommentDescription" scan — that would also sweep up
// ImageCaptionCommentDescription (photo captions like "Bedroom 2", real
// narrative risk here is essentially nil, and it would dilute the combined
// narrative with low-value text) — scoped to the specific fields confirmed
// to carry real appraiser commentary in the MH2 investigation.
const EXTRA_COMMENT_FIELDS = {
  StructureValuationCommentText: 'Structure Valuation',
  SiteEstimatedValueCommentDescription: 'Site Estimated Value',
  SalesComparisonCommentDescription: 'Sales Comparison',
  ManufacturedHomeValuationCommentText: 'Manufactured Home Valuation',
  CostAnalysisCommentDescription: 'Cost Analysis',
  ValuationReconciliationSummaryCommentDescription: 'Valuation Reconciliation Summary',
};

function findAllByTagNames(node, tagNames, results, sourcePath = 'VALUATION_ANALYSIS') {
  if (node == null || typeof node !== 'object') return results;
  if (Array.isArray(node)) {
    node.forEach((item, index) => findAllByTagNames(item, tagNames, results, `${sourcePath}[${index}]`));
    return results;
  }
  for (const key of Object.keys(node)) {
    if (Object.prototype.hasOwnProperty.call(tagNames, key)) {
      const value = text(node[key]);
      if (value) results.push({ sectionTitle: tagNames[key], text: value, sourcePath: `${sourcePath}/${key}` });
    } else {
      findAllByTagNames(node[key], tagNames, results, `${sourcePath}/${key}`);
    }
  }
  return results;
}

function extractOtherCommentFields(valuationAnalysis) {
  return findAllByTagNames(valuationAnalysis, EXTRA_COMMENT_FIELDS, []);
}

// COMPARABLE is in ALWAYS_ARRAY (it's a repeating element in general MISMO,
// even though every real PROPERTY in our sample has exactly one) — always
// index [0] rather than accessing it as a bare object, or every field read
// through it silently comes back empty (bit us for real during development:
// proximity/netAdjustment/adjustedValue/pricePerSqft/grossAdjustment all
// read through here).
function firstComparable(property) {
  return arr(property.COMPARABLE)[0] || {};
}

// ── Gross adjustment (structural difference #4) ─────────────────────────

// UAD 3.6 stores the net adjustment total directly (SalePriceNetTotalAdjustmentAmount)
// but has no equivalent stored gross total — only the individual signed line
// items. Gross adjustment is, by definition, the sum of the ABSOLUTE VALUE
// of every adjustment applied to a comp, so it must be computed here rather
// than read.
function computeGrossAdjustment(property) {
  const comparable = firstComparable(property);
  const adjustments = arr(comparable.COMPARABLE_ADJUSTMENTS?.COMPARABLE_ADJUSTMENT);
  return adjustments.reduce((sum, a) => {
    const amt = parseFloat(text(a.ComparableAdjustmentAmount));
    return sum + (isNaN(amt) ? 0 : Math.abs(amt));
  }, 0);
}

// ── Quality/Condition (structural difference #1 — reconciled in scoring.js) ─
// This module only reads the native interior/exterior split; scoring.js's
// backfillConditionQualityFields() reconciles it with the legacy single-field
// shape the AI/PDF path produces, so this module doesn't need to guess at a
// combined value.

function readConditionQuality(unitDetail, structureDetail) {
  return {
    interiorCondition: text(unitDetail?.InteriorConditionRatingCode),
    interiorQuality: text(unitDetail?.InteriorQualityRatingCode),
    exteriorCondition: text(structureDetail?.ExteriorConditionRatingCode),
    exteriorQuality: text(structureDetail?.ExteriorQualityRatingCode),
  };
}

// ── Multi-unit properties (2-4 unit) — Option A, decided 2026-07-14 ─────
// Found investigating a real 2-4-unit sample: IMPROVEMENTS.IMPROVEMENT is a
// genuine repeating list for a multi-unit property (one entry per dwelling
// building/unit), not the single object every other sample so far
// (SF1/Condo1/Coop1/MH1/MH2) has had. extractPropertyUnit/extractStructure
// below access `.IMPROVEMENT.X` directly (singular-object assumption) —
// same "one file happens to have exactly one X" trap as the Condo1
// getService bug, just a different container. That was left AS-IS here
// (still blank for multi-unit properties) rather than made array-safe,
// because "just read IMPROVEMENT[0]" would be concretely wrong for GLA
// specifically (reports half the real total) — see below for what's used
// instead.
//
// heatingCooling/designStyle DECISION (2026-07-14): still route through
// the unguarded single-object access and stay blank for multi-unit
// properties — permanently, not a placeholder pending a later fix.
// Checked both individually: neither has a PROPERTY_DETAIL-level aggregate
// the way GLA/condition/quality do (confirmed — no "overall architectural
// style" or "overall heating system" field exists anywhere in the real
// sample). The only alternative would be falling back to the first
// building's value, which is a real guess a multi-unit property can
// silently get wrong (e.g. a fourplex with different heating per unit) —
// same class of risk as roomsBelowGrade's exclusion elsewhere in this
// file, and rejected for the same reason: a plausible-looking wrong answer
// is worse than a visibly blank one. Revisit only if a real property-level
// source is found, not by adding a fallback guess.
//
// IMPROVEMENT can also include non-dwelling entries — a real comp in the
// 2-4-unit sample has 2 dwelling units AND 1 Outbuilding (a shed) as
// separate IMPROVEMENT entries. Filtering by "has PROPERTY_UNITS" (an
// outbuilding has none) keeps sheds/garages out of unit counts and sums.
function dwellingImprovements(property) {
  return arr(property.IMPROVEMENTS?.IMPROVEMENT).filter((imp) => imp && imp.PROPERTY_UNITS);
}

function isMultiUnit(property) {
  return dwellingImprovements(property).length > 1;
}

// Sums BedroomCount/Full+HalfBathroomCount across every real unit in every
// dwelling improvement. There's no MISMO "total bedrooms" field the way
// there is for area or condition/quality (checked — PROPERTY_DETAIL has no
// such field) — summing is a deliberate design choice (unambiguously
// correct for "how many bedrooms does this property have", unlike
// condition/quality where picking or averaging wouldn't be), not a value
// read directly off the XML like the other two below.
function sumUnitCounts(property) {
  let bedrooms = 0, full = 0, half = 0, any = false;
  for (const imp of dwellingImprovements(property)) {
    for (const unit of arr(imp.PROPERTY_UNITS?.PROPERTY_UNIT)) {
      const d = unit.PROPERTY_UNIT_DETAIL || {};
      const b = parseInt(text(d.BedroomCount), 10);
      const f = parseInt(text(d.FullBathroomCount), 10);
      const h = parseInt(text(d.HalfBathroomCount), 10);
      if (!isNaN(b)) { bedrooms += b; any = true; }
      if (!isNaN(f)) { full += f; any = true; }
      if (!isNaN(h)) { half += h; any = true; }
    }
  }
  if (!any) return { bedrooms: '', bathrooms: '' };
  return { bedrooms: String(bedrooms), bathrooms: `${full}.${half}` };
}

// Property-level aggregate fields spanning all units — the real source for
// GLA/condition/quality on a multi-unit property, not a per-unit value
// promoted to stand in for the whole property. Verified against the real
// 2-4-unit sample: TotalFinishedArea (1728) exactly equals the sum of both
// units' own GLA (864 + 864) — a real, independently-computed total, not a
// coincidence. condition/quality flow into the SAME legacy single-value
// fields (`condition`/`quality`) the AI/PDF extraction path already
// produces — scoring.js's existing backfillConditionQualityFields()
// (called at the top of computeScore) fills interiorCondition/
// exteriorCondition/interiorQuality/exteriorQuality from these
// automatically, the same mechanism already relied on for that path. No
// scoring.js changes needed.
function multiUnitPropertyDetailAggregates(property) {
  const pd = property.PROPERTY_DETAIL || {};
  return {
    grossLivingArea: text(pd.TotalFinishedAreaOfAllLivingUnitsIncludingADUAreaMeasure),
    condition: text(pd.OverallConditionRatingCode),
    quality: text(pd.OverallQualityRatingCode),
  };
}

// yearBuilt fix — universal, NOT multi-unit-specific. Pre-existing bug
// found while investigating the 2-4-unit sample: siteAndImprovements.
// yearBuilt is a real, already-displayed schema field (Summary tab) that
// mapUadToInternalSchema hardcoded to '' unconditionally, for every
// property type — PropertyStructureBuiltYear was simply never read. Uses
// the first real dwelling's built year (reasonable for both single- and
// multi-unit properties; MISMO has no property-level "built year" aggregate
// the way it does for area/condition/quality).
function firstImprovementDetail(property) {
  return dwellingImprovements(property)[0]?.IMPROVEMENT_DETAIL || {};
}

// ── Per-PROPERTY extraction (shared shape for subject and each comp) ────

// Real bug found investigating MH1 (2026-07-16): a property.IMPROVEMENTS.IMPROVEMENT
// with MORE THAN ONE sibling entry parses as an array (fast-xml-parser), not
// the bare object every function below used to assume — property.IMPROVEMENTS
// ?.IMPROVEMENT?.PROPERTY_UNITS (etc.) silently returns undefined on an array.
// SF1/Condo1/Coop1/MH2's subjects all happen to have exactly ONE top-level
// IMPROVEMENT (masking this everywhere it was tested), but MH1's subject has
// THREE: the real Dwelling (a manufactured home) plus a detached Garage and
// Barn, each its own sibling IMPROVEMENT with ImprovementType=Outbuilding —
// real, common real-world structure, not an exotic sample. Result: MH1's
// entire subject GLA/bedrooms/bathrooms/condition/quality/design/heating came
// back blank, and manufacturedHome came back undefined, despite all of that
// data being fully present and correctly structured in the real dwelling's
// own IMPROVEMENT node.
//
// dwellingImprovements() already filters IMPROVEMENT entries down to real
// dwellings (via PROPERTY_UNITS presence — confirmed absent on every
// Outbuilding entry checked, MH1 included) for the multi-unit case; reusing
// it here fixes this for single-dwelling-plus-outbuildings properties too,
// not just multi-unit ones. Verified: MH1's real dwelling DOES have
// PROPERTY_UNITS (with real BedroomCount/GLA/condition data) — it's not a
// manufactured-home-specific structural difference, purely the array-vs-
// object indexing bug.
function singleRealDwelling(property) {
  return dwellingImprovements(property)[0] || {};
}

function extractPropertyUnit(property) {
  const unit = arr(singleRealDwelling(property).PROPERTY_UNITS?.PROPERTY_UNIT)[0] || {};
  return { area: unit.PROPERTY_UNIT_AREA || {}, detail: unit.PROPERTY_UNIT_DETAIL || {} };
}

function extractStructure(property) {
  return singleRealDwelling(property).STRUCTURE?.STRUCTURE_DETAIL || {};
}

// ── Coverage-gap closure (2026-07-09) — 13 of the 14 fields identified in
// the module header's field-coverage investigation. roomsBelowGrade was
// EXCLUDED despite being listed there as "confirmed real entries in the
// sample": that finding was based on the SUBJECT's own ROOMS list (17 real
// entries with real LevelType values) — re-verified per-comp before writing
// this, and every comp in the sample has exactly ONE sparse ROOM entry with
// no LevelType at all. Counting below-grade rooms would silently return 0
// for every comp regardless of their real below-grade area (which IS
// present — see basementFinished below), which is worse than leaving it
// blank: a false "no rooms below grade" reads as a real answer, not a
// missing one. Left blank/TODO — see uadFieldCoverage.test.js.

// Bedroom/bathroom count — real, simple fields on PROPERTY_UNIT_DETAIL
// (same container InteriorConditionRatingCode/InteriorQualityRatingCode
// already read). Bathrooms combine full+half into one display value, same
// convention as legacy 1004 forms ("3.1" style: 3 full, 1 half).
function bedroomsText(unitDetail) {
  return text(unitDetail?.BedroomCount);
}
function bathroomsText(unitDetail) {
  const full = text(unitDetail?.FullBathroomCount);
  const half = text(unitDetail?.HalfBathroomCount);
  if (!full && !half) return '';
  return `${full || 0}.${half || 0}`;
}

function extractSite(property) {
  return property.SITE || {};
}

// ── Manufactured Home / Cost Approach / Site Influence (capture + display
// only, added 2026-07-14 after the MH2 investigation — deliberately NOT
// added to scoring.js's FIELD_GROUPS, so none of this participates in
// red/yellow flagging or the risk score; see that investigation's report
// for why these three were categorized as pure feature gaps rather than
// extraction bugs). Subject-level only — comps also carry MANUFACTURED_HOME
// data (confirmed in the real MH2 sample) but there's no display surface
// for it yet (Compare Homes only shows FIELD_GROUPS fields), so capturing
// it now would just be inert; add it if/when there's a place to show it.

// MISMO booleans parse as the literal strings 'true'/'false', not JS
// booleans — kv() (the frontend's key/value renderer) treats any falsy
// value as "nothing to show" and hides the row entirely, which would
// silently swallow a real "No" answer (e.g. "HUD Data Plate NOT attached"
// is meaningful information, not the same as "unknown/blank"). Stringify
// to 'Yes'/'No' here so a real false survives to display.
function yesNo(x) {
  const t = text(x);
  if (t === 'true') return 'Yes';
  if (t === 'false') return 'No';
  return '';
}

const MH_FINANCING_PROGRAM_LABELS = {
  FannieMaeMHAdvantage: 'MH Advantage',
  FreddieMacCHOICEHome: 'CHOICEHome',
  Other: 'Other',
};

// Returns undefined (not {}) when the property has no MANUFACTURED_HOME
// block at all — the frontend's presence check (`siteAndImprovements
// .manufacturedHome ?`) relies on this to render nothing for a normal
// site-built subject, rather than an empty section.
function extractManufacturedHome(property) {
  // singleRealDwelling(), not raw property.IMPROVEMENTS?.IMPROVEMENT — see
  // that helper's comment. Real bug found via MH1: this returned undefined
  // for a genuine manufactured home whenever a Garage/Barn/other Outbuilding
  // sat alongside it as a sibling IMPROVEMENT, making IMPROVEMENT parse as
  // an array instead of the bare object this used to assume.
  const mh = singleRealDwelling(property).MANUFACTURED_HOME;
  if (!mh) return undefined;
  const detail = mh.MANUFACTURED_HOME_DETAIL || {};
  const sections = arr(mh.MANUFACTURED_HOME_SECTIONS?.MANUFACTURED_HOME_SECTION);
  const programs = arr(mh.MANUFACTURED_HOME_FINANCING_PROGRAMS?.MANUFACTURED_HOME_FINANCING_PROGRAM);
  return {
    manufacturer: text(detail.ManufacturedHomeManufacturerName),
    widthType: text(detail.ManufacturedHomeWidthType),
    hudCertified: yesNo(detail.ManufacturedHomeHUDCertificateLabelIndicator),
    hudDataPlateAttached: yesNo(detail.ManufacturedHomeHUDDataPlateAttachedIndicator),
    hudCertificationLabelIds: sections
      .map((s) => text(s.ManufacturedHomeHUDCertificationLabelIdentifier))
      .filter(Boolean),
    serialNumber: text(detail.ManufacturedHomeSerialNumberIdentifier),
    installedDate: text(detail.ManufacturedHomeInstalledDate),
    skirting: yesNo(detail.SkirtingExistsIndicator),
    financingPrograms: programs
      .map((p) => {
        const type = text(p.ManufacturedHomeFinancingProgramEligibilityType);
        return MH_FINANCING_PROGRAM_LABELS[type] || type;
      })
      .filter(Boolean),
  };
}

// Returns undefined when there's no COST_APPROACH_DETAIL at all (most
// appraisals only use the Sales Comparison approach) — same "absent, not
// empty" convention as extractManufacturedHome, for the same reason.
function extractCostApproach(valuationAnalysis) {
  const detail = valuationAnalysis.VALUATION_REPORT?.APPROACH_TO_VALUE?.COST_APPROACH?.COST_APPROACH_DETAIL;
  if (!detail) return undefined;
  return {
    costAnalysisType: text(detail.CostAnalysisType),
    costMethodType: text(detail.CostMethodType),
    siteValuationMethodType: text(detail.SiteValuationMethodType),
    depreciationMethodType: text(detail.DepreciationMethodType),
    depreciatedCostDwellingsTotal: text(detail.DepreciatedCostDwellingsTotalAmount),
    siteEstimatedValue: text(detail.SiteEstimatedValueAmount),
    siteOtherImprovementsAsIs: text(detail.SiteOtherImprovementsAsIsAmount),
    valueIndicatedByCostApproach: text(detail.ValueIndicatedByCostApproachAmount),
  };
}

// Empty array (not undefined) when there are none — the frontend checks
// .length, matching how comps/otherNarrativeSections already work.
function extractSiteInfluences(site) {
  const influences = arr(site.SITE_INFLUENCES?.SITE_INFLUENCE);
  return influences
    .map((i) => {
      const d = i.SITE_INFLUENCE_DETAIL || {};
      return {
        type: text(d.SiteInfluenceType),
        proximity: text(d.SiteInfluenceProximityType),
        impact: text(d.ValueMarketabilityImpactType),
        description: text(d.SiteInfluenceDescription),
      };
    })
    .filter((i) => i.type || i.description);
}

function siteSizeText(site) {
  const val = text(site.SITE_SIZE_LAYOUT?.LotSizeAreaMeasure);
  if (!val) return '';
  return `${val} sf`;
}

function viewText(site) {
  // SITE_VIEWS can (per the schema) hold more than one SITE_VIEW, though
  // the sample only ever has one — arr() handles either shape defensively.
  const view = arr(site.SITE_VIEWS?.SITE_VIEW)[0];
  if (!view) return '';
  const type = text(view.ViewType);
  const range = text(view.ViewRangeType);
  return [range, type].filter(Boolean).join(' ');
}

// Only when exactly one real dwelling exists — i.e. genuinely unambiguous.
// null for 0 (no real dwelling found) or 2+ (multi-unit) real dwellings.
function unambiguousDwelling(property) {
  const dwellings = dwellingImprovements(property);
  return dwellings.length === 1 ? dwellings[0] : null;
}

// DECISION (2026-07-14, see dwellingImprovements' block comment for the
// full reasoning): deliberately NOT array-safe for multi-unit (2-4 unit)
// properties — silently returns blank on a multi-building property rather
// than guessing at one building's style. No PROPERTY_DETAIL-level "overall
// architectural style" aggregate exists to fall back to, and reading
// IMPROVEMENT[0] would be a real, silently-wrong guess for a property whose
// buildings differ — same reasoning as roomsBelowGrade's exclusion
// elsewhere in this file. Permanent, not pending a fix.
//
// FIX (2026-07-16, found via MH1): this used to read raw property.IMPROVEMENTS
// ?.IMPROVEMENT?.STRUCTURE directly, which also went blank for a genuinely
// single-dwelling property whenever a Garage/Barn/other Outbuilding sat
// alongside it as a sibling IMPROVEMENT (making IMPROVEMENT parse as an
// array) — an unrelated bug that happened to share the same blank symptom
// as the deliberate multi-unit case above. unambiguousDwelling() (via
// dwellingImprovements' PROPERTY_UNITS-presence filter, which already
// correctly excludes Outbuildings) fixes the real bug while still returning
// null — and therefore blank — for the genuinely ambiguous multi-unit case,
// preserving the decision above exactly.
function designStyleText(property) {
  const dwelling = unambiguousDwelling(property);
  return dwelling ? text(dwelling.STRUCTURE?.ARCHITECTURAL_DESIGN?.ArchitecturalDesignCategoryType) : '';
}

// HEATING_SYSTEM/COOLING_SYSTEM aren't in ALWAYS_ARRAY (real appraisals with
// zone heating COULD have more than one, but every instance in our sample
// has exactly one, parsing to a bare object, not an array) — arr()[0]
// handles either shape without needing to add them to ALWAYS_ARRAY.
//
// DECISION (2026-07-14): same as designStyleText above — deliberately NOT
// array-safe for multi-unit properties. No PROPERTY_DETAIL-level "overall
// heating system" aggregate exists; a multi-unit property's buildings can
// legitimately have different heating systems, so reading IMPROVEMENT[0]
// would be a real guess, not a verified value. Left blank rather than
// silently wrong. Permanent, not pending a fix.
//
// FIX (2026-07-16): same singleton-vs-ambiguous distinction as
// designStyleText above — see that comment.
function heatingCoolingText(property) {
  const dwelling = unambiguousDwelling(property);
  const system = dwelling?.SYSTEM || {};
  const heating = arr(system.HEATING_SYSTEMS?.HEATING_SYSTEM)[0];
  const cooling = arr(system.COOLING_SYSTEMS?.COOLING_SYSTEM)[0];
  const parts = [];
  if (heating) parts.push(text(heating.HeatingSystemType));
  if (cooling) parts.push(text(cooling.CoolingSystemType));
  return parts.filter(Boolean).join('/');
}

// Packed-style string mirroring the legacy 1004 convention (see
// pdfValidation-adjacent aiAnalysis.js comments on basementFinished being a
// "verbatim packed code, e.g. 356sf0sfwo") — finished sqft + unfinished sqft.
function basementFinishedText(unitArea) {
  const finished = text(unitArea.UnitStandardBelowGradeFinishedAreaMeasure);
  const unfinished = text(unitArea.UnitBelowGradeUnfinishedAreaMeasure);
  if (!finished && !unfinished) return '';
  return `${finished || 0}sf finished / ${unfinished || 0}sf unfinished`;
}

// feeSimple/leasehold — one MISMO enum (PropertyEstateType) maps to legacy's
// two mutually-exclusive fields, same as a real 1004 form only ever having
// one of its two checkboxes filled in.
function propertyEstateText(property) {
  return text(property.PROPERTY_DETAIL?.PropertyEstateType);
}
function feeSimpleLeaseholdFields(property) {
  const estateType = propertyEstateText(property);
  if (estateType === 'FeeSimple') return { feeSimple: 'Fee Simple', leasehold: '' };
  if (estateType === 'Leasehold') return { feeSimple: '', leasehold: 'Leasehold' };
  return { feeSimple: '', leasehold: '' };
}

// Amenities: a repeating, categorized list (PROPERTY_AMENITY/AMENITY_CATEGORIES/
// AMENITY_CATEGORY[]/AMENITIES/AMENITY[]/AMENITY_DETAIL/{AmenityType,
// AmenityTypeOtherDescription}) — nested one level deeper than "just AMENITY",
// confirmed by direct inspection (an earlier assumption based on a flatter
// grep match was wrong; verified against the real parsed structure before
// writing this). Not in ALWAYS_ARRAY — arr() at each level handles it.
const PORCH_PATIO_DECK_TYPES = new Set(['Porch', 'Patio', 'Deck']);

function extractAmenities(property) {
  const categories = arr(property.PROPERTY_AMENITY?.AMENITY_CATEGORIES?.AMENITY_CATEGORY);
  const amenities = [];
  for (const cat of categories) {
    for (const a of arr(cat.AMENITIES?.AMENITY)) {
      const type = text(a.AMENITY_DETAIL?.AmenityType);
      const otherDesc = text(a.AMENITY_DETAIL?.AmenityTypeOtherDescription);
      if (type) amenities.push({ type, otherDesc });
    }
  }
  return amenities;
}

function amenityDerivedFields(property) {
  const amenities = extractAmenities(property);
  const hasFireplace = amenities.some((a) => a.type === 'IndoorFireplace' || a.type === 'OutdoorFireplace');
  const porchPatioDeck = amenities
    .filter((a) => PORCH_PATIO_DECK_TYPES.has(a.type))
    .map((a) => a.type);
  // Anything not Porch/Patio/Deck/Fireplace goes into otherFeatures — same
  // "catch everything else" role otherFeatures already plays for the AI/PDF
  // path. "Other" entries use their free-text description; named types
  // (e.g. "Fence") use the type name itself.
  const other = amenities
    .filter((a) => !PORCH_PATIO_DECK_TYPES.has(a.type) && a.type !== 'IndoorFireplace' && a.type !== 'OutdoorFireplace')
    .map((a) => (a.type === 'Other' ? a.otherDesc : a.type))
    .filter(Boolean);
  return {
    fireplace: hasFireplace ? 'Yes' : '',
    porchPatioDeck: porchPatioDeck.join(', '),
    otherFeatures: other.join(', '),
  };
}

// timeAdjustment/saleOrFinancingConcessions — same COMPARABLE_ADJUSTMENT list
// computeGrossAdjustment already sums, filtered by type instead of summed-all.
// $0 is a real, valid answer here (a comp can genuinely have no concessions
// or no time adjustment applied) — only missing entirely (no matching
// ComparableAdjustmentType) maps to blank.
function findAdjustmentByType(property, adjustmentType) {
  const comparable = firstComparable(property);
  const adjustments = arr(comparable.COMPARABLE_ADJUSTMENTS?.COMPARABLE_ADJUSTMENT);
  const match = adjustments.find((a) => text(a.ComparableAdjustmentType) === adjustmentType);
  return match ? text(match.ComparableAdjustmentAmount) : '';
}

// ── Main entry point ─────────────────────────────────────────────────────

/**
 * mapUadToInternalSchema — the real field mapping. See the module header for
 * the five structural differences this reconciles, and uadMapping.test.js
 * for regression coverage against the real sample XML.
 */
export function mapUadToInternalSchema(parsedXml) {
  const service = getService(parsedXml);
  const valuationAnalysis = getValuationAnalysis(service);
  const properties = arr(valuationAnalysis.PROPERTIES?.PROPERTY);
  const parties = arr(service.PARTIES?.PARTY);

  const subjectProperty = properties.find((p) => text(p['@_ValuationUseType']) === 'SubjectProperty');
  const compProperties = properties.filter((p) => text(p['@_ValuationUseType']) === 'SalesComparable');

  // ── Subject ──
  const subjAddress = subjectProperty?.ADDRESS || {};
  const subjUnit = extractPropertyUnit(subjectProperty || {});
  const subjStructure = extractStructure(subjectProperty || {});
  const subjRatings = readConditionQuality(subjUnit.detail, subjStructure);
  const subjSite = extractSite(subjectProperty || {});
  const subjAmenities = amenityDerivedFields(subjectProperty || {});
  // Multi-unit (2-4 unit) handling — see the block comment above
  // dwellingImprovements for the full decision. No-op (subjMultiUnit is
  // false, subjCounts/subjAggregates unused) for every single-unit
  // property, which is everything except a genuine 2-4 unit sample.
  const subjMultiUnit = isMultiUnit(subjectProperty || {});
  const subjCounts = subjMultiUnit ? sumUnitCounts(subjectProperty || {}) : null;
  const subjAggregates = subjMultiUnit ? multiUnitPropertyDetailAggregates(subjectProperty || {}) : null;
  const subjImprovementDetail = firstImprovementDetail(subjectProperty || {});
  // Formatted for display ("Fee Simple"/"Leasehold") — matches what
  // scoring.js's buildSubjectValues reads into the comp-comparable
  // 'feeSimple' field (subject.propertyRights). 'leasehold' has no subject-
  // side equivalent in buildSubjectValues (hardcoded '—' regardless of
  // ingestion path — a pre-existing characteristic, not a UAD-specific
  // gap), so only feeSimple actually participates in scoring.
  const subjEstateType = propertyEstateText(subjectProperty || {});

  const appraiserMatch = findPartyByRole(parties, 'Appraiser');
  const supervisoryMatch = findPartyByRole(parties, 'SupervisoryAppraiser');
  const lenderMatch = findPartyByRole(parties, 'Lender');
  const borrowerMatches = findAllPartiesByRole(parties, 'Borrower');

  const reconciliationSummary = valuationAnalysis.VALUATION_REPORT?.VALUATION_RECONCILIATION
    ?.VALUATION_RECONCILIATION_SUMMARY?.VALUATION_RECONCILIATION_SUMMARY_DETAIL || {};

  const subject = {
    address: text(subjAddress.AddressLineText),
    city: text(subjAddress.CityName),
    state: text(subjAddress.StateCode),
    zip: text(subjAddress.PostalCode),
    county: '',
    legalDescription: '',
    assessorParcel: '',
    taxYear: '',
    taxes: '',
    propertyRights: subjEstateType === 'FeeSimple' ? 'Fee Simple' : (subjEstateType === 'Leasehold' ? 'Leasehold' : ''),
    assignmentType: '',
    lender: lenderMatch ? partyName(lenderMatch.party) : '',
    borrower: borrowerMatches.map((m) => partyName(m.party)).filter(Boolean).join(' & '),
  };

  const siteAndImprovements = {
    lotSize: siteSizeText(subjSite),
    zoning: '',
    utilities: '',
    // Pre-existing bug (not multi-unit-specific) — see firstImprovementDetail's comment.
    yearBuilt: text(subjImprovementDetail.PropertyStructureBuiltYear),
    actualAge: '',
    effectiveAge: '',
    // Multi-unit (2-4 unit): real property-level aggregates (Option A),
    // not one unit's value promoted to the whole property. Single-unit
    // properties (subjMultiUnit === false, i.e. everything except a real
    // 2-4 unit sample) are completely unaffected — same extraction as
    // before this fix.
    grossLivingArea: subjMultiUnit ? subjAggregates.grossLivingArea : text(subjUnit.area.UnitStandardAboveGradeFinishedAreaMeasure),
    bedrooms: subjMultiUnit ? subjCounts.bedrooms : bedroomsText(subjUnit.detail),
    bathrooms: subjMultiUnit ? subjCounts.bathrooms : bathroomsText(subjUnit.detail),
    // Legacy single-value condition/quality — blank for single-unit
    // properties (the native interior/exterior split via ...subjRatings
    // below is the real data there; scoring.js's backfillConditionQualityFields
    // only needs this as a fallback when interior/exterior are blank, which
    // is exactly the multi-unit case: subjRatings is already blank there
    // since extractPropertyUnit/extractStructure aren't array-safe — see
    // the block comment above dwellingImprovements for why that's staying
    // as-is for now).
    condition: subjMultiUnit ? subjAggregates.condition : '',
    quality: subjMultiUnit ? subjAggregates.quality : '',
    basement: basementFinishedText(subjUnit.area),
    garage: '',
    roomCountTotal: '',
    // roomsBelowGrade deliberately left blank — see the comment on the
    // coverage-gap-closure section above for why (unreliable for comps).
    roomsBelowGrade: '',
    functionalUtility: '',
    heatingCooling: heatingCoolingText(subjectProperty || {}),
    energyEfficientItems: '',
    porchPatioDeck: subjAmenities.porchPatioDeck,
    fireplace: subjAmenities.fireplace,
    otherFeatures: subjAmenities.otherFeatures,
    // view/designStyle are real, extractable comp-level data (see the comp
    // mapping below) but buildSubjectValues in scoring.js hardcodes the
    // subject side of BOTH to '—' regardless of ingestion path — not a
    // UAD-specific gap, the AI/PDF extraction schema has no siteAndImprovements
    // equivalent for either. Included here anyway for Compare Homes UI
    // display completeness; neither will affect scoring until that's
    // addressed separately.
    view: viewText(subjSite),
    designStyle: designStyleText(subjectProperty || {}),
    ...subjRatings, // interiorCondition/exteriorCondition/interiorQuality/exteriorQuality
    // Capture + display only (see the block comment above extractManufacturedHome)
    // — deliberately absent from scoring.js's FIELD_GROUPS.
    manufacturedHome: extractManufacturedHome(subjectProperty || {}),
    siteInfluences: extractSiteInfluences(subjSite),
  };

  // ── Comps ──
  const sourceOrdinal=property=>{
    const ordinal=arr(property.COMPARABLE).length===1?text(firstComparable(property).COMPARABLE_DETAIL?.PropertyOrdinalNumber):'';
    return /^[1-9][0-9]{0,5}$/.test(ordinal)?Number(ordinal):null;
  };
  const ordinals=compProperties.map(sourceOrdinal);
  const verifiedOrdinals=new Set(ordinals).size===compProperties.length&&ordinals.every(n=>n!==null&&n<=compProperties.length);
  const ordered=verifiedOrdinals?[...compProperties].sort((a,b)=>sourceOrdinal(a)-sourceOrdinal(b)):compProperties;
  const comps = ordered.map((property, i) => {
    const address = property.ADDRESS || {};
    const unit = extractPropertyUnit(property);
    const structure = extractStructure(property);
    const ratings = readConditionQuality(unit.detail, structure);
    const detail = firstComparable(property).COMPARABLE_DETAIL || {};
    // Explicit XML fields, not inferred from position, price, or a sale date.
    const listings = arr(property.LISTING_INFORMATIONS?.LISTING_INFORMATION);
    const listing = listings.length === 1 ? listings[0].LISTING_INFORMATION_DETAIL : null;
    const listingStatus=text(listing?.ListingStatusType)||null;
    const selection=selectCurrentSale(property,listingStatus);
    const propertyPath=`VALUATION_ANALYSIS/PROPERTIES/PROPERTY[${properties.indexOf(property)+1}]`;
    const uadComparableEvidence = {
      currentSaleCandidateCount: selection.count,
      currentSaleSelection: selection.status,
      currentSaleAmount: selection.amount,
      currentSaleDate: selection.date,
      currentSalePath: selection.index?`${propertyPath}/SALES_HISTORIES/SALES_HISTORY[${selection.index}]`:null,
      ordinal: sourceOrdinal(property),
      listingStatus,
      listPrice: text(listing?.FinalListPriceAmount) || null,
      propertyPath,
    };
    const grossAdjustment = computeGrossAdjustment(property);
    const salePrice = selection.amount||'';
    const netAdjustment = text(detail.SalePriceNetTotalAdjustmentAmount);
    const salePriceNum = parseFloat(salePrice);
    const netAdjustmentNum = parseFloat(netAdjustment);
    const compSite = extractSite(property);
    const compAmenities = amenityDerivedFields(property);
    const compEstate = feeSimpleLeaseholdFields(property);
    // Multi-unit (2-4 unit) comp — same fix as the subject (see the block
    // comment above dwellingImprovements). Comps can be multi-unit
    // independently of the subject; the real 2-4-unit sample has one comp
    // with 2 dwelling units + 1 outbuilding, one with 3 raw IMPROVEMENT
    // entries but only 2 real dwellings, and one ordinary single-family
    // comp — dwellingImprovements' outbuilding filtering matters here.
    const compMultiUnit = isMultiUnit(property);
    const compCounts = compMultiUnit ? sumUnitCounts(property) : null;
    const compAggregates = compMultiUnit ? multiUnitPropertyDetailAggregates(property) : null;

    return {
      compNumber: i + 1,
      uadComparableEvidence,
      page: '',
      address: text(address.AddressLineText),
      proximity: text(detail.ProximityToSubjectDistanceLinearMeasure)
        ? `${text(detail.ProximityToSubjectDistanceLinearMeasure)} ${attr(detail.ProximityToSubjectDistanceLinearMeasure, 'LinearUnitOfMeasureType') || 'miles'}`
        : '',
      salePrice,
      grossLivingArea: compMultiUnit ? compAggregates.grossLivingArea : text(unit.area.UnitStandardAboveGradeFinishedAreaMeasure),
      actualAge: '',
      dataSource: '',
      verificationSource: '',
      // $0 is a real, valid answer (see findAdjustmentByType's comment) —
      // not the same as "unknown/blank".
      saleOrFinancingConcessions: findAdjustmentByType(property, 'SalesConcessions'),
      dateOfSale: selection.date||'',
      timeAdjustment: findAdjustmentByType(property, 'SaleDate'),
      location: '',
      leasehold: compEstate.leasehold,
      feeSimple: compEstate.feeSimple,
      site: siteSizeText(compSite),
      view: viewText(compSite),
      designStyle: designStyleText(property),
      roomCountTotal: '',
      aboveGradeBedrooms: compMultiUnit ? compCounts.bedrooms : bedroomsText(unit.detail),
      aboveGradeBaths: compMultiUnit ? compCounts.bathrooms : bathroomsText(unit.detail),
      // Legacy single-value condition/quality — same backfill mechanism as
      // the subject (scoring.js's backfillConditionQualityFields fills
      // interior/exterior from these when blank, which is exactly the
      // multi-unit case since `ratings` below is already blank there).
      condition: compMultiUnit ? compAggregates.condition : '',
      qualityOfConstruction: compMultiUnit ? compAggregates.quality : '',
      basementFinished: basementFinishedText(unit.area),
      // roomsBelowGrade deliberately left blank for comps — see the comment
      // on the coverage-gap-closure section above.
      roomsBelowGrade: '',
      functionalUtility: '',
      heatingCooling: heatingCoolingText(property),
      energyEfficientItems: '',
      garageCarport: '',
      porchPatioDeck: compAmenities.porchPatioDeck,
      fireplace: compAmenities.fireplace,
      otherFeatures: compAmenities.otherFeatures,
      pricePerSqft: text(detail.PricePerTotalStandardAboveGradeFinishedAreaAmount),
      // Sign convention matches aiAnalysis.js's prompt (rule 4): the amount
      // reflects the direction of the adjustment applied to the comp.
      netAdjustment,
      netAdjustmentPct: (!isNaN(salePriceNum) && salePriceNum > 0 && !isNaN(netAdjustmentNum))
        ? `${((netAdjustmentNum / salePriceNum) * 100).toFixed(1)}%` : '',
      grossAdjustmentPct: (!isNaN(salePriceNum) && salePriceNum > 0)
        ? `${((grossAdjustment / salePriceNum) * 100).toFixed(1)}%` : '',
      adjustedValue: text(detail.AdjustedSalesPriceAmount),
      dataSourceValue: '',
      effectiveDateSource: '',
      ...ratings, // interiorCondition/exteriorCondition/interiorQuality/exteriorQuality
    };
  });

  const parsed = {
    reportMetadata: detectUadReportMetadata(parsedXml),
    uadBillingEvidence: {
      valuationServiceCount: getServices(parsedXml).filter(s => s.VALUATION).length,
      subjectCount: properties.filter(p => text(p['@_ValuationUseType']) === 'SubjectProperty').length,
      comparableCount: compProperties.length,
      comparableOrdinalsVerified: verifiedOrdinals,
    },
    highestAndBestUse: extractHighestAndBestUse(subjectProperty || {}, valuationAnalysis),
    subject,
    marketConditions: {
      neighborhoodName: '', builtUp: '', growth: '', propertyValues: '',
      demandSupply: '', marketingTime: '', priceRangeLow: '', priceRangeHigh: '',
      predominantPrice: '',
    },
    siteAndImprovements,
    salesComparison: {
      // VALUATION_RECONCILIATION_SUMMARY_DETAIL/OpinionOfValueAmount — confirmed
      // in the real sample (491000), CSV report location "1.001: Summary -
      // Opinion of Market Value" / "26.007: Reconciliation - Appraisal Summary".
      appraisedValue: text(reconciliationSummary.OpinionOfValueAmount),
      comps,
      netAdjustmentRange: '',
      grossAdjustmentRange: '',
    },
    appraiser: {
      name: appraiserMatch ? partyName(appraiserMatch.party) : '',
      license: appraiserMatch ? text(appraiserMatch.role.LICENSES?.LICENSE?.[0]?.LICENSE_DETAIL?.LicenseIdentifier) : '',
      company: appraiserMatch ? text(appraiserMatch.role.APPRAISER?.APPRAISER_DETAIL?.AppraiserCompanyName) : '',
      effectiveDate: text(reconciliationSummary.AppraisalReportEffectiveDate),
      supervisoryAppraiser: supervisoryMatch ? partyName(supervisoryMatch.party) : '',
    },
    // Capture + display only, subject-level (see the block comment above
    // extractManufacturedHome) — undefined when the appraisal has no Cost
    // Approach section at all (most don't; only Sales Comparison), so the
    // frontend's presence check renders no "Cost Approach" tab for those.
    costApproach: extractCostApproach(valuationAnalysis),
    flags: [],
    narrativeTexts: {
      neighborhoodDescription: '',
      marketConditionsCommentary: '',
      improvementsComments: '',
      reconciliationComments: '',
      additionalComments: '',
      otherNarrativeSections: extractNarrativeSections(valuationAnalysis),
    },
    biasAnalysis: { riskLevel: 'none', findings: [], summary: 'Fair Housing analysis is performed by the deterministic scoring engine. See flags array for results.' },
    qualityScore: 0,
    qualitySummary: '',
    recommendation: 'review',
  };

  return attachCombinedNarrative(parsed);
}
