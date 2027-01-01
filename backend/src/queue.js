/* ============================================================================
 * Run separately as its own process: `npm run worker`
 * Scales horizontally — run multiple worker processes/containers as volume grows.
 *
 * WHY A QUEUE: at real volume (millions/year) you cannot fire one HTTP
 * request -> one synchronous AI API call. Uploads are enqueued instantly,
 * a pool of workers processes them at a controlled concurrency, and the
 * frontend polls (or gets a webhook/SSE) for status. This also gives you
 * automatic retries if the AI API call fails.
 * ============================================================================ */
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { config } from './config.js';
import { submitQueueJob } from './queueSubmission.js';
import { extractLocalPdf } from './localPdf.js';
import { attachPolicyReview } from './policyReview.js';
import { beginPdfProcessing, saveResult, markPdfTerminalError, listUnfinishedPdfCandidates } from './db.js';
import { createPdfFailureSweep, reconcileTerminalPdfJob } from './pdfFailureReconciliation.js';
import { FAILED_PDF_RETENTION_SECONDS } from './pdfRetentionAudit.js';

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
const producerConnection = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 5000,
  commandTimeout: 5000,
});

// removeOnComplete/removeOnFail (2026-07-29 fix) — set here at the Queue
// level (defaultJobOptions), not on the individual .add() call in
// analyze.js. This is the more correct place architecturally: it ties the
// retention policy to the queue itself, so ANY future caller that adds a job
// to this queue inherits it automatically, rather than relying on every
// call site remembering to set it — which is exactly how this bug happened
// in the first place (analyze.js's .add() call never set either option).
//
// WHY THIS MATTERS: job.data for this queue includes the full original PDF,
// base64-encoded (see analyze.js) — BullMQ's own documented default is to
// keep completed AND failed jobs in Redis indefinitely (no TTL) unless
// removeOnComplete/removeOnFail is set. Confirmed live in this dev
// environment before this fix: 19 completed jobs sitting in Redis, one
// pulled directly and found to contain a full ~14MB original PDF with no
// TTL. This directly contradicted the landing page's "original PDFs are
// processed and discarded" claim — it isn't a hypothetical risk, it was
// the actual default behavior of every single-PDF upload.
//
// RETENTION WINDOW — a real product/ops tradeoff, flagged rather than
// picked silently:
//   - removeOnComplete: true (instant removal on success). Chosen over a
//     short age-based window (e.g. { age: 3600 }) deliberately: this is a
//     compliance-facing claim ("original PDFs are processed and discarded")
//     on a landing page read by prospective institutional customers, and
//     BullMQ's age-based eviction is explicitly best-effort/lazy — its own
//     docs state aged jobs are "only removed once another job completes
//     after their expiration," not on a timer. That means an age window
//     doesn't actually guarantee removal within that window under low
//     traffic (the exact scenario a single stalled/quiet queue could hit) —
//     a boolean true removes the job the moment it completes, no lazy
//     eviction dependency, which is the only setting that makes "discarded"
//     literally true rather than "usually true soon-ish."
//   - removeOnFail: age 24 hours (NOT instant). Failed jobs are rarer, and
//     their debugging value is real (job.data includes the error context
//     alongside the PDF that failed to extract — e.g. was it a genuinely
//     corrupt PDF, a scan-quality issue, an unusual layout). A nominal
//     24-hour age threshold preserves that visibility, but eviction is
//     lazy and does not guarantee deletion by that deadline. Note this IS
//     a narrower, disclosed exception to "processed and discarded" — the landing page claim as worded doesn't distinguish
//     success from failure, so if that distinction matters for the claim's
//     accuracy, that's a wording question for the landing page, not
//     something this code change resolves on its own.
//   - Neither option stores/affects anything in Postgres — result_json,
//     quality_score, etc. are written by the worker below. Removing the Redis job record does not
//     delete saved SQL results, but expiration can erase failure evidence
//     before SQL reconciliation after a prolonged outage.
//   - If 24 hours doesn't match the intended data-retention posture for
//     failed jobs, that's the one number to change — reconsider before
//     relying on this as the final word for a compliance-sensitive claim.
export const analysisQueue = new Queue('appraisal-analysis', {
  connection: producerConnection,
  defaultJobOptions: {
    removeOnComplete: true,                   // instant — see reasoning above
    removeOnFail: { age: FAILED_PDF_RETENTION_SECONDS },      // 24 hours
  },
});

// Do not log Redis connection URLs, credentials, or report payloads.
analysisQueue.on('error', () => console.error('PDF queue producer unavailable.'));
export const isPdfQueueReady = () => producerConnection.status === 'ready';
export const submitPdfJob = (name, data, options) =>
  submitQueueJob(analysisQueue, producerConnection, name, data, options);

// Worker process — pulls jobs off the queue at controlled concurrency.
export const worker = new Worker(
  'appraisal-analysis',
  async (job) => {
    const { analysisId, base64Pdf, policyContext, riskThresholds = {} } = job.data;
    try {
      if (!await beginPdfProcessing(analysisId)) return;
      const parsed = await extractLocalPdf(base64Pdf, riskThresholds);
      const scoreDetail = parsed._scoreDetail;
      attachPolicyReview(parsed, policyContext, { ingestionPath: 'legacy-pdf' });

      await saveResult(analysisId, {
        resultJson: parsed,
        qualityScore: scoreDetail.score,
        recommendation: scoreDetail.recommendation,
        biasRiskLevel: 'unknown',
      });
    } catch (err) {
      // BullMQ increments attemptsMade after the processor throws. Until the
      // final configured attempt, keep the report pollable as processing.
      const lastAttempt = (job.attemptsMade ?? 0) + 1 >= (job.opts?.attempts || 1);
      if (lastAttempt) {
        await markPdfTerminalError(analysisId, 'PDF analysis failed after processing attempts. No hosted AI was used.');
      }
      throw err;
    }
  },
  { connection, concurrency: Math.min(config.queueConcurrency, 2) }
);

worker.on('error', () => console.error('PDF queue worker unavailable.'));
worker.on('failed', (job) => {
  console.error('PDF job attempt failed.');
  // BullMQ can fail an excessively stalled job without calling the processor.
  // A failed event can also mean a retry, so check the persisted queue state.
  void reconcileTerminalPdfJob(analysisQueue, job, markPdfTerminalError)
    .catch(() => console.error('PDF terminal failure reconciliation unavailable.'));
});

const sweep = createPdfFailureSweep({
  listCandidates: listUnfinishedPdfCandidates,
  getState: id => analysisQueue.getJobState(id),
  markFailed: markPdfTerminalError,
});
let sweepTimer;
function reconcileUnfinishedReports() {
  if (!isPdfQueueReady()) return;
  void sweep().catch(() => console.error('PDF failure sweep unavailable.'));
}
worker.on('ready', () => {
  if (sweepTimer) return;
  reconcileUnfinishedReports();
  sweepTimer = setInterval(reconcileUnfinishedReports, 30000);
  sweepTimer.unref();
});
worker.on('closed', () => { clearInterval(sweepTimer); sweepTimer = undefined; });
