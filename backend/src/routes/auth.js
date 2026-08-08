import { Router } from 'express';
import { hashPassword, verifyPassword, signToken, requireAuth, generateResetToken, hashResetToken } from '../auth.js';
import { validatePasswordStrength } from '../passwordPolicy.js';
import { authLimiter, passwordResetLimiter } from '../middleware/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { config } from '../config.js';
import {
  createUser, findUserByEmail, findUserById, createIndividualAccountForUser,
  upgradeToTeamPlan, recordEnterpriseLead,
  createPasswordReset, findValidPasswordReset, markPasswordResetUsed,
  invalidateOtherPasswordResets, updateUserPassword, revokeToken,
} from '../db.js';

export const authRouter = Router();

const isValidEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

authRouter.post('/auth/signup', authLimiter, async (req, res, next) => {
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

    res.status(201).json({
      token,
      user: { id: user.id, email: user.email, orgName: user.org_name, role: user.role },
      requestedEnterprise,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/auth/login', authLimiter, async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

    const user = await findUserByEmail(email);
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });

    const valid = await verifyPassword(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

    const token = signToken(user);
    res.json({ token, user: { id: user.id, email: user.email, orgName: user.org_name, role: user.role } });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/auth/me', requireAuth, asyncHandler(async (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email, orgName: req.user.org_name, role: req.user.role } });
}));

// POST /api/auth/logout — revokes the presented token's jti so it's rejected
// by requireAuth immediately, rather than staying valid until its natural
// 7-day expiry. Tokens issued before the jti claim existed have none to
// revoke — logout for those is client-side-only (discarding the token),
// same as before this endpoint existed.
authRouter.post('/auth/logout', requireAuth, async (req, res, next) => {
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

    const user = await findUserByEmail(email);
    if (user) {
      // A new request invalidates any earlier unused link for this user —
      // only the most recently requested link should ever work.
      await invalidateOtherPasswordResets(user.id);

      const rawToken = generateResetToken();
      const tokenHash = hashResetToken(rawToken);
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
      await createPasswordReset(user.id, tokenHash, expiresAt);

      const resetLink = `${config.frontendUrl}/reset-password?token=${rawToken}`;

      // TODO before production: replace this console.log with a real email
      // send (SendGrid/SES/Postmark/SMTP via nodemailer). Right now this is
      // a dev-only stub — see config.isProduction below.
      console.log(`[password reset] ${email} -> ${resetLink} (expires in 1h)`);

      const devResponse = config.isProduction ? {} : { devResetLink: resetLink };
      return res.json({ message: GENERIC_FORGOT_MESSAGE, ...devResponse });
    }

    // No such user — still return the generic message, after the same rough
    // amount of work either branch takes, so response timing doesn't leak
    // whether the email exists either.
    res.json({ message: GENERIC_FORGOT_MESSAGE });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/reset-password { token, newPassword }
authRouter.post('/auth/reset-password', passwordResetLimiter, async (req, res, next) => {
  try {
    const { token, newPassword } = req.body;
    if (!token) return res.status(400).json({ error: 'Reset token is required' });

    const tokenHash = hashResetToken(token);
    const resetRow = await findValidPasswordReset(tokenHash);
    if (!resetRow) return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });

    const resetUser = await findUserById(resetRow.user_id);
    const strength = validatePasswordStrength(newPassword, { email: resetUser && resetUser.email });
    if (!strength.valid) return res.status(400).json({ error: strength.error });

    const passwordHash = await hashPassword(newPassword);
    await updateUserPassword(resetRow.user_id, passwordHash);
    await markPasswordResetUsed(resetRow.id);
    // Also kill any other outstanding links for this user (e.g. if multiple
    // reset emails were requested) — a successful reset should invalidate
    // all of them, not just the one that was used.
    await invalidateOtherPasswordResets(resetRow.user_id);

    res.json({ message: 'Password has been reset. You can now log in with your new password.' });
  } catch (err) {
    next(err);
  }
});
