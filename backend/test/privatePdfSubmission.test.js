import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPrivatePdfSubmissionRecovery } from '../src/privatePdfSubmission.js';

test('only a durable claim submits; already attempted missing jobs are observed but never replayed',async()=>{
  const ref=()=>({analysisId:randomUUID(),ownerId:randomUUID(),sourceRef:randomUUID(),submissionToken:randomUUID(),submissionDigest:'a'.repeat(64)});
  const fresh=ref(),uncertain=ref(),wrong=ref();
  const calls=[],confirmed=[],unconfirmed=[];
  const redis={eval:async(script,n,key,...args)=>{
    const [id,source,token,digest]=args.slice(8);
    assert.equal(n,9);assert.match(script,/MAXLEN/);assert.equal(key,'bull:appraisal-analysis:'+id);
    assert.match(script,/HSTRLEN/);assert.match(script,/submissionDigest/);
    assert.equal(digest,'a'.repeat(64));
    return Number(id===fresh.analysisId);
  }};
  const db={
    claim:async row=>row.analysisId===fresh.analysisId?{...fresh,policyContext:{},riskThresholds:{}}:null,
    confirm:async row=>{confirmed.push(row.analysisId);return true;},
    unconfirmed:async row=>unconfirmed.push(row.analysisId),
    list:async()=>[{...fresh,started:false},{...uncertain,started:true},{...wrong,started:false}]
  };
  const recovery=createPrivatePdfSubmissionRecovery(redis,db,async(name,data,options)=>{
    assert.equal(name,'analyze-reference');assert.equal(options.jobId,fresh.analysisId);
    assert.equal(data.base64Pdf,undefined);calls.push(data.analysisId);
  });
  await recovery.sweep();
  assert.deepEqual(calls,[fresh.analysisId]);assert.deepEqual(confirmed,[fresh.analysisId]);assert.deepEqual(unconfirmed,[]);
});
