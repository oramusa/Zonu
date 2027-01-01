import { UnrecoverableError } from 'bullmq';
import { FAILED_PDF_RETENTION_SECONDS, RETENTION_AUDIT_BATCH_SIZE } from './pdfRetentionAudit.js';

// Do not let traffic-driven BullMQ eviction erase the only evidence that
// an interrupted job failed before PostgreSQL becomes available. Keep the
// terminal job state, but expire its original source independently.
export const PDF_QUEUE_RETENTION_OPTIONS = Object.freeze({
  removeOnComplete: true,
  removeOnFail: false,
});
export const PDF_EXPIRED_SOURCE = 'The failed PDF source has expired. Upload a new report if another analysis is required.';
export function assertPdfSourceAvailable(job) {
  if (job.data?.sourceExpired === true) throw new UnrecoverableError(PDF_EXPIRED_SOURCE);
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The state, age, lock, and payload replacement are checked atomically.
// Never read/decode the original PDF. Replacing the entire JSON data field
// also removes policy context and any other request metadata. Retain just
// the stable analysis ID and an explicit tombstone for reconciliation.
const EXPIRE_SOURCE = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score then return 0 end
local clock = redis.call('TIME')
local cutoff = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000) - tonumber(ARGV[2])
if tonumber(score) > cutoff then return 0 end
if redis.call('EXISTS', KEYS[3]) ~= 0 then return 0 end
if redis.call('HGET', KEYS[2], 'name') ~= 'analyze' then return 0 end
if tonumber(redis.call('HGET', KEYS[2], 'finishedOn')) ~= tonumber(score) then return 0 end
if redis.call('HGET', KEYS[2], 'pdfSourceExpired') == '1' then return 0 end
redis.call('HSET', KEYS[2], 'data', ARGV[3], 'pdfSourceExpired', '1')
return 1
`;

export function createPdfSourceExpirySweep(redis, queuePrefix = 'bull:appraisal-analysis') {
  const failedKey = queuePrefix + ':failed';
  const age = FAILED_PDF_RETENTION_SECONDS * 1000;
  let offset = 0;
  let running = false;
  return async function expireSources() {
    if (running) return { checked: 0, expired: 0, busy: true };
    running = true;
    try {
      const [seconds, microseconds] = await redis.time();
      const cutoff = Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000) - age;
      const ids = await redis.zrangebyscore(failedKey, 0, cutoff, 'LIMIT', offset, RETENTION_AUDIT_BATCH_SIZE);
      let expired = 0;
      for (const id of ids) {
        // Pre-UUID jobs cannot be mapped safely without reading their payload.
        if (UUID.test(id)) {
          const replacement = JSON.stringify({ analysisId: id, sourceExpired: true });
          expired += Number(await redis.eval(EXPIRE_SOURCE, 3,
            failedKey, queuePrefix + ':' + id, queuePrefix + ':' + id + ':lock',
            id, age, replacement));
        }
      }
      offset = ids.length === RETENTION_AUDIT_BATCH_SIZE ? offset + ids.length : 0;
      return { checked: ids.length, expired, busy: false };
    } finally {
      running = false;
    }
  };
}
