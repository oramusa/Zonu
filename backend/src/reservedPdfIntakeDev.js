// Development-only Individual PDF admission. No live route, legacy billing
// writer or queue worker is changed. The server owns all injected adapters,
// the intent key, the risk profile and the queue namespace.
import {isValidPdfBuffer} from './pdfValidation.js';
import {normalizePolicyContext} from './submissionPolicy.js';
import {validateRiskThresholds} from './localRiskProfile.js';
import {InsufficientUploadCapacityError} from './db.js';
import {reserveUploadDev,lookupIndividualUploadDev,verifyReservedPdfInputDev,
  createReservedUploadWriterDev,UploadIntentConflictError} from './uploadReservationDev.js';
import {createPrivatePdfSubmissionRecovery} from './privatePdfSubmission.js';

const unconfirmed=analysisId=>({analysisId,status:'unconfirmed',
  message:'Check History or retry the same upload request ID. Do not start a new request.'});

export async function submitReservedPdfDev(pool,{accountId,userId,requestId,fileName,bytes,policyContext={},...unexpected},
  {intentKey,riskThresholds={},source,redis,submit,prefix='bull:appraisal-analysis'}={}){
  if(!['test','development'].includes(process.env.NODE_ENV))throw new Error('Reserved PDF intake is development-only.');
  if(Object.keys(unexpected).length)throw new Error('Invalid PDF upload input.');
  if(!Buffer.isBuffer(bytes)||bytes.length>15*1024**2||!isValidPdfBuffer(bytes))
    return {status:'rejected',reason:'invalid_pdf'};
  const input={accountId,userId:typeof userId==='string'?userId.toLowerCase():userId,
    requestId,fileName,bytes:Buffer.from(bytes),policyContext:normalizePolicyContext(policyContext),ingestionPath:'legacy-pdf'};
  const thresholds=validateRiskThresholds(riskThresholds);
  if(!source||!redis||typeof submit!=='function'||
      !['stage','read','claim','confirm','digest'].every(k=>typeof source[k]==='function'))
    throw new Error('Reserved PDF intake adapters are unavailable.');

  const writer=createReservedUploadWriterDev(pool,'legacy-pdf');
  // Validate caller membership and intent before entering the uncertain
  // reservation-write boundary. The reservation itself rechecks both.
  const prior=await lookupIndividualUploadDev(pool,input,{intentKey});
  let reservation;
  try{
    reservation=await reserveUploadDev(pool,input,{intentKey,individualOnly:true});
  }catch(error){
    if(error instanceof UploadIntentConflictError||error instanceof InsufficientUploadCapacityError)throw error;
    // A lost COMMIT acknowledgement is not evidence of no reservation.
    let recovered;
    try{recovered=await lookupIndividualUploadDev(pool,input,{intentKey});}catch{}
    if(!recovered)return unconfirmed(prior?.analysis_id??null);
    reservation=recovered;
  }
  const analysisId=reservation.analysis_id,ownerId=input.userId;
  const state=()=>writer.observe({analysisId,userId:ownerId});
  const metadata=async()=> (await pool.query(
    `SELECT s.source_ref AS "sourceRef",s.ready_at,s.removed_at,s.expiry_claimed_at,s.staging_abandoned_at,
       s.submission_token AS "submissionToken",s.submission_context AS context,
       s.submission_context_digest AS "submissionDigest",s.submission_started_at,s.submission_confirmed_at
       FROM private_pdf_sources s JOIN analyses a ON a.id=s.analysis_id AND a.user_id=s.owner_id
       JOIN upload_reservations r ON r.analysis_id=a.id AND r.user_id=a.user_id
       WHERE s.analysis_id=$1 AND s.owner_id=$2 AND r.ingestion_path='legacy-pdf'`,
    [analysisId,ownerId])).rows[0];
  const report=async()=>{
    const observed=await state();
    if(observed.state!=='reserved')return {analysisId,...observed,replayed:reservation.replayed};
    const row=await metadata();
    return row?.submission_confirmed_at&&!row.staging_abandoned_at&&!row.expiry_claimed_at&&!row.removed_at?
      {analysisId,...observed,replayed:reservation.replayed,submission:'confirmed'}:unconfirmed(analysisId);
  };
  const recovery=createPrivatePdfSubmissionRecovery(redis,{claim:source.claim,confirm:source.confirm},submit,prefix);
  try{
    if((await state()).state!=='reserved')return await report();
    let row=await metadata();
    if(!row){
      // The unique durable association prevents two concurrent publishers.
      // A staging exception can be a lost acknowledgement or a partial
      // write. Only re-read the authoritative row; never replace it.
      try{await source.stage(analysisId,ownerId,input.bytes,{policyContext:input.policyContext,riskThresholds:thresholds});}
      catch{}
      row=await metadata();
    }
    if(!row?.ready_at||row.removed_at||row.expiry_claimed_at||row.staging_abandoned_at||
        !row.submissionToken||!row.submissionDigest)return await report();
    const reference={analysisId,ownerId,sourceRef:row.sourceRef,
      submissionToken:row.submissionToken,submissionDigest:row.submissionDigest};
    if(row.submission_confirmed_at)return await report();
    if(row.submission_started_at){
      // Never re-add an absent job after an attempt may have reached Redis.
      await recovery.observe(reference);
    }else{
      // Use the original durable risk profile, not the retry's current one.
      // Validate that staged bytes and context still bind to the reservation
      // before the irreversible at-most-once submission claim.
      if(!row.context||source.digest(row.context)!==row.submissionDigest)return await report();
      const encoded=await source.read(reference);
      if(typeof encoded!=='string'||encoded.length>20*1024**2)return await report();
      const staged=Buffer.from(encoded,'base64');
      if(!isValidPdfBuffer(staged)||staged.length>15*1024**2)return await report();
      await verifyReservedPdfInputDev(pool,{analysisId,userId:ownerId,bytes:staged,policyContext:row.context.policyContext},{intentKey});
      await recovery.submitOnce(reference);
    }
    return await report();
  }catch{
    // Includes a racing publisher, lost enqueue acknowledgement or fast
    // worker completion. No legacy terminal update or release is allowed.
    try{return await report();}catch{return unconfirmed(analysisId);}
  }
}
