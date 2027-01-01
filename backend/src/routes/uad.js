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
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { privateZipStorage, privateZipUploadBoundary, privateZipWorkspace, cleanupPrivateZipUpload } from '../middleware/privateZipUpload.js';
import { isValidZipBuffer } from '../pdfValidation.js';
import { ingestUadZipFile } from '../uadIngestion.js';
import { computeScore, buildBiasAnalysis } from '../scoring.js';
import { createAnalysisRow, markProcessing, saveResult, markError, getAccountForUser, checkAndConsumeUpload, InsufficientUploadCapacityError } from '../db.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { normalizePolicyContext } from '../submissionPolicy.js';
import { attachPolicyReview } from '../policyReview.js';
import { publicUadUploadError } from '../uadUploadErrors.js';

// Disk storage, not memory — matches routes/bulk.js's reasoning: a 60MB+
// ZIP shouldn't be buffered in RAM per concurrent upload the way
// analyze.js's small single-PDF memory storage is fine to do.
const upload = multer({
  storage: privateZipStorage,
  limits: { fileSize: config.maxUadZipSizeMb * 1024 ** 2, files: 1, fields: 1, fieldSize: 64 * 1024, parts: 3 },
});
const uploadSingle = privateZipUploadBoundary(upload.single('file'), config.maxUadZipSizeMb);

export const uadRouter = Router();
uadRouter.use(requireAuth);

// Require account membership before Multer accepts any report bytes. Match
// the single PDF route; a valid session alone is not an upload account.
const requireUadAccount = asyncHandler(async (req, res, next) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(403).json({ error: 'Account required' });
  req.uploadAccountId = account.id;
  next();
});

uadRouter.post('/uad', requireUadAccount, uploadSingle, asyncHandler(async (req, res, next) => {
  // Finish workspace cleanup and release capacity before acknowledging the
  // response. A client immediately uploading another file must not race
  // the previous request's asynchronous cleanup.
  const respond = async (status, body) => {
    await cleanupPrivateZipUpload(req);
    return res.status(status).json(body);
  };
  let extractDir = null;
  let analysisId = null;
  // The handler owns the uploaded temporary file immediately. All returns
  // and errors, including failures before extraction, must reach finally.
  try {
    if (!req.file) return await respond(400, { error: 'No file uploaded.' });
    const fields = req.body ?? {};
    if (Object.keys(fields).some(key => key !== 'policyContext') ||
        (Object.hasOwn(fields, 'policyContext') && typeof fields.policyContext !== 'string')) {
      return await respond(400, { error: 'Only the policyContext JSON text field is supported.' });
    }
    let policyContext;
    try { policyContext = normalizePolicyContext(fields.policyContext ?? {}); }
    catch (err) { return await respond(400, { error: err.message }); }

    // Validate file content rather than the client-supplied MIME type.
    const header = Buffer.alloc(4);
    const fd = fs.openSync(req.file.path, 'r');
    try { fs.readSync(fd, header, 0, 4, 0); }
    finally { fs.closeSync(fd); }
    if (!isValidZipBuffer(header)) {
      return await respond(400, { error: 'File does not appear to be a valid ZIP.' });
    }

    // Preserve the existing usage model for Individual accounts. Team and
    // Enterprise behavior is unchanged; there is no new charge or credit rule.
    const account = await getAccountForUser(req.user.id);
    if (!account || account.id !== req.uploadAccountId) {
      return await respond(403, {error:'Upload account changed. Please sign in again.'});
    }
    if (account.plan === 'individual') {
      try {
        await checkAndConsumeUpload(account.id, { reason: 'UAD 3.6 ZIP upload' });
      } catch (err) {
        if (err instanceof InsufficientUploadCapacityError) {
          return await respond(402, {
            error: 'insufficient_upload_capacity',
            message: err.message,
            creditPackUrl: '/api/billing/checkout/credit-pack',
          });
        }
        throw err;
      }
    }

    // Request-private extraction directory; never reuse a timestamp path.
    extractDir = fs.mkdtempSync(path.join(privateZipWorkspace(req), 'uad_'));
    const result = await ingestUadZipFile(req.file.path, extractDir);

    if (!result.normalized) {
      // Mirrors analyze.js's validate-before-creating-a-row pattern (e.g.
      // its isValidPdfBuffer check) — don't spend an analyses row on
      // something that isn't actually processable.
      const reason = result.warnings.join(' ') || 'Could not map this ZIP to a scoreable appraisal.';
      return await respond(400, { error: reason });
    }

    const userId = req.user.id;
    // Recheck after decompression in case membership or the plan changed
    // while the ZIP was being processed. Do not create a report under stale
    // account permissions. Existing allowance/refund behavior is unchanged.
    const currentAccount = await getAccountForUser(userId);
    if (!currentAccount || currentAccount.id !== account.id || currentAccount.plan !== account.plan) {
      return await respond(403, {error:'Upload account changed. Please sign in again.'});
    }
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
    return await respond(200, { id: analysisId, status: 'pending' });
  } catch (err) {
    const failure = publicUadUploadError(err);
    if (analysisId) {
      try { await markError(analysisId, failure.message); }
      catch { console.error('UAD analysis error state could not be saved'); }
    }
    if (failure.status === 500) console.error('UAD upload processing failed');
    return await respond(failure.status, {error:failure.message});
  } finally {
    await cleanupPrivateZipUpload(req);
  }
}));
