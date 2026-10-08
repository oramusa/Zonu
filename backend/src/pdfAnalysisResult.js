import { validatePdfExtraction } from './pdfExtractionValidation.js';
import { computeScore, buildBiasAnalysis } from './scoring.js';

// Shared by the worker, Batch API poller and validation harness. A valid JSON
// object is not proof of correct extraction. All checks precede score generation.
export function finalizePdfAnalysis(parsed) {
  parsed._pdfValidation = validatePdfExtraction(parsed);
  const scoreDetail = computeScore(parsed);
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
  // Preserve the existing active/pending-listing review rule using extracted
  // status rather than free-form model reasoning. Display-only, no new weight.
  for (const comp of parsed.salesComparison.comps) {
    if (/\b(active|pending|listing)\b/i.test(String(comp.dateOfSale || ''))) {
      parsed.flags.push({ severity: 'high', category: `Comp #${comp.compNumber}: Listing status`,
        message: 'The extracted sale status is active/pending/listing. Verify its treatment separately from closed sales in the source appraisal.',
        fieldKey: 'listingStatus', comp: comp.compNumber, source: 'extracted-sale-status' });
    }
  }
  return parsed;
}
