import { FAILED_PDF_RETENTION_SECONDS, RETENTION_AUDIT_BATCH_SIZE } from './pdfRetentionAudit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Only app-owned standalone PDF tombstones are eligible. Do not delete
// arbitrary BullMQ jobs, parent/dependent/repeat jobs, or jobs with live
// source data. The expected terminal timestamp is a compare-and-set token;
// a retry between the SQL read and Redis mutation invalidates the token.
// All Redis conditions and removal occur in one atomic script.
const COMPACT_TOMBSTONE = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score or tonumber(score) ~= tonumber(ARGV[2]) then return 0 end
local clock = redis.call('TIME')
local cutoff = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000) - tonumber(ARGV[3])
if tonumber(score) > cutoff then return 0 end
if redis.call('EXISTS', KEYS[3]) ~= 0 then return 0 end
if redis.call('HGET', KEYS[2], 'name') ~= ARGV[5] then return 0 end
if tonumber(redis.call('HGET', KEYS[2], 'finishedOn')) ~= tonumber(score) then return 0 end
if redis.call('HGET', KEYS[2], 'pdfSourceExpired') ~= '1' then return 0 end
if redis.call('HGET', KEYS[2], 'data') ~= ARGV[4] then return 0 end
if ARGV[5] == 'analyze-reference' then
  if redis.call('HGET', KEYS[2], 'pdfSourceExpiredRef') ~= ARGV[6] or
     redis.call('HGET', KEYS[2], 'pdfSourceExpiredAt') ~= ARGV[7] or
     not tonumber(ARGV[7]) or tonumber(ARGV[7]) > cutoff or
     redis.call('HEXISTS', KEYS[2], 'pdfSourceExpiryClaim') == 1 or
     redis.call('ZSCORE', KEYS[16], ARGV[8]) then return 0 end
else
  if redis.call('HEXISTS', KEYS[2], 'pdfSourceExpiredRef') == 1 or
     redis.call('HEXISTS', KEYS[2], 'pdfSourceExpiredAt') == 1 or
     redis.call('HEXISTS', KEYS[2], 'pdfSourceExpiryClaim') == 1 then return 0 end
end
if redis.call('HEXISTS', KEYS[2], 'parentKey') == 1 or
   redis.call('HEXISTS', KEYS[2], 'parent') == 1 or
   redis.call('HEXISTS', KEYS[2], 'deid') == 1 or
   redis.call('HEXISTS', KEYS[2], 'rjk') == 1 then return 0 end
for i = 5, 8 do
  if redis.call('EXISTS', KEYS[i]) ~= 0 then return 0 end
end
for i = 9, 12 do
  if redis.call('ZSCORE', KEYS[i], ARGV[1]) then return 0 end
end
-- The normal BullMQ retry removes failed membership atomically. Also
-- refuse ambiguous/corrupt mixed list membership, with a strict scan bound.
for i = 13, 15 do
  if redis.call('LLEN', KEYS[i]) > 1000 then return 0 end
  if redis.call('LPOS', KEYS[i], ARGV[1]) then return 0 end
end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('DEL', KEYS[2], KEYS[4])
return 1
`;

export function hasSafeTerminalReport(row) {
  if (!row) return false;
  return (row.status === 'done' && row.hasResult === true && row.hasCompletion === true && row.hasError === false) ||
    (row.status === 'error' && row.hasResult === false && row.hasCompletion === true &&
     row.hasError === true && row.hasScoreOrRecommendation === false);
}

// Compaction only reads SQL; legacy inline expiry stays independent of SQL.
// Failed SQL reads leave the Redis tombstone intact for a future scan.
function createTombstoneSweep(redis, getReportMetadata, queuePrefix, referenceMode) {
  const failed = queuePrefix + ':failed';
  const age = FAILED_PDF_RETENTION_SECONDS * 1000;
  let offset = 0;
  let running = false;
  return async function compact() {
    if (running) return { checked: 0, compacted: 0, busy: true };
    running = true;
    try {
      const [seconds, microseconds] = await redis.time();
      const cutoff = Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000) - age;
      const entries = await redis.zrangebyscore(failed, 0, cutoff, 'WITHSCORES', 'LIMIT', offset, RETENTION_AUDIT_BATCH_SIZE);
      let compacted = 0;
      for (let i = 0; i < entries.length; i += 2) {
        const id = entries[i], finishedAt = Number(entries[i + 1]);
        if (!UUID.test(id) || !Number.isFinite(finishedAt)) continue;
        const job = queuePrefix + ':' + id;
        // Read only small metadata fields. Never fetch a job or its data.
        if (await redis.hget(job, 'pdfSourceExpired') !== '1') continue;
        let reference, finalizedAt, claimMember;
        if (referenceMode) {
          if (await redis.hget(job, 'name') !== 'analyze-reference') continue;
          reference = await redis.hget(job, 'pdfSourceExpiredRef');
          finalizedAt = await redis.hget(job, 'pdfSourceExpiredAt');
          // Old reference tombstones without the exact finalization
          // evidence are intentionally retained. Retain new tombstones
          // for a full additional 24 hours after finalization.
          if (!UUID.test(reference ?? '') || !/^\d{1,16}$/.test(finalizedAt ?? '') ||
              !Number.isSafeInteger(Number(finalizedAt)) || Number(finalizedAt) <= 0 ||
              Number(finalizedAt) > cutoff) continue;
          claimMember = JSON.stringify({analysisId:id,sourceRef:reference});
        }
        if (!hasSafeTerminalReport(await getReportMetadata(id, reference))) continue;
        const replacement = JSON.stringify({ analysisId: id, sourceExpired: true });
        const keys = [failed, job, job + ':lock', job + ':logs',
          job + ':dependencies', job + ':processed', job + ':failed', job + ':unsuccessful',
          queuePrefix + ':completed', queuePrefix + ':delayed', queuePrefix + ':prioritized', queuePrefix + ':waiting-children',
          queuePrefix + ':active', queuePrefix + ':wait', queuePrefix + ':paused'];
        const args = [id, finishedAt, age, replacement, referenceMode ? 'analyze-reference' : 'analyze'];
        if (referenceMode) {
          keys.push(queuePrefix + ':private-source-expiry-claims');
          args.push(reference, finalizedAt, claimMember);
        }
        compacted += Number(await redis.eval(COMPACT_TOMBSTONE, keys.length, ...keys, ...args));
      }
      const checked = entries.length / 2;
      // Removed entries no longer occupy a sorted-set rank.
      offset = checked === RETENTION_AUDIT_BATCH_SIZE ? offset + checked - compacted : 0;
      return { checked, compacted, busy: false };
    } finally {
      running = false;
    }
  };
}


export function createPdfTombstoneCompactionSweep(redis, getReportMetadata, queuePrefix = 'bull:appraisal-analysis') {
  return createTombstoneSweep(redis, getReportMetadata, queuePrefix, false);
}

export function createReferenceTombstoneCompactionSweep(redis, getRemovedSourceMetadata, queuePrefix = 'bull:appraisal-analysis') {
  return createTombstoneSweep(redis, getRemovedSourceMetadata, queuePrefix, true);
}
