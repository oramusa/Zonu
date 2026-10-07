// backend/src/middleware/rateLimit.js
//
// No rate limiting existed anywhere in this backend before this file —
// auth endpoints (login/signup/password reset) and the AI-calling routes
// had no request throttling in front of them at all.

import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

// Strict limit for sensitive auth endpoints (login/signup) — protects
// against credential-stuffing/brute-force attempts against a single IP.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // max 10 attempts per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in 15 minutes.' },
  // Resets the counter on a successful request — makes sense for login,
  // where a normal user's occasional typo shouldn't count against them
  // once they get the password right.
  skipSuccessfulRequests: true,
});

// Count successful registrations too, so creating accounts cannot bypass throttling.
export const signupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again in 15 minutes.' },
});

// Looser but still bounded limit for routes that call the Anthropic API
// (routes/analyze.js, routes/bulk.js's PDF/Batch-API path) — protects
// against runaway API spend from a single account, not just abuse.
// Keyed by user id, not IP: requireAuth runs BEFORE aiLimiter on these
// routes specifically (see route definitions), so req.user is always
// populated by the time this fires — the IP fallback below only matters
// if that ordering is ever broken on some future route.
export const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 50, // 50 requests per hour — tune against real usage patterns
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Rate limit exceeded for AI-powered endpoints.' },
  // Real bug found 2026-07-16, fixed here: a raw `req.ip` fallback throws
  // express-rate-limit v8's ERR_ERL_KEY_GEN_IPV6 validation error at startup
  // — different string representations of the same IPv6 address (or
  // different addresses within a user's /64 subnet) would otherwise count
  // against separate buckets, letting an IPv6 client bypass the limit by
  // varying which representation/address it connects from. ipKeyGenerator
  // normalizes to a fixed subnet prefix for IPv6 (falls through to the raw
  // address for IPv4), exactly the case express-rate-limit's own validator
  // is checking for.
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip),
});

// Separate from authLimiter because the risk profile differs — forgot-
// password is enumerable/spammable (repeated requests can be used to spam
// an inbox or probe which emails are registered) and reset-password can be
// used to brute-force a guessed token, neither of which is quite the same
// shape as a login brute-force attempt.
export const passwordResetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many password reset requests. Please try again later.' },
});
