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
import unzipper from 'unzipper';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { requireAuth } from '../auth.js';
import { submitBatch, chunkIntoBatches } from '../aiAnalysis.js';
import { isValidPdfBuffer } from '../pdfValidation.js';
import {
  createAnalysisRow, createBulkJob, addBulkJobItem, pool,
  getAccountForUser, debitCredits, ESTIMATED_CENTS_PER_FILE,
} from '../db.js';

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

const upload = multer({ dest: os.tmpdir(), limits: { fileSize: 2 * 1024 * 1024 * 1024 } }); // 2GB zip ceiling, tune as needed

export const bulkRouter = Router();
bulkRouter.use(requireAuth);

bulkRouter.post('/bulk', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

  const extractDir = path.join(os.tmpdir(), 'bulk_' + Date.now());
  fs.mkdirSync(extractDir, { recursive: true });

  try {
    // Unzip into a temp directory. These PDFs are discarded after submission —
    // per the product decision, only analysis results are stored long-term.
    await fs.createReadStream(req.file.path)
      .pipe(unzipper.Extract({ path: extractDir }))
      .promise();

    // findPdfsRecursive only filters by .pdf extension — a renamed non-PDF file
    // would pass through. Check the actual file signature here, BEFORE credits
    // are debited below, so invoiced accounts are never charged for files that
    // aren't really PDFs (each would otherwise fail downstream anyway, but only
    // after the customer already paid for it).
    const allPdfPaths = findPdfsRecursive(extractDir);
    const pdfPaths = allPdfPaths.filter((p) => {
      const fd = fs.openSync(p, 'r');
      const header = Buffer.alloc(5);
      fs.readSync(fd, header, 0, 5, 0);
      fs.closeSync(fd);
      return isValidPdfBuffer(header);
    });
    const skippedCount = allPdfPaths.length - pdfPaths.length;
    if (pdfPaths.length === 0) {
      return res.status(400).json({ error: 'No valid PDF files found in the uploaded zip.' });
    }

    const userId = req.user.id;
    const bulkJobId = await createBulkJob(userId, pdfPaths.length);

    // Prepaid credits enforcement — ONLY for invoiced (Enterprise) accounts.
    // This is the cash-flow protection: a bank on Net-60/90 invoice terms
    // pays for credits upfront, and bulk processing draws down from that
    // balance, so you never advance AI cost you haven't already been paid
    // for. Self-serve accounts are untouched here — that's a separate,
    // not-yet-built Stripe overage system.
    const account = await getAccountForUser(userId);
    if (account && account.billing_type === 'invoiced') {
      const estimatedCostCents = pdfPaths.length * ESTIMATED_CENTS_PER_FILE;
      try {
        await debitCredits(account.id, estimatedCostCents, `Bulk job #${bulkJobId} — ${pdfPaths.length} files`, bulkJobId);
      } catch (creditErr) {
        await pool.query(`DELETE FROM bulk_jobs WHERE id = $1`, [bulkJobId]); // clean up the job row, nothing was submitted
        return res.status(402).json({ error: creditErr.message });
      }
    }

    // Create a real analyses row per file up front — same as the single-upload
    // path — so each one is immediately visible in History as "processing"
    // and gets filled in by the poller exactly like a normal analysis would.
    const items = [];
    for (let i = 0; i < pdfPaths.length; i++) {
      const fullPath = pdfPaths[i];
      const fileName = path.relative(extractDir, fullPath); // keep the nested path for display, e.g. "batch1/comp_204.pdf"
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
  } catch (err) {
    console.error('Bulk upload error:', err);
    res.status(500).json({ error: err.message || 'Could not process bulk upload.' });
  } finally {
    fs.rm(req.file.path, { force: true }, () => {});
    fs.rm(extractDir, { recursive: true, force: true }, () => {});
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