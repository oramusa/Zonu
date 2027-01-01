// Opt-in synthetic fixture only, on dedicated empty local services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import pg from 'pg';
import { assertPdfSourceAvailable, createPdfSourceExpirySweep, PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';
import { createPdfFailureSweep } from '../src/pdfFailureReconciliation.js';
import { FAILED_PDF_RETENTION_SECONDS } from '../src/pdfRetentionAudit.js';
assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
const DATABASE_URL='postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL='redis://127.0.0.1:56379/15';
process.env.DATABASE_URL=DATABASE_URL;
const { pool, listUnfinishedPdfCandidates, markPdfTerminalError } = await import('../src/db.js');
let db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});
const redis=new IORedis(REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:null,connectTimeout:3000,retryStrategy:()=>null});
redis.on('error',()=>{});
let queue,worker,releaseActive;
const prefix='bull:appraisal-analysis:';
const names=['expired','fresh','saved','active','waiting','other','unknown','lock','trigger'];
const id=Object.fromEntries(names.map(k=>[k,randomUUID()]));
const source=Buffer.from('%PDF-1.7\nDisposable source expiry fixture').toString('base64');
async function eventually(fn,expected) {
  const until=Date.now()+15000;
  for (;;) {
    if(await fn()===expected)return;
    if(Date.now()>=until)throw new Error('Synthetic state timeout.');
    await sleep(100);
  }
}
async function age(key) {
  const time=Date.now()-FAILED_PDF_RETENTION_SECONDS*1000-5000;
  await redis.zadd(prefix+'failed',time,key);
  await redis.hset(prefix+key,'finishedOn',time);
}
try {
  await db.connect();await redis.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  assert.equal(await redis.dbsize(),0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  for(const name of ['expired','fresh','saved','unknown']) {
    const status=name==='saved'?'done':'processing';
    await db.query(`INSERT INTO analyses(id,file_name,status,result_json,completed_at,created_at)
      VALUES($1,'synthetic.pdf',$2,$3,$4,now()-interval '25 hours')`,
    [id[name],status,status==='done'?JSON.stringify({synthetic:true}):null,status==='done'?new Date():null]);
  }
  queue=new Queue('appraisal-analysis',{connection:redis,defaultJobOptions:PDF_QUEUE_RETENTION_OPTIONS});
  const gate=new Promise(r=>{releaseActive=r;});
  let parsed=0;
  worker=new Worker('appraisal-analysis',async job=>{
    assertPdfSourceAvailable(job);
    if(job.data.active){await gate;return 'done';}
    parsed++;
    throw new Error('Synthetic failure');
  },{connection:redis,concurrency:2});
  worker.on('error',()=>{});
  await worker.waitUntilReady();
  for(const name of ['expired','fresh','saved','other','lock']) {
    await queue.add(name==='other'?'other':'analyze',{analysisId:id[name],base64Pdf:source,policyContext:{synthetic:'private'}},{jobId:id[name]});
    await eventually(()=>queue.getJobState(id[name]),'failed');
  }
  for(const name of ['expired','saved','other','lock']) await age(id[name]);
  await redis.set(prefix+id.lock+':lock','synthetic-lock','PX',60000);
  await queue.add('analyze',{analysisId:id.active,base64Pdf:source,active:true},{jobId:id.active});
  await eventually(()=>queue.getJobState(id.active),'active');
  await queue.pause();
  await queue.add('analyze',{analysisId:id.waiting,base64Pdf:source},{jobId:id.waiting});
  await eventually(()=>queue.getJobState(id.waiting),'waiting');
  // No SQL connection is needed to strip a failed PDF source.
  await db.end();db=null;
  const expire=createPdfSourceExpirySweep(redis);
  const sweepResult=await expire();
  assert.deepEqual(sweepResult,{checked:4,expired:2,busy:false});
  for(const name of ['expired','saved']) {
    assert.equal(await queue.getJobState(id[name]),'failed');
    assert.deepEqual(JSON.parse(await redis.hget(prefix+id[name],'data')),{analysisId:id[name],sourceExpired:true});
  }
  for(const name of ['fresh','active','waiting','other','lock']) {
    assert.equal(JSON.parse(await redis.hget(prefix+id[name],'data')).base64Pdf,source);
  }
  assert.equal((await expire()).expired,0);
  console.log('PASS: independent sweep expired only aged unlocked failed PDF sources, retaining terminal evidence; fresh, active, waiting, locked and unrelated jobs preserved.');
  // Another failure must not delete the terminal evidence before recovery.
  await queue.add('analyze',{analysisId:id.trigger,base64Pdf:source},{jobId:id.trigger});
  await queue.resume();
  await eventually(()=>queue.getJobState(id.trigger),'failed');
  assert.equal(await queue.getJobState(id.expired),'failed');
  // Manual retry cannot revive expired input or execute parser work.
  const job=await queue.getJob(id.expired);
  const before=parsed;
  await job.retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
  await eventually(()=>queue.getJobState(id.expired),'failed');
  assert.equal(parsed,before);
  assert.match((await queue.getJob(id.expired)).failedReason,/source has expired/);
  // Reconnect SQL and run the real conditional reconciliation helpers.
  db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});await db.connect();
  const reconcile=createPdfFailureSweep({listCandidates:listUnfinishedPdfCandidates,getState:key=>queue.getJobState(key),markFailed:markPdfTerminalError});
  await reconcile();
  const actual=(await db.query('SELECT id,status,result_json,quality_score FROM analyses')).rows;
  const byId=new Map(actual.map(x=>[x.id,x]));
  assert.equal(byId.get(id.expired).status,'error');
  assert.equal(byId.get(id.expired).quality_score,null);
  assert.equal(byId.get(id.unknown).status,'processing');
  assert.deepEqual(byId.get(id.saved).result_json,{synthetic:true});
  assert.equal(byId.get(id.saved).status,'done');
  console.log('PASS: later failure and expired-source retry preserved terminal evidence; real SQL reconciliation repaired expired report, preserved saved report and did not guess missing-job status.');
} finally {
  releaseActive?.();await worker?.close();await queue?.close();redis.disconnect();await db?.end();await pool.end();
}
