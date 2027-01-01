// Isolated durable service restart. Creates fresh temporary data directories
// and starts/terminates only its own child processes. No service URL accepted.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';
import jwt from 'jsonwebtoken';
import { createPrivatePdfSourceStore } from '../src/privatePdfSourceStore.js';
import { normalizePolicyContext } from '../src/submissionPolicy.js';
import { validateRiskThresholds } from '../src/localRiskProfile.js';
import { createHash } from 'node:crypto';

assert.ok(process.argv.includes('--disposable-local-services'));
assert.ok(process.argv.slice(2).every(arg=>['--disposable-local-services','--active-crash','--private-source','--private-source-failure','--private-stage-abandonment','--private-reference-compaction','--private-submission-recovery'].includes(arg)));
const pgBin=process.env.APPRAISAL_TEST_PG_BIN;
const pgShare=process.env.APPRAISAL_TEST_PG_SHARE;
const redisBin=process.env.APPRAISAL_TEST_REDIS_SERVER;
for(const path of [pgBin,pgShare,redisBin]) assert.ok(path&&isAbsolute(path),'Explicit absolute disposable service binary/share paths required.');
const dir=await mkdtemp(join(tmpdir(),'appraisal-persistent-smoke-'));
const pgData=join(dir,'pgdata'), redisData=join(dir,'redis');
const privateMode=process.argv.includes('--private-source');
const compactionMode=process.argv.includes('--private-reference-compaction');
const failureMode=process.argv.includes('--private-source-failure')||compactionMode;
const abandonmentMode=process.argv.includes('--private-stage-abandonment');
const submissionMode=process.argv.includes('--private-submission-recovery');
assert.ok(!(failureMode||abandonmentMode||submissionMode)||privateMode);
const sourceDirectory=join(dir,'source-store');
const secret=randomUUID()+randomUUID();
const role='appraisal_restart';
const children=new Set();
let postgres,redisProcess,apiProcess,db,redis,queue;
const env={PATH:process.env.PATH,HOME:dir,TMPDIR:dir,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH||'',LANG:'C'};
async function freePort(){
  return new Promise((resolve,reject)=>{
    const s=createServer();s.once('error',reject);
    s.listen(0,'127.0.0.1',()=>{const port=s.address().port;s.close(()=>resolve(port));});
  });
}
const pgPort=await freePort(),redisPort=await freePort(),apiPort=await freePort();
assert.equal(new Set([pgPort,redisPort,apiPort]).size,3);
const DATABASE_URL='postgresql://'+role+'@127.0.0.1:'+pgPort+'/postgres';
const REDIS_URL='redis://127.0.0.1:'+redisPort+'/15';
const api='http://127.0.0.1:'+apiPort;
function childProcess(file,args,options={}){
  const child=spawn(file,args,{cwd:dir,env,stdio:'ignore',detached:true,...options});
  children.add(child);
  child.on('error',()=>{});
  return child;
}
function running(child){return child&&child.pid&&child.exitCode===null&&child.signalCode===null;}
async function eventually(action,predicate,ms=30000){
  const until=Date.now()+ms;
  for(;;){
    const value=await action();
    if(predicate(value))return value;
    if(Date.now()>=until)throw new Error('Timed out waiting for disposable service state.');
    await sleep(200);
  }
}
async function stop(child,signal='SIGTERM',group=false){
  if(!running(child))return;
  // Only handles we spawned in this fixture may be signalled.
  assert.ok(children.has(child));
  process.kill(group?-child.pid:child.pid,signal);
  await eventually(()=>!running(child),Boolean,15000);
}
async function closeClients(){
  await queue?.close();queue=null;
  redis?.disconnect();redis=null;
  await db?.end().catch(()=>{});db=null;
}
async function startServices(fresh=false){
  postgres=childProcess(join(pgBin,'postgres'),['-D',pgData,'-h','127.0.0.1','-p',String(pgPort),
    '-c','unix_socket_directories=','-c','fsync=on','-c','synchronous_commit=on','-c','full_page_writes=on',
    '-c','shared_buffers=32MB','-c','max_connections=20']);
  redisProcess=childProcess(redisBin,['--bind','127.0.0.1','--port',String(redisPort),'--dir',redisData,
    '--appendonly','yes','--appendfsync','always','--aof-use-rdb-preamble','no','--save','']);
  db=await eventually(async()=>{
    assert.ok(running(postgres),'Disposable PostgreSQL exited.');
    const c=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:500});
    c.on('error',()=>{});
    try{await c.connect();return c;}catch{await c.end().catch(()=>{});return null;}
  },Boolean);
  assert.equal((await db.query('SHOW data_directory')).rows[0].data_directory,pgData);
  for(const setting of ['fsync','synchronous_commit','full_page_writes'])
    assert.equal((await db.query('SHOW '+setting)).rows[0][setting],'on');
  redis=await eventually(async()=>{
    assert.ok(running(redisProcess),'Disposable Redis exited.');
    const r=new IORedis(REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:1,connectTimeout:500,retryStrategy:()=>null});
    r.on('error',()=>{});
    try{await r.connect();return r;}catch{r.disconnect();return null;}
  },Boolean);
  assert.match(await redis.info('server'),new RegExp('process_id:'+redisProcess.pid+'\\r?\\n'));
  assert.deepEqual(await redis.config('GET','appendonly'),['appendonly','yes']);
  assert.deepEqual(await redis.config('GET','appendfsync'),['appendfsync','always']);
  if(fresh) {
    assert.equal(await redis.dbsize(),0);
    assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  }
  queue=new Queue('appraisal-analysis',{connection:redis});
  await queue.waitUntilReady();
}
async function startApi(python=process.env.LOCAL_PDF_PYTHON||'python3'){
  apiProcess=childProcess(process.execPath,[fileURLToPath(new URL('../src/server.js',import.meta.url))],{env:{
    PATH:process.env.PATH,HOME:dir,TMPDIR:dir,NODE_ENV:'test',DATABASE_URL,REDIS_URL,PORT:String(apiPort),
    JWT_SECRET:secret,FRONTEND_URL:api,QUEUE_CONCURRENCY:'2',LOCAL_PDF_PYTHON:python,
    PYTHONDONTWRITEBYTECODE:'1',
    ...(privateMode?{LOCAL_PDF_SOURCE_DIR:sourceDirectory}:{}),
  }});
  await eventually(async()=>{
    assert.ok(running(apiProcess),'Disposable API exited.');
    try{return(await fetch(api+'/health',{signal:AbortSignal.timeout(1000)})).ok;}catch{return false;}
  },Boolean);
}
const headers=user=>({Authorization:'Bearer '+jwt.sign({sub:user.id,email:user.email,role:user.role,authVersion:user.auth_version,jti:randomUUID()},secret,{expiresIn:'10m'})});
let pdf;
async function upload(owner,name){
  const form=new FormData();form.append('file',new Blob([pdf],{type:'application/pdf'}),name);
  const res=await fetch(api+'/api/analyze',{method:'POST',headers:headers(owner),body:form,signal:AbortSignal.timeout(15000)});
  assert.equal(res.status,200);return(await res.json()).id;
}
async function get(owner,id){
  const res=await fetch(api+'/api/analyze/'+id,{headers:headers(owner),signal:AbortSignal.timeout(5000)});
  assert.equal(res.status,200);return res.json();
}
async function aofContains(needle){
  // Test uses plain AOF (no compressed RDB preamble) so an exact synthetic
  // base64 search is meaningful; never inspect a real persistence volume.
  const aof=join(redisData,'appendonlydir');
  for(const name of await readdir(aof)){
    if(name.endsWith('.aof') && (await readFile(join(aof,name))).includes(needle))return true;
  }
  return false;
}
try{
  await mkdir(redisData);
  if(privateMode) await mkdir(sourceDirectory,{mode:0o700});
  execFileSync(join(pgBin,'initdb'),['-D',pgData,'-L',pgShare,'-U',role,'-A','trust','--no-locale'],{cwd:dir,env,stdio:'ignore',timeout:45000});
  await startServices(true);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  if(privateMode) await db.query(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  const sourceRow=async id=>(await db.query('SELECT * FROM private_pdf_sources WHERE analysis_id=$1',[id])).rows[0];
  const assertCleaned=async id=>{
    if(!privateMode)return;
    const row=await eventually(()=>sourceRow(id),r=>Boolean(r?.removed_at),40000);
    assert.equal((await readdir(sourceDirectory)).includes(row.source_ref+'.source'),false);
  };
  const owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('restart-owner@example.test','unused') RETURNING *")).rows[0];
  const other=(await db.query("INSERT INTO users(email,password_hash) VALUES('restart-other@example.test','unused') RETURNING *")).rows[0];
  const account=(await db.query('INSERT INTO accounts(owner_id,monthly_uploads_included) VALUES($1,6) RETURNING id',[owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[account.id,owner.id]);
  const allowance=async()=> (await db.query('SELECT monthly_uploads_used,credits_balance_cents FROM accounts WHERE id=$1',[account.id])).rows[0];
  const file=join(dir,'synthetic.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c','from test_parser import fixture; import sys; fixture(sys.argv[1])',file],{
    cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000,
  });
  pdf=await readFile(file);
  const source=Buffer.from(pdf.toString('base64'));
  await startApi();
  const completed=await upload(owner,'completed-before-restart.pdf');
  const saved=await eventually(()=>get(owner,completed),r=>r.status==='done',60000);
  assert.equal(saved.result_json.extractionAudit.providerCalls,0);
  await eventually(()=>queue.getJobState(completed),v=>v==='unknown');
  await assertCleaned(completed);
  await queue.pause();
  const pending=await upload(owner,'waiting-before-restart.pdf');
  await eventually(()=>queue.getJobState(pending),v=>v==='waiting');
  assert.equal((await get(owner,pending)).status,'pending');
  const charged=await allowance();
  assert.equal(Number(charged.monthly_uploads_used),2);
  assert.equal(await aofContains(source),!privateMode);
  if(privateMode) {
    const row=await sourceRow(pending);
    assert.equal(row.owner_id,owner.id);
    assert.ok(row.ready_at && !row.removed_at);
    const job=await queue.getJob(pending);
    assert.equal(job.name,'analyze-reference');
    assert.equal(job.data.sourceRef,row.source_ref);
    assert.equal(job.data.submissionToken,row.submission_token);
    assert.equal(job.data.submissionDigest,row.submission_context_digest);
    assert.ok(row.submission_started_at && row.submission_confirmed_at);
    assert.equal(row.submission_context,null);
    assert.equal(Object.hasOwn(job.data,'base64Pdf'),false);
    assert.equal(await aofContains(Buffer.from(row.source_ref)),true);
    assert.equal(await aofContains(pdf),false);
  }
  // Stop application to isolate storage recovery, then stop test databases
  // abruptly (Redis SIGKILL, PostgreSQL immediate shutdown/SIGQUIT).
  await stop(apiProcess,'SIGTERM',true);
  await closeClients();
  await stop(redisProcess,'SIGKILL');
  await stop(postgres,'SIGQUIT');
  const start=performance.now();
  await startServices();
  assert.equal(await queue.isPaused(),true);
  assert.equal(await queue.getJobState(pending),'waiting');
  assert.equal(await queue.getJobState(completed),'unknown');
  assert.deepEqual(await allowance(),charged);
  await startApi();
  assert.deepEqual((await get(owner,completed)).result_json,saved.result_json);
  assert.equal((await get(owner,pending)).status,'pending');
  await queue.resume();
  const recovered=await eventually(()=>get(owner,pending),r=>r.status==='done',60000);
  assert.equal(recovered.result_json.extractionAudit.providerCalls,0);
  assert.equal(recovered.result_json.salesComparison.appraisedValue,'305000');
  assert.deepEqual(await allowance(),charged);
  assert.equal((await fetch(api+'/api/analyze/'+pending,{headers:headers(other)})).status,403);
  await eventually(()=>queue.getJobState(pending),v=>v==='unknown');
  await assertCleaned(pending);
  console.log('PASS: durable Redis AOF and PostgreSQL WAL recovered an acknowledged pending upload and completed SQL result after abrupt storage restart in '+Math.round((performance.now()-start)/1000)+' seconds; no duplicate allowance, zero hosted AI, owner isolation.');
  if(process.argv.includes('--active-crash')){
    // Interrupt a real Python process after it has read the synthetic PDF
    // from stdin; crash the worker and both owned durable services.
    await stop(apiProcess,'SIGTERM',true);
    const wrapper=join(dir,'pause-parser.sh'), marker=join(dir,'parser-started');
    await writeFile(wrapper,'#!/bin/sh\ncat >/dev/null\nprintf "%s\\n" "$2" > "$(dirname "$0")/parser-started"\nexec sleep 120\n',{mode:0o700});
    await startApi(wrapper);
    const interrupted=await upload(owner,'active-before-restart.pdf');
    await eventually(async()=>{try{return(await readFile(marker,'utf8')).trim();}catch{return null;}},v=>v==='--stdin');
    assert.equal((await get(owner,interrupted)).status,'processing');
    assert.equal(await queue.getJobState(interrupted),'active');
    const activeCharged=await allowance();
    assert.equal(Number(activeCharged.monthly_uploads_used),3);
    await stop(apiProcess,'SIGKILL',true);
    await closeClients();
    await stop(redisProcess,'SIGKILL');
    await stop(postgres,'SIGQUIT');
    const activeStart=performance.now();
    await startServices();
    assert.equal(await queue.getJobState(interrupted),'active');
    assert.deepEqual(await allowance(),activeCharged);
    await startApi();
    const activeRecovered=await eventually(()=>get(owner,interrupted),r=>r.status==='done',120000);
    assert.equal(activeRecovered.result_json.extractionAudit.providerCalls,0);
    assert.equal(activeRecovered.result_json.salesComparison.appraisedValue,'305000');
    assert.deepEqual(await allowance(),activeCharged);
    await eventually(()=>queue.getJobState(interrupted),v=>v==='unknown');
    assert.deepEqual((await get(owner,completed)).result_json,saved.result_json);
    assert.equal((await fetch(api+'/api/analyze/'+interrupted,{headers:headers(other)})).status,403);
    assert.equal((await readdir(dir)).filter(name=>name.startsWith('local-appraisal-')).length,0);
    await assertCleaned(interrupted);
    console.log('PASS: active parser, worker, Redis and PostgreSQL interruption recovered the same report in '+Math.round((performance.now()-activeStart)/1000)+' seconds with no second allowance, zero hosted AI, owner isolation and no parser source file.');
  }
  if(failureMode) {
    // Fail the actual local parser, then age only this disposable job to
    // the existing retention threshold. The ordinary worker timer must
    // claim and unlink the source, not the fixture.
    await stop(apiProcess,'SIGTERM',true);
    const wrapper=join(dir,'fail-parser.sh');
    await writeFile(wrapper,'#!/bin/sh\ncat >/dev/null\nexit 1\n',{mode:0o700});
    await startApi(wrapper);
    const failed=await upload(owner,'failed-reference.pdf');
    await eventually(()=>queue.getJobState(failed),v=>v==='failed',45000);
    assert.equal((await get(owner,failed)).status,'error');
    const failedLedger=await sourceRow(failed);
    assert.ok(failedLedger.ready_at&&!failedLedger.removed_at);
    assert.equal((await readdir(sourceDirectory)).includes(failedLedger.source_ref+'.source'),true);
    const timestamp=Date.now()-86400000-5000;
    await redis.zadd('bull:appraisal-analysis:failed',timestamp,failed);
    await redis.hset('bull:appraisal-analysis:'+failed,'finishedOn',timestamp);
    await assertCleaned(failed);
    assert.ok((await sourceRow(failed)).expiry_claimed_at);
    await eventually(async()=>JSON.parse(await redis.hget('bull:appraisal-analysis:'+failed,'data')),v=>v?.sourceExpired===true&&!v.sourceRef,40000);
    const retried=await queue.getJob(failed);
    const allowanceBeforeRetry=await allowance();
    await retried.retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
    await eventually(()=>queue.getJobState(failed),v=>v==='failed',15000);
    assert.match((await queue.getJob(failed)).failedReason,/source has expired/);
    assert.deepEqual(await allowance(),allowanceBeforeRetry);
    assert.equal((await get(owner,failed)).status,'error');
    console.log('PASS: actual worker timer expired the aged failed reference source, retained terminal report, rejected subsequent retry and consumed no additional allowance.');
    if(compactionMode) {
      const key='bull:appraisal-analysis:'+failed;
      assert.equal(await redis.hget(key,'pdfSourceExpiredRef'),failedLedger.source_ref);
      const finalized=Number(await redis.hget(key,'pdfSourceExpiredAt'));
      assert.ok(finalized>timestamp);
      // Age the synthetic failure and its finalization only, leaving the
      // SQL proof intact. Ordinary worker scheduling must compact it.
      await redis.zadd('bull:appraisal-analysis:failed',timestamp,failed);
      await redis.hset(key,'finishedOn',timestamp,'pdfSourceExpiredAt',timestamp);
      await eventually(()=>queue.getJobState(failed),v=>v==='unknown',40000);
      const retainedLedger=await sourceRow(failed);
      assert.ok(retainedLedger.removed_at&&retainedLedger.expiry_claimed_at);
      assert.equal(retainedLedger.source_ref,failedLedger.source_ref);
      assert.equal((await get(owner,failed)).status,'error');
      assert.deepEqual(await allowance(),allowanceBeforeRetry);
      console.log('PASS: actual worker timer compacted a finalized aged reference tombstone, retained History and SQL removal evidence, and preserved allowance.');
    }
  }
  const expectedBarriers=[];
  if(submissionMode) {
    // Simulate a crash immediately after ready commit, before any attempt,
    // using an authorized synthetic source and original validated context.
    // A second reservation has a durable attempt marker but no visible
    // job: absence must never authorize automatic resubmission.
    const store=await createPrivatePdfSourceStore(sourceDirectory);
    const before=await allowance();
    const refs=[];
    for(const attempted of [false,true]){
      const analysisId=randomUUID(),sourceRef=randomUUID(),token=randomUUID();
      await store.put(pdf,{analysisId,ownerId:owner.id},sourceRef);
      await db.query("INSERT INTO analyses(id,user_id,file_name,status,error_message,completed_at) VALUES($1,$2,'uncertain-submission.pdf','error','PDF source could not be staged. Check History before uploading again.',now())",[analysisId,owner.id]);
      const context={policyContext:normalizePolicyContext({gse:'fannieMae',reportFormat:'2.6',currentSubmissionDate:'2026-10-10'}),riskThresholds:validateRiskThresholds({salePrice:{minor:7,major:12}})};
      const digest=createHash('sha256').update(JSON.stringify(context)).digest('hex');
      await db.query(`INSERT INTO private_pdf_sources(analysis_id,owner_id,source_ref,ready_at,submission_token,submission_context,submission_started_at,submission_context_digest)
        VALUES($1,$2,$3,now()-interval '1 minute',$4,$5,CASE WHEN $6 THEN now()-interval '1 minute' ELSE NULL END,$7)`,
        [analysisId,owner.id,sourceRef,token,context,attempted,digest]);
      refs.push({analysisId,sourceRef,token});
    }
    const recovered=await eventually(()=>get(owner,refs[0].analysisId),r=>r.status==='done',60000);
    assert.equal(recovered.result_json.extractionAudit.providerCalls,0);
    assert.equal(recovered.result_json.salesComparison.appraisedValue,'305000');
    const ledger=await sourceRow(refs[0].analysisId);
    assert.ok(ledger.submission_started_at&&ledger.submission_confirmed_at);
    assert.equal(ledger.submission_context,null);
    await assertCleaned(refs[0].analysisId);
    assert.equal((await sourceRow(refs[1].analysisId)).submission_confirmed_at,null);
    assert.equal(await queue.getJobState(refs[1].analysisId),'unknown');
    assert.equal((await get(owner,refs[1].analysisId)).status,'error');
    expectedBarriers.push(refs[1].sourceRef+'.source');
    assert.deepEqual(await allowance(),before);
    console.log('PASS: ordinary worker timer recovered an aged ready but never-attempted reference, parsed it locally exactly once, did not resubmit a missing uncertain attempt, and preserved allowance.');
  }
  if(abandonmentMode) {
    // Simulate a crash before publication readiness using only a synthetic
    // reservation. The normal worker's timer must claim and fence it.
    const interrupted=randomUUID(), ref=randomUUID();
    const before=await allowance();
    await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'interrupted-stage.pdf')",[interrupted,owner.id]);
    await db.query("INSERT INTO private_pdf_sources(analysis_id,owner_id,source_ref,created_at) VALUES($1,$2,$3,now()-interval '25 hours')",[interrupted,owner.id,ref]);
    await writeFile(join(sourceDirectory,ref+'.source.part'),pdf,{mode:0o600});
    const row=await eventually(()=>sourceRow(interrupted),r=>Boolean(r?.removed_at),40000);
    assert.ok(row.staging_abandoned_at);
    assert.equal(row.ready_at,null);
    expectedBarriers.push(ref+'.source',ref+'.source.part');
    for(const name of expectedBarriers) assert.equal((await readFile(join(sourceDirectory,name))).length,0);
    assert.equal((await get(owner,interrupted)).status,'error');
    assert.equal(await queue.getJobState(interrupted),'unknown');
    assert.deepEqual(await allowance(),before);
    console.log('PASS: actual worker timer fenced an aged incomplete reservation, retained a terminal History error and consumed no additional allowance.');
  }
  if(privateMode) {
    assert.equal(await aofContains(source),false);
    assert.equal(await aofContains(pdf),false);
    assert.deepEqual((await readdir(sourceDirectory)).sort(),expectedBarriers.sort());
    assert.deepEqual((await get(owner,completed)).result_json,saved.result_json);
    console.log('PASS: real API/worker reference mode kept exact synthetic PDF bytes out of plain AOF throughout restart and completed source cleanup; SQL result and allowance preserved.');
  } else {
    // Logical deletion does not erase AOF history. Demonstrate on synthetic
    // data only; rewrite the disposable test AOF, not live storage.
    assert.equal(await aofContains(source),true);
    console.log('OBSERVED: exact synthetic PDF remained in append-only history after successful job hashes were logically removed.');
    await redis.bgrewriteaof();
    await eventually(async()=>{const info=await redis.info('persistence');return /aof_rewrite_in_progress:0/.test(info)&&/aof_last_bgrewrite_status:ok/.test(info);},Boolean,30000);
    await eventually(()=>aofContains(source),v=>v===false,30000);
    assert.deepEqual((await get(owner,completed)).result_json,saved.result_json);
    assert.equal((await get(owner,pending)).status,'done');
    console.log('PASS: disposable AOF rewrite removed exact synthetic source from current plain AOF files; saved SQL reports remained intact. This is not secure erasure or backup verification.');
  }
}finally{
  await stop(apiProcess,'SIGTERM',true).catch(()=>{});
  await closeClients().catch(()=>{});
  await stop(redisProcess,'SIGTERM').catch(()=>{});
  await stop(postgres,'SIGTERM').catch(()=>{});
  for(const child of children)if(running(child)){try{process.kill(-child.pid,'SIGKILL');}catch{}}
  await rm(dir,{recursive:true,force:true});
}
