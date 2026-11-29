import { reconcileFields } from './fieldReconciliation.js';
import { reviewPdfExtraction } from './pdfExtractionValidation.js';
import { computeScore, buildBiasAnalysis } from './scoring.js';

// Shared by the worker, Batch API poller and validation harness. A valid JSON
// object is not proof of correct extraction. All checks precede score generation.
export function finalizePdfAnalysis(parsed, { sourceEvidence } = {}) {
  // Model-supplied reconciliation objects never establish agreement.
  delete parsed.fieldReconciliation;
  const reconciliationIssues = [];
  if (sourceEvidence) {
    parsed.fieldReconciliation = reconcileFields(sourceEvidence, parsed);
    reconciliationIssues.push(...parsed.fieldReconciliation.fields.filter(f => f.status !== 'VERIFIED').map(f => `${f.field}: ${f.status} — ${f.reason}`));
  }
  parsed._pdfValidation = reviewPdfExtraction(parsed);
  const scoreDetail = computeScore(parsed, { validationIssues: [...(parsed._pdfValidation.issues || []), ...reconciliationIssues] });
  parsed.assessment = scoreDetail.assessment;
  parsed.qualityScore = scoreDetail.score;
  parsed.recommendation = scoreDetail.recommendation;
  parsed._scoreDetail = scoreDetail;
  parsed.qualitySummary = scoreDetail.scoreExplanation;
  parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);
  // Never display model-written numeric assertions. The same engine supplies
  // Compare Homes, the Flags tab and exported reports; scoring weights unchanged.
  parsed.flags = scoreDetail.flags.map(flag => ({ ...flag,
    category: flag.comp ? `Comp #${flag.comp}: ${flag.field}` : flag.field,
  }));
  // Only flag an explicit cooling contradiction, not arbitrary differences in
  // wording between narratives and packed grid codes. Keep both inputs intact.
  const improvements = parsed.siteAndImprovements?.heatingCooling;
  const grid = parsed.salesComparison?.subjectHeatingCooling;
  const cooling = value => {
    const text = String(value || '');
    if (/\bno\s*air\b/i.test(text)) return 'none';
    if (/central\s*air|\bc\.?\s*air\b|air\s*conditioning/i.test(text)) return 'central';
    return null;
  };
  if (cooling(improvements) && cooling(grid) && cooling(improvements) !== cooling(grid)) {
    parsed.flags.push({ severity: 'medium', category: 'Subject source conflict: Heating/Cooling',
      fieldKey: 'subjectHeatingCoolingConflict', comp: null, points: 0, source: 'pdf-source-conflict',
      improvementsValue: improvements, gridValue: grid,
      message: `Extracted source sections disagree: Improvements "${improvements}"; subject comparison grid "${grid}". The grid is used for comparable comparisons. Verify both cells in the original PDF; neither value was overwritten. This source-review note adds no scoring points.` });
    parsed.qualitySummary += ' Extracted subject cooling values conflict between Improvements and the comparison grid; review the source-conflict note. No extra scoring points were added for this note.';
  }
  // Preserve the existing active/pending-listing review rule using extracted
  // status rather than free-form model reasoning. Display-only, no new weight.
  for (const comp of (Array.isArray(parsed.salesComparison?.comps) ? parsed.salesComparison.comps : [])) {
    if (/\b(active|pending|listing)\b/i.test(String(comp.dateOfSale || ''))) {
      parsed.flags.push({ severity: 'high', category: `Comp #${comp.compNumber}: Listing status`,
        message: 'The extracted sale status is active/pending/listing. Verify its treatment separately from closed sales in the source appraisal.',
        fieldKey: 'listingStatus', comp: comp.compNumber, source: 'extracted-sale-status' });
    }
  }
  return parsed;
}
