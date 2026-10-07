/* ============================================================================
 * Email + password auth using bcrypt (hashing) + JWT (stateless session tokens).
 * Browser sessions use an HttpOnly cookie. Bearer tokens remain supported
 * for non-browser API clients and undergo the same revocation/version checks.
 * ============================================================================ */
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from './config.js';
import { findUserById, isTokenRevoked } from './db.js';
import { readSessionCookie } from './sessionCookie.js';

export async function hashPassword(plain) {
  return bcrypt.hash(plain, config.bcryptRounds);
}

export async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// Password reset tokens are high-entropy random values, not user-chosen
// secrets — bcrypt's deliberately slow hashing is for defending against
// dictionary/brute-force attacks on low-entropy passwords, which doesn't
// apply here. sha256 is the standard choice for hashing lookup tokens like
// this: fast (needed since every reset-password request looks one up) and
// still one-way, so a stolen DB dump can't be turned back into working
// reset links.
export function generateResetToken() {
  return crypto.randomBytes(32).toString('hex');
}

export function hashResetToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, jti: crypto.randomUUID(), authVersion: user.auth_version ?? 0 },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, config.jwtSecret); // throws if invalid/expired
}

// Print tokens let the headless Puppeteer browser (used for PDF report
// export — see reportExport.js) view exactly one report's print-only route
// without a normal login session. Puppeteer's browser context has no access
// to the user's localStorage/JWT, so it can't send a normal Authorization
// header — this is a separate, narrowly-scoped credential instead: valid
// for ONE analysis id only, expires in 5 minutes, and carries a distinct
// `purpose` claim so it can never be mistaken for (or reused as) a real
// session token even if it leaked.
export function signPrintToken(analysisId) {
  return jwt.sign({ purpose: 'print', analysisId }, config.jwtSecret, { expiresIn: '5m' });
}

export function verifyPrintToken(token) {
  const payload = jwt.verify(token, config.jwtSecret); // throws if invalid/expired
  if (payload.purpose !== 'print') throw new Error('Not a valid print token.');
  return payload;
}

// Express middleware: requires a valid session cookie or Bearer token.
// Apply this to any route that needs a logged-in user (analyze, history, etc).
export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = readSessionCookie(req) || (header.startsWith('Bearer ') ? header.slice(7) : null);
    if (!token) return res.status(401).json({ error: 'Please log in.' });

    const payload = verifyToken(token);
    if (payload.purpose || !payload.sub) return res.status(401).json({ error: 'Invalid session token.' });
    if (payload.jti && (await isTokenRevoked(payload.jti))) {
      return res.status(401).json({ error: 'This session has been revoked. Please log in again.' });
    }
    const user = await findUserById(payload.sub);
    if (!user) return res.status(401).json({ error: 'User no longer exists' });
    if ((payload.authVersion ?? 0) !== user.auth_version) {
      return res.status(401).json({ error: 'Your password has changed. Please log in again.' });
    }

    req.user = user; // { id, email, org_name, role, created_at }
    req.tokenPayload = payload; // raw JWT claims (jti, exp, sub) — for logout/revocation
    next();
  } catch (err) {
    // Real bug found 2026-07-16: this used to swallow EVERY error into the
    // same generic "Invalid or expired token" message with zero logging —
    // including genuine infra failures (isTokenRevoked/findUserById DB
    // errors), not just routine expired/malformed-JWT cases. That silently
    // masked a live incident (the revoked_tokens table was missing from
    // this DB entirely) as an ordinary auth failure — every authenticated
    // request in the app failed with no trace of why. jsonwebtoken's own
    // errors (JsonWebTokenError/TokenExpiredError/NotBeforeError, all named
    // consistently by that library) are expected/routine and stay quiet;
    // anything else is unexpected and gets logged loudly.
    if (err.name !== 'JsonWebTokenError' && err.name !== 'TokenExpiredError' && err.name !== 'NotBeforeError') {
      console.error('requireAuth: unexpected error (not a routine invalid/expired token):', err);
    }
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
