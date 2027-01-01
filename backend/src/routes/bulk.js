// backend/src/routes/bulk.js
//
// POST /api/bulk      — ingest a ZIP containing UAD 3.6 exports locally.
//                       Legacy hosted PDF batches are disabled.
// GET  /api/bulk      — list your bulk jobs
// GET  /api/bulk/:id  — status + item-level breakdown for one job
//
// Requires: npm install multer unzipper

import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import { requireAuth } from '../auth.js';
import { config } from '../config.js';
import { privateZipStorage, privateZipUploadBoundary, privateZipWorkspace, cleanupPrivateZipUpload, BULK_ZIP_WORK_UNITS } from '../middleware/privateZipUpload.js';
import { isValidPdfBuffer, isValidZipBuffer } from '../pdfValidation.js';
import { aiLimiter } from '../middleware/rateLimit.js';
import { extractZipFile } from '../zipExtract.js';
import { ingestUadZipFile } from '../uadIngestion.js';
import { attachPolicyReview } from '../policyReview.js';
import { publicUadUploadError } from '../uadUploadErrors.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { computeScore, buildBiasAnalysis } from '../scoring.js';
import {
  createAnalysisRow, pool, getAccountForUser, markProcessing, saveResult, markError,
} from '../db.js';

// A ZIP containing more than this many UAD 3.6 sub-ZIPs is rejected outright
// rather than processed — each sub-ZIP's extraction/mapping runs
// synchronously in this one request (see submitUadSubZips below; no BullMQ,
// same reasoning as routes/uad.js's single-ZIP path), so an unbounded count
// risks a single HTTP request running long enough to hit a client/proxy
// timeout. 100 is a soft ceiling, not a measured one — revisit if real usage
// needs it raised.
export const MAX_UAD_SUBZIPS = 100;

// Recursively finds every .pdf file under a directory, no matter how deeply
// nested — most zip tools put files inside a subfolder rather than at the
// top level, so a non-recursive scan would silently find nothing. Also skips
// __MACOSX (Finder's zip metadata junk) and dotfiles like .DS_Store.
function findPdfsRecursive(dir) {
  let results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(findPdfsRecursive(fullPath));
    } else if (entry.name.toLowerCase().endsWith('.pdf')) {
      results.push(fullPath);
    }
  }
  return results;
}

// Same traversal as findPdfsRecursive, but for nested .zip files — the "ZIP
// of UAD 3.6 ZIPs" case. A single outer ZIP is assumed to contain either
// PDFs or sub-ZIPs, not a real mix — see the mixed-contents check in the
// route handler below.
export function findZipsRecursive(dir) {
  let results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(findZipsRecursive(fullPath));
    } else if (entry.name.toLowerCase().endsWith('.zip')) {
      results.push(fullPath);
    }
  }
  return results;
}

// Only one outer ZIP can reach disk. Reject legacy raw-file streams before
// storage, instead of accepting up to 500 individual 2 GB files.
const upload = multer({
  storage: privateZipStorage,
  limits: { fileSize: config.maxBulkZipSizeMb * 1024 ** 2, files: 2, fields: 0, parts: 3 },
  fileFilter: (req, file, callback) => {
    if (file.fieldname === 'files') {
      return callback(Object.assign(new Error('Legacy PDF bulk upload is disabled'), {code: 'BULK_PDF_DISABLED'}));
    }
    callback(null, true);
  },
});
const uploadFields = privateZipUploadBoundary(
  upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: 1 }]),
  config.maxBulkZipSizeMb,
  BULK_ZIP_WORK_UNITS,
);

export const bulkRouter = Router();
// requireAuth is applied per-route below (not router-wide), same reasoning
// as analyzeRouter — it runs BEFORE aiLimiter on POST /bulk, since
// aiLimiter's keyGenerator (rateLimit.js) keys by req.user.id.

function isValidPdfPath(p) {
  const fd = fs.openSync(p, 'r');
  const header = Buffer.alloc(5);
  try { fs.readSync(fd, header, 0, 5, 0); }
  finally { fs.closeSync(fd); }
  return isValidPdfBuffer(header);
}

export function isValidZipPath(p) {
  const fd = fs.openSync(p, 'r');
  const header = Buffer.alloc(4);
  try { fs.readSync(fd, header, 0, 4, 0); }
  finally { fs.closeSync(fd); }
  return isValidZipBuffer(header);
}

// Processes N UAD 3.6 sub-ZIPs found inside one outer bulk ZIP. Each
// sub-ZIP runs the exact same ingestUadZipFile -> computeScore ->
// buildBiasAnalysis -> saveResult sequence routes/uad.js uses for a single
// UAD upload — no BullMQ, same reasoning: this is fast, synchronous,
// in-process work with no external API call, unlike the PDF/AI bulk path.
// Capped-concurrency worker pool (not fully sequential, not fully parallel)
// mirrors the frontend's runConcurrentBatch — avoids a burst of N
// simultaneous ZIP extractions on the backend if a large batch is uploaded.
const UAD_SUBZIP_CONCURRENCY = BULK_ZIP_WORK_UNITS;

async function removeTemporaryPath(filePath, recursive = false) {
  try {
    if (filePath) await fs.promises.rm(filePath, { recursive, force: true });
  } catch {
    // Do not log source paths or report contents, even on cleanup failures.
    console.error('Bulk upload temporary-file cleanup failed');
  }
}

const ACCOUNT_CHANGED = 'Upload account changed or Bulk Upload is no longer available. Please sign in again.';
async function canProcessBulk(userId, accountId) {
  const account = await getAccountForUser(userId);
  return !!account && account.id === accountId && account.plan !== 'individual';
}

async function processOneUadSubZip(userId, accountId, zipPath, fileName, workspace) {
  let extractDir = null;
  let analysisId = null;
  try {
    if (!await canProcessBulk(userId, accountId)) return {fileName,status:'error',error:ACCOUNT_CHANGED};
    extractDir = fs.mkdtempSync(path.join(workspace, 'uad_'));
    if (fs.statSync(zipPath).size > config.maxUadZipSizeMb * 1024 ** 2) {
      return { fileName, status: 'error', error: 'Nested UAD ZIP exceeds the local file size limit.' };
    }
    const result = await ingestUadZipFile(zipPath, extractDir);

    if (!result.normalized) {
      return { fileName, status: 'error', error: result.warnings.join(' ') || 'Could not map this ZIP to a scoreable appraisal.' };
    }

    if (!await canProcessBulk(userId, accountId)) return {fileName,status:'error',error:ACCOUNT_CHANGED};
    analysisId = await createAnalysisRow({ userId, fileName });
    await markProcessing(analysisId);

    const parsed = result.normalized;
    const scoreDetail = computeScore(parsed);
    parsed.qualityScore = scoreDetail.score;
    parsed.recommendation = scoreDetail.recommendation;
    parsed._scoreDetail = scoreDetail;
    parsed.flags = scoreDetail.flags;
    parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);
    attachPolicyReview(parsed, {}, { ingestionPath: 'bulk-uad36-zip', packageFindings: result.packageFindings });

    await saveResult(analysisId, {
      resultJson: parsed,
      qualityScore: scoreDetail.score,
      recommendation: scoreDetail.recommendation,
      biasRiskLevel: parsed.biasAnalysis.riskLevel,
    });

    return { fileName, status: 'done', analysisId };
  } catch (err) {
    const failure = publicUadUploadError(err);
    if (analysisId) {
      try { await markError(analysisId, failure.message); }
      catch { console.error('Bulk UAD analysis error state could not be saved'); }
    }
    if (failure.status === 500) console.error('Bulk UAD item processing failed');
    return { fileName, status: 'error', error: failure.message };
  } finally {
    await removeTemporaryPath(extractDir, true);
  }
}

// UAD bundles complete in the request. Historical async job rows remain
// readable through GET /bulk, but new requests never submit hosted batches.
async function submitUadSubZips(userId, accountId, zipEntries, workspace) {
  const results = new Array(zipEntries.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < zipEntries.length) {
      const i = nextIndex++;
      results[i] = await processOneUadSubZip(userId, accountId, zipEntries[i].fullPath, zipEntries[i].fileName, workspace);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(UAD_SUBZIP_CONCURRENCY, zipEntries.length); w++) workers.push(worker());
  await Promise.all(workers);

  return { mode: 'uad-subzips', results };
}

// Rate-limit the authenticated local upload path too. Retain the existing
// Individual-plan restriction; reject before accepting any uploaded bytes.
//
// Deliberately a separate middleware run BEFORE uploadFields (2026-07-29 fix)
// — this used to be a check inside the route handler, which ran AFTER
// multer had already written the uploaded file to disk. A rejected request
// returned 403 immediately from there, before the handler's own
// cleanupPaths/try-finally block was ever set up, so the file multer wrote
// was never deleted — a real orphaned-temp-file leak on every rejected
// Individual-plan bulk upload. Rejecting before uploadFields runs at all
// means the file is never written in the first place for this case, which
// is strictly better than "write then remember to delete."
async function blockIndividualPlanBulk(req, res, next) {
  try {
    const account = await getAccountForUser(req.user.id);
    if (!account) return res.status(403).json({ error: 'Account required' });
    if (account.plan === 'individual') {
      return res.status(403).json({ error: 'Bulk Upload is not available on the Individual plan. Use Single Upload or Batch Mode instead.' });
    }
    req.uploadAccountId = account.id;
    next();
  } catch (err) {
    next(err);
  }
}

bulkRouter.post('/bulk', requireAuth, blockIndividualPlanBulk, aiLimiter, uploadFields, async (req, res, next) => {
  const zipFile = req.files && req.files.file && req.files.file[0];
  const rawFiles = (req.files && req.files.files) || [];

  // Finish workspace cleanup and release capacity before acknowledging the
  // response. A client immediately uploading another file must not race
  // the previous request's asynchronous cleanup.
  const respond = async (status, body) => {
    await cleanupPrivateZipUpload(req);
    return res.status(status).json(body);
  };
  let extractDir = null;
  try {
    if (!zipFile && rawFiles.length === 0) {
      return await respond(400, { error: 'No file uploaded.' });
    }
    if (!await canProcessBulk(req.user.id, req.uploadAccountId)) {
      return await respond(403, {error:ACCOUNT_CHANGED});
    }
    if (rawFiles.length) {
      return await respond(503, { error: 'Local bulk PDF extraction is not yet available. Use Single Upload or Batch Mode. Hosted AI is disabled. No upload allowance was consumed.' });
    }
    if (zipFile && !isValidZipPath(zipFile.path)) {
      return await respond(400, {error:'File does not appear to be a valid ZIP.'});
    }
    // Never share an extraction directory between requests. A timestamp alone
    // can collide when two users upload in the same millisecond.
    extractDir = fs.mkdtempSync(path.join(privateZipWorkspace(req), 'bulk_'));

    const userId = req.user.id;

    if (zipFile) {
      // Unzip into an isolated temp directory. Source files are removed after the request —
      // only analysis results are stored long-term.
      // extractZipFile, not unzipper.Extract directly — see zipExtract.js
      // for the silent >16-file truncation bug found and fixed here.
      await extractZipFile(zipFile.path, extractDir, {
        maxEntries: 1000,
        maxFileBytes: config.maxUadZipSizeMb * 1024 ** 2,
        maxTotalBytes: config.maxBulkExpandedSizeMb * 1024 ** 2,
      });

      // Check signatures before treating entries as PDFs or nested ZIPs.
      const allPdfPaths = findPdfsRecursive(extractDir);
      const validPdfPaths = allPdfPaths.filter(isValidPdfPath);

      // A ZIP of PDFs remains unsupported; reject mixed bundles explicitly.
      const allZipPaths = findZipsRecursive(extractDir);
      const validZipPaths = allZipPaths.filter(isValidZipPath);

      if (validPdfPaths.length > 0 && validZipPaths.length > 0) {
        return await respond(400, {
          error: 'This ZIP contains both PDF files and nested UAD 3.6 ZIP files. Upload only UAD 3.6 ZIP exports here. For individual PDFs, use Single Upload or Batch Mode.',
        });
      }

      if (validZipPaths.length > 0) {
        if (validZipPaths.length > MAX_UAD_SUBZIPS) {
          return await respond(400, {
            error: `This ZIP contains ${validZipPaths.length} UAD 3.6 sub-ZIPs, which exceeds the limit of ${MAX_UAD_SUBZIPS} per upload. Please split this into smaller batches.`,
          });
        }
        const zipEntries = validZipPaths.map((fullPath) => ({ fullPath, fileName: path.relative(extractDir, fullPath) }));
        if (!await canProcessBulk(userId, req.uploadAccountId)) {
          return await respond(403, {error:ACCOUNT_CHANGED});
        }
        const result = await submitUadSubZips(userId, req.uploadAccountId, zipEntries, privateZipWorkspace(req));
        return await respond(200, result);
      }

      if (!validPdfPaths.length) return await respond(400, { error: 'No valid UAD 3.6 sub-ZIPs or PDF files found.' });
    }

    return await respond(503, { error: 'Local bulk PDF extraction is not yet available. Use Single Upload or Batch Mode. Hosted AI is disabled. No upload allowance was consumed.' });
  } catch (err) {
    const failure = publicUadUploadError(err);
    if (failure.status === 500) console.error('Bulk UAD upload processing failed');
    return await respond(failure.status, {error:failure.message});
  } finally {
    await cleanupPrivateZipUpload(req);
  }
});

bulkRouter.get('/bulk', requireAuth, asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, status, total_files, completed_files, failed_files, created_at, completed_at
     FROM bulk_jobs WHERE owner_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json(rows);
}));

bulkRouter.get('/bulk/:id', requireAuth, asyncHandler(async (req, res) => {
  const { rows: jobRows } = await pool.query(
    `SELECT id, status, total_files, completed_files, failed_files, created_at, completed_at
     FROM bulk_jobs WHERE id = $1 AND owner_id = $2`,
    [req.params.id, req.user.id]
  );
  if (jobRows.length === 0) return res.status(404).json({ error: 'Bulk job not found.' });

  const { rows: items } = await pool.query(
    `SELECT id, file_name, status, error_message, analysis_id FROM bulk_job_items WHERE bulk_job_id = $1 ORDER BY id`,
    [req.params.id]
  );
  res.json({ job: jobRows[0], items });
}));
