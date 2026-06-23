/* ============================================================================
 * Ported 1:1 from the frontend's computeScore/diffLevel/FIELD_GROUPS so backend
 * and frontend always agree on the math. Keep these in sync if you ever change
 * the frontend version — this is now the single source of truth for
 * billing/underwriting decisions, so frontend should eventually just display
 * whatever the backend returns rather than recompute it.
 *
 * SCORING MODEL (current, per-comp averaging):
 * - Score is a RISK score: 0 = lowest risk (cleanest match), 100 = highest risk.
 * - Each comp gets its OWN score based on its own red/yellow field differences
 *   against the subject (not pooled across all comps).
 * - The overall score is the AVERAGE of all comps' individual scores.
 * - Recommendation is derived purely from the overall score (no second hidden
 *   threshold), using recFromScore() below, so the displayed score and the
 *   displayed recommendation can never disagree:
 *     score <= 15  -> "approve"  ("Looks Good")
 *     score <= 50  -> "review"   ("Worth a Closer Look")
 *     score > 50   -> "reject"   ("Needs Careful Review")
 * ============================================================================ */

export const FIELD_GROUPS = [
  { group: 'Transaction Info', fields: [
    { key: 'salePrice', label: 'Sale Price' },
    { key: 'dataSource', label: 'Data Source(s)' },
    { key: 'verificationSource', label: 'Verification Source(s)' },
    { key: 'saleOrFinancingConcessions', label: 'Sale/Financing Concessions' },
    { key: 'dateOfSale', label: 'Date of Sale' },
    { key: 'timeAdjustment', label: 'Time Adjustment' },
  ]},
  { group: 'Location & Site', fields: [
    { key: 'location', label: 'Location' },
    { key: 'leasehold', label: 'Leasehold' },
    { key: 'feeSimple', label: 'Fee Simple' },
    { key: 'site', label: 'Site' },
    { key: 'view', label: 'View' },
    { key: 'designStyle', label: 'Design (Style)' },
    { key: 'qualityOfConstruction', label: 'Quality of Construction' },
    { key: 'condition', label: 'Condition' },
  ]},
  { group: 'Above Grade', fields: [
    { key: 'roomCountTotal', label: 'Room Count (Total)' },
    { key: 'aboveGradeBedrooms', label: 'Bedrooms' },
    { key: 'aboveGradeBaths', label: 'Bathrooms' },
    { key: 'grossLivingArea', label: 'Gross Liv. Area (sq ft)' },
  ]},
  { group: 'Below Grade & Features', fields: [
    { key: 'basementFinished', label: 'Basement & Finished' },
    { key: 'roomsBelowGrade', label: 'Rooms Below Grade' },
    { key: 'functionalUtility', label: 'Functional Utility' },
    { key: 'heatingCooling', label: 'Heating/Cooling' },
    { key: 'energyEfficientItems', label: 'Energy Efficient Items' },
    { key: 'garageCarport', label: 'Garage/Carport' },
    { key: 'porchPatioDeck', label: 'Porch/Patio/Deck' },
    { key: 'fireplace', label: 'Fireplace' },
    { key: 'otherFeatures', label: 'Other' },
  ]},
  { group: 'Value & Adjustments', fields: [
    { key: 'pricePerSqft', label: 'Price per Sq Ft' },
    { key: 'netAdjustment', label: 'Net Adjustment ($)' },
    { key: 'netAdjustmentPct', label: 'Net Adjustment (%)' },
    { key: 'grossAdjustmentPct', label: 'Gross Adjustment (%)' },
    { key: 'adjustedValue', label: 'Adjusted Sale Price' },
    { key: 'dataSourceValue', label: 'Data Source(s)' },
    { key: 'effectiveDateSource', label: 'Effective Date of Data Source(s)' },
  ]},
];

const parseDollar = (s) => parseFloat((s || '').replace(/[^0-9.]/g, '')) || 0;
const parseSqft   = (s) => parseFloat((s || '').replace(/[^0-9.]/g, '')) || 0;

export const diffLevel = (compVal, subVal, fieldKey) => {
  if (!compVal || compVal === '—' || !subVal || subVal === '—') return 'none';
  const norm = (s) => s.toString().toLowerCase().replace(/[^a-z0-9]/g, '');
  if (norm(compVal) === norm(subVal)) return 'none';
  // Packed alphanumeric codes (e.g. basement "510sf0sfwo") aren't meaningfully
  // comparable as a whole string, a one-letter suffix difference isn't "major".
  if (fieldKey === 'basementFinished') return 'minor';
  const numC = parseFloat(compVal.replace(/[^0-9.]/g, ''));
  const numS = parseFloat(subVal.replace(/[^0-9.]/g, ''));
  if (!isNaN(numC) && !isNaN(numS) && numS > 0) {
    return Math.abs(numC - numS) / numS > 0.10 ? 'major' : 'minor';
  }
  return 'minor';
};

function buildSubjectValues(result) {
  const si = result.siteAndImprovements || {};
  const av = result.salesComparison?.appraisedValue || '';
  const gl = si.grossLivingArea || '';
  const v = parseDollar(av), g = parseSqft(gl);
  return {
    salePrice: av,
    dataSource: '—', verificationSource: '—', saleOrFinancingConcessions: '—',
    dateOfSale: result.appraiser?.effectiveDate || '—', timeAdjustment: '—',
    location: result.marketConditions?.neighborhoodName || '—',
    leasehold: '—', feeSimple: result.subject?.propertyRights || '—',
    site: si.lotSize || '—', view: '—', designStyle: '—',
    qualityOfConstruction: si.quality || '—', condition: si.condition || '—',
    roomCountTotal: si.roomCountTotal || '—',
    aboveGradeBedrooms: si.bedrooms || '—', aboveGradeBaths: si.bathrooms || '—',
    grossLivingArea: gl, basementFinished: si.basement || '—',
    roomsBelowGrade: si.roomsBelowGrade || '—',
    functionalUtility: si.functionalUtility || '—',
    heatingCooling: si.heatingCooling || '—',
    energyEfficientItems: si.energyEfficientItems || '—',
    garageCarport: si.garage || '—',
    porchPatioDeck: si.porchPatioDeck || '—',
    fireplace: si.fireplace || '—',
    otherFeatures: si.otherFeatures || '—',
    pricePerSqft: (v && g) ? `$${(v/g).toFixed(0)}/sf` : '—',
    netAdjustment: '—', netAdjustmentPct: '—', grossAdjustmentPct: '—',
    adjustedValue: av, dataSourceValue: '—',
    effectiveDateSource: result.appraiser?.effectiveDate || '—',
  };
}

function getAllFields() {
  return FIELD_GROUPS.flatMap((g) => g.fields);
}

// Computes a risk score (0-100, lower is better) for ONE comp against the subject.
export function computeCompScore(comp, subjectValues, allFields) {
  let red = 0, yellow = 0, total = 0;
  for (const f of allFields) {
    const s = subjectValues[f.key] || '—';
    const c = comp[f.key] || '—';
    if (s === '—' || c === '—') continue;
    total++;
    const level = diffLevel(c, s, f.key);
    if (level === 'major') red++;
    else if (level === 'minor') yellow++;
  }
  const rp = total > 0 ? red / total : 0;
  const yp = total > 0 ? yellow / total : 0;
  const score = Math.max(0, Math.min(100, Math.round((rp * 150) + (yp * 50))));
  return { score, red, yellow, total, rp, yp };
}

// Recommendation is derived purely from the score, so it can never disagree
// with the number actually shown to the user.
export function recFromScore(score) {
  if (score === null || score === undefined) return null;
  if (score > 50) return 'reject';
  if (score > 15) return 'review';
  return 'approve';
}

// Computes per-comp scores, then the overall score as the AVERAGE across all comps.
export function computeScore(result) {
  const comps = result.salesComparison?.comps || [];
  const subjectValues = buildSubjectValues(result);
  const allFields = getAllFields();

  const compScores = comps.map((comp, i) => {
    const cs = computeCompScore(comp, subjectValues, allFields);
    return { ...cs, compNumber: comp.compNumber || i + 1, address: comp.address || '' };
  });

  const validScores = compScores.filter((cs) => cs.total > 0);
  const avgScore = validScores.length > 0
    ? Math.round(validScores.reduce((sum, cs) => sum + cs.score, 0) / validScores.length)
    : 0;

  const totalRed = compScores.reduce((sum, cs) => sum + cs.red, 0);
  const totalYellow = compScores.reduce((sum, cs) => sum + cs.yellow, 0);
  const totalFields = compScores.reduce((sum, cs) => sum + cs.total, 0);
  const rp = totalFields > 0 ? totalRed / totalFields : 0;
  const yp = totalFields > 0 ? totalYellow / totalFields : 0;

  const recommendation = recFromScore(avgScore) || 'review';

  return {
    score: avgScore,
    recommendation,
    red: totalRed,
    yellow: totalYellow,
    total: totalFields,
    rp,
    yp,
    compScores,
  };
}
