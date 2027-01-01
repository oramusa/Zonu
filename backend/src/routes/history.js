import { Router } from 'express';
import {
  listUserHistory, listByBiasRiskLevel, setShared, setFavorite, deleteAnalysis,
  addRecipient, removeRecipient, listRecipients, listReceivedShares, getAnalysis,
} from '../db.js';
import { requireAuth, signPrintToken } from '../auth.js';
import { renderAnalysisPdf } from '../reportExport.js';
import { asyncHandler } from '../middleware/asyncHandler.js';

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

historyRouter.get('/history', asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const search = req.query.search || null;
  const rows = await listUserHistory(userId, { search });
  res.json(rows);
}));

historyRouter.get('/history/shared', asyncHandler(async (req, res) => {
  const search = req.query.search || null;
  const rows = await listReceivedShares(req.user.email, { search });
  res.json(rows);
}));

// CSV field escaping per RFC 4180: wrap in quotes (doubling any internal
// quotes) whenever a value contains a comma, quote, or newline — otherwise
// leave it bare. null/undefined become an empty cell, not the string "null".
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  // Spreadsheet applications interpret untrusted text as formulas, even in quoted cells.
  if (typeof value === 'string' && /^[\s]*[=+@-]|^[\t\r\n]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
export function csvRow(values) {
  return values.map(csvCell).join(',') + '\r\n';
}

// GET /api/history/export-csv?search=... — summary-level CSV of the
// requesting user's own analyses (same ownership scope as GET /history;
// no plan gating — available to every account type). NOT the full/detailed
// structured export (every field, full Fair Housing findings) matching the
// PDF's complete content — that's explicitly out of scope here, a separate
// future feature.
//
// Reuses listUserHistory (same query GET /history already uses, including
// its optional `search` filter) rather than a bespoke query, so the CSV's
// rows and totals are guaranteed to come from the exact same dataset — no
// risk of the totals section drifting from what's actually exported.
// listUserHistory returns every status (pending/processing/done/error),
// not just completed analyses — a row without a finished result_json still
// gets an export row (blank Risk Score/Recommendation/etc. cells) rather
// than being silently dropped, since a user's own history includes those
// too. Summary totals explicitly distinguish unavailable scores and unassessed
// Fair Housing results from assessed zero-risk results.
historyRouter.get('/history/export-csv', asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const search = req.query.search || null;
  const rows = await listUserHistory(userId, { search });

  res.set('Content-Type', 'text/csv');
  res.set('Content-Disposition', 'attachment; filename="appraisal-history-export.csv"');
  res.send(buildHistoryCsv(rows));
}));

export function buildHistoryCsv(rows) {
  let csv = csvRow([
    'File Name', 'Subject Address', 'Appraised Value', 'Risk Score',
    'Recommendation', 'Red Flags', 'Yellow Flags', 'Fair Housing Risk Level', 'Date Analyzed',
  ]);

  const recommendationCounts = { approve: 0, review: 0, reject: 0 };
  const biasRiskCounts = { none: 0, low: 0, medium: 0, high: 0, unknown: 0 };
  let unavailableBias = 0, unscoredCompleted = 0, unfinished = 0, scoreFlagRows = 0;
  let totalRed = 0, totalYellow = 0;
  let scoreSum = 0, scoreCount = 0;

  for (const row of rows) {
    const rj = row.result_json || {};
    const address = rj.subject && rj.subject.address;
    const appraisedValue = rj.salesComparison && rj.salesComparison.appraisedValue;
    const scored = row.status === 'done' && typeof row.quality_score === 'number' && Number.isFinite(row.quality_score);
    const red = scored && Number.isFinite(rj._scoreDetail?.red) ? rj._scoreDetail.red : null;
    const yellow = scored && Number.isFinite(rj._scoreDetail?.yellow) ? rj._scoreDetail.yellow : null;
    const riskLevel = row.status === 'done' && Object.hasOwn(biasRiskCounts, row.bias_risk_level) ? row.bias_risk_level : null;
    const dateAnalyzed = row.completed_at || row.created_at;

    csv += csvRow([
      row.file_name, address, appraisedValue, scored ? row.quality_score : null,
      row.recommendation, red, yellow, riskLevel === 'unknown' ? 'Not assessed' : riskLevel,
      dateAnalyzed ? new Date(dateAnalyzed).toISOString() : '',
    ]);

    if (row.recommendation && Object.hasOwn(recommendationCounts, row.recommendation)) {
      recommendationCounts[row.recommendation]++;
    }
    if (riskLevel !== null) biasRiskCounts[riskLevel]++;
    else unavailableBias++;
    if (red !== null && yellow !== null) {
      totalRed += red; totalYellow += yellow; scoreFlagRows++;
    }
    if (scored) { scoreSum += row.quality_score; scoreCount++; }
    else if (row.status === 'done') unscoredCompleted++;
    else unfinished++;
  }

  const avgScore = scoreCount > 0 ? (scoreSum / scoreCount).toFixed(1) : '';

  // Blank row + a single-cell "TOTALS" header make this section visually
  // distinct from the data rows once opened in a spreadsheet — verified by
  // opening the actual generated file (see history.test.js) rather than
  // assuming a raw CSV structure renders sensibly.
  csv += csvRow([]);
  csv += csvRow(['TOTALS']);
  csv += csvRow(['Total Analyses', rows.length]);
  csv += csvRow(['Count by Recommendation', `Approved: ${recommendationCounts.approve}, Review: ${recommendationCounts.review}, Reject: ${recommendationCounts.reject}`]);
  csv += csvRow(['Scored Analyses', scoreCount]);
  csv += csvRow(['Completed Without Score', unscoredCompleted]);
  csv += csvRow(['Not Completed', unfinished]);
  csv += csvRow(['Analyses With Scored Flag Counts', scoreFlagRows]);
  csv += csvRow(['Total Red Flags', scoreFlagRows ? totalRed : null]);
  csv += csvRow(['Total Yellow Flags', scoreFlagRows ? totalYellow : null]);
  csv += csvRow(['Count by Fair Housing Risk Level', `None: ${biasRiskCounts.none}, Low: ${biasRiskCounts.low}, Medium: ${biasRiskCounts.medium}, High: ${biasRiskCounts.high}, Not assessed: ${biasRiskCounts.unknown}, Not available: ${unavailableBias}`]);
  csv += csvRow(['Average Risk Score', avgScore]);

  return csv;
}

// GET /api/history/bias-review?level=high  -> compliance view, scoped to the requesting user's own analyses.
// (Extend with an admin/org-wide check before allowing level queries across other users' data.)
historyRouter.get('/history/bias-review', asyncHandler(async (req, res) => {
  const level = req.query.level || 'high';
  if (!['low', 'medium', 'high'].includes(level)) {
    return res.status(400).json({ error: 'level must be one of: low, medium, high' });
  }
  const rows = await listByBiasRiskLevel(level, { userId: req.user.id });
  res.json(rows);
}));

historyRouter.post('/history/:id/share', asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { shared } = req.body;
  await setShared(req.params.id, userId, !!shared);
  res.json({ ok: true });
}));

historyRouter.post('/history/:id/favorite', asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const { favorite } = req.body;
  await setFavorite(req.params.id, userId, !!favorite);
  res.json({ ok: true });
}));

historyRouter.delete('/history/:id', asyncHandler(async (req, res) => {
  const userId = req.user.id;
  await deleteAnalysis(req.params.id, userId);
  res.json({ ok: true });
}));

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
historyRouter.get('/history/shared-with-me', asyncHandler(async (req, res) => {
  const rows = await listReceivedShares(req.user.email);
  res.json(rows);
}));

// Pure guard, no DB access of its own — takes the already-fetched row and
// requesting user id, decides whether export may proceed. Extracted so this
// ownership/status logic is unit-testable without a live DB connection (this
// backend's whole test suite runs with zero DB dependency — see
// backend/test/reportRoutes.test.js).
export function checkExportAllowed(row, requestingUserId) {
  if (!row) return { allowed: false, status: 404, error: 'Not found' };
  if (row.user_id !== requestingUserId) return { allowed: false, status: 403, error: 'Not your analysis' };
  if (row.status !== 'done') return { allowed: false, status: 400, error: 'This analysis has not finished processing yet.' };
  return { allowed: true };
}

// POST /api/history/:id/export — generate a PDF of this report via Puppeteer.
// Ownership check follows the same pattern as GET /api/analyze/:id.
historyRouter.post('/history/:id/export', async (req, res, next) => {
  try {
    const row = await getAnalysis(req.params.id);
    const check = checkExportAllowed(row, req.user.id);
    if (!check.allowed) return res.status(check.status).json({ error: check.error });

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
    next(err);
  }
});