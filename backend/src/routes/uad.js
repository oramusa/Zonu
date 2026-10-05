// backend/src/routes/uad.js
//
// POST /api/uad — upload a UAD 3.6 delivery ZIP (XML + human-readable PDF +
// images). Extracts the ZIP, maps the XML into the internal schema (see
// uadIngestion.js / uadMapping.js), then runs it through the exact same
// computeScore -> buildBiasAnalysis -> saveResult sequence queue.js uses for
// the PDF/AI path — so a UAD-originated analysis is indistinguishable from a
// PDF-originated one once done, and shows up in normal History/GET
// /api/analyze/:id polling identically (verified — see uadRoute.test.js).
//
// NO BULLMQ QUEUE: unlike the PDF path, mapUadToInternalSchema() is pure,
// synchronous, in-process work — no external API call, no rate limit, no
// transient-failure mode worth retrying. Queueing it would add a worker
// process and polling-race complexity for no benefit. Instead this runs the
// whole pipeline synchronously in the request handler BEFORE responding —
// by the time the client gets `{ id, status: 'pending' }` (same response
// shape analyze.js returns, so the frontend's existing upload-then-poll
// flow in analyzeOne() works unmodified), the row is already 'done' in the
// database; the first poll just sees that immediately.
//
// Deliberately a separate router from analyze.js (single PDF) and bulk.js
// (ZIP of multiple PDFs) — this is a structurally different upload (one
// ZIP containing one appraisal's XML+PDF+images, not N independent PDFs).
//
// Requires: npm install unzipper (already a dependency, used by bulk.js)

import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { isValidZipBuffer } from '../pdfValidation.js';
import { ingestUadZip } from '../uadIngestion.js';
import { computeScore, buildBiasAnalysis } from '../scoring.js';
import { createAnalysisRow, markProcessing, saveResult, markError, getAccountForUser, checkAndConsumeUpload, InsufficientUploadCapacityError } from '../db.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { normalizePolicyContext } from '../submissionPolicy.js';
import { attachPolicyReview } from '../policyReview.js';

// Disk storage, not memory — matches routes/bulk.js's reasoning: a 60MB+
// ZIP shouldn't be buffered in RAM per concurrent upload the way
// analyze.js's small single-PDF memory storage is fine to do.
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: config.maxUadZipSizeMb * 1024 * 1024 } });

export const uadRouter = Router();
uadRouter.use(requireAuth);

uadRouter.post('/uad', upload.single('file'), asyncHandler(async (req, res, next) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
  let policyContext;
  try { policyContext = normalizePolicyContext(req.body?.policyContext || {}); }
  catch (err) {
    fs.rm(req.file.path, { force: true }, () => {});
    return res.status(400).json({ error: err.message });
  }

  // Check the actual file signature before spending any work on it —
  // mimetype/extension are client-supplied and trivially spoofable, same
  // reasoning as isValidPdfBuffer's use in analyze.js/bulk.js. Only need
  // the first 4 bytes, so read those directly rather than loading the
  // whole (potentially 60MB+) file into memory just to validate it.
  const header = Buffer.alloc(4);
  const fd = fs.openSync(req.file.path, 'r');
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  if (!isValidZipBuffer(header)) {
    fs.rm(req.file.path, { force: true }, () => {});
    return res.status(400).json({ error: 'File does not appear to be a valid ZIP.' });
  }

  // Usage-based enforcement for Individual accounts — same gate/reasoning
  // as analyze.js and bulk.js, and the SAME shared counter
  // (monthly_uploads_used): a UAD 3.6 ZIP upload counts against the same
  // 5/month allowance as a PDF upload, not a separate pool. Checked before
  // the expensive ZIP extraction/XML-mapping work below, matching the other
  // two routes' "check before doing the real work" ordering — this path
  // has no Anthropic API call to protect (mapUadToInternalSchema is pure
  // synchronous CPU work, see the module comment above), so the reasoning
  // here is "don't do nontrivial extraction/parsing work for an upload
  // that's about to be rejected anyway," not API-cost protection
  // specifically. Team/Enterprise accounts are untouched — this billing
  // model is Individual-plan-specific, same scoping as the other two routes.
  const account = await getAccountForUser(req.user.id);
  if (account && account.plan === 'individual') {
    try {
      await checkAndConsumeUpload(account.id, { reason: 'UAD 3.6 ZIP upload' });
    } catch (err) {
      fs.rm(req.file.path, { force: true }, () => {});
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

  // fs.mkdtempSync appends a random suffix guaranteed unique per call, unlike
  // the previous `'uad_' + Date.now()` — millisecond-resolution timestamps
  // collide under real concurrency (e.g. a multi-ZIP batch upload firing
  // several /uad requests in parallel), which would extract two different
  // uploads into the same directory and let one request's cleanup
  // (fs.rm(extractDir) below) delete files the other is still mid-parse on.
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uad_'));

  let analysisId = null;
  try {
    const buffer = fs.readFileSync(req.file.path);
    const result = await ingestUadZip(buffer, extractDir);

    if (!result.normalized) {
      // Mirrors analyze.js's validate-before-creating-a-row pattern (e.g.
      // its isValidPdfBuffer check) — don't spend an analyses row on
      // something that isn't actually processable.
      const reason = result.warnings.join(' ') || 'Could not map this ZIP to a scoreable appraisal.';
      return res.status(400).json({ error: reason });
    }

    const userId = req.user.id;
    analysisId = await createAnalysisRow({ userId, fileName: req.file.originalname });
    await markProcessing(analysisId);

    const parsed = result.normalized;
    const scoreDetail = computeScore(parsed);
    parsed.qualityScore = scoreDetail.score;
    parsed.recommendation = scoreDetail.recommendation;
    parsed._scoreDetail = scoreDetail;
    // uadMapping.js sets a `flags: []` stub on the normalized object (there's
    // no AI extraction step for this path, unlike aiAnalysis.js, which
    // populates its own top-level `flags` directly from the model's JSON
    // output) — that stub is never meant to be the final value, but nothing
    // was overwriting it, so every UAD-originated result's Flags tab (which
    // reads `result.flags`, not `result._scoreDetail`) rendered "no flags
    // found" regardless of how many real flags computeScore found. The
    // headline summary read correctly because it's computed independently
    // from raw field data on the frontend, masking this for the tab only.
    parsed.flags = scoreDetail.flags;
    // Same merge queue.js/bulkPoller.js do for their paths — see
    // buildBiasAnalysis's own comment for why this can't be skipped.
    parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);
    attachPolicyReview(parsed, policyContext, { ingestionPath: 'uad36-zip', packageFindings: result.packageFindings });

    await saveResult(analysisId, {
      resultJson: parsed,
      qualityScore: scoreDetail.score,
      recommendation: scoreDetail.recommendation,
      biasRiskLevel: parsed.biasAnalysis.riskLevel,
    });

    // Same response shape as POST /api/analyze — the row is already 'done'
    // by this point (see module comment above), but returning the same
    // { id, status: 'pending' } contract means the frontend's existing
    // poll-based flow works against this endpoint with zero changes.
    res.json({ id: analysisId, status: 'pending' });
  } catch (err) {
    if (analysisId) {
      await markError(analysisId, err.message || 'Could not process UAD ZIP.');
    }
    next(err);
  } finally {
    // Same cleanup pattern as bulk.js: fire-and-forget removal of the
    // uploaded temp file and the extraction directory.
    fs.rm(req.file.path, { force: true }, () => {});
    fs.rm(extractDir, { recursive: true, force: true }, () => {});
  }
}));
