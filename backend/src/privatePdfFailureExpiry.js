import { FAILED_PDF_RETENTION_SECONDS, RETENTION_AUDIT_BATCH_SIZE } from './pdfRetentionAudit.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const age=FAILED_PDF_RETENTION_SECONDS*1000;
// A normal BullMQ retry removes failed membership atomically. Check the
// timestamp, name, lock, exact reference and job identity in one script;
// never read legacy inline source data. A durable claim index survives
// retries, changed terminal timestamp and a lost acknowledgement.
const CLAIM=`
local score=redis.call('ZSCORE',KEYS[1],ARGV[1])
if not score or tonumber(score) ~= tonumber(ARGV[2]) then return 0 end
local clock=redis.call('TIME')
local now=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
if tonumber(score)>now-tonumber(ARGV[3]) then return 0 end
if redis.call('EXISTS',KEYS[3])~=0 then return 0 end
if redis.call('HGET',KEYS[2],'name')~='analyze-reference' then return 0 end
if tonumber(redis.call('HGET',KEYS[2],'finishedOn'))~=tonumber(score) then return 0 end
if redis.call('HGET',KEYS[2],'pdfSourceExpired')=='1' or redis.call('HEXISTS',KEYS[2],'pdfSourceExpiredRef')==1 then return 0 end
local payload=redis.call('HGET',KEYS[2],'data')
if not payload or string.len(payload)>131072 then return 0 end
local ok,data=pcall(cjson.decode,payload)
if not ok or type(data)~='table' or data.analysisId~=ARGV[1] or data.sourceRef~=ARGV[4] or data.base64Pdf~=nil then return 0 end
-- Refuse corrupt/ambiguous mixed active/waiting membership, bounded scan.
for i=5,7 do
  if redis.call('LLEN',KEYS[i])>1000 or redis.call('LPOS',KEYS[i],ARGV[1]) then return 0 end
end
redis.call('HSET',KEYS[2],'data',ARGV[5],'pdfSourceExpiryClaim','1')
redis.call('ZADD',KEYS[4],'NX',now,ARGV[6])
return 1
`;
// Only after durable SQL authorization and confirmed source unlink. If
// the job hash was removed, only the exact independent claim is removed.
// Never overwrite a changed/unrelated job hash.
const FINALIZE=`
if not redis.call('ZSCORE',KEYS[2],ARGV[1]) then return 0 end
if redis.call('EXISTS',KEYS[1])==1 then
  if redis.call('HGET',KEYS[1],'name')~='analyze-reference' or
     redis.call('HGET',KEYS[1],'data')~=ARGV[2] or
     redis.call('HGET',KEYS[1],'pdfSourceExpiryClaim')~='1' then return 0 end
  local clock=redis.call('TIME')
  local finalizedAt=tonumber(clock[1])*1000+math.floor(tonumber(clock[2])/1000)
  redis.call('HSET',KEYS[1],'data',ARGV[3],'pdfSourceExpired','1',
    'pdfSourceExpiredRef',ARGV[4],'pdfSourceExpiredAt',string.format('%.0f',finalizedAt))
  redis.call('HDEL',KEYS[1],'pdfSourceExpiryClaim')
end
redis.call('ZREM',KEYS[2],ARGV[1])
return 1
`;
const claimPayload=(analysisId,sourceRef)=>JSON.stringify({analysisId,sourceRef,sourceExpired:true});
const claimMember=(analysisId,sourceRef)=>JSON.stringify({analysisId,sourceRef});

export function createPrivatePdfFailureExpirySweep(redis,{getFailedSource,expireClaim},prefix='bull:appraisal-analysis') {
  const failed=prefix+':failed', claims=prefix+':private-source-expiry-claims';
  let failedOffset=0, claimOffset=0, running=false;
  return async function sweep() {
    if(running)return {checked:0,claimed:0,finalized:0,busy:true};
    running=true;
    try {
      const [seconds,microseconds]=await redis.time();
      const cutoff=Number(seconds)*1000+Math.floor(Number(microseconds)/1000)-age;
      const entries=await redis.zrangebyscore(failed,0,cutoff,'WITHSCORES','LIMIT',failedOffset,RETENTION_AUDIT_BATCH_SIZE);
      let claimed=0, finalized=0;
      for(let i=0;i<entries.length;i+=2) {
        const analysisId=entries[i], timestamp=Number(entries[i+1]);
        if(!UUID.test(analysisId)||!Number.isFinite(timestamp))continue;
        // Cheap name/marker check; never load a legacy payload. Redis
        // script repeats every authoritative condition after the SQL read.
        const job=prefix+':'+analysisId;
        if(await redis.hget(job,'name')!=='analyze-reference' ||
           await redis.hget(job,'pdfSourceExpiryClaim')==='1' ||
           await redis.hget(job,'pdfSourceExpired')==='1')continue;
        const source=await getFailedSource(analysisId);
        if(!UUID.test(source?.sourceRef??''))continue;
        const ref=source.sourceRef;
        claimed+=Number(await redis.eval(CLAIM,7,failed,job,job+':lock',claims,
          prefix+':active',prefix+':wait',prefix+':paused',
          analysisId,timestamp,age,ref,claimPayload(analysisId,ref),claimMember(analysisId,ref)));
      }
      failedOffset=entries.length/2===RETENTION_AUDIT_BATCH_SIZE?failedOffset+entries.length/2:0;
      const pending=await redis.zrange(claims,claimOffset,claimOffset+RETENTION_AUDIT_BATCH_SIZE-1);
      for(const member of pending) {
        let candidate;
        try {candidate=JSON.parse(member);}catch{continue;}
        const {analysisId,sourceRef}=candidate??{};
        if(!UUID.test(analysisId??'')||!UUID.test(sourceRef??'')||member!==claimMember(analysisId,sourceRef))continue;
        // Leave the claim index and source pointer intact on storage/SQL
        // failures. Other candidates still make progress.
        try {
          if(!await expireClaim(candidate))continue;
          finalized+=Number(await redis.eval(FINALIZE,2,prefix+':'+analysisId,claims,
            member,claimPayload(analysisId,sourceRef),JSON.stringify({analysisId,sourceExpired:true}),sourceRef));
        } catch {console.error('Private PDF expiry claim will be retried.');}
      }
      claimOffset=pending.length===RETENTION_AUDIT_BATCH_SIZE?claimOffset+pending.length-finalized:0;
      return {checked:entries.length/2,claimed,finalized,busy:false};
    } finally {running=false;}
  };
}
