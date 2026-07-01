import { Router } from 'express';
import {
  createTeam, renameTeam, deleteTeam, listMyTeams,
  addTeamMember, removeTeamMember, moveTeamMember,
} from '../db.js';
import { requireAuth } from '../auth.js';

export const teamsRouter = Router();
teamsRouter.use(requireAuth);

// GET /api/teams -> teams you own or belong to, each with its member list
teamsRouter.get('/teams', async (req, res) => {
  try {
    const teams = await listMyTeams(req.user.id);
    res.json(teams);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not load teams.' });
  }
});

// POST /api/teams  { name }
teamsRouter.post('/teams', async (req, res) => {
  try {
    const { name } = req.body;
    const team = await createTeam(req.user.id, name);
    res.json(team);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Could not create team.' });
  }
});

// PATCH /api/teams/:id  { name }  — rename (owner only)
teamsRouter.patch('/teams/:id', async (req, res) => {
  try {
    const { name } = req.body;
    const team = await renameTeam(req.params.id, req.user.id, name);
    res.json(team);
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not rename team.' });
  }
});

// DELETE /api/teams/:id  — owner only
teamsRouter.delete('/teams/:id', async (req, res) => {
  try {
    await deleteTeam(req.params.id, req.user.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not delete team.' });
  }
});

// POST /api/teams/:id/members  { email }  — owner only
teamsRouter.post('/teams/:id/members', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'email is required' });
    const member = await addTeamMember(req.params.id, req.user.id, email);
    res.json(member);
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not add member.' });
  }
});

// DELETE /api/teams/:id/members/:userId  — owner only
teamsRouter.delete('/teams/:id/members/:userId', async (req, res) => {
  try {
    await removeTeamMember(req.params.id, req.user.id, req.params.userId);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not remove member.' });
  }
});

// POST /api/teams/:id/move-member  { userId, toTeamId }
// Moves a member from team :id into toTeamId. You must own both teams.
teamsRouter.post('/teams/:id/move-member', async (req, res) => {
  try {
    const { userId, toTeamId } = req.body;
    if (!userId || !toTeamId) return res.status(400).json({ error: 'userId and toTeamId are required' });
    await moveTeamMember(req.params.id, toTeamId, req.user.id, userId);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message || 'Could not move member.' });
  }
});