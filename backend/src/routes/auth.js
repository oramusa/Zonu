import { Router } from 'express';
import { hashPassword, verifyPassword, signToken, verifyToken, requireAuth, generateResetToken, hashResetToken } from '../auth.js';
import { validatePasswordStrength } from '../passwordPolicy.js';
import { authLimiter, signupLimiter, passwordResetLimiter } from '../middleware/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { config } from '../config.js';
import { setSessionCookie, clearSessionCookie } from '../sessionCookie.js';
import { hasVerifiedEmail, createEmailVerification, consumeEmailVerification } from '../emailVerification.js';
import { passwordResetEmailConfigured, sendPasswordResetEmail, sendVerificationEmail } from '../authEmail.js';
import {
  pool, createUser, findUserByEmail, findUserById, createIndividualAccountForUser,
  upgradeToTeamPlan, recordEnterpriseLead,
  createPasswordReset, findValidPasswordReset, resetPasswordWithToken,
  invalidateOtherPasswordResets, revokeToken,
} from '../db.js';

export const authRouter = Router();

const isValidEmail = (e) => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

authRouter.post('/auth/signup', signupLimiter, async (req, res, next) => {
  try {
    const { email, password, orgName, plan, termsAccepted } = req.body;
    if (!email || !isValidEmail(email)) return res.status(400).json({ error: 'Valid email is required' });
    const strength = validatePasswordStrength(password, { email });
    if (!strength.valid) return res.status(400).json({ error: strength.error });
    // Checked server-side, not just via the frontend checkbox — someone
    // could call this API directly. terms_accepted_at is a compliance/
    // proof-of-acceptance record (see schema.sql), not just a UI gate.
    if (termsAccepted !== true) return res.status(400).json({ error: 'You must accept the Terms of Service to create an account.' });

    const existing = await findUserByEmail(email);
    if (existing) return res.status(409).json({ error: 'An account with this email already exists' });

    const passwordHash = await hashPassword(password);
    const user = await createUser({ email, passwordHash, orgName, termsAccepted });
    await createIndividualAccountForUser(user.id);

    var requestedEnterprise = false;
    if (plan === 'team') {
      try {
        await upgradeToTeamPlan(user.id, 5);
      } catch (upgradeErr) {
        console.error('Auto-upgrade to Team plan failed for', email, upgradeErr.message);
      }
    } else if (plan === 'enterprise') {
      requestedEnterprise = true;
      try {
        await recordEnterpriseLead(user.id, email);
      } catch (leadErr) {
        console.error('Could not record enterprise lead for', email, leadErr.message);
      }
    }

    const token = signToken(user);
    setSessionCookie(res, token, verifyToken(token).exp);

    res.status(201).json({
      user: { id: user.id, email: user.email, orgName: user.org_name, role: user.role, emailVerified: hasVerifiedEmail(user) },
      requestedEnterprise,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!isValidEmail(email) || typeof password !== 'string' || !password || Buffer.byteLength(password) > 72) return res.status(400).json({ error: 'Email and password are required' });

    const user = await findUserByEmail(email);
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

    const token = signToken(user);
    setSessionCookie(res, token, verifyToken(token).exp);
    res.json({ user: { id: user.id, email: user.email, orgName: user.org_name, role: user.role, emailVerified: hasVerifiedEmail(user) } });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/auth/me', requireAuth, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ user: { id: req.user.id, email: req.user.email, orgName: req.user.org_name, role: req.user.role, emailVerified: hasVerifiedEmail(req.user) } });
}));

authRouter.post('/auth/request-email-verification', requireAuth, passwordResetLimiter, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (hasVerifiedEmail(req.user)) return res.json({ message: 'Your email is already verified.' });
  if (!passwordResetEmailConfigured()) return res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again later.' });
  const token = generateResetToken();
  const hash = hashResetToken(token);
  const email = await createEmailVerification(req.user.id, hash, new Date(Date.now() + 60 * 60 * 1000));
  const link = new URL('/verify-email', config.frontendUrl);
  link.hash = `token=${token}`;
  try { await sendVerificationEmail(email, link.toString()); }
  catch {
    // No credentials or provider bodies in logs/responses; don't retain a
    // usable link after an unsuccessful delivery attempt.
    await pool.query('UPDATE email_verifications SET used_at = now() WHERE token_hash = $1', [hash]);
    return res.status(503).json({ error: 'Could not send verification email. Please try again later.' });
  }
  res.json({ message: 'A verification link has been sent to your account email.' });
}));

authRouter.post('/auth/verify-email', requireAuth, passwordResetLimiter, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const token = req.body?.token;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) ||
      !await consumeEmailVerification(req.user.id, hashResetToken(token))) {
    return res.status(400).json({ error: 'This verification link is invalid or expired. Sign in to the account that requested it, or request a new link.' });
  }
  res.json({ message: 'Your email has been verified.', emailVerified: true });
}));

// POST /api/auth/logout — revokes the presented token's jti so it's rejected
// by requireAuth immediately, rather than staying valid until its natural
// 7-day expiry. Tokens issued before the jti claim existed have none to
// revoke — logout for those is client-side-only (discarding the token),
// same as before this endpoint existed.
authRouter.post('/auth/logout', (req, res, next) => {
  // Clear the browser cookie even when the session is expired or already revoked.
  clearSessionCookie(res);
  next();
}, requireAuth, async (req, res, next) => {
  try {
    const { jti, exp } = req.tokenPayload || {};
    if (jti && exp) {
      await revokeToken(jti, req.user.id, new Date(exp * 1000));
    }
    res.json({ message: 'Logged out successfully' });
  } catch (err) {
    next(err);
  }
});

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const GENERIC_FORGOT_MESSAGE = 'If an account exists for that email, a password reset link has been sent.';

// POST /api/auth/forgot-password { email }
// Always returns the same generic message whether or not the email exists —
// otherwise this endpoint becomes a way to enumerate registered accounts by
// email address just from the response differing.
authRouter.post('/auth/forgot-password', passwordResetLimiter, async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email || !isValidEmail(email)) return res.status(400).json({ error: 'Valid email is required' });
    res.set('Cache-Control', 'no-store');
    // Same availability response for every email, with no reset credentials
    // created or exposed when the sending service has not been configured.
    if (!passwordResetEmailConfigured()) {
      return res.status(503).json({ error: 'Password reset is temporarily unavailable. Please try again later.' });
    }

    const user = await findUserByEmail(email);
    if (user) {
      // A new request invalidates any earlier unused link for this user —
      // only the most recently requested link should ever work.
      await invalidateOtherPasswordResets(user.id);

      const rawToken = generateResetToken();
      const tokenHash = hashResetToken(rawToken);
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
      await createPasswordReset(user.id, tokenHash, expiresAt);

      // URL fragments are not sent to web servers or in Referer headers.
      const resetUrl = new URL('/reset-password', config.frontendUrl);
      resetUrl.hash = `token=${rawToken}`;
      const resetLink = resetUrl.toString();

      try {
        await sendPasswordResetEmail(user.email, resetLink);
      } catch {
        // Avoid exposing the provider's error/message body or account existence.
        console.error('Password reset email delivery failed. Check email service configuration.');
      }
      return res.json({ message: GENERIC_FORGOT_MESSAGE });
    }

    // Same response body for unknown addresses. Delivery is asynchronous from
    // the user's perspective; the provider's timing is not an account check.
    res.json({ message: GENERIC_FORGOT_MESSAGE });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/reset-password { token, newPassword }
authRouter.post('/auth/reset-password', passwordResetLimiter, async (req, res, next) => {
  try {
    const { token, newPassword } = req.body;
    res.set('Cache-Control', 'no-store');
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
      return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
    }

    const tokenHash = hashResetToken(token);
    const resetRow = await findValidPasswordReset(tokenHash);
    if (!resetRow) return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });

    const resetUser = await findUserById(resetRow.user_id);
    const strength = validatePasswordStrength(newPassword, { email: resetUser && resetUser.email });
    if (!strength.valid) return res.status(400).json({ error: strength.error });

    const passwordHash = await hashPassword(newPassword);
    const changed = await resetPasswordWithToken(tokenHash, passwordHash);
    if (!changed) return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
    clearSessionCookie(res);

    res.json({ message: 'Password has been reset. You can now log in with your new password.' });
  } catch (err) {
    next(err);
  }
});
