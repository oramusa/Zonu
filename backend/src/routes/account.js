import { Router } from 'express';
import {
  pool, getAccountForUser, listAccountMembers, upgradeToTeamPlan,
  addAccountMember, removeAccountMember,
} from '../db.js';
import { requireAuth } from '../auth.js';
import { validateRiskThresholds } from '../localRiskProfile.js';

export const accountRouter = Router();
accountRouter.use(requireAuth);

// GET /api/account -> { ...account fields, members: [...] }
accountRouter.get('/account', async (req, res, next) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({ error: 'No account found.' });
    const members = await listAccountMembers(account.id);
    res.json(Object.assign({}, account, { members }));
  } catch (err) {
    next(err);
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

// Account membership is derived from the authenticated user, never the request body.
accountRouter.get('/account/risk-profile', async (req,res,next) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({error:'No account found.'});
    const {rows} = await pool.query(
      'SELECT thresholds FROM account_risk_profiles WHERE account_id = $1', [account.id]);
    res.json({version:1,thresholds:validateRiskThresholds(rows[0]?.thresholds ?? {}),
      canEdit:account.owner_id === req.user.id});
  } catch(err) { next(err); }
});

accountRouter.put('/account/risk-profile', async (req,res,next) => {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(404).json({error:'No account found.'});
    if (account.owner_id !== req.user.id) return res.status(403).json({error:'Only the account owner can modify risk settings.'});
    let thresholds;
    try {
      if (!req.body || Object.keys(req.body).length !== 1 || !Object.hasOwn(req.body,'thresholds'))
        throw new TypeError('Expected a thresholds object.');
      thresholds = validateRiskThresholds(req.body.thresholds);
    } catch(err) { return res.status(400).json({error:err.message}); }
    const {rows} = await pool.query(
      `INSERT INTO account_risk_profiles (account_id,thresholds)
       SELECT id,$2::jsonb FROM accounts WHERE id=$1 AND owner_id=$3
       ON CONFLICT (account_id) DO UPDATE SET thresholds=EXCLUDED.thresholds,updated_at=now()
       RETURNING thresholds`, [account.id,JSON.stringify(thresholds),req.user.id]);
    if (!rows.length) return res.status(403).json({error:'Account ownership required.'});
    res.json({version:1,thresholds:rows[0].thresholds,canEdit:true});
  } catch(err) { next(err); }
});
