/* ============================================================================
 * backend/test/passwordPolicy.test.js
 *
 * Regression tests for password strength validation, shared by signup and
 * reset-password.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { validatePasswordStrength } from '../src/passwordPolicy.js';

describe('validatePasswordStrength', () => {
  test('accepts a strong password', () => {
    assert.equal(validatePasswordStrength('Tr0ub4dor&Zebra').valid, true);
  });

  test('rejects missing/empty password', () => {
    assert.equal(validatePasswordStrength('').valid, false);
    assert.equal(validatePasswordStrength(null).valid, false);
    assert.equal(validatePasswordStrength(undefined).valid, false);
  });

  test('rejects passwords under the minimum length', () => {
    const result = validatePasswordStrength('Ab1!Ab1!Ab1'); // 11 chars
    assert.equal(result.valid, false);
    assert.match(result.error, /at least 12 characters/);
  });

  // Regression test for: bcrypt silently truncates input past 72 bytes, so
  // without an upper bound, a password's characters beyond that point
  // wouldn't actually be enforced — accepting it unbounded looks stricter
  // but is actually weaker than a clear length cap.
  test('rejects passwords over the 72-byte bcrypt limit', () => {
    const tooLong = 'Aa1!'.repeat(20); // 80 chars
    const result = validatePasswordStrength(tooLong);
    assert.equal(result.valid, false);
    assert.match(result.error, /72 characters or fewer/);
  });

  test('accepts a password at exactly the max length', () => {
    const exact72 = 'Aa1!'.repeat(18); // exactly 72 chars
    assert.equal(validatePasswordStrength(exact72).valid, true);
  });

  test('rejects passwords with fewer than 3 character classes', () => {
    // all lowercase, no digits/upper/symbols — only 1 class
    const result = validatePasswordStrength('onlylowercaseletters');
    assert.equal(result.valid, false);
    assert.match(result.error, /at least 3 of/);
  });

  test('accepts a password with exactly 3 of 4 classes', () => {
    // lowercase + uppercase + digits, no symbols
    assert.equal(validatePasswordStrength('AbcdefghNumber12').valid, true);
  });

  test('rejects a known common password even if it would otherwise pass length/class checks', () => {
    const result = validatePasswordStrength('Iloveyou1234');
    assert.equal(result.valid, false);
    assert.match(result.error, /too common/);
  });

  test('rejects a password containing the user email local-part', () => {
    const result = validatePasswordStrength('johnsmith$Pass1', { email: 'johnsmith@bank.com' });
    assert.equal(result.valid, false);
    assert.match(result.error, /must not contain your email/);
  });

  test('does not falsely reject on a short/generic email local-part', () => {
    // local-part shorter than 4 chars shouldn't trigger the containment check
    // (too easy to false-positive on short common substrings)
    const result = validatePasswordStrength('Ab1!Ab1!Ab1!Ab', { email: 'ab@bank.com' });
    assert.equal(result.valid, true);
  });
});
