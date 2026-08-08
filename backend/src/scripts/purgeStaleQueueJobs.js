// backend/src/scripts/purgeStaleQueueJobs.js
//
// One-time cleanup (2026-07-29) for the Redis/BullMQ job-retention data-
// exposure fix — see queue.js's defaultJobOptions comment for the full
// story. Before that fix, every completed/failed 'appraisal-analysis' job
// was kept in Redis forever, full base64-encoded original PDF included
// (job.data.base64Pdf). The code fix only prevents this going forward —
// jobs that already completed/failed before the fix was deployed are
// unaffected by it and keep sitting in Redis with their PDF payload intact
// until something explicitly removes them. This script is that something.
//
// Safe to run: every job this touches is already terminal (completed or
// failed) — the real analysis result (or error) was already written to
// Postgres by the worker (saveResult()/markError() in queue.js) before the
// job reached either state, so removing the Redis job record here does not
// affect anything a user can see in the app. This only removes the BullMQ
// job record itself (including its base64Pdf payload) from Redis.
//
// Usage:
//   node src/scripts/purgeStaleQueueJobs.js           # deletes completed + failed jobs
//   node src/scripts/purgeStaleQueueJobs.js --dry-run  # reports counts/sizes only, deletes nothing

import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { config } from '../config.js';

async function run() {
  const dryRun = process.argv.includes('--dry-run');
  const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue('appraisal-analysis', { connection });

  let totalRemoved = 0;
  let totalBytesFreed = 0;

  for (const state of ['completed', 'failed']) {
    const jobs = await queue.getJobs([state], 0, -1);
    console.log(`Found ${jobs.length} ${state} job(s).`);

    for (const job of jobs) {
      const hasPdf = job.data && typeof job.data.base64Pdf === 'string';
      const size = hasPdf ? job.data.base64Pdf.length : 0;
      totalBytesFreed += size;

      if (dryRun) {
        console.log(`  [dry-run] would remove job ${job.id} (state=${state}, analysisId=${job.data && job.data.analysisId}, base64Pdf bytes=${size})`);
        continue;
      }

      await job.remove();
      totalRemoved++;
      console.log(`  removed job ${job.id} (state=${state}, analysisId=${job.data && job.data.analysisId}, base64Pdf bytes=${size})`);
    }
  }

  console.log(
    dryRun
      ? `\nDry run complete. ${totalBytesFreed} base64Pdf bytes would be freed.`
      : `\nDone. Removed ${totalRemoved} job(s), freed ${totalBytesFreed} base64Pdf bytes from Redis.`
  );

  await queue.close();
  await connection.quit();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
