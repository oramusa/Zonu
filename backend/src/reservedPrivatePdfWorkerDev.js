// Development-only processing boundary; no live queue or route uses this.
// All source adapters must be trusted server functions. In the real queue
// they are resolvePrivatePdfSource, readPrivatePdfSource and
// cleanupCommittedPrivatePdfSource, which verify the durable SQL binding.
import {extractLocalPdf} from './localPdf.js';
import {attachPolicyReview} from './policyReview.js';
import {normalizePolicyContext} from './submissionPolicy.js';
import {validateRiskThresholds} from './localRiskProfile.js';
import {isValidPdfBuffer} from './pdfValidation.js';
import {createReservedUploadWriterDev,verifyReservedPdfInputDev} from './uploadReservationDev.js';

const retry=()=>new Error('Reserved PDF processing is unconfirmed. Retry or reconcile the original job.');
export async function processReservedPrivatePdfDev(pool,job,{intentKey,resolveSource,readSource,cleanupSource}={}){
  if(!['test','development'].includes(process.env.NODE_ENV))throw new Error('Reserved PDF worker is development-only.');
  if(job?.name!=='analyze-reference'||!job.data||job.id!==job.data.analysisId||
      'base64Pdf' in job.data||job.data.reservedTerminalFailure===true||typeof job.data.sourceRef!=='string'||
      !job.data.submissionToken||!job.data.submissionDigest||
      !Object.hasOwn(job.data,'policyContext')||!Object.hasOwn(job.data,'riskThresholds'))
    throw retry();
  const source=await resolveSource(job);
  if(!source||source.analysisId!==job.id||source.sourceRef!==job.data.sourceRef)throw retry();
  const identity={analysisId:source.analysisId,userId:source.ownerId};
  const writer=createReservedUploadWriterDev(pool,'legacy-pdf');
  const observed=async()=>writer.observe(identity);
  // Only durable terminal state permits a replay to skip work. Never
  // remove unreadable/retryable source bytes just because a job threw.
  const terminal=async state=>{
    if(state.state==='reserved')return null;
    let cleanupPending=false;
    if(state.status==='done'){
      try{await cleanupSource(source);}catch{cleanupPending=true;}
    }
    return {...state,cleanupPending};
  };
  const existing=await terminal(await observed());
  if(existing)return existing;
  try{
    const policyContext=normalizePolicyContext(job.data.policyContext);
    const thresholds=validateRiskThresholds(job.data.riskThresholds);
    const base64=await readSource(source);
    if(typeof base64!=='string'||base64.length>20*1024**2)throw retry();
    const bytes=Buffer.from(base64,'base64');
    if(bytes.length>15*1024**2||!isValidPdfBuffer(bytes))throw retry();
    await verifyReservedPdfInputDev(pool,{...identity,bytes,policyContext},{intentKey});
    const parsed=await extractLocalPdf(bytes.toString('base64'),thresholds);
    attachPolicyReview(parsed,policyContext,{ingestionPath:'legacy-pdf'});
    await writer.complete({...identity,result:{resultJson:parsed,qualityScore:parsed._scoreDetail.score,
      recommendation:parsed._scoreDetail.recommendation,biasRiskLevel:'unknown'}});
  }catch{
    // Includes a lost settlement acknowledgment or a racing duplicate
    // whose source was cleaned by the successful worker. Consult SQL;
    // no legacy fallback, no forced release, no extra charge.
    try{const state=await terminal(await observed());if(state)return state;}catch{}
    throw retry();
  }
  const state=await terminal(await observed());
  if(!state)throw retry();
  return state;
}
