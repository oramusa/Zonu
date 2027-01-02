import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import {pool as unusedPool} from '../src/db.js';
import {createPrivatePdfSourceStore} from '../src/privatePdfSourceStore.js';
import {reserveUploadDev,createReservedUploadWriterDev} from '../src/uploadReservationDev.js';
import {processReservedPrivatePdfDev} from '../src/reservedPrivatePdfWorkerDev.js';

let db,root,store,owner,accountId,valid,scan,partial,pool;
let failWrite=false,loseCommit=false;
const intentKey=randomBytes(32);
const policyContext={gse:'fannieMae'};
before(async()=>{
  root=await mkdtemp(join(tmpdir(),'reserved-pdf-test-'));
  execFileSync('python3',['-c',`
from pathlib import Path
import sys
from test_parser import fixture
root=Path(sys.argv[1])
fixture(root/'usable.pdf',first_gla='1,850',cert_effective_date='2027-01-01',contiguous=True)
fixture(root/'scan.pdf',scan=True)
fixture(root/'partial.pdf',first_gla='1,850',contiguous=False)
`,root],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  [valid,scan,partial]=await Promise.all(['usable','scan','partial'].map(n=>readFile(join(root,n+'.pdf'))));
  store=await createPrivatePdfSourceStore(await mkdtemp(join(root,'sources-')));
  db=new PGlite();
  await db.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../db/migrations/20270101_upload_reservations_dev.sql',import.meta.url),'utf8'));
  owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('pdf-owner@example.test','unused') RETURNING id")).rows[0].id;
  accountId=(await db.query("INSERT INTO accounts(owner_id,plan,monthly_uploads_included,credits_balance_cents,billing_cycle_reset_at) VALUES($1,'individual',0,4800,now()+interval '1 month') RETURNING id",[owner])).rows[0].id;
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,owner]);
  pool={connect:async()=>({release(){},query:async(sql,params)=>{
    if(failWrite&&sql.includes("UPDATE analyses SET status='done'"))throw new Error('Synthetic write failure');
    const result=await db.query(sql,params);
    if(sql==='COMMIT'&&loseCommit){loseCommit=false;throw new Error('Synthetic lost commit acknowledgment');}
    return result;
  }})};
});
after(async()=>{await db?.close();await unusedPool.end();if(root)await rm(root,{recursive:true,force:true});});
const metrics=async()=>Number((await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[accountId])).rows[0].credits_balance_cents);
async function setup(bytes=valid,stagedBytes=bytes){
  const reservation=await reserveUploadDev(pool,{accountId,userId:owner,requestId:randomUUID(),fileName:'report.pdf',
    policyContext,bytes,ingestionPath:'legacy-pdf'},{intentKey,individualOnly:true});
  const source={analysisId:reservation.analysis_id,ownerId:owner,sourceRef:randomUUID()};
  await store.put(stagedBytes,source,source.sourceRef);
  const data={analysisId:source.analysisId,sourceRef:source.sourceRef,submissionToken:randomUUID(),submissionDigest:'synthetic-server-binding',
    policyContext,riskThresholds:{}};
  const job={id:source.analysisId,name:'analyze-reference',data};
  const adapters={intentKey,
    // The real queue resolver is separately integration-tested. This test
    // substitutes its trusted, already-validated identity, not file bytes.
    resolveSource:async()=>source,
    readSource:async s=>(await store.read(s.sourceRef,s)).toString('base64'),
    cleanupSource:async s=>{
      const row=(await db.query('SELECT status,result_json FROM analyses WHERE id=$1 AND user_id=$2',[s.analysisId,s.ownerId])).rows[0];
      assert.equal(row.status,'done');assert.ok(row.result_json);
      return store.remove(s.sourceRef,s);
    }};
  const process=(overrides={},j=job)=>processReservedPrivatePdfDev(pool,j,{...adapters,...overrides});
  const observe=()=>createReservedUploadWriterDev(pool,'legacy-pdf').observe({analysisId:source.analysisId,userId:owner});
  return {source,job,process,observe};
}

test('actual local parser and private bytes settle once; replay skips source read',async()=>{
  const start=await metrics(),x=await setup(),result=await x.process();
  assert.equal(result.cleanupPending,false);assert.equal(result.state,'captured');assert.equal(result.status,'done');assert.equal(result.reason,'core_review_available');
  const parsed=(await db.query('SELECT result_json FROM analyses WHERE id=$1',[x.source.analysisId])).rows[0].result_json;
  assert.equal(parsed.extractionAudit.providerCalls,0);assert.equal(parsed.extractionAudit.sourceCoverage.core.supported,21);
  assert.equal(await metrics(),start-600);
  await assert.rejects(store.read(x.source.sourceRef,x.source));
  const replay=await x.process({readSource:()=>assert.fail('Replay must not read source')});
  assert.equal(replay.state,'captured');assert.equal(await metrics(),start-600);
});
test('scan and partial source preserve review without charging',async()=>{
  const start=await metrics();
  for(const bytes of [scan,partial]){
    const x=await setup(bytes),r=await x.process();
    assert.equal(r.state,'released');assert.equal(r.status,'done');assert.equal(r.outcome,'unusable');
    if(bytes===scan)assert.equal(r.reason,'ocr_required');
    await assert.rejects(store.read(x.source.sourceRef,x.source));
  }
  assert.equal(await metrics(),start);
});
test('mismatched staged bytes, context and owner cannot settle or delete a hold',async()=>{
  const start=await metrics(),x=await setup(valid,scan);
  await assert.rejects(x.process(),/unconfirmed/);
  assert.equal((await x.observe()).state,'reserved');
  assert.deepEqual(await store.read(x.source.sourceRef,x.source),scan);
  const y=await setup();
  await assert.rejects(y.process({}, {...y.job,data:{...y.job.data,policyContext:{gse:'freddieMac'}}}),/unconfirmed/);
  await assert.rejects(y.process({resolveSource:async()=>({...y.source,ownerId:randomUUID()})}),/not found/);
  await assert.rejects(y.process({}, {...y.job,data:{...y.job.data,base64Pdf:'bad'}}),/unconfirmed/);
  assert.equal((await y.observe()).state,'reserved');assert.equal(await metrics(),start);
});
test('read failure and rolled-back result write preserve the hold and source, exact retry settles',async()=>{
  const start=await metrics(),x=await setup();
  await assert.rejects(x.process({readSource:async()=>{throw new Error('disk unavailable');}}),/unconfirmed/);
  failWrite=true;try{await assert.rejects(x.process(),/unconfirmed/);}finally{failWrite=false;}
  assert.equal((await x.observe()).state,'reserved');assert.equal(await metrics(),start);
  assert.deepEqual(await store.read(x.source.sourceRef,x.source),valid);
  assert.equal((await x.process()).state,'captured');assert.equal(await metrics(),start-600);
});
test('lost settlement acknowledgement and cleanup failure do not double charge',async()=>{
  const start=await metrics(),x=await setup();
  loseCommit=true;
  const r=await x.process({cleanupSource:async()=>{throw new Error('unavailable');}});
  assert.equal(r.state,'captured');assert.equal(r.cleanupPending,true);assert.equal(await metrics(),start-600);
  assert.deepEqual(await store.read(x.source.sourceRef,x.source),valid);
  const replay=await x.process({readSource:()=>assert.fail('Replay must not read source')});
  assert.equal(replay.cleanupPending,false);assert.equal(await metrics(),start-600);
  await assert.rejects(store.read(x.source.sourceRef,x.source));
});

test('terminal fence marker stops reference worker before resolution or parsing',async()=>{
  const x=await setup();
  await assert.rejects(x.process({resolveSource:()=>assert.fail('Fenced job must not resolve source')},
    {...x.job,data:{...x.job.data,reservedTerminalFailure:true}}),/unconfirmed/);
  assert.equal((await x.observe()).state,'reserved');
});
