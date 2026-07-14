// backend/src/routes/bulk.js
//
// POST /api/bulk      — upload a .zip of PDFs, kicks off batch processing.
//                       Creates a real `analyses` row per file immediately,
//                       so bulk results show up in normal History once done,
//                       exactly like single uploads.
// GET  /api/bulk      — list your bulk jobs
// GET  /api/bulk/:id  — status + item-level breakdown for one job
//
// Requires: npm install multer unzipper

import { Router } from 'express';
import multer from 'multer';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { requireAuth } from '../auth.js';
import { submitBatch, chunkIntoBatches } from '../aiAnalysis.js';
import { isValidPdfBuffer, isValidZipBuffer } from '../pdfValidation.js';
import { extractZipFile } from '../zipExtract.js';
import { ingestUadZip } from '../uadIngestion.js';
import { computeScore, buildBiasAnalysis } from '../scoring.js';
import {
  createAnalysisRow, createBulkJob, addBulkJobItem, pool,
  getAccountForUser, debitCredits, ESTIMATED_CENTS_PER_FILE,
  markProcessing, saveResult, markError,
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

// Accepts either a single 'file' field (a .zip, existing path) or a 'files'
// field with multiple entries (raw PDFs selected directly, no zip step —
// added so the Bulk Upload UI can offer a plain "select several PDFs" card
// alongside the ZIP card, matching Single Upload's two-explicit-options
// layout, without requiring the user to zip anything themselves first).
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 2 * 1024 * 1024 * 1024 } }); // 2GB ceiling, tune as needed
const uploadFields = upload.fields([{ name: 'file', maxCount: 1 }, { name: 'files', maxCount: 500 }]);

export const bulkRouter = Router();
bulkRouter.use(requireAuth);

// Shared by both intake shapes (unzipped .zip contents, or raw uploaded
// PDFs) once we have a flat list of { path, fileName } pairs on disk —
// credit enforcement, per-file analyses rows, and Batch API submission are
// identical either way.
async function submitBulkFiles(userId, res, fileEntries, skippedCount) {
  if (fileEntries.length === 0) {
    return res.status(400).json({ error: 'No valid PDF files found in the upload.' });
  }

  const bulkJobId = await createBulkJob(userId, fileEntries.length);

  // Prepaid credits enforcement — ONLY for invoiced (Enterprise) accounts.
  // This is the cash-flow protection: a bank on Net-60/90 invoice terms
  // pays for credits upfront, and bulk processing draws down from that
  // balance, so you never advance AI cost you haven't already been paid
  // for. Self-serve accounts are untouched here — that's a separate,
  // not-yet-built Stripe overage system.
  const account = await getAccountForUser(userId);
  if (account && account.billing_type === 'invoiced') {
    const estimatedCostCents = fileEntries.length * ESTIMATED_CENTS_PER_FILE;
    try {
      await debitCredits(account.id, estimatedCostCents, `Bulk job #${bulkJobId} — ${fileEntries.length} files`, bulkJobId);
    } catch (creditErr) {
      await pool.query(`DELETE FROM bulk_jobs WHERE id = $1`, [bulkJobId]); // clean up the job row, nothing was submitted
      return res.status(402).json({ error: creditErr.message });
    }
  }

  // Create a real analyses row per file up front — same as the single-upload
  // path — so each one is immediately visible in History as "processing"
  // and gets filled in by the poller exactly like a normal analysis would.
  const items = [];
  for (let i = 0; i < fileEntries.length; i++) {
    const { fullPath, fileName } = fileEntries[i];
    const base64Pdf = fs.readFileSync(fullPath).toString('base64');
    const analysisId = await createAnalysisRow({ userId, fileName });
    items.push({ customId: `bulk${bulkJobId}_item${i}`, fileName, base64Pdf, analysisId });
  }

  const chunks = chunkIntoBatches(items);
  for (const chunk of chunks) {
    const batchId = await submitBatch(chunk.map((c) => ({ customId: c.customId, base64Pdf: c.base64Pdf })));
    for (const item of chunk) {
      await addBulkJobItem(bulkJobId, item.fileName, batchId, item.customId, item.analysisId);
    }
  }

  res.json({ id: bulkJobId, totalFiles: items.length, batches: chunks.length, skippedInvalidFiles: skippedCount });
}

function isValidPdfPath(p) {
  const fd = fs.openSync(p, 'r');
  const header = Buffer.alloc(5);
  fs.readSync(fd, header, 0, 5, 0);
  fs.closeSync(fd);
  return isValidPdfBuffer(header);
}

export function isValidZipPath(p) {
  const fd = fs.openSync(p, 'r');
  const header = Buffer.alloc(4);
  fs.readSync(fd, header, 0, 4, 0);
  fs.closeSync(fd);
  return isValidZipBuffer(header);
}

// Processes N UAD 3.6 sub-ZIPs found inside one outer bulk ZIP. Each
// sub-ZIP runs the exact same ingestUadZip -> computeScore ->
// buildBiasAnalysis -> saveResult sequence routes/uad.js uses for a single
// UAD upload — no BullMQ, same reasoning: this is fast, synchronous,
// in-process work with no external API call, unlike the PDF/AI bulk path.
// Capped-concurrency worker pool (not fully sequential, not fully parallel)
// mirrors the frontend's runConcurrentBatch — avoids a burst of N
// simultaneous ZIP extractions on the backend if a large batch is uploaded.
const UAD_SUBZIP_CONCURRENCY = 4;

async function processOneUadSubZip(userId, zipPath, fileName) {
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uad_'));
  let analysisId = null;
  try {
    const buffer = fs.readFileSync(zipPath);
    const result = await ingestUadZip(buffer, extractDir);

    if (!result.normalized) {
      return { fileName, status: 'error', error: result.warnings.join(' ') || 'Could not map this ZIP to a scoreable appraisal.' };
    }

    analysisId = await createAnalysisRow({ userId, fileName });
    await markProcessing(analysisId);

    const parsed = result.normalized;
    const scoreDetail = computeScore(parsed);
    parsed.qualityScore = scoreDetail.score;
    parsed.recommendation = scoreDetail.recommendation;
    parsed._scoreDetail = scoreDetail;
    parsed.flags = scoreDetail.flags;
    parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);

    await saveResult(analysisId, {
      resultJson: parsed,
      qualityScore: scoreDetail.score,
      recommendation: scoreDetail.recommendation,
      biasRiskLevel: parsed.biasAnalysis.riskLevel,
    });

    return { fileName, status: 'done', analysisId };
  } catch (err) {
    if (analysisId) await markError(analysisId, err.message || 'Could not process UAD ZIP.');
    return { fileName, status: 'error', error: err.message || 'Could not process UAD ZIP.' };
  } finally {
    fs.rm(extractDir, { recursive: true, force: true }, () => {});
  }
}

// Distinct response shape from submitBulkFiles's { id, totalFiles, ... }
// (a bulk_jobs row id meant for async polling) — this path is synchronous
// and completes within the request, so there's no job to poll. The
// frontend distinguishes on the presence of `results` vs `id`.
async function submitUadSubZips(userId, res, zipEntries) {
  const results = new Array(zipEntries.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < zipEntries.length) {
      const i = nextIndex++;
      results[i] = await processOneUadSubZip(userId, zipEntries[i].fullPath, zipEntries[i].fileName);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(UAD_SUBZIP_CONCURRENCY, zipEntries.length); w++) workers.push(worker());
  await Promise.all(workers);

  res.json({ mode: 'uad-subzips', results });
}

bulkRouter.post('/bulk', uploadFields, async (req, res) => {
  const zipFile = req.files && req.files.file && req.files.file[0];
  const rawFiles = (req.files && req.files.files) || [];

  if (!zipFile && rawFiles.length === 0) {
    return res.status(400).json({ error: 'No file uploaded.' });
  }

  const cleanupPaths = [];
  if (zipFile) cleanupPaths.push(zipFile.path);
  for (const f of rawFiles) cleanupPaths.push(f.path);

  const extractDir = zipFile ? path.join(os.tmpdir(), 'bulk_' + Date.now()) : null;
  if (extractDir) fs.mkdirSync(extractDir, { recursive: true });

  try {
    let fileEntries = [];
    let skippedCount = 0;

    const userId = req.user.id;

    if (zipFile) {
      // Unzip into a temp directory. These PDFs are discarded after submission —
      // per the product decision, only analysis results are stored long-term.
      // extractZipFile, not unzipper.Extract directly — see zipExtract.js
      // for the silent >16-file truncation bug found and fixed here.
      await extractZipFile(zipFile.path, extractDir);

      // findPdfsRecursive only filters by .pdf extension — a renamed non-PDF file
      // would pass through. Check the actual file signature here, BEFORE credits
      // are debited below, so invoiced accounts are never charged for files that
      // aren't really PDFs (each would otherwise fail downstream anyway, but only
      // after the customer already paid for it).
      const allPdfPaths = findPdfsRecursive(extractDir);
      const validPdfPaths = allPdfPaths.filter(isValidPdfPath);

      // "ZIP of UAD 3.6 ZIPs" — a fundamentally different bulk shape (each
      // sub-ZIP is a whole appraisal, mapped deterministically, no AI call)
      // from "ZIP of PDFs" (each PDF needs AI extraction via the Batch API).
      // Detected by content, not by a separate upload control — see the
      // recon note in CLAUDE.md on why auto-detecting PDF-vs-ZIP-of-ZIPs
      // here is safe where auto-detecting PDF-vs-UAD-ZIP at the UI layer
      // previously wasn't: there's one entry point either way, and the
      // distinguishing signal is only knowable after opening the ZIP.
      const allZipPaths = findZipsRecursive(extractDir);
      const validZipPaths = allZipPaths.filter(isValidZipPath);

      if (validPdfPaths.length > 0 && validZipPaths.length > 0) {
        return res.status(400).json({
          error: 'This ZIP contains both PDF files and nested UAD 3.6 ZIP files — please upload one type at a time: a ZIP of individual PDF appraisals, or a ZIP containing multiple UAD 3.6 ZIP exports.',
        });
      }

      if (validZipPaths.length > 0) {
        if (validZipPaths.length > MAX_UAD_SUBZIPS) {
          return res.status(400).json({
            error: `This ZIP contains ${validZipPaths.length} UAD 3.6 sub-ZIPs, which exceeds the limit of ${MAX_UAD_SUBZIPS} per upload. Please split this into smaller batches.`,
          });
        }
        const zipEntries = validZipPaths.map((fullPath) => ({ fullPath, fileName: path.relative(extractDir, fullPath) }));
        await submitUadSubZips(userId, res, zipEntries);
        return;
      }

      skippedCount = allPdfPaths.length - validPdfPaths.length;
      fileEntries = validPdfPaths.map((fullPath) => ({ fullPath, fileName: path.relative(extractDir, fullPath) }));
    } else {
      // Raw multi-PDF path — same signature check, no unzip step needed.
      const validRaw = rawFiles.filter((f) => isValidPdfPath(f.path));
      skippedCount = rawFiles.length - validRaw.length;
      fileEntries = validRaw.map((f) => ({ fullPath: f.path, fileName: f.originalname }));
    }

    await submitBulkFiles(userId, res, fileEntries, skippedCount);
  } catch (err) {
    console.error('Bulk upload error:', err);
    res.status(500).json({ error: err.message || 'Could not process bulk upload.' });
  } finally {
    for (const p of cleanupPaths) fs.rm(p, { force: true }, () => {});
    if (extractDir) fs.rm(extractDir, { recursive: true, force: true }, () => {});
  }
});

bulkRouter.get('/bulk', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, status, total_files, completed_files, failed_files, created_at, completed_at
     FROM bulk_jobs WHERE owner_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json(rows);
});

bulkRouter.get('/bulk/:id', async (req, res) => {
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
});