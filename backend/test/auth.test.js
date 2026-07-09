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
import { generateResetToken, hashResetToken } from '../src/auth.js';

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
