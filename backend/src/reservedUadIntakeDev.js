// Development-only single Individual UAD intake; not mounted on any live
// router. A future route must enforce authorization, streaming/aggregate
// resource limits, a stable server key, and request-ID reuse by the client.
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {config} from './config.js';
import {isValidZipBuffer} from './pdfValidation.js';
import {ingestUadZip} from './uadIngestion.js';
import {computeScore,buildBiasAnalysis} from './scoring.js';
import {attachPolicyReview} from './policyReview.js';
import {normalizePolicyContext} from './submissionPolicy.js';
import {InsufficientUploadCapacityError} from './db.js';
import {lookupIndividualUploadDev,reserveUploadDev,createReservedUploadWriterDev,UploadIntentConflictError} from './uploadReservationDev.js';

const snapshot=(reservation,observed)=>({
  analysisId:reservation.analysis_id,status:observed.status,state:observed.state,
  outcome:observed.outcome,reason:observed.reason,version:observed.version,
  replayed:reservation.replayed
});
const unconfirmed=analysisId=>({analysisId,status:'unconfirmed',message:'Check History or retry the same upload request ID. Do not start a new request.'});

export async function submitReservedUadDev(pool,{accountId,userId,requestId,fileName,bytes,policyContext={},...unexpected},{intentKey,workspaceRoot=tmpdir()}={}){
  if(Object.keys(unexpected).length)throw new Error('Invalid UAD upload input.');
  if(!Buffer.isBuffer(bytes)||bytes.length>config.maxUadZipSizeMb*1024**2||!isValidZipBuffer(bytes))
    return {status:'rejected',reason:'invalid_zip'};
  // Snapshot bytes and context once; the digest and parser must examine
  // exactly the same data even if the caller's Buffer is subsequently changed.
  const input={accountId,userId,requestId,fileName,bytes:Buffer.from(bytes),policyContext:normalizePolicyContext(policyContext),ingestionPath:'uad36-zip'};
  const writer=createReservedUploadWriterDev(pool,'uad36-zip');
  const prior=await lookupIndividualUploadDev(pool,input,{intentKey});
  const observe=async reservation=>{
    try{return snapshot(reservation,await writer.observe({analysisId:reservation.analysis_id,userId}));}
    catch{return unconfirmed(reservation.analysis_id);}
  };
  if(prior&&prior.state!=='reserved')return observe(prior);

  // Before creating a new hold, parse and score the actual bounded ZIP.
  // No raw files are retained in the result and cleanup precedes settlement.
  // Failed mapping has no new ledger/charge. A previously held retry may
  // have another writer in flight, so never release it on a parser error.
  let result=null,dir,processingFailed=false;
  try{
    dir=await mkdtemp(join(workspaceRoot,'reserved-uad-'));
    const extracted=await ingestUadZip(input.bytes,dir);
    if(extracted.normalized){
      const parsed=extracted.normalized;
      const score=computeScore(parsed);
      parsed.qualityScore=score.score;
      parsed.recommendation=score.recommendation;
      parsed._scoreDetail=score;
      parsed.flags=score.flags;
      parsed.biasAnalysis=buildBiasAnalysis(score);
      attachPolicyReview(parsed,input.policyContext,{ingestionPath:'uad36-zip',packageFindings:extracted.packageFindings});
      result={resultJson:parsed,qualityScore:score.score,recommendation:score.recommendation,biasRiskLevel:parsed.biasAnalysis.riskLevel};
    }
  }catch{
    // Operational/extraction exceptions are not proof of terminal failure.
    processingFailed=true;
  }finally{
    if(dir)try{await rm(dir,{recursive:true,force:true});}catch{processingFailed=true;}
  }
  // A concurrent same-ID request may have created a hold or finished while
  // this caller experienced an operational error. Do not assert no charge.
  if(processingFailed){
    let existing;
    try{existing=await lookupIndividualUploadDev(pool,input,{intentKey});}catch{}
    if(existing&&existing.state!=='reserved')return observe(existing);
    return unconfirmed(existing?.analysis_id??prior?.analysis_id??null);
  }
  if(!result)return prior?unconfirmed(prior.analysis_id):{status:'rejected',reason:'unmappable_report'};

  // This also rechecks membership and plan under the account lock. A
  // duplicate request arriving during parsing reuses the original hold.
  // If COMMIT acknowledgement itself is lost, the caller must retry the
  // same ID; never invent a new ID or assert that a hold was not created.
  let reservation;
  try{reservation=await reserveUploadDev(pool,input,{intentKey,individualOnly:true});}
  catch(error){
    if(error instanceof UploadIntentConflictError||error instanceof InsufficientUploadCapacityError)throw error;
    let recovered;
    try{recovered=await lookupIndividualUploadDev(pool,input,{intentKey});}catch{}
    if(recovered&&recovered.state!=='reserved')return observe(recovered);
    return unconfirmed(recovered?.analysis_id??null);
  }
  if(reservation.state!=='reserved')return observe(reservation);
  try{
    await writer.complete({analysisId:reservation.analysis_id,userId,result});
  }catch{
    // A settlement transaction can commit even when the caller gets an
    // error. Consult the authoritative ledger; never call markError/release.
    const state=await observe(reservation);
    return state.state&&state.state!=='reserved'?state:unconfirmed(reservation.analysis_id);
  }
  return observe(reservation);
}
