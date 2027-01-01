import { Router } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { pool, createAnalysisRow, markEnqueueUnconfirmed, getAnalysis, getAccountForUser, checkAndConsumeUpload, InsufficientUploadCapacityError } from '../db.js';
import { isPdfQueueReady, submitPdfJob, submitPrivatePdfReference } from '../queue.js';
import { requireAuth } from '../auth.js';
import { isValidPdfBuffer } from '../pdfValidation.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { uploadBoundary } from '../middleware/uploadBoundary.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { normalizePolicyContext } from '../submissionPolicy.js';

import { validateRiskThresholds } from '../localRiskProfile.js';
import { privatePdfSourcesEnabled, stagePrivatePdfSource, PRIVATE_STAGE_UNCONFIRMED, PDF_SUBMISSION_UNCONFIRMED } from '../privatePdfQueueSource.js';

// The PDF path uses memory storage. Bound both files and metadata so a
// signed-in caller cannot bypass the file cap with arbitrary form fields.
const upload = multer({
  limits: { fileSize: config.maxFileSizeMb * 1024 ** 2, files: 1, fields: 1, fieldSize: 64 * 1024, parts: 3 },
});
const uploadSingle = uploadBoundary(upload.single('file'), config.maxFileSizeMb);
export const analyzeRouter = Router();
// requireAuth is applied per-route below (not router-wide), and runs BEFORE
// aiLimiter on the POST route — aiLimiter's keyGenerator (rateLimit.js)
// keys by req.user.id, which only exists once requireAuth has populated it.

const requirePdfAccount = asyncHandler(async (req, res, next) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(403).json({ error: 'Account required' });
  req.uploadAccountId = account.id;
  next();
});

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
    const fields = req.body ?? {};
    if (Object.keys(fields).some(key => key !== 'policyContext') ||
        (Object.hasOwn(fields, 'policyContext') && typeof fields.policyContext !== 'string')) {
      return res.status(400).json({ error: 'Only the policyContext JSON text field is supported.' });
    }
    let policyContext;
    try { policyContext = normalizePolicyContext(fields.policyContext ?? {}); }
    catch (err) { return res.status(400).json({ error: err.message }); }

    // Preserve the existing PDF allowance gate. Invalid input is rejected
    // before allowance consumption, row creation, or queue submission.
    // A slow upload may outlive the user's membership. Revalidate the same
    // account before consuming capacity or reading its risk profile.
    const account = await getAccountForUser(userId);
    if (!account || account.id !== req.uploadAccountId) {
      return res.status(403).json({ error: 'Upload account changed. Please sign in again.' });
    }
    // Known unavailability is different from a lost acknowledgement. Do not
    // consume existing allowance or create a report when Redis is already down.
    if (!isPdfQueueReady()) {
      return res.status(503).json({ error: 'PDF processing is temporarily unavailable. Please try again later.' });
    }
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
    let source;
    try {
      source = privatePdfSourcesEnabled
        ? await stagePrivatePdfSource(analysisId, userId, req.file.buffer, {policyContext,riskThresholds})
        : { base64Pdf: req.file.buffer.toString('base64') };
    } catch {
      // No queue command was attempted. Do not fall back to inline bytes
      // when reference mode is configured, and do not consume again.
      const message = PRIVATE_STAGE_UNCONFIRMED;
      await markEnqueueUnconfirmed(analysisId, message);
      return res.status(503).json({ id: analysisId, error: message });
    }

    try {
      if (privatePdfSourcesEnabled) await submitPrivatePdfReference({analysisId,ownerId:userId,sourceRef:source.sourceRef});
      else await submitPdfJob('analyze', { analysisId, ...source, policyContext, riskThresholds }, {
        jobId: analysisId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      });
    } catch {
      // Redis may have accepted the job even if its acknowledgement was lost.
      // Record an uncertain submission only while it is still pending; a
      // subsequent worker can recover it without leaving stale error metadata.
      const message = PDF_SUBMISSION_UNCONFIRMED;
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
analyzeRouter.post('/analyze', requireAuth, aiLimiter, requirePdfAccount, uploadSingle, analyzeHandler);

// GET /api/analyze/:id — poll for status/result
analyzeRouter.get('/analyze/:id', requireAuth, getAnalysisHandler);
