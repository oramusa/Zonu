import { Router } from 'express';
import {
  getAccountForUser, listAccountMembers, upgradeToTeamPlan,
  addAccountMember, removeAccountMember,
} from '../db.js';
import { requireAuth } from '../auth.js';

export const accountRouter = Router();
accountRouter.use(requireAuth);

// GET /api/account -> { ...account fields, members: [...] }
accountRouter.get('/account', async (req, res) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({ error: 'No account found.' });
    const members = await listAccountMembers(account.id);
    res.json(Object.assign({}, account, { members }));
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not load account.' });
  }
});

// POST /api/account/upgrade  { seatLimit? } — owner only, switches plan to 'team'
accountRouter.post('/account/upgrade', async (req, res) => {
  try {
    const { seatLimit } = req.body;
    const account = await upgradeToTeamPlan(req.user.id, seatLimit);
    res.json(account);
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not upgrade account.' });
  }
});

// POST /api/account/members  { email, role? } — owner only
accountRouter.post('/account/members', async (req, res) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({ error: 'No account found.' });
    const { email, role } = req.body;
    if (!email) return res.status(400).json({ error: 'email is required' });
    const member = await addAccountMember(account.id, req.user.id, email, role || 'member');
    res.json(member);
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not add member.' });
  }
});

// DELETE /api/account/members/:userId — owner only
accountRouter.delete('/account/members/:userId', async (req, res) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({ error: 'No account found.' });
    await removeAccountMember(account.id, req.user.id, req.params.userId);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not remove member.' });
  }
});