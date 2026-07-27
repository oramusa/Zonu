import { Router } from 'express';
import { getAnalysis } from '../db.js';
import { verifyPrintToken } from '../auth.js';

export const reportRouter = Router();
// Deliberately NOT behind requireAuth (unlike every other router in this app)
// — see the comment on signPrintToken/verifyPrintToken in auth.js for why.

// Pure guard, no DB/JWT verification of its own — given an already-verified
// token payload and the requested :id, confirms the token is actually valid
// for THIS report (a print token is minted for exactly one analysisId — see
// signPrintToken in auth.js). Extracted for the same unit-testability reason
// as checkExportAllowed in history.js — see backend/test/reportRoutes.test.js.
export function checkPrintTokenMatchesRequest(payload, requestedId) {
  return payload.analysisId === requestedId;
}

// GET /api/report/:id/print-data?token=... — used ONLY by the internal
// Puppeteer-rendered print page (frontend/src/ReportPrint.jsx). The token is
// minted server-side in history.js's POST /history/:id/export and is valid
// for exactly this analysis id, for 5 minutes.
reportRouter.get('/report/:id/print-data', async (req, res) => {
  try {
    const payload = verifyPrintToken(req.query.token);
    if (!checkPrintTokenMatchesRequest(payload, req.params.id)) {
      return res.status(403).json({ error: 'Token is not valid for this report.' });
    }
    const row = await getAnalysis(req.params.id);
    if (!row) return res.status(404).json({ error: 'Not found' });
    res.json(row);
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired print token.' });
  }
});
