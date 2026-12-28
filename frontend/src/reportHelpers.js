import { colors } from "./theme";

// ============================================================================
// ⚠️  FALLBACK-ONLY SCORING LOGIC — backend/src/scoring.js is the ONLY
// authoritative source now. FIXED 2026-07-15.
// ============================================================================
// FIELD_GROUPS, buildSubjectValues, computeCompScore, and diffLevel below
// used to be the PRIMARY logic driving Compare Homes' highlighting and the
// headline text — an independent reimplementation that drifted from the
// backend's real scoring.js twice (missing thresholds, missing the interior/
// exterior condition/quality split, no Fair Housing integration at all in
// its own score, and a completely different — unweighted — aggregation
// formula from backend's weighted one). The frontend was ALSO discarding
// the backend's real, already-computed _scoreDetail (persisted in
// result_json by queue.js/routes/uad.js/bulkPoller.js before saveResult)
// and overwriting it with this local recomputation immediately after every
// fetch — meaning the headline could show "approve" while the backend's
// actual saved recommendation was "review" (Fair Housing floor logic that
// only exists in scoring.js). That overwrite is gone: CompareTable and
// plainLanguageSummary() now read result._scoreDetail as the backend sent
// it (including the new subjectValues field, added so the frontend doesn't
// need its own buildSubjectValues() just to know what to show in the
// Subject column).
//
// This code is kept as a FALLBACK ONLY, for the edge case of a result
// missing _scoreDetail entirely (e.g. a row saved before this pattern
// existed) — every fresh result from any ingestion path already has the
// real backend _scoreDetail, so this should rarely if ever run. It is NOT
// kept in sync with scoring.js's real thresholds/weights/Fair Housing logic
// and should not be treated as correct if it ever does run — if you find
// yourself debugging a wrong score and the fallback is why, the actual fix
// is to make sure _scoreDetail reaches the frontend, not to update this
// copy.
// ============================================================================
var FIELD_GROUPS = [
  { group: "Transaction Info", fields: [
    { key: "salePrice", label: "Sale Price" },
    { key: "dataSource", label: "Data Source(s)" },
    { key: "verificationSource", label: "Verification Source(s)" },
    { key: "saleOrFinancingConcessions", label: "Sale/Financing Concessions" },
    { key: "dateOfSale", label: "Date of Sale" },
    { key: "timeAdjustment", label: "Time Adjustment" }
  ] },
  { group: "Location & Site", fields: [
    { key: "location", label: "Location" },
    { key: "leasehold", label: "Leasehold" },
    { key: "feeSimple", label: "Fee Simple" },
    { key: "site", label: "Site" },
    { key: "view", label: "View" },
    { key: "designStyle", label: "Design (Style)" },
    // Matches backend/src/scoring.js's FIELD_GROUPS exactly (as of
    // 2026-07-15 — see the "FALLBACK-ONLY SCORING LOGIC" comment above).
    // UAD 3.6 splits the legacy single quality/condition rating into
    // separate interior/exterior ratings; the legacy single fields are no
    // longer a real row here, matching backend, so per-field flag lookups
    // by key actually find a match.
    { key: "interiorQuality", label: "Interior Quality" },
    { key: "exteriorQuality", label: "Exterior Quality" },
    { key: "interiorCondition", label: "Interior Condition" },
    { key: "exteriorCondition", label: "Exterior Condition" },
    // Added 2026-07-27 to match backend/src/scoring.js's FIELD_GROUPS —
    // actualAge was real, extracted data (aiAnalysis.js) sitting unused
    // (never scored, never displayed) until this change.
    { key: "actualAge", label: "Actual Age (yrs)" }
  ] },
  { group: "Above Grade", fields: [
    { key: "roomCountTotal", label: "Room Count (Total)" },
    { key: "aboveGradeBedrooms", label: "Bedrooms" },
    { key: "aboveGradeBaths", label: "Bathrooms" },
    { key: "grossLivingArea", label: "Gross Liv. Area (sq ft)" }
  ] },
  { group: "Below Grade & Features", fields: [
    { key: "basementFinished", label: "Basement & Finished" },
    { key: "roomsBelowGrade", label: "Rooms Below Grade" },
    { key: "functionalUtility", label: "Functional Utility" },
    { key: "heatingCooling", label: "Heating/Cooling" },
    { key: "energyEfficientItems", label: "Energy Efficient Items" },
    { key: "garageCarport", label: "Garage/Carport" },
    { key: "porchPatioDeck", label: "Porch/Patio/Deck" },
    { key: "fireplace", label: "Fireplace" },
    { key: "otherFeatures", label: "Other" }
  ] },
  { group: "Value & Adjustments", fields: [
    { key: "pricePerSqft", label: "Price per Sq Ft" },
    { key: "netAdjustment", label: "Net Adjustment ($)" },
    { key: "netAdjustmentPct", label: "Net Adjustment (%)" },
    { key: "grossAdjustmentPct", label: "Gross Adjustment (%)" },
    { key: "adjustedValue", label: "Adjusted Sale Price" },
    { key: "dataSourceValue", label: "Data Source(s)" },
    { key: "effectiveDateSource", label: "Effective Date of Data Source(s)" }
  ] }
];

var FIELD_TOOLTIPS = {
  salePrice: "The price the comparable home actually sold for.",
  dataSource: "Where this information came from (e.g. MLS listing, tax records).",
  verificationSource: "How the sale details were confirmed as accurate.",
  saleOrFinancingConcessions: "Any discounts, credits, or special financing the seller gave the buyer.",
  dateOfSale: "When the comparable home's sale closed.",
  timeAdjustment: "A price adjustment to account for how much the market has changed since that sale.",
  location: "How similar the comparable's neighborhood/location is to the subject property's.",
  leasehold: "Whether the buyer only owns the right to use the land for a set time (rare).",
  feeSimple: "Whether the buyer fully owns the property and land outright (the common case).",
  site: "The lot/land size.",
  view: "What can be seen from the property (e.g. street, water, mountains).",
  designStyle: "The architectural style and structure type of the home.",
  interiorQuality: "How well-built the home's interior is, rated on a quality scale.",
  exteriorQuality: "How well-built the home's exterior is, rated on a quality scale.",
  interiorCondition: "The home's interior physical condition (e.g. updated, needs repair).",
  exteriorCondition: "The home's exterior physical condition (e.g. updated, needs repair).",
  actualAge: "How many years old the home actually is, based on its construction date.",
  roomCountTotal: "Total number of rooms above ground level.",
  aboveGradeBedrooms: "Number of bedrooms above ground level.",
  aboveGradeBaths: "Number of bathrooms above ground level.",
  grossLivingArea: "Total finished square footage of the home, not counting the basement.",
  basementFinished: "Basement size and how much of it is finished living space.",
  roomsBelowGrade: "Rooms located in the basement.",
  functionalUtility: "How practical and usable the home's layout is.",
  heatingCooling: "The type of heating and air conditioning systems.",
  energyEfficientItems: "Energy-saving features like insulation or efficient appliances.",
  garageCarport: "Covered parking, a garage or carport, and how many spaces.",
  porchPatioDeck: "Outdoor living spaces attached to the home.",
  fireplace: "Number of fireplaces, if any.",
  otherFeatures: "Any other notable features not covered elsewhere.",
  pricePerSqft: "The sale price divided by square footage, a quick way to compare value.",
  netAdjustment: "The dollar amount this comp's price was adjusted up or down to better match the subject property.",
  netAdjustmentPct: "The net adjustment as a percentage of the sale price. Large percentages can mean the comp wasn't very similar.",
  grossAdjustmentPct: "The total of all adjustments added together, as a percentage. Shows how much adjusting was needed overall.",
  adjustedValue: "What this comp would be worth after adjusting for its differences from the subject property.",
  dataSourceValue: "Where the adjusted value figures came from.",
  effectiveDateSource: "When this data was last checked or updated."
};

function parseDollar(s) { return parseFloat((s || "").replace(/[^0-9.]/g, "")) || 0; }
function parseSqft(s) { return parseFloat((s || "").replace(/[^0-9.]/g, "")) || 0; }
export function scoreColor(s) {
  if (s == null) return "#64748b";
  var rec = recFromScore(s);
  if (rec === "approve") return "#16a34a";
  if (rec === "review") return "#ca8a04";
  return "#dc2626";
}

export function sevColor(s) {
  if (s === "high") return "#dc2626";
  if (s === "medium") return "#d97706";
  if (s === "low") return colors.brass;
  return "#6b7280";
}

// result.flags can come from two structurally different producers:
//  - aiAnalysis.js (PDF path): the model's own JSON extraction, shape
//    { severity: 'high'|'medium'|'low', category, message }
//  - scoring.js's computeScore (UAD path, via routes/uad.js's parsed.flags =
//    scoreDetail.flags fix): the deterministic engine's shape
//    { severity: 'red'|'yellow', field, fieldKey, explanation, ... }
// Every place that reads severity/category/message needs to handle both —
// this was the exact bug found in the Flags tab (UAD flags rendered with a
// real count but blank text, and always fell through to the default gray
// color, since 'red'/'yellow' never matched the 'high'/'medium'/'low' checks
// written for the AI shape only). Normalize once here instead of re-checking
// both shapes at every call site.
export function normalizeFlagSeverity(sev) {
  if (sev === "red") return "high";
  if (sev === "yellow") return "medium";
  return sev || "low"; // already 'high'/'medium'/'low', or unknown -> treat as lowest
}

export function flagDisplayTitle(f) {
  return f.category || f.field || f.fieldKey || "Flag";
}

export function flagDisplayMessage(f) {
  return f.message || f.explanation || "";
}

function recFromScore(score) {
  if (score === null || score === undefined) return null;
  if (score > 50) return "reject";
  if (score > 15) return "review";
  return "approve";
}

export function recBadge(r) {
  if (r === "approve") return ["#dcfce7", "#166534", "Lower Score Band"];
  if (r === "review") return ["#fef3c7", "#92400e", "Worth a Closer Look"];
  if (r === "reject") return ["#fee2e2", "#991b1b", "Needs Careful Review"];
  return ["#fef3c7", "#92400e", "Worth a Closer Look"];
}


// Fields evaluated against a FIXED regulatory threshold (Fannie Mae
// guideline), not a comp-vs-subject comparison — the subject property has
// no "net adjustment" concept at all, only comps do. buildSubjectValues()
// below correctly leaves these "—" for the subject; diffLevel/computeCompScore
// must NOT let that blank subject placeholder gate them out the way it
// correctly does for genuine bilateral fields. Mirrors
// COMP_ONLY_THRESHOLD_FIELDS in backend/src/scoring.js — see the
// KEEP-IN-SYNC note above FIELD_GROUPS for why this duplication exists and
// what to do about it.
var COMP_ONLY_THRESHOLD_FIELDS = { netAdjustmentPct: true, grossAdjustmentPct: true };
// minor/major thresholds as a fraction of sale price — same values as
// backend scoring.js's NUMERIC_THRESHOLDS.netAdjustmentPct/grossAdjustmentPct
// (Fannie Mae guideline: net adjustments <=15%, gross adjustments <=25%).
var COMP_ONLY_THRESHOLDS = {
  netAdjustmentPct: { minor: 0.10, major: 0.15 },
  grossAdjustmentPct: { minor: 0.20, major: 0.25 },
};

function diffLevel(cv, sv, fk) {
  if (!cv || cv === "—") return "none";
  if (COMP_ONLY_THRESHOLD_FIELDS[fk]) {
    var pct = parseFloat(cv.replace(/[^0-9.]/g, "")) / 100 || 0;
    var thresholds = COMP_ONLY_THRESHOLDS[fk];
    if (pct >= thresholds.major) return "major";
    if (pct >= thresholds.minor) return "minor";
    return "none";
  }
  if (!sv || sv === "—") return "none";
  function norm(s) { return s.toString().toLowerCase().replace(/[^a-z0-9]/g, ""); }
  if (norm(cv) === norm(sv)) return "none";
  if (fk === "basementFinished") return "minor";
  var nc = parseFloat(cv.replace(/[^0-9.]/g, ""));
  var ns = parseFloat(sv.replace(/[^0-9.]/g, ""));
  if (!isNaN(nc) && !isNaN(ns) && ns > 0) {
    if (Math.abs(nc - ns) / ns > 0.10) return "major";
    return "minor";
  }
  return "minor";
}

function buildSubjectValues(result) {
  var si = result.siteAndImprovements || {};
  var av = (result.salesComparison && result.salesComparison.appraisedValue) || "";
  var gl = si.grossLivingArea || "";
  var v = parseDollar(av);
  var g = parseSqft(gl);
  var sc = result.salesComparison || {};
  function grid(key, legacy) {
    return (result._pdfValidation || Object.hasOwn(sc, key)) ? (sc[key] || "—") : legacy;
  }
  return {
    salePrice: grid("subjectSalePrice", av),
    dataSource: "—",
    verificationSource: "—",
    saleOrFinancingConcessions: "—",
    dateOfSale: (result.appraiser && result.appraiser.effectiveDate) || "—",
    timeAdjustment: "—",
    location: (result.marketConditions && result.marketConditions.neighborhoodName) || "—",
    leasehold: "—",
    feeSimple: (result.subject && result.subject.propertyRights) || "—",
    site: si.lotSize || "—",
    view: "—",
    designStyle: "—",
    qualityOfConstruction: si.quality || "—",
    condition: si.condition || "—",
    roomCountTotal: si.roomCountTotal || "—",
    aboveGradeBedrooms: si.bedrooms || "—",
    aboveGradeBaths: si.bathrooms || "—",
    grossLivingArea: gl,
    basementFinished: si.basement || "—",
    roomsBelowGrade: si.roomsBelowGrade || "—",
    functionalUtility: si.functionalUtility || "—",
    heatingCooling: grid("subjectHeatingCooling", si.heatingCooling || "—"),
    energyEfficientItems: si.energyEfficientItems || "—",
    garageCarport: grid("subjectGarageCarport", si.garage || "—"),
    porchPatioDeck: si.porchPatioDeck || "—",
    fireplace: si.fireplace || "—",
    otherFeatures: grid("subjectOtherFeatures", si.otherFeatures || "—"),
    pricePerSqft: grid("subjectPricePerSqft", (v && g) ? ("$" + (v / g).toFixed(0) + "/sf") : "—"),
    netAdjustment: "—",
    netAdjustmentPct: "—",
    grossAdjustmentPct: "—",
    adjustedValue: av,
    dataSourceValue: "—",
    effectiveDateSource: (result.appraiser && result.appraiser.effectiveDate) || "—"
  };
}

function getAllFields() {
  var allFields = [];
  FIELD_GROUPS.forEach(function (g) {
    g.fields.forEach(function (f) { allFields.push(f); });
  });
  return allFields;
}

function computeCompScore(comp, sv, allFields) {
  var red = 0, yellow = 0, total = 0;
  allFields.forEach(function (f) {
    var s = sv[f.key] || "—";
    var c = comp[f.key] || "—";
    // Comp-only threshold fields must not be gated out by a blank subject
    // placeholder — see the comment on COMP_ONLY_THRESHOLD_FIELDS above.
    if (c === "—") return;
    if (!COMP_ONLY_THRESHOLD_FIELDS[f.key] && s === "—") return;
    total++;
    var l = diffLevel(c, s, f.key);
    if (l === "major") red++;
    else if (l === "minor") yellow++;
  });
  var rp = total > 0 ? red / total : 0;
  var yp = total > 0 ? yellow / total : 0;
  var score = Math.round((rp * 150) + (yp * 50));
  if (score < 0) score = 0;
  if (score > 100) score = 100;
  return { score: score, red: red, yellow: yellow, total: total, rp: rp, yp: yp };
}

export function computeScore(result) {
  // A missing saved server score is not permission to synthesize a low-risk
  // result. This path also handles older history/print rows without _scoreDetail.
  if (result.qualityScore == null) return {
    score: null, rec: 'review', recommendation: 'review', red: 0, yellow: 0,
    total: 0, rp: 0, yp: 0, compScores: [], flags: [],
    assessment: { status: 'insufficient-data', issues: [{field: 'analysis.score', reason: 'A saved server risk score is unavailable; source review is required.'}] },
  };
  var comps = (result.salesComparison && result.salesComparison.comps) || [];
  var sv = buildSubjectValues(result);
  var allFields = getAllFields();

  var compScores = comps.map(function (comp, i) {
    var cs = computeCompScore(comp, sv, allFields);
    cs.compNumber = comp.compNumber || (i + 1);
    cs.address = comp.address || "";
    return cs;
  });

  var validScores = compScores.filter(function (cs) { return cs.total > 0; });
  var avgScore = 0;
  if (validScores.length > 0) {
    var sum = 0;
    validScores.forEach(function (cs) { sum += cs.score; });
    avgScore = Math.round(sum / validScores.length);
  }

  var totalRed = 0, totalYellow = 0, totalFields = 0;
  compScores.forEach(function (cs) {
    totalRed += cs.red;
    totalYellow += cs.yellow;
    totalFields += cs.total;
  });
  var rp = totalFields > 0 ? totalRed / totalFields : 0;
  var yp = totalFields > 0 ? totalYellow / totalFields : 0;

  var rec = recFromScore(avgScore) || "review";

  return {
    score: avgScore,
    rec: rec,
    red: totalRed,
    yellow: totalYellow,
    total: totalFields,
    rp: rp,
    yp: yp,
    compScores: compScores
  };
}

export function plainLanguageSummary(result) {
  if (result.qualityScore === null || (result.assessment || result._scoreDetail?.assessment)?.status === "insufficient-data") return "Insufficient data — source review required. No risk score was produced.";
  var sd = result._scoreDetail;
  if (!sd) return "Analysis complete.";
  // Backend's real shape uses .recommendation; the local fallback (see the
  // "FALLBACK-ONLY SCORING LOGIC" comment above FIELD_GROUPS) uses .rec —
  // read either, preferring the backend's real field name.
  var rec = sd.recommendation || sd.rec;
  if (rec === "approve") {
    var flags = result.flags || sd.flags || [];
    var high = flags.filter(function (f) { return normalizeFlagSeverity(f.severity) === "high"; }).length;
    var medium = flags.filter(function (f) { return normalizeFlagSeverity(f.severity) === "medium"; }).length;
    if (!flags.length && (sd.red || sd.yellow)) return "Lower aggregate score band. Review the recorded field differences before relying on this analysis.";
    if (!flags.length) return "No review flags were identified in the evaluated data. Independent source review is still required.";
    return "Lower aggregate score band, with " + high + " high and " + medium + " medium review flags. Review the findings before relying on this analysis.";
  }
  if (rec === "review") {
    if (sd.red > 0) return "This appraisal looks okay overall, but " + sd.red + " thing" + (sd.red === 1 ? "" : "s") + " worth double-checking before moving forward.";
    return "This appraisal looks mostly fine, but a handful of details differ from what's expected, worth a quick look.";
  }
  return "This appraisal has " + sd.red + " significant issue" + (sd.red === 1 ? "" : "s") + " and needs careful review before relying on it.";
}

export function plainLanguageIcon(rec) {
  if (rec === "approve") return "ℹ️";
  if (rec === "review") return "⚠️";
  return "🛑";
}

// Display currency rates consistently while preserving unreadable source text.
export function formatPricePerSqft(value) {
  var match = String(value).trim().match(/^\$?\s*([\d,]+(?:\.\d+)?)\s*(?:sq\.?\s*ft\.?|sqft|sf|\/sf|\/sq\s*ft)?$/i);
  if (!match) return value;
  return "$" + match[1] + "/sq ft";
}


export { FIELD_GROUPS, FIELD_TOOLTIPS, parseDollar, parseSqft, recFromScore, diffLevel, buildSubjectValues, getAllFields, computeCompScore };
