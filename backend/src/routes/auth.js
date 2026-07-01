import { Router } from 'express';
import { hashPassword, verifyPassword, signToken, requireAuth } from '../auth.js';
import {
  createUser, findUserByEmail, createIndividualAccountForUser,
  upgradeToTeamPlan, recordEnterpriseLead,
} from '../db.js';

export const authRouter = Router();

const isValidEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

authRouter.post('/auth/signup', async (req, res) => {
  try {
    const { email, password, orgName, plan } = req.body;
    if (!email || !isValidEmail(email)) return res.status(400).json({ error: 'Valid email is required' });
    if (!password || password.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });

    const existing = await findUserByEmail(email);
    if (existing) return res.status(409).json({ error: 'An account with this email already exists' });

    const passwordHash = await hashPassword(password);
    const user = await createUser({ email, passwordHash, orgName });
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
    res.status(500).json({ error: err.message });
  }
});

authRouter.post('/auth/login', async (req, res) => {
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
    res.status(500).json({ error: err.message });
  }
});

authRouter.get('/auth/me', requireAuth, async (req, res) => {
  res.json({ user: { id: req.user.id, email: req.user.email, orgName: req.user.org_name, role: req.user.role } });
});
