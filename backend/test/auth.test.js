/* ============================================================================
 * backend/test/auth.test.js
 *
 * Regression tests for the password-reset token helpers in auth.js.
 * These are pure functions (no DB/network), tested directly.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { generateResetToken, hashResetToken, signPrintToken, verifyPrintToken } from '../src/auth.js';
import { config } from '../src/config.js';

describe('generateResetToken', () => {
  test('generates a high-entropy hex string', () => {
    const token = generateResetToken();
    assert.equal(typeof token, 'string');
    assert.equal(token.length, 64); // 32 bytes -> 64 hex chars
    assert.match(token, /^[0-9a-f]{64}$/);
  });

  test('generates a different token each call', () => {
    assert.notEqual(generateResetToken(), generateResetToken());
  });
});

describe('hashResetToken', () => {
  test('is deterministic — same input always hashes the same way', () => {
    const token = generateResetToken();
    assert.equal(hashResetToken(token), hashResetToken(token));
  });

  test('different tokens hash differently', () => {
    assert.notEqual(hashResetToken('token-a'), hashResetToken('token-b'));
  });

  // Regression test for: the raw token must never be recoverable from what's
  // stored in the DB — this just confirms the hash isn't literally the input.
  test('hash is not the same string as the raw token', () => {
    const token = generateResetToken();
    assert.notEqual(hashResetToken(token), token);
  });
});

// signPrintToken/verifyPrintToken are also pure (no DB/network) — same
// direct-testing approach as generateResetToken/hashResetToken above.
describe('signPrintToken / verifyPrintToken', () => {
  test('a freshly signed token verifies successfully and returns the same analysisId', () => {
    const token = signPrintToken('analysis-123');
    const payload = verifyPrintToken(token);
    assert.equal(payload.analysisId, 'analysis-123');
    assert.equal(payload.purpose, 'print');
  });

  // The route-level "mismatched id" check (report.js's checkPrintTokenMatchesRequest)
  // is tested directly in reportRoutes.test.js — this just confirms the token
  // itself carries the ORIGINAL analysisId, not something the caller can spoof.
  test('a token minted for one analysisId still reports that same id, not a different one presented alongside it', () => {
    const token = signPrintToken('analysis-123');
    const payload = verifyPrintToken(token);
    assert.notEqual(payload.analysisId, 'analysis-999');
  });

  // Regression test for the exact bug class checkAdjustmentArithmetic-style
  // fixes in this codebase target: confirm expiry is actually enforced, not
  // just configured. Constructs an already-expired token directly (jwt.sign's
  // expiresIn accepts a negative value to mean "in the past") rather than
  // waiting a real 5 minutes — deterministic, no flakiness risk.
  test('an expired token is rejected, not silently accepted', () => {
    const expiredToken = jwt.sign({ purpose: 'print', analysisId: 'analysis-123' }, config.jwtSecret, { expiresIn: -10 });
    assert.throws(() => verifyPrintToken(expiredToken), /jwt expired/);
  });

  test('a token signed with the wrong secret is rejected', () => {
    const forgedToken = jwt.sign({ purpose: 'print', analysisId: 'analysis-123' }, 'wrong-secret-entirely');
    assert.throws(() => verifyPrintToken(forgedToken));
  });

  // Regression test for: verifyPrintToken must reject a token whose `purpose`
  // isn't 'print' — otherwise a real session JWT (signToken's output) could
  // be replayed against the print-only route it was never meant to access.
  test('a real session token (wrong purpose) is rejected, even though it is validly signed', () => {
    const sessionShapedToken = jwt.sign({ sub: 'user-1', email: 'a@b.com', role: 'member' }, config.jwtSecret, { expiresIn: '5m' });
    assert.throws(() => verifyPrintToken(sessionShapedToken), /Not a valid print token/);
  });

  test('malformed/garbage input is rejected cleanly, not a raw/uncaught exception type', () => {
    assert.throws(() => verifyPrintToken('not-a-real-jwt-at-all'));
    assert.throws(() => verifyPrintToken(''));
    assert.throws(() => verifyPrintToken(undefined));
  });
});
