// Opt-in synthetic fixture only, on dedicated empty local services.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import pg from 'pg';
import { assertPdfSourceAvailable, createPdfSourceExpirySweep, PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';
import { createPdfTombstoneCompactionSweep } from '../src/pdfTombstoneCompaction.js';
import { createRetentionReaders } from '../src/pdfRetentionAudit.js';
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
const names=['expired','fresh','saved','active','waiting','other','unknown','lock','trigger','race','dependent','unresolved'];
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
  for(const name of ['expired','fresh','saved','unknown','race','dependent','unresolved']) {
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
  for(const name of ['expired','fresh','saved','other','lock','race','dependent','unresolved']) {
    await queue.add(name==='other'?'other':'analyze',{analysisId:id[name],base64Pdf:source,policyContext:{synthetic:'private'}},{jobId:id[name]});
    await eventually(()=>queue.getJobState(id[name]),'failed');
  }
  for(const name of ['expired','saved','other','lock','race','dependent','unresolved']) await age(id[name]);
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
  assert.deepEqual(sweepResult,{checked:7,expired:5,busy:false});
  for(const name of ['expired','saved','race','dependent','unresolved']) {
    assert.equal(await queue.getJobState(id[name]),'failed');
    assert.deepEqual(JSON.parse(await redis.hget(prefix+id[name],'data')),{analysisId:id[name],sourceExpired:true});
  }
  for(const name of ['fresh','active','waiting','other','lock']) {
    assert.equal(JSON.parse(await redis.hget(prefix+id[name],'data')).base64Pdf,source);
  }
  assert.equal((await expire()).expired,0);
  console.log('PASS: independent sweep expired only aged unlocked failed PDF sources, retaining terminal evidence; fresh, active, waiting, locked and unrelated jobs preserved.');
  // SQL is deliberately unavailable: no tombstone may be compacted.
  const offline = createPdfTombstoneCompactionSweep(redis, async()=>{throw new Error('SQL offline');});
  await assert.rejects(offline(), /SQL offline/);
  for(const name of ['expired','saved','race','dependent','unresolved'])
    assert.equal(await queue.getJobState(id[name]),'failed');
  // Reconnect SQL and record terminal evidence only for selected reports.
  db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});await db.connect();
  for(const name of ['expired','race','dependent']) await markPdfTerminalError(id[name], 'Synthetic failed report');
  await redis.sadd(prefix+id.dependent+':dependencies','synthetic-related-job');
  const readers=createRetentionReaders(redis,db);
  let raced=false;
  const compact=createPdfTombstoneCompactionSweep(redis, async key=>{
    const metadata=await readers.getReportMetadata(key);
    if(key===id.race&&!raced){
      raced=true;
      // Actual BullMQ retry happens after the SQL read, before atomic
      // compaction. Paused queue keeps the retried job in waiting state.
      await (await queue.getJob(key)).retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
    }
    return metadata;
  });
  const result=await compact();
  assert.equal(result.compacted,2);
  for(const name of ['expired','saved']){
    assert.equal(await redis.exists(prefix+id[name]),0);
    assert.equal(await queue.getJobState(id[name]),'unknown');
  }
  assert.equal(await queue.getJobState(id.race),'waiting');
  assert.equal(await queue.getJobState(id.unresolved),'failed');
  assert.equal(await queue.getJobState(id.dependent),'failed');
  for(const name of ['fresh','active','waiting','other','lock']){
    assert.equal(JSON.parse(await redis.hget(prefix+id[name],'data')).base64Pdf,source);
  }
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[id.expired])).rows[0].status,'error');
  assert.deepEqual((await db.query('SELECT result_json FROM analyses WHERE id=$1',[id.saved])).rows[0].result_json,{synthetic:true});
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[id.unresolved])).rows[0].status,'processing');
  console.log('PASS: PostgreSQL outage prevented compaction; after recovery only the two safe standalone tombstones were removed.');
  console.log('PASS: actual BullMQ retry between SQL check and Redis deletion preserved waiting job; unresolved, dependent, fresh, locked, active and other job types preserved; SQL results unchanged.');
} finally {
  releaseActive?.();await worker?.close();await queue?.close();redis.disconnect();await db?.end();await pool.end();
}
