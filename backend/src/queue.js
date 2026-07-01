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
import { computeScore } from './scoring.js';
import { markProcessing, saveResult, markError } from './db.js';

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

export const analysisQueue = new Queue('appraisal-analysis', { connection });

// Worker process — pulls jobs off the queue at controlled concurrency.
export const worker = new Worker(
  'appraisal-analysis',
  async (job) => {
    const { analysisId, base64Pdf } = job.data;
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
      const fhFlags = scoreDetail.fairHousingFlags || [];
      parsed.biasAnalysis = {
        riskLevel: fhFlags.length > 0 ? 'high' : 'none',
        findings: fhFlags.map(function(f) {
          return {
            quote: f.context || f.term,
            category: f.label || 'Fair Housing language',
            explanation: f.explanation,
          };
        }),
        summary: fhFlags.length > 0
          ? fhFlags.length + ' Fair Housing indicator(s) detected by AppraisalIQ deterministic scoring engine.'
          : 'No Fair Housing indicators detected.',
      };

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
