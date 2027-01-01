// Advisory, isolated-development metadata sample. Not a cleanup policy,
// production health endpoint, complete inventory, or erasure guarantee.
import { hasMatchingPrivatePdfSubmission } from '../src/privatePdfSubmission.js';
export const PRIVATE_LIFECYCLE_SAMPLE_LIMIT = 25;

export async function auditPrivatePdfLifecycle(db,redis) {
  // Limit the ledger before joining to History. Only presence flags for
  // result, context and ownership; never SELECT their contents or file names.
  const {rows}=await db.query(`
    WITH sample AS (
      SELECT analysis_id, owner_id, source_ref, ready_at, removed_at,
        expiry_claimed_at, staging_abandoned_at, submission_token,
        submission_context IS NOT NULL AS has_context,
        submission_started_at, submission_confirmed_at, submission_context_digest
      FROM private_pdf_sources ORDER BY analysis_id LIMIT 26
    )
    SELECT s.analysis_id AS "analysisId", s.source_ref AS "sourceRef",
      s.submission_token AS "submissionToken", s.submission_context_digest AS "submissionDigest",
      s.ready_at IS NOT NULL AS ready, s.removed_at IS NOT NULL AS removed,
      s.expiry_claimed_at IS NOT NULL AS expired_claim,
      s.staging_abandoned_at IS NOT NULL AS abandoned_claim,
      s.submission_started_at IS NOT NULL AS attempted,
      s.submission_confirmed_at IS NOT NULL AS confirmed, s.has_context,
      a.id IS NOT NULL AS owner_matches,
      COALESCE(a.status='done' AND a.result_json IS NOT NULL
        AND a.completed_at IS NOT NULL AND a.error_message IS NULL,false) AS report_saved
    FROM sample s LEFT JOIN analyses a ON a.id=s.analysis_id AND a.user_id=s.owner_id
    ORDER BY s.analysis_id`);
  if(rows.length>PRIVATE_LIFECYCLE_SAMPLE_LIMIT+1)throw Error('Invalid lifecycle audit sample.');
  const counts={
    sampleLimit:PRIVATE_LIFECYCLE_SAMPLE_LIMIT,sampled:Math.min(rows.length,PRIVATE_LIFECYCLE_SAMPLE_LIMIT),
    moreLedgerRows:rows.length>PRIVATE_LIFECYCLE_SAMPLE_LIMIT,
    lifecycle:{notReady:0,abandonedPendingRemoval:0,readyRetained:0,savedPendingRemoval:0,
      expiryPendingRemoval:0,removed:0},
    submission:{legacyOrMissingIntent:0,neverAttempted:0,attemptedUnconfirmed:0,confirmed:0,inconsistentIntent:0},
    retainedWithoutMatchingHistory:0,retainedContext:0,removedWithContext:0,
    uncertainQueueEvidence:{matchingMetadata:0,notProven:0,unavailable:0,notEligibleForObservation:0}
  };
  for(const row of rows.slice(0,PRIVATE_LIFECYCLE_SAMPLE_LIMIT)){
    const lifecycle=row.removed?'removed':row.abandoned_claim?'abandonedPendingRemoval':
      row.expired_claim?'expiryPendingRemoval':!row.ready?'notReady':
      row.report_saved?'savedPendingRemoval':'readyRetained';
    counts.lifecycle[lifecycle]++;
    const validIntent=Boolean(row.submissionToken && /^[a-f0-9]{64}$/.test(row.submissionDigest??''));
    const intent=!row.submissionToken&&!row.submissionDigest&&!row.attempted&&!row.confirmed&&!row.has_context
      ?'legacyOrMissingIntent':!validIntent||(row.confirmed&&!row.attempted)
      ?'inconsistentIntent':row.confirmed?'confirmed':row.attempted?'attemptedUnconfirmed':'neverAttempted';
    counts.submission[intent]++;
    if(!row.removed&&!row.owner_matches)counts.retainedWithoutMatchingHistory++;
    if(row.has_context)counts[row.removed?'removedWithContext':'retainedContext']++;
    // Inspect only bounded reference metadata of attempted uncertain jobs.
    // Missing proof can also mean a completed/removed job or a scan bound.
    if(intent==='attemptedUnconfirmed'){
      if(lifecycle!=='readyRetained'||!row.owner_matches){
        counts.uncertainQueueEvidence.notEligibleForObservation++;
      }else{
        try {
          const match=await hasMatchingPrivatePdfSubmission(redis,row);
          counts.uncertainQueueEvidence[match?'matchingMetadata':'notProven']++;
        } catch {
          counts.uncertainQueueEvidence.unavailable++;
        }
      }
    }
  }
  return counts;
}
