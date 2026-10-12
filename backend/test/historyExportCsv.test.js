/* ============================================================================
 * backend/test/historyExportCsv.test.js
 *
 * Regression tests for the CSV-building helpers behind
 * GET /history/export-csv (history.js) — csvCell (RFC 4180 field escaping)
 * and csvRow (joining cells into one CSV line).
 *
 * SCOPE NOTE: the route itself (which calls listUserHistory, a real DB
 * query) is not tested here — same DB-independence boundary already
 * established elsewhere in this suite (see billing.test.js). The route's
 * actual output was verified live against real data instead: uploaded the
 * public SF1 UAD fixture 3x under a synthetic test account, downloaded the
 * real CSV, and parsed it with Python's csv module to confirm it's valid
 * RFC 4180 (no ragged rows, comma-containing totals values stay in one
 * cell) — the same thing a spreadsheet app's importer does internally.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, csvRow } from '../src/routes/history.js';

describe('csvCell', () => {
  test('plain values pass through unquoted', () => {
    assert.equal(csvCell('approve'), 'approve');
    assert.equal(csvCell(17), '17');
  });

  test('null/undefined become an empty cell, not the string "null"/"undefined"', () => {
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
  });

  test('a value containing a comma is wrapped in quotes', () => {
    assert.equal(csvCell('Approved: 3, Review: 0'), '"Approved: 3, Review: 0"');
  });

  test('a value containing a double quote is wrapped and the quote is doubled', () => {
    assert.equal(csvCell('123 "Main" St'), '"123 ""Main"" St"');
  });

  test('a value containing a newline is wrapped in quotes', () => {
    assert.equal(csvCell('line one\nline two'), '"line one\nline two"');
  });

  test('zero is a real value, not treated as falsy/empty', () => {
    assert.equal(csvCell(0), '0');
  });
});

describe('csvRow', () => {
  test('joins cells with commas and ends with a CRLF line terminator', () => {
    assert.equal(csvRow(['a', 'b', 'c']), 'a,b,c\r\n');
  });

  test('an empty array produces just the line terminator — the blank-row separator before TOTALS', () => {
    assert.equal(csvRow([]), '\r\n');
  });

  test('a mix of plain and comma-containing values only quotes the ones that need it', () => {
    assert.equal(csvRow(['Total Analyses', 3]), 'Total Analyses,3\r\n');
    assert.equal(
      csvRow(['Count by Recommendation', 'Approved: 3, Review: 0, Reject: 0']),
      'Count by Recommendation,"Approved: 3, Review: 0, Reject: 0"\r\n'
    );
  });
});

test('neutralizes spreadsheet formulas in user-controlled text but preserves numeric values', () => {
  for (const input of ['=1+1', '+SUM(A1)', '-1+2', '@SUM(A1)', '  =1+1', '\t=1+1']) {
    assert.equal(csvCell(input), "'" + input);
  }
  assert.equal(csvCell(-17), '-17');
  assert.equal(csvCell('123 Main St'), '123 Main St');
});
