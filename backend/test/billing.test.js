/* ============================================================================
 * backend/test/billing.test.js
 *
 * Regression tests for the pure, DB-independent parts of the usage-based
 * billing feature (db.js's checkAndConsumeUpload/InsufficientUploadCapacityError).
 *
 * SCOPE NOTE: checkAndConsumeUpload itself (the SELECT...FOR UPDATE /
 * monthly-pool-then-credits transactional logic) is NOT unit-tested here —
 * it requires a real Postgres connection to test meaningfully, and this
 * backend's entire test suite runs with zero DB dependency (same limitation
 * debitCredits/addCredits already have — neither has any test coverage
 * either, confirmed via grep before writing this file). Adding the suite's
 * first DB-dependent test is a real infrastructure decision, not something
 * to do silently as a side effect of this feature — flagged, not solved,
 * here. checkAndConsumeUpload's row-locking/refund behavior was instead
 * verified live (see the boot-test curl checks run during implementation).
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { InsufficientUploadCapacityError, OVERAGE_CREDIT_COST_CENTS } from '../src/db.js';

describe('InsufficientUploadCapacityError', () => {
  test('is a real Error subclass, not a plain object', () => {
    const err = new InsufficientUploadCapacityError('no capacity left');
    assert.ok(err instanceof Error);
    assert.ok(err instanceof InsufficientUploadCapacityError);
  });

  test('carries a distinct name so route handlers can branch on instanceof without string-matching the message', () => {
    const err = new InsufficientUploadCapacityError('no capacity left');
    assert.equal(err.name, 'InsufficientUploadCapacityError');
  });

  test('preserves the message passed to it', () => {
    const err = new InsufficientUploadCapacityError('0/5 used, $0.00 balance');
    assert.equal(err.message, '0/5 used, $0.00 balance');
  });

  // Regression guard for the exact bug class this error type exists to
  // prevent: a generic Error thrown from the same code path must NOT be
  // mistaken for this one by a route handler's instanceof check.
  test('a plain Error is not mistaken for this type', () => {
    const genericErr = new Error('Account not found.');
    assert.equal(genericErr instanceof InsufficientUploadCapacityError, false);
  });
});

describe('OVERAGE_CREDIT_COST_CENTS', () => {
  test('is $6.00/credit, matching the pricing decision', () => {
    assert.equal(OVERAGE_CREDIT_COST_CENTS, 600);
  });
});
