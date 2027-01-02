// Experimental terminal reconciliation for reserved private reference jobs.
// Not connected to the live worker, failure event or retention sweeps.
import {settleUploadDev} from './uploadReservationDev.js';
import {PDF_TERMINAL_FAILURE} from './pdfFailureReconciliation.js';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA=/^[a-f0-9]{64}$/;

// BullMQ's failed ZSET, finishedOn, standalone job identity and absence
// of active/retry state must agree atomically. A successful claim removes
// the submission token/context from job.data; a manual BullMQ retry of
// that reference cannot resolve its source or call the reserved writer.
// A committed claim can be observed again after a lost SQL acknowledgement.
// Unknown/missing jobs, old age and the failed event itself are not proof.
const CLAIM=`
local score=redis.call('ZSCORE',KEYS[1],ARGV[1])
if not score or tonumber(score)<=0 then return 0 end
if redis.call('EXISTS',KEYS[3])~=0 then return 0 end
if redis.call('HGET',KEYS[2],'name')~='analyze-reference' or
   tonumber(redis.call('HGET',KEYS[2],'finishedOn'))~=tonumber(score) then return 0 end
for i=4,7 do
  if redis.call('ZSCORE',KEYS[i],ARGV[1]) then return 0 end
end
for i=8,10 do
  if redis.call('LLEN',KEYS[i])>1000 or redis.call('LPOS',KEYS[i],ARGV[1]) then return 0 end
end
for i=11,14 do
  if redis.call('EXISTS',KEYS[i])~=0 then return 0 end
end
for _,field in ipairs({'parentKey','parent','deid','rjk','pdfSourceExpired','pdfSourceExpiredRef','pdfSourceExpiryClaim'}) do
  if redis.call('HEXISTS',KEYS[2],field)==1 then return 0 end
end
local payload=redis.call('HGET',KEYS[2],'data')
if not payload or string.len(payload)>131072 then return 0 end
local claim=redis.call('HGET',KEYS[2],'reservedTerminalClaim')
if claim then
  if claim==ARGV[5] and payload==ARGV[6] then return 1 end
  return 0
end
local ok,data=pcall(cjson.decode,payload)
if not ok or type(data)~='table' or data.analysisId~=ARGV[1] or data.sourceRef~=ARGV[2] or
   data.submissionToken~=ARGV[3] or data.submissionDigest~=ARGV[4] or
   data.base64Pdf~=nil or data.sourceExpired~=nil or data.reservedTerminalFailure~=nil then return 0 end
redis.call('HSET',KEYS[2],'data',ARGV[6],'reservedTerminalClaim',ARGV[5])
return 1
`;

export function createReservedPdfFailureReconcilerDev(pool,redis,prefix='bull:appraisal-analysis'){
  if(!['test','development'].includes(process.env.NODE_ENV))
    throw new Error('Reserved PDF failure reconciliation is development-only.');
  return async function reconcile(analysisId){
    if(typeof analysisId!=='string'||!UUID.test(analysisId))return false;
    const {rows:[r]}=await pool.query(`SELECT r.account_id,r.user_id,s.source_ref,s.submission_token,s.submission_context_digest
      FROM upload_reservations r
      JOIN analyses a ON a.id=r.analysis_id AND a.user_id=r.user_id
      JOIN private_pdf_sources s ON s.analysis_id=r.analysis_id AND s.owner_id=r.user_id
      WHERE r.analysis_id=$1 AND r.state='reserved' AND r.ingestion_path='legacy-pdf'
        AND a.status IN ('pending','processing') AND a.result_json IS NULL
        AND s.ready_at IS NOT NULL AND s.submission_started_at IS NOT NULL
        AND s.removed_at IS NULL AND s.expiry_claimed_at IS NULL AND s.staging_abandoned_at IS NULL`,[analysisId]);
    if(!r||!UUID.test(r.source_ref??'')||!UUID.test(r.submission_token??'')||!SHA.test(r.submission_context_digest??''))return false;
    const job=prefix+':'+analysisId;
    // The marker binds the original server-issued submission identity; the
    // new payload intentionally cannot be consumed by any reference worker.
    const claim=JSON.stringify({sourceRef:r.source_ref,submissionToken:r.submission_token,submissionDigest:r.submission_context_digest});
    const payload=JSON.stringify({analysisId,sourceRef:r.source_ref,reservedTerminalFailure:true});
    const keys=[prefix+':failed',job,job+':lock',prefix+':completed',prefix+':delayed',prefix+':prioritized',prefix+':waiting-children',
      prefix+':active',prefix+':wait',prefix+':paused',job+':dependencies',job+':processed',job+':failed',job+':unsuccessful'];
    if(Number(await redis.eval(CLAIM,keys.length,...keys,analysisId,r.source_ref,r.submission_token,r.submission_context_digest,claim,payload))!==1)
      return false;
    // If the DB transaction fails, the reference remains fenced and the
    // next scan retries settlement. An absent claim after Redis loss never
    // implies failure. A competing completed writer wins atomically if it
    // already settled; never overwrite a committed review or debit.
    const result=await settleUploadDev(pool,{analysisId,accountId:r.account_id,userId:r.user_id,
      event:'terminal_failure',errorMessage:PDF_TERMINAL_FAILURE});
    return result.state==='released'&&result.outcome==='terminal_failure';
  };
}

// Recovery scan is bounded and rotates over reserved legacy IDs. A bad
// candidate or temporary outage cannot terminalize unrelated reports.
export function createReservedPdfFailureSweepDev(pool,redis,prefix){
  const reconcile=createReservedPdfFailureReconcilerDev(pool,redis,prefix);
  let cursor=null,busy=false;
  return async()=>{
    if(busy)return {checked:0,released:0,uncertain:0,busy:true};
    busy=true;
    try{
      const {rows}=await pool.query(`SELECT analysis_id FROM upload_reservations
        WHERE state='reserved' AND ingestion_path='legacy-pdf'
          AND ($1::uuid IS NULL OR analysis_id>$1::uuid)
        ORDER BY analysis_id LIMIT 25`,[cursor]);
      let released=0,uncertain=0;
      for(const {analysis_id} of rows){
        try{if(await reconcile(analysis_id))released++;}catch{uncertain++;}
        cursor=analysis_id;
      }
      if(rows.length<25)cursor=null;
      return {checked:rows.length,released,uncertain,busy:false};
    }finally{busy=false;}
  };
}
