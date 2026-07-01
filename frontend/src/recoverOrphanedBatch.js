// backend/src/scripts/recoverOrphanedBatch.js
//
// One-time recovery for batches that succeeded on Anthropic's side but were
// never tracked in bulk_job_items (due to the earlier table-creation bug).
// Since the batch results are real, already-paid-for, and still retrievable,
// this pulls them down and saves them as real analyses results — matching
// the file names to existing pending `analyses` rows by creation order.
//
// Usage:
//   node src/scripts/recoverOrphanedBatch.js <bulkJobId> <anthropicBatchId>
//
// Example, for your two stuck jobs:
//   node src/scripts/recoverOrphanedBatch.js 1 msgbatch_01T6vVtgV5xk9iDCHybg46Ec
//   node src/scripts/recoverOrphanedBatch.js 2 msgbatch_01BVUARFY1HdsMcbtp4gGRKE

import { getBatchResults } from '../aiAnalysis.js';
import { computeScore } from '../scoring.js';
import { saveResult, markError, pool } from '../db.js';

async function run() {
  const [bulkJobIdStr, batchId] = process.argv.slice(2);
  if (!bulkJobIdStr || !batchId) {
    console.error('Usage: node src/scripts/recoverOrphanedBatch.js <bulkJobId> <anthropicBatchId>');
    process.exit(1);
  }
  const bulkJobId = parseInt(bulkJobIdStr, 10);

  // Find this job's analyses rows that are still pending — these were created
  // correctly at submission time, just never linked to the batch ID.
  const { rows: job } = await pool.query(`SELECT owner_id, total_files FROM bulk_jobs WHERE id = $1`, [bulkJobId]);
  if (job.length === 0) { console.error('Bulk job not found.'); process.exit(1); }

  const { rows: pendingAnalyses } = await pool.query(
    `SELECT id, file_name FROM analyses WHERE user_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT $2`,
    [job[0].owner_id, job[0].total_files]
  );

  console.log(`Found ${pendingAnalyses.length} pending analyses for this job's owner.`);

  const results = await getBatchResults(batchId);
  console.log(`Retrieved ${results.length} results from Anthropic.`);

  // Anthropic results don't carry the original file name — match by position,
  // since both lists were created in the same order at submission time.
  let i = 0;
  for (const result of results) {
    const analysis = pendingAnalyses[i];
    i++;
    if (!analysis) { console.warn('No matching pending analysis row left — skipping a result.'); continue; }

    if (result.ok) {
      try {
        const parsed = result.data;
        const scoreDetail = computeScore(parsed);
        parsed.qualityScore = scoreDetail.score;
        parsed.recommendation = scoreDetail.recommendation;
        parsed._scoreDetail = scoreDetail;
        await saveResult(analysis.id, {
          resultJson: parsed,
          qualityScore: scoreDetail.score,
          recommendation: scoreDetail.recommendation,
          biasRiskLevel: parsed.biasAnalysis?.riskLevel || 'none',
        });
        console.log(`  Saved result for "${analysis.file_name}"`);
      } catch (err) {
        await markError(analysis.id, err.message || 'Could not save recovered result.');
        console.error(`  Failed to save "${analysis.file_name}":`, err.message);
      }
    } else {
      await markError(analysis.id, result.error || 'Recovered batch item failed.');
      console.log(`  Marked "${analysis.file_name}" as errored:`, result.error);
    }
  }

  // Mark the bulk job itself as completed now that we've recovered its results.
  await pool.query(
    `UPDATE bulk_jobs SET status = 'completed', completed_files = $1, completed_at = now() WHERE id = $2`,
    [results.filter(r => r.ok).length, bulkJobId]
  );

  console.log('Done. Bulk job marked completed.');
  process.exit(0);
}

run().catch((err) => {
  console.error('Recovery failed:', err.message);
  process.exit(1);
});