export const discrepancyLabels = {
  adjusted_price_discrepancy: "Adjusted sale price mismatch",
  net_adjustment_discrepancy: "Net adjustment mismatch",
  gross_adjustment_discrepancy: "Gross adjustment percentage mismatch",
  price_per_sqft_discrepancy: "Price per square foot mismatch",
};

// Format exact saved decimal strings without converting money to a floating
// point value or rounding away the discrepancy that the reviewer needs to see.
export function formatDiscrepancyValue(value, percent, difference = false) {
  if (value == null) return "Unavailable";
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!m) return "Unavailable";
  const sign = m[1] || (difference && /[1-9]/.test(m[2]+(m[3] || "")) ? "+" : "");
  const digits = m[2].replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const frac = (m[3] || "").padEnd(percent ? 1 : 2, "0");
  const amount = digits + "." + frac;
  return percent ? sign + amount + (difference ? " pp" : "%") : sign + "$" + amount;
}

// Map the saved extraction issue to the exact, unique comparable and field.
const fieldCodes = {
  adjustedValue: "adjusted_price_discrepancy",
  netAdjustment: "net_adjustment_discrepancy",
  grossAdjustmentPct: "gross_adjustment_discrepancy",
  pricePerSqft: "price_per_sqft_discrepancy",
};

export function comparableDiscrepancies(result, compNumber, field) {
  const code = fieldCodes[field];
  const comps = result.salesComparison?.comps;
  const audit = result.extractionAudit || result.analysisAudit?.extraction;
  const issues = audit?.evidence?.issues;
  if (!code || !Number.isInteger(compNumber) || compNumber < 1 ||
      !Array.isArray(comps) || comps.filter(c => c.compNumber === compNumber).length !== 1 ||
      !Array.isArray(issues)) return [];
  const sourceComps = audit?.evidence?.comparables;
  if (Array.isArray(sourceComps) && sourceComps.filter(c => c.number === compNumber).length !== 1) return [];
  const matches = issues.filter(issue => issue.code === code && issue.comparable === compNumber);
  // Multiple matching source warnings may describe competing source cells;
  // leave those in the full evidence panel rather than picking a value.
  return matches.length === 1 ? matches : [];
}
