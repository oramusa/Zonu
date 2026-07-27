/* ============================================================================
 * backend/test/reportRoutes.test.js
 *
 * Regression tests for the PDF report export feature's route-level guard
 * logic — checkExportAllowed (history.js's POST /history/:id/export) and
 * checkPrintTokenMatchesRequest (report.js's GET /report/:id/print-data).
 *
 * Both are pure functions taking already-fetched data (a row object, a
 * verified token payload) rather than fetching it themselves — extracted
 * from their route handlers specifically so this logic is testable without a
 * live DB connection. This backend's entire test suite runs with zero DB
 * dependency (no test file anywhere touches db.js/pool) — these tests
 * preserve that convention rather than requiring Postgres to run `npm test`.
 * The DB-touching parts of these routes (getAnalysis itself) are Postgres
 * wiring, not business logic, and aren't re-tested here.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkExportAllowed } from '../src/routes/history.js';
import { checkPrintTokenMatchesRequest } from '../src/routes/report.js';

describe('checkExportAllowed (POST /history/:id/export ownership/status guard)', () => {
  test('legitimate owner, done status -> allowed', () => {
    const row = { id: 'a1', user_id: 'user-1', status: 'done' };
    assert.deepEqual(checkExportAllowed(row, 'user-1'), { allowed: true });
  });

  test('non-owner requesting export on someone else\'s analysis -> 403, not allowed', () => {
    const row = { id: 'a1', user_id: 'user-1', status: 'done' };
    const result = checkExportAllowed(row, 'user-2');
    assert.equal(result.allowed, false);
    assert.equal(result.status, 403);
    assert.equal(result.error, 'Not your analysis');
  });

  test('analysis still pending -> 400, not allowed (checked before status matters whether owner or not)', () => {
    const row = { id: 'a1', user_id: 'user-1', status: 'pending' };
    const result = checkExportAllowed(row, 'user-1');
    assert.equal(result.allowed, false);
    assert.equal(result.status, 400);
    assert.equal(result.error, 'This analysis has not finished processing yet.');
  });

  test('analysis errored out -> 400, not allowed', () => {
    const row = { id: 'a1', user_id: 'user-1', status: 'error' };
    const result = checkExportAllowed(row, 'user-1');
    assert.equal(result.allowed, false);
    assert.equal(result.status, 400);
  });

  test('analysis not found (row is null, e.g. getAnalysis found nothing) -> 404, not allowed', () => {
    const result = checkExportAllowed(null, 'user-1');
    assert.equal(result.allowed, false);
    assert.equal(result.status, 404);
    assert.equal(result.error, 'Not found');
  });

  // Ordering regression test: not-found must win over ownership/status checks
  // (there's no row to check ownership/status against) — locks in the actual
  // guard order (null check first) rather than assuming it.
  test('not-found takes priority over any other guard when row is null', () => {
    const result = checkExportAllowed(null, 'user-1');
    assert.equal(result.status, 404);
  });
});

describe('checkPrintTokenMatchesRequest (GET /report/:id/print-data id-matching guard)', () => {
  test('token analysisId matches the requested :id -> true', () => {
    assert.equal(checkPrintTokenMatchesRequest({ analysisId: 'a1' }, 'a1'), true);
  });

  test('token analysisId does not match the requested :id -> false', () => {
    assert.equal(checkPrintTokenMatchesRequest({ analysisId: 'a1' }, 'a2'), false);
  });

  test('is a strict comparison, not a loose/type-coerced one', () => {
    // Regression guard: analysis ids are UUID strings in this app (see
    // schema.sql), but this locks in that a numeric-vs-string mismatch is
    // never silently treated as a match if that ever changed.
    assert.equal(checkPrintTokenMatchesRequest({ analysisId: '1' }, 1), false);
  });
});
