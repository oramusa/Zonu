/* ============================================================================
 * backend/src/pdfValidation.js
 *
 * Lightweight pre-upload PDF validation, shared by the single-upload
 * (routes/analyze.js) and bulk-upload (routes/bulk.js) paths. Catches files
 * that aren't really PDFs before an API call or queue slot (or, for bulk
 * invoiced accounts, real prepaid credit) is spent on them.
 *
 * Deliberately minimal: this checks the file SIGNATURE only (the %PDF- magic
 * bytes), not whether the PDF is well-formed, unencrypted, or actually a
 * 1004 appraisal form — those checks need either a PDF-parsing library or an
 * API call and are a separate, larger scope decision.
 * ============================================================================ */

const PDF_MAGIC_BYTES = '%PDF-';

/**
 * isValidPdfBuffer — true if the buffer's first bytes match the PDF file
 * signature. mimetype/file-extension checks are trivially spoofable (a
 * renamed .txt file can claim application/pdf); this checks actual content.
 */
export function isValidPdfBuffer(buffer) {
  if (!buffer || buffer.length < PDF_MAGIC_BYTES.length) return false;
  return buffer.subarray(0, PDF_MAGIC_BYTES.length).toString('latin1') === PDF_MAGIC_BYTES;
}
