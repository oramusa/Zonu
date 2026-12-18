// Consistency checks for the probabilistic PDF path only. Never infer or repair
// source values from arithmetic: inconsistent extraction must fail before scoring.
export class PdfExtractionValidationError extends Error {
  constructor(issues) {
    super('PDF extraction needs source verification. ' + issues.join(' ') + ' No risk score was produced; review the source PDF and retry.');
    this.name = 'PdfExtractionValidationError';
    this.code = 'PDF_EXTRACTION_UNVERIFIED';
    this.issues = issues;
  }
}

function positiveNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== 'string') return null;
  // One reported number with optional currency/unit text, never packed codes,
  // ranges, or a digits-only concatenation of unrelated quantities.
  const match = value.trim().match(/^\$?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:sq\.?\s*ft\.?|sqft|sf|ft²|\/\s*(?:sq\.?\s*ft\.?|sf))?$/i);
  if (!match) return null;
  const number = Number(match[1].replaceAll(',', ''));
  return number > 0 && Number.isFinite(number) ? number : null;
}

const blankZeroFields = new Set(['salePrice', 'grossLivingArea', 'pricePerSqft',
  'netAdjustment', 'netAdjustmentPct', 'grossAdjustmentPct', 'adjustedValue']);

// Unused form columns can contain printed zero totals. Never discard a row
// with an address, property details, an unknown value or a nonzero amount.
function isBlankFormColumn(comp) {
  if (!comp || typeof comp !== 'object' || Array.isArray(comp)) return false;
  return Object.entries(comp).every(([key, value]) => {
    if (key === 'compNumber' || key === 'page') return true;
    if (value == null || (typeof value === 'string' && value.trim() === '')) return true;
    if (!blankZeroFields.has(key)) return false;
    return value === 0 || (typeof value === 'string' && /^\$?\s*[+-]?0+(?:\.0+)?\s*(?:%|sq\.?\s*ft\.?|sqft|sf)?$/i.test(value.trim()));
  });
}

// A bare number in this descriptive row is ambiguous: it can be a neighboring
// zero-dollar adjustment rather than a room description. Do not guess which,
// erase it, or invent a room code. Even genuine scalar descriptions need review.
function ambiguousRoomDescription(value) {
  return value != null && /^\$?\s*[+-]?\d[\d,]*(?:\.\d+)?\s*$/.test(String(value).trim());
}

// ACI refinance forms can print a zero rate beside an empty sale-price cell.
export function refinanceSubjectPriceNotApplicable(parsed) {
  const assignment = parsed?.subject?.assignmentType;
  const price = parsed?.salesComparison?.subjectSalePrice;
  const rate = parsed?.salesComparison?.subjectPricePerSqft;
  return typeof assignment === 'string' && /^refinance(?: transaction)?$/i.test(assignment.trim())
    && (price == null || (typeof price === 'string' && price.trim() === ''))
    && (rate === 0 || (typeof rate === 'string' && /^\$?\s*0+(?:\.0+)?\s*(?:sq\.?\s*ft\.?|sqft|sf|\/\s*(?:sq\.?\s*ft\.?|sf))?$/i.test(rate.trim())));
}

export function validatePdfExtraction(parsed) {
  const issues = [];
  if (parsed?._modelOutputRepaired || parsed?._modelOutputTruncated) issues.push('Model output was truncated or repaired; completeness requires source review.');
  const extractedComps = parsed?.salesComparison?.comps;
  const comps = Array.isArray(extractedComps) ? extractedComps.filter(comp => !isBlankFormColumn(comp)) : extractedComps;
  if (Array.isArray(comps)) parsed.salesComparison.comps = comps;
  if (!Array.isArray(comps) || comps.length === 0) issues.push('No comparable rows were extracted.');
  const subjectGla = positiveNumber(parsed?.siteAndImprovements?.grossLivingArea);
  if (!subjectGla) issues.push('Subject gross living area is missing or ambiguous.');
  if (!positiveNumber(parsed?.salesComparison?.appraisedValue)) issues.push('Appraised value is missing or ambiguous.');
  const subjectPriceRaw = parsed?.salesComparison?.subjectSalePrice;
  const subjectRateRaw = parsed?.salesComparison?.subjectPricePerSqft;
  const provided = value => value != null && String(value).trim() !== '';
  if (!refinanceSubjectPriceNotApplicable(parsed) && (provided(subjectPriceRaw) || provided(subjectRateRaw))) {
    const price = positiveNumber(subjectPriceRaw), rate = positiveNumber(subjectRateRaw);
    if (!price || !rate) issues.push('Subject grid sale price and independently printed price per square foot must both be usable when either is present.');
    else if (subjectGla && Math.abs(price / subjectGla - rate) > Math.max(1, rate * 0.01)) {
      issues.push('Subject grid sale price/GLA conflicts with its printed rate. Keep the appraised value separate; verify the source without inferring a repair.');
    }
  }
  if (ambiguousRoomDescription(parsed?.siteAndImprovements?.roomsBelowGrade)) {
    issues.push('Subject Rooms Below Grade is a bare numeric value; verify the description cell separately from any adjustment column.');
  }
  const numbers = new Set();
  for (const [index, comp] of (Array.isArray(comps) ? comps : []).entries()) {
    const label = `Comparable row ${index + 1}`;
    if (!comp || typeof comp !== 'object') { issues.push(`${label} is malformed.`); continue; }
    if (!Number.isInteger(comp.compNumber) || comp.compNumber < 1 || numbers.has(comp.compNumber)) issues.push(`${label} has a missing or duplicate comparable number.`);
    numbers.add(comp.compNumber);
    if (ambiguousRoomDescription(comp.roomsBelowGrade)) {
      issues.push(`${label}: Rooms Below Grade is a bare numeric value; verify the DESCRIPTION cell, not the adjacent dollar adjustment. Blank descriptions must remain blank.`);
    }
    const price = positiveNumber(comp.salePrice);
    const gla = positiveNumber(comp.grossLivingArea);
    const reportedRate = positiveNumber(comp.pricePerSqft);
    if (!price || !gla || !reportedRate) {
      issues.push(`${label}: sale price, gross living area and the source-reported price per square foot are required for verification.`);
      continue;
    }
    // Allows source rates rounded to cents or whole dollars. Does not silently
    // derive GLA from price/rate or trust a model-generated replacement rate.
    const expectedRate = price / gla;
    if (Math.abs(expectedRate - reportedRate) > Math.max(1, reportedRate * 0.01)) {
      issues.push(`${label}: gross living area conflicts with sale price and the reported price per square foot; check for a Site/GLA row mix-up.`);
    }
  }
  if (issues.length) throw new PdfExtractionValidationError(issues);
  return { version: 1, status: 'consistency-checked', comparableCount: comps.length,
    limitation: 'Arithmetic consistency is not independent verification against the PDF. Human source review is still required.' };
}

// Invalid critical evidence is a completed, unscored review outcome, not an
// adverse valuation/risk conclusion and not a reason to repeat a paid AI call.
export function reviewPdfExtraction(parsed) {
  try { return validatePdfExtraction(parsed); }
  catch (err) {
    if (!(err instanceof PdfExtractionValidationError)) throw err;
    return { version: 1, status: 'source-review-required', issues: err.issues, message: err.message };
  }
}
