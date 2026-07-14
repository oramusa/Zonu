import { Router } from 'express';
import { getAnalysis } from '../db.js';
import { verifyPrintToken } from '../auth.js';

export const reportRouter = Router();
// Deliberately NOT behind requireAuth (unlike every other router in this app)
// — see the comment on signPrintToken/verifyPrintToken in auth.js for why.

// GET /api/report/:id/print-data?token=... — used ONLY by the internal
// Puppeteer-rendered print page (frontend/src/ReportPrint.jsx). The token is
// minted server-side in history.js's POST /history/:id/export and is valid
// for exactly this analysis id, for 5 minutes.
reportRouter.get('/report/:id/print-data', async (req, res) => {
  try {
    const payload = verifyPrintToken(req.query.token);
    if (payload.analysisId !== req.params.id) {
      return res.status(403).json({ error: 'Token is not valid for this report.' });
    }
    const row = await getAnalysis(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json(row);
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired print token.' });
  }
});
