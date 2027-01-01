// Development reference submission recovery. No original PDF bytes are
// fetched, duplicated or re-enqueued after an uncertain attempt.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBSERVE=`
if redis.call('HGET',KEYS[1],'name')~='analyze-reference' then return 0 end
if redis.call('HSTRLEN',KEYS[1],'data')>131072 then return 0 end
local payload=redis.call('HGET',KEYS[1],'data')
if not payload then return 0 end
local ok,data=pcall(cjson.decode,payload)
if not ok or type(data)~='table' or data.analysisId~=ARGV[1] or data.sourceRef~=ARGV[2] or
   data.submissionToken~=ARGV[3] or data.submissionDigest~=ARGV[4] or data.base64Pdf~=nil or data.sourceExpired~=nil then return 0 end
-- A surviving hash alone is not evidence of an admitted queue job.
-- Refuse mixed membership and bound each list search. Worker observation
-- can still confirm jobs beyond this scan bound.
local memberships=0
for i=2,4 do
  if redis.call('LPOS',KEYS[i],ARGV[1],'MAXLEN',1000) then memberships=memberships+1 end
end
for i=5,9 do
  if redis.call('ZSCORE',KEYS[i],ARGV[1]) then memberships=memberships+1 end
end
if memberships~=1 then return 0 end
return 1
`;
// Read-only observation shared with the development audit. A negative
// result is not proof that a submission never happened.
export async function hasMatchingPrivatePdfSubmission(redis,reference,prefix='bull:appraisal-analysis') {
  const {analysisId,sourceRef,submissionToken,submissionDigest}=reference;
  if (![analysisId,sourceRef,submissionToken].every(value=>UUID.test(value??'')) || !/^[a-f0-9]{64}$/.test(submissionDigest??'')) return false;
  return Boolean(Number(await redis.eval(OBSERVE,9,prefix+':'+analysisId,prefix+':wait',prefix+':paused',prefix+':active',
    prefix+':delayed',prefix+':prioritized',prefix+':failed',prefix+':completed',prefix+':waiting-children',
    analysisId,sourceRef,submissionToken,submissionDigest)));
}
export function createPrivatePdfSubmissionRecovery(redis,db,submit,prefix='bull:appraisal-analysis') {
  async function observe(reference) {
    if (!await hasMatchingPrivatePdfSubmission(redis,reference,prefix)) return false;
    return db.confirm(reference);
  }
  async function submitOnce(reference) {
    const claimed=await db.claim(reference);
    if (!claimed) return false;
    const {analysisId,sourceRef,submissionToken,submissionDigest,policyContext,riskThresholds}=claimed;
    await submit('analyze-reference',{analysisId,sourceRef,submissionToken,submissionDigest,policyContext,riskThresholds},
      {jobId:analysisId,attempts:3,backoff:{type:'exponential',delay:5000}});
    // An acknowledged add can still be a duplicate job ID, and a fast
    // worker may already have removed its queue hash. Confirm only exact
    // observed metadata or independent worker evidence.
    if (!await observe(claimed)) throw new Error('Private PDF submission acknowledgement is uncertain.');
    return true;
  }
  let cursor=null,running=false;
  async function sweep() {
    if (running) return;
    running=true;
    try {
      const rows=await db.list(cursor,25);
      cursor=rows.length===25?rows.at(-1).analysisId:null;
      for(const reference of rows) {
        try {
          if (reference.started) await observe(reference);
          else await submitOnce(reference);
        } catch {
          // This only marks a still-pending History row uncertain, never
          // overwrites processing/done or releases the durable attempt fence.
          if (!reference.started) await db.unconfirmed(reference).catch(()=>{});
          console.error('Private PDF submission remains unconfirmed.');
        }
      }
    } finally { running=false; }
  }
  return {submitOnce,sweep,observe};
}
