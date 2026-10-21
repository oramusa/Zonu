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
import { analyzeAppraisalPdf } from './aiAnalysis.js';
import { computeScore, buildBiasAnalysis } from './scoring.js';
import { attachPolicyReview } from './policyReview.js';
import { markProcessing, saveResult, markError } from './db.js';

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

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
//     corrupt PDF, a scan-quality issue, an unusual layout). A bounded
//     24-hour window preserves that visibility without indefinite
//     retention. Note this IS a narrower, disclosed exception to "processed
//     and discarded" — the landing page claim as worded doesn't distinguish
//     success from failure, so if that distinction matters for the claim's
//     accuracy, that's a wording question for the landing page, not
//     something this code change resolves on its own.
//   - Neither option stores/affects anything in Postgres — result_json,
//     quality_score, etc. are written by saveResult()/markError() in the
//     worker below regardless of Redis job retention. Removing the job from
//     Redis only removes the BullMQ job record (including its base64Pdf
//     payload); the actual saved analysis result is untouched either way.
//   - If 24 hours doesn't match the intended data-retention posture for
//     failed jobs, that's the one number to change — reconsider before
//     relying on this as the final word for a compliance-sensitive claim.
export const analysisQueue = new Queue('appraisal-analysis', {
  connection,
  defaultJobOptions: {
    removeOnComplete: true,                   // instant — see reasoning above
    removeOnFail: { age: 24 * 60 * 60 },      // 24 hours
  },
});

// Worker process — pulls jobs off the queue at controlled concurrency.
export const worker = new Worker(
  'appraisal-analysis',
  async (job) => {
    const { analysisId, base64Pdf, policyContext } = job.data;
    await markProcessing(analysisId);
    try {
      const parsed = await analyzeAppraisalPdf(base64Pdf);
      const scoreDetail = computeScore(parsed);
      parsed.qualityScore = scoreDetail.score;
      parsed.recommendation = scoreDetail.recommendation;
      parsed._scoreDetail = scoreDetail;

      // Merge Fair Housing findings from the deterministic scoring engine
      // back into biasAnalysis so the frontend can find them in the expected
      // location. The AI no longer generates these — scoring.js does.
      // buildBiasAnalysis is shared with bulkPoller.js — do not duplicate this logic.
      parsed.biasAnalysis = buildBiasAnalysis(scoreDetail);
      attachPolicyReview(parsed, policyContext, { ingestionPath: 'legacy-pdf' });

      await saveResult(analysisId, {
        resultJson: parsed,
        qualityScore: scoreDetail.score,
        recommendation: scoreDetail.recommendation,
        biasRiskLevel: parsed.biasAnalysis.riskLevel,
      });
    } catch (err) {
      await markError(analysisId, err.message || 'Analysis failed');
      throw err;
    }
  },
  { connection, concurrency: config.queueConcurrency }
);

worker.on('failed', (job, err) => {
  console.error(`Job ${job.id} failed:`, err.message);
});
