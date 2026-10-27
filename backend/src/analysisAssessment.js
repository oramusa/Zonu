// Internal scoreability requirements, not GSE/FHA eligibility requirements.
// Every supported residential mapper supplies its comparable living-area basis
// in grossLivingArea (including aggregated multi-unit areas). Site area, subject
// purchase price, bedrooms/basements, ADUs and optional form rates are NOT
// universally required. Zero bedrooms/adjustments are legitimate values.
export function positiveScalar(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0;
  if (typeof value !== 'string') return false;
  const match = value.trim().match(/^\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:sq\.?\s*ft\.?|sqft|sf|ft²)?$/i);
  const number = match ? Number(match[1].replaceAll(',', '')) : NaN;
  return Number.isFinite(number) && number > 0;
}

export function assessScoringEvidence(result) {
  const issues = [];
  const check = (value, field) => { if (!positiveScalar(value)) issues.push({ field, reason: 'Missing, invalid or non-positive critical value.' }); };
  check(result?.salesComparison?.appraisedValue, 'salesComparison.appraisedValue');
  check(result?.siteAndImprovements?.grossLivingArea, 'siteAndImprovements.grossLivingArea');
  const comps = result?.salesComparison?.comps;
  if (!Array.isArray(comps) || !comps.length) issues.push({ field: 'salesComparison.comps', reason: 'No usable comparable rows.' });
  // XML packages can contain additional listing/reference properties without
  // a closed sale price (the official Condo1 fixture does). They do not make
  // valid priced comparables disappear. PDF row completeness is checked more
  // strictly by its separate source-consistency validator.
  else if (!comps.some(comp => positiveScalar(comp?.salePrice) && positiveScalar(comp?.grossLivingArea))) {
    issues.push({ field: 'salesComparison.comps', reason: 'No comparable has usable sale price and living area.' });
  }
  return { version: 'residential-scoreability-v1', status: issues.length ? 'insufficient-data' : 'ready', issues,
    message: issues.length ? 'Insufficient data — source review required. No risk score or approval/rejection conclusion was produced.' : 'Minimum scoring evidence is present; source review remains required.' };
}
