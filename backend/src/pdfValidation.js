/* ============================================================================
 * backend/src/pdfValidation.js
 *
 * Lightweight pre-upload file-signature validation, shared across upload
 * paths: isValidPdfBuffer (routes/analyze.js, routes/bulk.js) and
 * isValidZipBuffer (routes/uad.js). Catches files that aren't really what
 * they claim to be before an API call or queue slot (or, for bulk invoiced
 * accounts, real prepaid credit) is spent on them.
 *
 * Deliberately minimal: these check the file SIGNATURE only (magic bytes),
 * not whether the file is well-formed, unencrypted, or actually contains
 * what we expect (a 1004 appraisal form / a valid UAD delivery ZIP) — those
 * checks need real parsing and are a separate, larger scope decision.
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

// ZIP local file header signature "PK\x03\x04" — used for UAD 3.6 delivery
// ZIPs (routes/uad.js) and could also cover bulk.js's zip-of-PDFs upload if
// that's ever hardened the same way. Same rationale as isValidPdfBuffer:
// mimetype/extension are client-supplied and trivially spoofable.
const ZIP_MAGIC_BYTES = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

export function isValidZipBuffer(buffer) {
  if (!buffer || buffer.length < ZIP_MAGIC_BYTES.length) return false;
  return buffer.subarray(0, ZIP_MAGIC_BYTES.length).equals(ZIP_MAGIC_BYTES);
}
