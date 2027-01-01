// Development-only integration. Explicit opt-in and a separate ledger
// migration are required; neither is applied automatically in production.
import { randomUUID, createHash } from 'node:crypto';
import { createPrivatePdfSourceStore } from './privatePdfSourceStore.js';
import { pool } from './db.js';
import { normalizePolicyContext } from './submissionPolicy.js';
import { validateRiskThresholds } from './localRiskProfile.js';

const directory = process.env.LOCAL_PDF_SOURCE_DIR;
const store = directory === undefined ? null : await createPrivatePdfSourceStore(directory);
// Fail startup before accepting an upload if the explicitly opted-in
// development ledger has not been migrated.
if (store) await pool.query('SELECT analysis_id, owner_id, source_ref, ready_at, removed_at, expiry_claimed_at, staging_abandoned_at, submission_token, submission_context, submission_started_at, submission_confirmed_at, submission_context_digest FROM private_pdf_sources LIMIT 0');
const invalid = () => new Error('Private PDF source association is unavailable.');

export const privatePdfSourcesEnabled = Boolean(store);
export const PRIVATE_STAGE_UNCONFIRMED = 'PDF source could not be staged. Check History before uploading again.';
export const PDF_SUBMISSION_UNCONFIRMED = 'Could not confirm that PDF processing was queued. Check History before uploading again.';

function validatedSubmission(input) {
  if (!input || typeof input!=='object' || !Object.hasOwn(input,'policyContext') || !Object.hasOwn(input,'riskThresholds')) throw invalid();
  return { policyContext:normalizePolicyContext(input.policyContext), riskThresholds:validateRiskThresholds(input.riskThresholds) };
}
export function privatePdfSubmissionDigest(context) {
  return createHash('sha256').update(JSON.stringify(validatedSubmission(context))).digest('hex');
}

export async function stagePrivatePdfSource(analysisId, ownerId, bytes, submission = null) {
  if (!store) throw invalid();
  const sourceRef = randomUUID();
  const submissionToken = submission === null ? null : randomUUID();
  const context = submission === null ? null : validatedSubmission(submission);
  // Reserve a durable association before writing bytes. An interrupted
  // stage is discoverable, and cannot be consumed until ready_at is recorded.
  const inserted = await pool.query(
    `INSERT INTO private_pdf_sources (analysis_id, owner_id, source_ref, submission_token, submission_context, submission_context_digest)
     SELECT id, user_id, $3, $4, $5, $6 FROM analyses WHERE id=$1 AND user_id=$2 AND status='pending'
     RETURNING analysis_id`, [analysisId, ownerId, sourceRef, submissionToken, context, context===null?null:privatePdfSubmissionDigest(context)]);
  if (inserted.rowCount !== 1) throw invalid();
  // Hold the row lock through publication and the ready transition. A
  // sweeper skips an active transaction; a durable abandonment claim also
  // fences the filesystem if the DB connection fails while a write is live.
  const client = await pool.connect();
  let broken;
  const onError = err => { broken = err; };
  client.on?.('error', onError);
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      `SELECT s.analysis_id FROM private_pdf_sources s JOIN analyses a
         ON a.id=s.analysis_id AND a.user_id=s.owner_id
       WHERE s.analysis_id=$1 AND s.owner_id=$2 AND s.source_ref=$3
         AND s.ready_at IS NULL AND s.removed_at IS NULL
         AND s.staging_abandoned_at IS NULL AND a.status='pending'
       FOR UPDATE OF s`, [analysisId, ownerId, sourceRef]);
    if (locked.rowCount !== 1) throw invalid();
    await store.put(bytes, { analysisId, ownerId }, sourceRef);
    if (broken) throw invalid();
    const ready = await client.query(
      `UPDATE private_pdf_sources SET ready_at=now()
       WHERE analysis_id=$1 AND owner_id=$2 AND source_ref=$3 AND removed_at IS NULL
         AND staging_abandoned_at IS NULL AND ready_at IS NULL
       RETURNING analysis_id`, [analysisId, ownerId, sourceRef]);
    if (ready.rowCount !== 1) throw invalid();
    await client.query('COMMIT');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (err) { broken = err; }
    throw error;
  } finally {
    client.removeListener?.('error', onError);
    client.release(broken);
  }
  return { sourceRef };
}

// Never trust an owner ID from the queue. Require the authoritative
// association plus a matching current analysis owner. Existing inline
// jobs remain readable, but cannot impersonate a privately staged job.
export async function resolvePrivatePdfSource(job) {
  const data = job.data ?? {};
  if (!store) {
    if ('sourceRef' in data || job.name === 'analyze-reference') throw invalid();
    return null;
  }
  const row = (await pool.query(
    `SELECT s.analysis_id, s.owner_id, s.source_ref, s.ready_at, s.removed_at, s.expiry_claimed_at, s.staging_abandoned_at, s.submission_token, s.submission_started_at, s.submission_context_digest,
            a.status, a.result_json IS NOT NULL AS has_result
     FROM private_pdf_sources s LEFT JOIN analyses a
       ON a.id=s.analysis_id AND a.user_id=s.owner_id
     WHERE s.analysis_id=$1`, [data.analysisId])).rows[0];
  if (!row && !('sourceRef' in data) && job.name !== 'analyze-reference') return null;
  if (!row || job.name !== 'analyze-reference' || job.id !== data.analysisId || row.source_ref !== data.sourceRef ||
      !row.ready_at || !row.status || 'base64Pdf' in data) throw invalid();
  if (row.staging_abandoned_at || row.expiry_claimed_at || (row.removed_at && !(row.status === 'done' && row.has_result))) throw invalid();
  if (row.submission_token) {
    if (!row.submission_started_at || data.submissionToken !== row.submission_token ||
        data.submissionDigest !== row.submission_context_digest ||
        privatePdfSubmissionDigest(data) !== row.submission_context_digest) throw invalid();
    // Worker evidence is stronger than a producer acknowledgement. The
    // queue already holds the original normalized context; clear the
    // temporary SQL copy now, even if the API never received its ack.
    if (!await confirmPrivatePdfSubmission({analysisId:row.analysis_id,ownerId:row.owner_id,
      sourceRef:row.source_ref,submissionToken:row.submission_token,submissionDigest:row.submission_context_digest})) throw invalid();
  } else if ('submissionToken' in data || 'submissionDigest' in data) throw invalid();
  return { analysisId: row.analysis_id, ownerId: row.owner_id, sourceRef: row.source_ref };
}
export async function readPrivatePdfSource(source) {
  if (!store) throw invalid();
  return (await store.read(source.sourceRef, source)).toString('base64');
}

async function removeCommittedSource(source) {
  // Re-check SQL terminal ownership; an error/uncertain enqueue is not
  // evidence that the source can be removed. A done result is immutable
  // for PDF replays (beginPdfProcessing refuses it).
  const row = (await pool.query(
    `SELECT s.removed_at FROM private_pdf_sources s JOIN analyses a
      ON a.id=s.analysis_id AND a.user_id=s.owner_id
     WHERE s.analysis_id=$1 AND s.owner_id=$2 AND s.source_ref=$3
       AND s.ready_at IS NOT NULL AND a.status='done' AND a.result_json IS NOT NULL
       AND a.completed_at IS NOT NULL AND a.error_message IS NULL`,
    [source.analysisId, source.ownerId, source.sourceRef])).rows[0];
  if (!row || row.removed_at) return false;
  await store.remove(source.sourceRef, source);
  await pool.query(
    `UPDATE private_pdf_sources SET removed_at=now(), submission_context=NULL
      WHERE analysis_id=$1 AND owner_id=$2 AND source_ref=$3 AND removed_at IS NULL`,
    [source.analysisId, source.ownerId, source.sourceRef]);
  return true;
}

export async function cleanupCommittedPrivatePdfSource(source) {
  if (!store || !source) return false;
  return removeCommittedSource(source);
}

// A crash after saveResult but before deletion is recoverable even when
// the queue hash has already disappeared. Rotate bounded SQL candidates;
// a failed cleanup is retained for retry, never treated as proof of erasure.
let cursor = null, sweeping = false;
export async function sweepCommittedPrivatePdfSources() {
  if (!store || sweeping) return;
  sweeping = true;
  try {
    const { rows } = await pool.query(
      `SELECT s.analysis_id AS "analysisId", s.owner_id AS "ownerId", s.source_ref AS "sourceRef"
       FROM private_pdf_sources s JOIN analyses a ON a.id=s.analysis_id AND a.user_id=s.owner_id
       WHERE s.removed_at IS NULL AND s.ready_at IS NOT NULL AND a.status='done' AND a.result_json IS NOT NULL
         AND a.completed_at IS NOT NULL AND a.error_message IS NULL
         AND ($1::uuid IS NULL OR s.analysis_id>$1::uuid)
       ORDER BY s.analysis_id LIMIT 25`,[cursor]);
    cursor = rows.length === 25 ? rows.at(-1).analysisId : null;
    for (const row of rows) {
      try { await removeCommittedSource(row); }
      catch { console.error('Private PDF source cleanup will be retried.'); }
    }
  } finally { sweeping = false; }
}

// Read only ledger/report metadata before the Redis claim. A current
// terminal failure and matching authoritative owner are required; orphan
// and uncertain submissions without terminal queue evidence are separate.
export async function getFailedPrivatePdfSource(analysisId) {
  if (!store) return null;
  return (await pool.query(
    `SELECT s.source_ref AS "sourceRef" FROM private_pdf_sources s JOIN analyses a
       ON a.id=s.analysis_id AND a.user_id=s.owner_id
     WHERE s.analysis_id=$1 AND s.ready_at IS NOT NULL
       AND s.removed_at IS NULL AND a.status='error' AND a.result_json IS NULL
       AND a.completed_at IS NOT NULL AND a.error_message IS NOT NULL`, [analysisId])).rows[0] ?? null;
}

// Called only after the Redis job was atomically made non-reopenable.
// Record that claim durably before unlinking; on restart, the ledger
// retains the binding even if the job hash or History row disappears.
export async function expireClaimedPrivatePdfSource({analysisId,sourceRef}) {
  if (!store) return false;
  await pool.query(
    `UPDATE private_pdf_sources s SET expiry_claimed_at=now(), submission_context=NULL
     FROM analyses a WHERE s.analysis_id=$1 AND s.source_ref=$2
       AND a.id=s.analysis_id AND a.user_id=s.owner_id AND s.ready_at IS NOT NULL
       AND s.expiry_claimed_at IS NULL AND s.removed_at IS NULL
       AND a.status='error' AND a.result_json IS NULL
       AND a.completed_at IS NOT NULL AND a.error_message IS NOT NULL`,[analysisId,sourceRef]);
  const row=(await pool.query(
    `SELECT owner_id, removed_at, expiry_claimed_at FROM private_pdf_sources
     WHERE analysis_id=$1 AND source_ref=$2 AND ready_at IS NOT NULL`,
    [analysisId,sourceRef])).rows[0];
  if (!row) return false;
  // A separately committed success may already have cleaned this source.
  if (row.removed_at) return true;
  if (!row.expiry_claimed_at) return false;
  await store.remove(sourceRef,{analysisId,ownerId:row.owner_id});
  await pool.query(
    `UPDATE private_pdf_sources SET removed_at=now()
     WHERE analysis_id=$1 AND source_ref=$2 AND expiry_claimed_at IS NOT NULL AND removed_at IS NULL`,
    [analysisId,sourceRef]);
  return true;
}

// The SQL claim survives queue hash loss and may be resumed without
// consulting Redis. No new claim can be inferred from SQL age alone.
let expiryCursor=null, expirySweeping=false;
export async function sweepClaimedPrivatePdfSources() {
  if (!store || expirySweeping) return;
  expirySweeping=true;
  try {
    const {rows}=await pool.query(
      `SELECT analysis_id AS "analysisId",source_ref AS "sourceRef"
       FROM private_pdf_sources WHERE expiry_claimed_at IS NOT NULL AND removed_at IS NULL
        AND ($1::uuid IS NULL OR analysis_id>$1::uuid)
       ORDER BY analysis_id LIMIT 25`,[expiryCursor]);
    expiryCursor=rows.length===25?rows.at(-1).analysisId:null;
    for(const row of rows) {
      try { await expireClaimedPrivatePdfSource(row); }
      catch { console.error('Claimed private PDF source cleanup will be retried.'); }
    }
  } finally { expirySweeping=false; }
}

// Only incomplete reservations qualify. Ready references with uncertain
// enqueue/acknowledgement remain untouched, however old they are.
let stagingCursor = null, stagingSweeping = false;
export async function sweepAbandonedPrivatePdfStages() {
  if (!store || stagingSweeping) return;
  stagingSweeping = true;
  try {
    const { rows } = await pool.query(
      `SELECT analysis_id AS "analysisId" FROM private_pdf_sources
       WHERE ready_at IS NULL AND removed_at IS NULL
         AND (staging_abandoned_at IS NOT NULL OR created_at <= now()-interval '24 hours')
         AND ($1::uuid IS NULL OR analysis_id>$1::uuid)
       ORDER BY analysis_id LIMIT 25`, [stagingCursor]);
    stagingCursor = rows.length === 25 ? rows.at(-1).analysisId : null;
    for (const { analysisId } of rows) {
      try {
        // Commit the claim before touching disk. SKIP LOCKED prevents
        // abandonment of a producer in its normal publication transaction.
        // A pending History row is terminalized only for the bound owner.
        const claimed = (await pool.query(
          `WITH candidate AS (
             SELECT analysis_id FROM private_pdf_sources
             WHERE analysis_id=$1 AND ready_at IS NULL AND removed_at IS NULL
               AND (staging_abandoned_at IS NOT NULL OR created_at <= now()-interval '24 hours')
             FOR UPDATE SKIP LOCKED
           ), claimed AS (
             UPDATE private_pdf_sources s SET staging_abandoned_at=COALESCE(s.staging_abandoned_at,now()), submission_context=NULL
             FROM candidate c WHERE s.analysis_id=c.analysis_id
             RETURNING s.analysis_id, s.owner_id, s.source_ref
           ), history AS (
             UPDATE analyses a SET status='error', completed_at=now(),
               error_message='PDF upload was interrupted before processing. Please check History.'
             FROM claimed c WHERE a.id=c.analysis_id AND a.user_id=c.owner_id
               AND a.status='pending' AND a.result_json IS NULL
           ) SELECT owner_id AS "ownerId", source_ref AS "sourceRef" FROM claimed`,
          [analysisId])).rows[0];
        if (!claimed) continue;
        await store.fenceAbandoned(claimed.sourceRef, { analysisId, ownerId: claimed.ownerId });
        await pool.query(
          `UPDATE private_pdf_sources SET removed_at=now()
           WHERE analysis_id=$1 AND owner_id=$2 AND source_ref=$3
             AND staging_abandoned_at IS NOT NULL AND ready_at IS NULL AND removed_at IS NULL`,
          [analysisId, claimed.ownerId, claimed.sourceRef]);
      } catch { console.error('Abandoned private PDF stage cleanup will be retried.'); }
    }
  } finally { stagingSweeping = false; }
}


// Compaction requires both the exact finalized reference marker and
// independently durable removal evidence for the current report owner.
// The ledger remains after Redis compaction; no bytes are read here.
export async function getRemovedPrivatePdfSourceMetadata(analysisId, sourceRef) {
  if (!store) return null;
  return (await pool.query(
    `SELECT a.status, a.result_json IS NOT NULL AS "hasResult",
       a.completed_at IS NOT NULL AS "hasCompletion", a.error_message IS NOT NULL AS "hasError",
       (a.quality_score IS NOT NULL OR a.recommendation IS NOT NULL) AS "hasScoreOrRecommendation"
     FROM private_pdf_sources s JOIN analyses a ON a.id=s.analysis_id AND a.user_id=s.owner_id
     WHERE s.analysis_id=$1 AND s.source_ref=$2 AND s.ready_at IS NOT NULL
       AND s.expiry_claimed_at IS NOT NULL AND s.removed_at IS NOT NULL
       AND s.expiry_claimed_at >= s.ready_at AND s.removed_at >= s.expiry_claimed_at
       AND s.staging_abandoned_at IS NULL`, [analysisId, sourceRef])).rows[0] ?? null;
}


// Only the first compare-and-set winner may invoke queue.add. This is a
// deliberate at-most-once submission fence, not a retry lease: once a
// Redis command may have been attempted, absence of a job is not proof
// that another submission is safe (e.g. a lost acknowledgement/restart).
export async function claimPrivatePdfSubmission({analysisId,ownerId,sourceRef}) {
  if (!store) return null;
  const row=(await pool.query(
    `UPDATE private_pdf_sources s SET submission_started_at=now()
     FROM analyses a WHERE s.analysis_id=$1 AND s.owner_id=$2 AND s.source_ref=$3
       AND s.ready_at IS NOT NULL AND s.removed_at IS NULL AND s.expiry_claimed_at IS NULL
       AND s.staging_abandoned_at IS NULL AND s.submission_token IS NOT NULL
       AND s.submission_context IS NOT NULL AND s.submission_started_at IS NULL
       AND s.submission_confirmed_at IS NULL AND a.id=s.analysis_id AND a.user_id=s.owner_id
       AND a.result_json IS NULL AND (a.status='pending' OR
           (a.status='error' AND a.error_message IN ($4,$5)))
     RETURNING s.submission_token AS "submissionToken",s.submission_context AS context,s.submission_context_digest AS "submissionDigest"`,
    [analysisId,ownerId,sourceRef,PRIVATE_STAGE_UNCONFIRMED,PDF_SUBMISSION_UNCONFIRMED])).rows[0];
  if (!row) return null;
  if (privatePdfSubmissionDigest(row.context)!==row.submissionDigest) throw invalid();
  return {analysisId,ownerId,sourceRef,submissionToken:row.submissionToken,submissionDigest:row.submissionDigest,
    ...validatedSubmission(row.context)};
}

export async function confirmPrivatePdfSubmission({analysisId,ownerId,sourceRef,submissionToken,submissionDigest}) {
  if (!store) return false;
  // The report association must still match; SQL evidence is not
  // inferred from absence, elapsed time, or an unbound job ID.
  const result=await pool.query(
    `UPDATE private_pdf_sources s SET submission_confirmed_at=COALESCE(s.submission_confirmed_at,now()),
       submission_context=NULL FROM analyses a
     WHERE s.analysis_id=$1 AND s.owner_id=$2 AND s.source_ref=$3 AND s.submission_token=$4 AND s.submission_context_digest=$5
       AND s.ready_at IS NOT NULL AND s.submission_started_at IS NOT NULL
       AND s.staging_abandoned_at IS NULL AND s.expiry_claimed_at IS NULL
       AND a.id=s.analysis_id AND a.user_id=s.owner_id
     RETURNING s.analysis_id`, [analysisId,ownerId,sourceRef,submissionToken,submissionDigest]);
  return result.rowCount===1;
}

export async function listUnconfirmedPrivatePdfSubmissions(cursor,limit) {
  if (!store) return [];
  return (await pool.query(
    `SELECT s.analysis_id AS "analysisId",s.owner_id AS "ownerId",s.source_ref AS "sourceRef",
       s.submission_token AS "submissionToken",s.submission_context_digest AS "submissionDigest",s.submission_started_at IS NOT NULL AS started
     FROM private_pdf_sources s JOIN analyses a ON a.id=s.analysis_id AND a.user_id=s.owner_id
     WHERE s.ready_at <= now()-interval '30 seconds' AND s.submission_token IS NOT NULL
       AND s.submission_confirmed_at IS NULL AND s.removed_at IS NULL AND s.expiry_claimed_at IS NULL
       AND s.staging_abandoned_at IS NULL AND a.result_json IS NULL
       AND (s.submission_started_at IS NOT NULL OR (s.submission_context IS NOT NULL AND
         (a.status='pending' OR (a.status='error' AND a.error_message IN ($3,$4)))))
       AND ($1::uuid IS NULL OR s.analysis_id>$1::uuid)
     ORDER BY s.analysis_id LIMIT $2`,[cursor,limit,PRIVATE_STAGE_UNCONFIRMED,PDF_SUBMISSION_UNCONFIRMED])).rows;
}

export async function recordPrivatePdfSubmissionUnconfirmed({analysisId,ownerId,sourceRef}) {
  if (!store) return false;
  const result=await pool.query(
    `UPDATE analyses a SET status='error',error_message=$4,completed_at=now()
     FROM private_pdf_sources s WHERE a.id=$1 AND a.user_id=$2 AND s.analysis_id=a.id
       AND s.owner_id=a.user_id AND s.source_ref=$3
       AND s.submission_token IS NOT NULL AND s.submission_started_at IS NOT NULL
       AND s.submission_confirmed_at IS NULL AND s.ready_at IS NOT NULL
       AND s.removed_at IS NULL AND s.expiry_claimed_at IS NULL
       AND a.status='pending' AND a.result_json IS NULL RETURNING a.id`,
    [analysisId,ownerId,sourceRef,PDF_SUBMISSION_UNCONFIRMED]);
  return result.rowCount===1;
}
