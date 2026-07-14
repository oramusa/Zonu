import { Router } from 'express';
import {
  listUserHistory, listSharedHistory, listByBiasRiskLevel, setShared, setFavorite, deleteAnalysis,
  addRecipient, removeRecipient, listRecipients, listReceivedShares, getAnalysis,
} from '../db.js';
import { requireAuth, signPrintToken } from '../auth.js';
import { renderAnalysisPdf } from '../reportExport.js';

export const historyRouter = Router();
historyRouter.use(requireAuth);

// A stuck Puppeteer render shouldn't hang this request forever — same
// category of fix as the Anthropic client's explicit timeout in
// aiAnalysis.js. This wraps the whole render call, on top of (not instead
// of) reportExport.js's own internal page.goto/page.pdf timeouts, as
// defense in depth against a hang that slips past those.
const EXPORT_TIMEOUT_MS = 45 * 1000;
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

historyRouter.get('/history', async (req, res) => {
  const userId = req.user.id;
  const search = req.query.search || null;
  const rows = await listUserHistory(userId, { search });
  res.json(rows);
});

historyRouter.get('/history/shared', async (req, res) => {
  const search = req.query.search || null;
  const rows = await listSharedHistory({ search });
  res.json(rows);
});

// GET /api/history/bias-review?level=high  -> compliance view, scoped to the requesting user's own analyses.
// (Extend with an admin/org-wide check before allowing level queries across other users' data.)
historyRouter.get('/history/bias-review', async (req, res) => {
  const level = req.query.level || 'high';
  if (!['low', 'medium', 'high'].includes(level)) {
    return res.status(400).json({ error: 'level must be one of: low, medium, high' });
  }
  const rows = await listByBiasRiskLevel(level, { userId: req.user.id });
  res.json(rows);
});

historyRouter.post('/history/:id/share', async (req, res) => {
  const userId = req.user.id;
  const { shared } = req.body;
  await setShared(req.params.id, userId, !!shared);
  res.json({ ok: true });
});

historyRouter.post('/history/:id/favorite', async (req, res) => {
  const userId = req.user.id;
  const { favorite } = req.body;
  await setFavorite(req.params.id, userId, !!favorite);
  res.json({ ok: true });
});

historyRouter.delete('/history/:id', async (req, res) => {
  const userId = req.user.id;
  await deleteAnalysis(req.params.id, userId);
  res.json({ ok: true });
});

// --- Recipient-based sharing ---
// GET /api/history/:id/recipients — list everyone with access (owner only)
historyRouter.get('/history/:id/recipients', async (req, res) => {
  try {
    const rows = await listRecipients(req.params.id, req.user.id);
    res.json(rows);
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// POST /api/history/:id/recipients  { email } — grant access to one person (owner only)
historyRouter.post('/history/:id/recipients', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'email is required' });
    await addRecipient(req.params.id, req.user.id, email);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// DELETE /api/history/:id/recipients/:email — revoke access (owner only)
historyRouter.delete('/history/:id/recipients/:email', async (req, res) => {
  try {
    await removeRecipient(req.params.id, req.user.id, req.params.email);
    res.json({ ok: true });
  } catch (err) {
    res.status(403).json({ error: err.message });
  }
});

// GET /api/history/shared-with-me — reports OTHER people have shared with my email
historyRouter.get('/history/shared-with-me', async (req, res) => {
  const rows = await listReceivedShares(req.user.email);
  res.json(rows);
});

// POST /api/history/:id/export — generate a PDF of this report via Puppeteer.
// Ownership check follows the same pattern as GET /api/analyze/:id.
historyRouter.post('/history/:id/export', async (req, res) => {
  try {
    const row = await getAnalysis(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not your analysis' });
    if (row.status !== 'done') return res.status(400).json({ error: 'This analysis has not finished processing yet.' });

    const printToken = signPrintToken(row.id);
    const pdfBuffer = await withTimeout(
      renderAnalysisPdf(row.id, printToken),
      EXPORT_TIMEOUT_MS,
      'Report generation timed out. Please try again.'
    );

    res.set('Content-Type', 'application/pdf');
    res.set('Content-Disposition', `attachment; filename="appraisal-report-${row.id}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Could not generate report.' });
  }
});