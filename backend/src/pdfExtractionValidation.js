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

export function validatePdfExtraction(parsed) {
  const issues = [];
  const comps = parsed?.salesComparison?.comps;
  if (!Array.isArray(comps) || comps.length === 0) issues.push('No comparable rows were extracted.');
  const subjectGla = positiveNumber(parsed?.siteAndImprovements?.grossLivingArea);
  if (!subjectGla) issues.push('Subject gross living area is missing or ambiguous.');
  if (!positiveNumber(parsed?.salesComparison?.appraisedValue)) issues.push('Appraised value is missing or ambiguous.');
  const numbers = new Set();
  for (const [index, comp] of (Array.isArray(comps) ? comps : []).entries()) {
    const label = `Comparable row ${index + 1}`;
    if (!comp || typeof comp !== 'object') { issues.push(`${label} is malformed.`); continue; }
    if (!Number.isInteger(comp.compNumber) || comp.compNumber < 1 || numbers.has(comp.compNumber)) issues.push(`${label} has a missing or duplicate comparable number.`);
    numbers.add(comp.compNumber);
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
