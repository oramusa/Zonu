/* ============================================================================
 * backend/src/passwordPolicy.js
 *
 * Password strength validation, shared by signup and reset-password.
 *
 * Rules (deliberately NOT the old-style "must contain a special character"
 * checklist alone — length + character diversity + blocklist, per current
 * NIST 800-63B-influenced practice, while still satisfying the character-
 * diversity expectation most security checklists/auditors look for):
 *   - 12-72 characters. The 72 max isn't arbitrary: bcrypt silently
 *     truncates any input past 72 BYTES and hashes only that prefix. Without
 *     this cap, two different passwords sharing the same first 72 bytes
 *     would hash identically and both would "work" — accepting an unbounded
 *     length would look stricter while actually being silently unenforced
 *     past that point.
 *   - at least 3 of the 4 character classes (lowercase, uppercase, digit,
 *     symbol) — a compromise: not full composition rules for every class
 *     (which push users toward predictable patterns like "Password1!"),
 *     but enough diversity that a password isn't just a common word.
 *   - not one of a small set of extremely common passwords.
 *   - does not contain the user's own email local-part (case-insensitive)
 *     — stops the trivially guessable "password = my own email".
 * ============================================================================ */

const MIN_LENGTH = 12;
const MAX_LENGTH_BYTES = 72; // bcrypt's hard limit — see note above

// A short, well-known set — not trying to replicate a full breached-password
// database (that would need an external service/API), just blocking the
// handful of passwords that show up at the top of every breach-list study.
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '123456789012', 'qwertyuiop123',
  'letmein12345', 'welcome12345', 'admin1234567', 'iloveyou1234',
  'password1234', '123456789012345', 'qwertyuiopasdf',
]);

/**
 * validatePasswordStrength — returns { valid: true } or { valid: false, error }.
 * `email`, if provided, is used to reject passwords containing the user's
 * own email local-part.
 */
export function validatePasswordStrength(password, { email } = {}) {
  if (!password || typeof password !== 'string') {
    return { valid: false, error: 'Password is required.' };
  }
  if (password.length < MIN_LENGTH) {
    return { valid: false, error: `Password must be at least ${MIN_LENGTH} characters.` };
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_LENGTH_BYTES) {
    return { valid: false, error: `Password must be ${MAX_LENGTH_BYTES} characters or fewer.` };
  }

  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSymbol = /[^a-zA-Z0-9]/.test(password);
  const classesPresent = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (classesPresent < 3) {
    return { valid: false, error: 'Password must include at least 3 of: lowercase letters, uppercase letters, numbers, and symbols.' };
  }

  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return { valid: false, error: 'This password is too common. Please choose a less predictable one.' };
  }

  if (email) {
    const localPart = email.split('@')[0].toLowerCase();
    if (localPart.length >= 4 && password.toLowerCase().includes(localPart)) {
      return { valid: false, error: 'Password must not contain your email address.' };
    }
  }

  return { valid: true };
}
