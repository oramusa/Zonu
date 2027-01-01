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
import { pool, beginPdfProcessing, saveResult, markPdfTerminalError, listUnfinishedPdfCandidates } from './db.js';
import { createPdfFailureSweep, reconcileTerminalPdfJob } from './pdfFailureReconciliation.js';
import { createPdfSourceExpirySweep, PDF_QUEUE_RETENTION_OPTIONS, assertPdfSourceAvailable } from './pdfSourceExpiry.js';
import { createPdfTombstoneCompactionSweep, createReferenceTombstoneCompactionSweep } from './pdfTombstoneCompaction.js';
import { createRetentionReaders } from './pdfRetentionAudit.js';
import { resolvePrivatePdfSource, readPrivatePdfSource, cleanupCommittedPrivatePdfSource,
  sweepCommittedPrivatePdfSources, privatePdfSourcesEnabled, getFailedPrivatePdfSource,
  expireClaimedPrivatePdfSource, sweepClaimedPrivatePdfSources, sweepAbandonedPrivatePdfStages, getRemovedPrivatePdfSourceMetadata, claimPrivatePdfSubmission, confirmPrivatePdfSubmission, listUnconfirmedPrivatePdfSubmissions, recordPrivatePdfSubmissionUnconfirmed } from './privatePdfQueueSource.js';
import { createPrivatePdfFailureExpirySweep } from './privatePdfFailureExpiry.js';
import { createPrivatePdfSubmissionRecovery } from './privatePdfSubmission.js';

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
const producerConnection = new IORedis(config.redisUrl, {
  maxRetriesPerRequest: 1,
  enableOfflineQueue: false,
  connectTimeout: 5000,
  commandTimeout: 5000,
});

// The original PDF is removed immediately on success. Failed PDF payloads
// expire after the existing 24-hour threshold through a bounded independent
// sweep; terminal metadata remains available to repair a missed SQL update.
// Legacy producers may still carry BullMQ's older lazy-eviction options.
// This is not a guaranteed wall-clock deletion deadline during outages.
// Experimental reference jobs use a separate retry-safe expiry lifecycle.
export const analysisQueue = new Queue('appraisal-analysis', {
  connection: producerConnection,
  defaultJobOptions: PDF_QUEUE_RETENTION_OPTIONS,
});

// Do not log Redis connection URLs, credentials, or report payloads.
analysisQueue.on('error', () => console.error('PDF queue producer unavailable.'));
export const isPdfQueueReady = () => producerConnection.status === 'ready';
export const submitPdfJob = (name, data, options) =>
  submitQueueJob(analysisQueue, producerConnection, name, data, options);
const referenceSubmission = privatePdfSourcesEnabled
  ? createPrivatePdfSubmissionRecovery(producerConnection,{
      claim:claimPrivatePdfSubmission,confirm:confirmPrivatePdfSubmission,
      list:listUnconfirmedPrivatePdfSubmissions,unconfirmed:recordPrivatePdfSubmissionUnconfirmed,
    },submitPdfJob)
  : null;
export const submitPrivatePdfReference = reference => referenceSubmission.submitOnce(reference);

// Worker process — pulls jobs off the queue at controlled concurrency.
export const worker = new Worker(
  'appraisal-analysis',
  async (job) => {
    // A manually retried tombstone cannot reopen a report or parse a missing source.
    assertPdfSourceAvailable(job);
    const { analysisId, base64Pdf, policyContext, riskThresholds = {} } = job.data;
    const source = await resolvePrivatePdfSource(job);
    try {
      if (!await beginPdfProcessing(analysisId)) {
        if (source) await cleanupCommittedPrivatePdfSource(source).catch(() =>
          console.error('Private PDF source cleanup will be retried.'));
        return;
      }
      const parsed = await extractLocalPdf(source ? await readPrivatePdfSource(source) : base64Pdf, riskThresholds);
      const scoreDetail = parsed._scoreDetail;
      attachPolicyReview(parsed, policyContext, { ingestionPath: 'legacy-pdf' });

      await saveResult(analysisId, {
        resultJson: parsed,
        qualityScore: scoreDetail.score,
        recommendation: scoreDetail.recommendation,
        biasRiskLevel: 'unknown',
      });
      if (source) await cleanupCommittedPrivatePdfSource(source).catch(() =>
        console.error('Private PDF source cleanup will be retried.'));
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
const expireSources = createPdfSourceExpirySweep(producerConnection);
const compactTombstones = createPdfTombstoneCompactionSweep(producerConnection,
  createRetentionReaders(producerConnection, pool).getReportMetadata);
const expireReferenceSources = privatePdfSourcesEnabled
  ? createPrivatePdfFailureExpirySweep(producerConnection,{getFailedSource:getFailedPrivatePdfSource,expireClaim:expireClaimedPrivatePdfSource})
  : null;
const compactReferenceTombstones = privatePdfSourcesEnabled
  ? createReferenceTombstoneCompactionSweep(producerConnection,getRemovedPrivatePdfSourceMetadata)
  : null;
let sweepTimer;
function reconcileUnfinishedReports() {
  // Previously authorized SQL claims can be resumed independently of Redis.
  void sweepAbandonedPrivatePdfStages().catch(() => console.error('Abandoned private PDF stage sweep unavailable.'));
  void sweepClaimedPrivatePdfSources().catch(() => console.error('Claimed private PDF source sweep unavailable.'));
  if (!isPdfQueueReady()) return;
  if (referenceSubmission) void referenceSubmission.sweep().catch(() => console.error('Private PDF submission sweep unavailable.'));
  if (expireReferenceSources) void expireReferenceSources().then(() => compactReferenceTombstones())
    .catch(() => console.error('Private PDF expiry or compaction sweep unavailable.'));
  void sweepCommittedPrivatePdfSources().catch(() => console.error('Private PDF source cleanup sweep unavailable.'));
  void sweep().catch(() => console.error('PDF failure sweep unavailable.'));
  // Independent of PostgreSQL availability and new queue traffic.
  // Compact only after the expiry pass; SQL reconciliation remains separate.
  void expireSources().then(() => compactTombstones())
    .catch(() => console.error('PDF source retention sweep unavailable.'));
}
worker.on('ready', () => {
  if (sweepTimer) return;
  reconcileUnfinishedReports();
  sweepTimer = setInterval(reconcileUnfinishedReports, 30000);
  sweepTimer.unref();
});
worker.on('closed', () => { clearInterval(sweepTimer); sweepTimer = undefined; });
