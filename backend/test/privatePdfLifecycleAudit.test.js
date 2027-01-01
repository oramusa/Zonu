import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { auditPrivatePdfLifecycle } from '../validation/privatePdfLifecycleAudit.mjs';

const ready=()=>({analysisId:randomUUID(),sourceRef:randomUUID(),submissionToken:randomUUID(),
  submissionDigest:'a'.repeat(64),ready:true,attempted:true,has_context:true,owner_matches:true});

test('private lifecycle audit returns aggregate classifications and no identifiers or context',async()=>{
  const good=ready(),missing=ready(),outage=ready(),deleted={...ready(),owner_matches:false};
  const rows=[good,missing,outage,deleted,{...ready(),attempted:false},
    {...ready(),confirmed:true,has_context:false},{...ready(),ready:false,abandoned_claim:true,attempted:false},
    {...ready(),removed:true},{...ready(),report_saved:true},{...ready(),expired_claim:true},
    {...ready(),submissionToken:null,submissionDigest:null,attempted:false,has_context:false},
    {...ready(),submissionDigest:null}];
  const seen=[];
  const db={query:async sql=>{
    assert.match(sql,/LIMIT 26/);assert.match(sql,/submission_context IS NOT NULL/);
    assert.match(sql,/a.user_id=s.owner_id/);assert.doesNotMatch(sql,/SELECT \*/);
    assert.doesNotMatch(sql,/UPDATE|DELETE|INSERT/);return {rows};
  }};
  const redis={eval:async(script,n,...args)=>{
    assert.equal(n,9);assert.match(script,/HSTRLEN/);assert.doesNotMatch(script,/redis.call\('(DEL|HSET|ZREM)'/);
    const id=args[9];seen.push(id);
    if(id===outage.analysisId)throw Error('Synthetic outage');
    return Number(id===good.analysisId);
  }};
  const audit=await auditPrivatePdfLifecycle(db,redis);
  assert.equal(audit.sampled,12);assert.equal(audit.moreLedgerRows,false);
  assert.deepEqual(audit.lifecycle,{notReady:0,abandonedPendingRemoval:1,readyRetained:8,savedPendingRemoval:1,expiryPendingRemoval:1,removed:1});
  assert.deepEqual(audit.submission,{legacyOrMissingIntent:1,neverAttempted:2,attemptedUnconfirmed:7,confirmed:1,inconsistentIntent:1});
  assert.deepEqual(audit.uncertainQueueEvidence,{matchingMetadata:1,notProven:1,unavailable:1,notEligibleForObservation:4});
  assert.equal(audit.retainedWithoutMatchingHistory,1);
  assert.equal(audit.removedWithContext,1);
  assert.deepEqual(seen,[good,missing,outage].map(row=>row.analysisId));
  for(const row of rows)assert.ok(!JSON.stringify(audit).includes(row.analysisId));
});

test('audit is bounded, does not observe the lookahead and distinguishes unavailable evidence',async()=>{
  const rows=Array.from({length:26},ready);
  let observed=0;
  const audit=await auditPrivatePdfLifecycle({query:async()=>({rows})},{eval:async()=>{observed++;throw Error('offline');}});
  assert.equal(audit.sampled,25);assert.equal(audit.moreLedgerRows,true);
  assert.equal(observed,25);assert.equal(audit.uncertainQueueEvidence.unavailable,25);
  await assert.rejects(auditPrivatePdfLifecycle({query:async()=>({rows:[...rows,ready()]})},{}),/Invalid lifecycle/);
});
