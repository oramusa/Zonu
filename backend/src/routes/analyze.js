import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { pool, createAnalysisRow, markEnqueueUnconfirmed, getAnalysis, getAccountForUser, checkAndConsumeUpload, InsufficientUploadCapacityError } from '../db.js';
import { analysisQueue } from '../queue.js';
import { requireAuth } from '../auth.js';
import { isValidPdfBuffer } from '../pdfValidation.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { normalizePolicyContext } from '../submissionPolicy.js';

import { validateRiskThresholds } from '../localRiskProfile.js';

const upload = multer({ limits: { fileSize: config.maxFileSizeMb * 1024 * 1024 } });
export const analyzeRouter = Router();
// requireAuth is applied per-route below (not router-wide), and runs BEFORE
// aiLimiter on the POST route — aiLimiter's keyGenerator (rateLimit.js)
// keys by req.user.id, which only exists once requireAuth has populated it.

async function analyzeHandler(req, res, next) {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    if (req.file.mimetype !== 'application/pdf') return res.status(400).json({ error: 'File must be a PDF' });
    // mimetype is client-supplied and trivially spoofable (a renamed .txt file can
    // claim application/pdf) — check the actual file signature before spending an
    // API call or queue slot on something that isn't really a PDF.
    if (!isValidPdfBuffer(req.file.buffer)) {
      return res.status(400).json({ error: 'File does not appear to be a valid PDF.' });
    }

    const userId = req.user.id;
    let policyContext;
    try { policyContext = normalizePolicyContext(req.body?.policyContext || {}); }
    catch (err) { return res.status(400).json({ error: err.message }); }

    // Usage-based enforcement for Individual $19/mo accounts — same gate as
    // bulk.js's per-file loop, but this path is naturally 1 upload : 1
    // check, no loop/refund complexity needed. Checked before creating the
    // analyses row / enqueueing, matching bulk.js's "check before
    // submitting to Anthropic" ordering. Team/Enterprise accounts are
    // untouched (this billing model is Individual-plan-specific).
    const account = await getAccountForUser(userId);
    if (!account) return res.status(403).json({ error: 'Account required' });
    const { rows: profiles } = await pool.query('SELECT thresholds FROM account_risk_profiles WHERE account_id = $1', [account.id]);
    const riskThresholds = validateRiskThresholds(profiles[0]?.thresholds ?? {});
    {
      try {
        await checkAndConsumeUpload(account.id, { reason: 'Single PDF upload' });
      } catch (err) {
        if (err instanceof InsufficientUploadCapacityError) {
          return res.status(402).json({
            error: 'insufficient_upload_capacity',
            message: err.message,
            creditPackUrl: '/api/billing/checkout/credit-pack',
          });
        }
        throw err;
      }
    }

    const analysisId = await createAnalysisRow({ userId, fileName: req.file.originalname });
    const base64Pdf = req.file.buffer.toString('base64');

    try {
      await analysisQueue.add('analyze', { analysisId, base64Pdf, policyContext, riskThresholds }, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      });
    } catch {
      // Redis may have accepted the job even if its acknowledgement was lost.
      // Record an uncertain submission only while it is still pending; a
      // subsequent worker can recover it without leaving stale error metadata.
      const message = 'Could not confirm that PDF processing was queued. Check History before uploading again.';
      if (await markEnqueueUnconfirmed(analysisId, message)) {
        return res.status(503).json({ id: analysisId, error: message });
      }
      // If a worker already changed the row, let normal polling report its state.
    }

    res.json({ id: analysisId, status: 'pending' });
  } catch (err) {
    next(err);
  }
}

const getAnalysisHandler = asyncHandler(async (req, res) => {
  const row = await getAnalysis(req.params.id);
  if (!row) return res.status(404).json({ error: 'Not found' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: 'Not your analysis' });
  res.json(row);
});

// POST /api/analyze — enqueue a single PDF for analysis. Returns immediately with an id.
// aiLimiter only, not the GET poll route below — that's hit every 3s per
// in-flight analysis by the frontend's poll loop and would blow through
// any reasonable request budget if limited the same way.
analyzeRouter.post('/analyze', requireAuth, aiLimiter, upload.single('file'), analyzeHandler);

// GET /api/analyze/:id — poll for status/result
analyzeRouter.get('/analyze/:id', requireAuth, getAnalysisHandler);
