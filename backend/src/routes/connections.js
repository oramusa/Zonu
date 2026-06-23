import { Router } from 'express';
import {
  listTeammates, listAcceptedContacts, listPendingIncoming, listPendingOutgoing,
  createConnectionInvite, acceptConnection, declineConnection, removeConnection,
  findUserById, updateOrgName,
} from '../db.js';
import { requireAuth } from '../auth.js';

export const connectionsRouter = Router();
connectionsRouter.use(requireAuth);

// GET /api/connections -> { team: [...], contacts: [...] }
connectionsRouter.get('/connections', async (req, res) => {
  try {
    // Read org_name fresh from the DB rather than the JWT payload, so a user
    // who just joined/changed their org sees their team immediately without
    // having to log out and back in for a new token.
    const me = await findUserById(req.user.id);
    const team = await listTeammates(req.user.id, me ? me.org_name : null);
    const contacts = await listAcceptedContacts(req.user.id);
    res.json({ team, contacts, orgName: me ? me.org_name : null });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not load connections.' });
  }
});

// PATCH /api/connections/org  { orgName } — join/leave/rename your organization
connectionsRouter.patch('/connections/org', async (req, res) => {
  try {
    const { orgName } = req.body;
    const updated = await updateOrgName(req.user.id, orgName);
    res.json({ orgName: updated.org_name });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not update organization.' });
  }
});

// GET /api/connections/pending -> { incoming: [...], outgoing: [...] }
connectionsRouter.get('/connections/pending', async (req, res) => {
  try {
    const incoming = await listPendingIncoming(req.user.id);
    const outgoing = await listPendingOutgoing(req.user.id);
    res.json({ incoming, outgoing });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not load pending requests.' });
  }
});

// POST /api/connections/invite  { email }
connectionsRouter.post('/connections/invite', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'email is required' });
    const result = await createConnectionInvite(req.user.id, email);
    res.json({ id: result.id, status: 'pending' });
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not send connection request.' });
  }
});

// POST /api/connections/:id/accept
connectionsRouter.post('/connections/:id/accept', async (req, res) => {
  try {
    await acceptConnection(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: err.message || 'Could not accept request.' });
  }
});

// POST /api/connections/:id/decline
connectionsRouter.post('/connections/:id/decline', async (req, res) => {
  try {
    await declineConnection(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: err.message || 'Could not decline request.' });
  }
});

// DELETE /api/connections/:id  (remove an accepted contact)
connectionsRouter.delete('/connections/:id', async (req, res) => {
  try {
    await removeConnection(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(404).json({ error: err.message || 'Could not remove connection.' });
  }
});