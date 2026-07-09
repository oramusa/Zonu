/* ============================================================================
 * backend/test/pdfValidation.test.js
 *
 * Regression tests for isValidPdfBuffer, shared by the single-upload
 * (routes/analyze.js) and bulk-upload (routes/bulk.js) pre-upload validation.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isValidPdfBuffer } from '../src/pdfValidation.js';

describe('isValidPdfBuffer', () => {
  test('accepts a buffer starting with the PDF magic bytes', () => {
    assert.ok(isValidPdfBuffer(Buffer.from('%PDF-1.4\n%rest of a real pdf...')));
  });

  // Regression test for: mimetype/extension checks alone are spoofable —
  // a renamed .txt file claiming application/pdf would previously pass
  // straight through to the API queue (single-upload) or count toward
  // billed bulk credits (bulk-upload) before failing later, more expensively.
  test('rejects a plain text file even with no other signal it is wrong', () => {
    assert.equal(isValidPdfBuffer(Buffer.from('This is not a real PDF file, just text.')), false);
  });

  test('rejects an empty buffer', () => {
    assert.equal(isValidPdfBuffer(Buffer.alloc(0)), false);
  });

  test('rejects null/undefined without throwing', () => {
    assert.equal(isValidPdfBuffer(null), false);
    assert.equal(isValidPdfBuffer(undefined), false);
  });

  test('rejects a buffer shorter than the magic bytes themselves', () => {
    assert.equal(isValidPdfBuffer(Buffer.from('%PD')), false);
  });

  test('rejects an image file (PNG signature)', () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(isValidPdfBuffer(pngHeader), false);
  });
});
