/* ============================================================================
 * Email + password auth using bcrypt (hashing) + JWT (stateless session tokens).
 * Frontend stores the JWT (e.g. in memory or an httpOnly cookie set by this
 * server) and sends it as: Authorization: Bearer <token>
 * ============================================================================ */
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { config } from './config.js';
import { findUserById } from './db.js';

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
    { sub: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

export function verifyToken(token) {
  return jwt.verify(token, config.jwtSecret); // throws if invalid/expired
}

// Express middleware: requires a valid Bearer token, populates req.user.
// Apply this to any route that needs a logged-in user (analyze, history, etc).
export async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'Missing or invalid Authorization header' });

    const payload = verifyToken(token);
    const user = await findUserById(payload.sub);
    if (!user) return res.status(401).json({ error: 'User no longer exists' });

    req.user = user; // { id, email, org_name, role, created_at }
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}
