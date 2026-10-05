/* ============================================================================
 * backend/src/bulkPoller.js
 *
 * Run separately as its own process: `npm run bulk-poller`
 * (add "bulk-poller": "node --watch src/bulkPoller.js" to package.json scripts)
 *
 * Checks every pending Anthropic Batch on an interval. When a batch finishes,
 * pulls its results and writes them into `analyses` using the exact same
 * scoring module and save/error functions your real-time queue worker uses
 * (computeScore, saveResult, markError) — so bulk results are indistinguishable
 * from single-upload results once done, and show up in normal History.
 * ============================================================================ */
import { config } from './config.js';
import { getBatchStatus, getBatchResults } from './aiAnalysis.js';
import { computeScore, buildBiasAnalysis } from './scoring.js';
import { attachPolicyReview } from './policyReview.js';
import { saveResult, markError } from './db.js';
import {
  listPendingBatchIds, getBulkJobItemByCustomId,
  markBulkItemDone, markBulkItemError, refreshBulkJobStatus,
} from './db.js';

const POLL_INTERVAL_MS = 60 * 1000; // check every 60s — tune based on expected batch volume

async function processBatch(batchId) {
  const status = await getBatchStatus(batchId);
  if (status.processing_status !== 'ended') {
    return; // still processing — check again next interval
  }

  const results = await getBatchResults(batchId);
  const touchedJobIds = new Set();

  for (const result of results) {
    const item = await getBulkJobItemByCustomId(batchId, result.customId);
    if (!item) continue; // shouldn't happen, but don't crash the whole batch over one mismatch
    touchedJobIds.add(item.bulk_job_id);

    if (result.ok) {
      try {
        const parsed = result.data;
        const scoreDetail = computeScore(parsed);
        parsed.qualityScore = scoreDetail.score;
        parsed.recommendation = scoreDetail.recommendation;
        parsed._scoreDetail = scoreDetail;
        // Same merge queue.js does for the real-time path — the AI always leaves
        // biasAnalysis at riskLevel:"none", so without this, bulk-processed
        // reports would never surface real Fair Housing findings at all.
        parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);
        attachPolicyReview(parsed, {}, { ingestionPath: 'bulk-pdf' });
        await saveResult(item.analysis_id, {
          resultJson: parsed,
          qualityScore: scoreDetail.score,
          recommendation: scoreDetail.recommendation,
          biasRiskLevel: parsed.biasAnalysis.riskLevel,
        });
        await markBulkItemDone(item.id);
      } catch (err) {
        await markError(item.analysis_id, err.message || 'Could not save bulk result.');
        await markBulkItemError(item.id, err.message || 'Could not save bulk result.');
      }
    } else {
      await markError(item.analysis_id, result.error || 'Bulk analysis failed.');
      await markBulkItemError(item.id, result.error || 'Bulk analysis failed.');
    }
  }

  for (const bulkJobId of touchedJobIds) {
    await refreshBulkJobStatus(bulkJobId);
  }
}

async function pollOnce() {
  try {
    const batchIds = await listPendingBatchIds();
    for (const batchId of batchIds) {
      await processBatch(batchId);
    }
  } catch (err) {
    console.error('Bulk poller error:', err.message);
  }
}

// Self-rescheduling instead of setInterval: setInterval fires on a fixed
// schedule regardless of whether the previous run finished, which risks two
// overlapping poll cycles touching the same batch at once if a batch has
// enough items that processing takes longer than POLL_INTERVAL_MS. This
// guarantees one poll always fully completes before the next one starts.
async function scheduleNextPoll() {
  await pollOnce();
  setTimeout(scheduleNextPoll, POLL_INTERVAL_MS);
}

console.log('Bulk poller started, checking every', POLL_INTERVAL_MS / 1000, 'seconds');
scheduleNextPoll();
