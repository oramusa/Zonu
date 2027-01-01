// Opt-in only: dedicated empty PostgreSQL and Redis, no external configuration.
// Exercise the actual installed BullMQ eviction behavior using synthetic jobs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import pg from 'pg';
import { FAILED_PDF_RETENTION_SECONDS } from '../src/pdfRetentionAudit.js';

assert.deepEqual(process.argv.slice(2), ['--disposable-local-services']);
const DATABASE_URL = 'postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL = 'redis://127.0.0.1:56379/15';
const db = new pg.Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 });
const redis = new IORedis(REDIS_URL, { lazyConnect:true, maxRetriesPerRequest:null, connectTimeout:3000, retryStrategy:()=>null });
redis.on('error',()=>{});
let queue, worker, releaseActive;
const prefix='bull:appraisal-analysis:';
const id = Object.fromEntries(['expired','unresolved','fresh','completed','active','waiting','trigger'].map(k=>[k,randomUUID()]));
const data = {base64Pdf:Buffer.from('%PDF-1.7\nSynthetic non-private retention fixture').toString('base64')};
async function eventually(fn, expected) {
  const deadline=Date.now()+15000;
  for (;;) {
    const value=await fn();
    if (value===expected) return;
    if (Date.now()>=deadline) throw new Error('Timed out waiting for synthetic queue state.');
    await sleep(100);
  }
}
try {
  await db.connect();
  await redis.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  assert.equal(await redis.dbsize(),0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  for (const name of ['expired','unresolved','fresh','completed']) {
    const status=name==='unresolved'?'processing':name==='completed'?'done':'error';
    await db.query(`INSERT INTO analyses(id,file_name,status,result_json,error_message,completed_at)
      VALUES($1,'synthetic.pdf',$2,$3,$4,$5)`,[id[name],status,
      status==='done'?JSON.stringify({synthetic:true}):null,status==='error'?'Synthetic failure':null,status==='processing'?null:new Date()]);
  }
  queue=new Queue('appraisal-analysis',{connection:redis,defaultJobOptions:{removeOnComplete:true,removeOnFail:{age:FAILED_PDF_RETENTION_SECONDS}}});
  const activeGate=new Promise(resolve=>{releaseActive=resolve;});
  worker=new Worker('appraisal-analysis',async job=>{
    if(job.name==='active') {await activeGate; return 'done';}
    if(job.name==='complete') return 'done';
    throw new Error('Synthetic failure');
  },{connection:redis,concurrency:2});
  worker.on('error',()=>{});
  await worker.waitUntilReady();
  for (const name of ['expired','fresh','unresolved']) {
    await queue.add('fail',{...data,analysisId:id[name]},{jobId:id[name]});
    await eventually(()=>queue.getJobState(id[name]),'failed');
  }
  await queue.add('complete',{...data,analysisId:id.completed},{jobId:id.completed,removeOnComplete:false});
  await eventually(()=>queue.getJobState(id.completed),'completed');
  // Age only the two disposable failed jobs after all initial failures have
  // settled, proving a quiet queue does not automatically purge at 24 hours.
  const old=Date.now()-FAILED_PDF_RETENTION_SECONDS*1000-5000;
  for (const name of ['expired','unresolved']) {
    await redis.zadd(prefix+'failed',old,id[name]);
    await redis.hset(prefix+id[name],'finishedOn',old);
  }
  await queue.add('active',{...data,analysisId:id.active},{jobId:id.active});
  await eventually(()=>queue.getJobState(id.active),'active');
  await queue.pause();
  await queue.add('waiting',{...data,analysisId:id.waiting},{jobId:id.waiting});
  await eventually(()=>queue.getJobState(id.waiting),'waiting');
  const script=fileURLToPath(new URL('../src/scripts/purgeStaleQueueJobs.js',import.meta.url));
  const env={PATH:process.env.PATH,NODE_ENV:'test',HOME:'/tmp',DATABASE_URL,REDIS_URL};
  const output=JSON.parse(execFileSync(process.execPath,[script],{env,encoding:'utf8',timeout:15000}));
  assert.equal(output.mode,'read-only');
  assert.equal(output.completed.terminalCandidates,1);
  assert.equal(output.failed.total,3);
  assert.equal(output.failed.terminalCandidates,1);
  assert.equal(output.failed.unresolvedReport,1);
  assert.equal(output.failed.withinRetention,1);
  assert.ok(!JSON.stringify(output).includes(id.expired));
  assert.ok(!JSON.stringify(output).includes(data.base64Pdf));
  // Explicit destructive flags are refused before connecting to either service.
  assert.throws(()=>execFileSync(process.execPath,[script,'--apply'],{env,stdio:'pipe',timeout:15000}));
  for (const name of ['expired','unresolved','fresh','completed','active','waiting']) {
    assert.equal(await redis.exists(prefix+id[name]),1);
  }
  console.log('PASS: read-only audit classified expired and unresolved reports; preserved all six jobs and returned no identifiers or source data.');
  assert.equal(await redis.exists(prefix+id.expired),1);
  console.log('OBSERVED: an artificially aged failed job still exists without another failure; native eviction is lazy.');
  // Release only synthetic queue and demonstrate actual built-in eviction.
  // The second expired report deliberately simulates a missed SQL update.
  await queue.add('fail',{...data,analysisId:id.trigger},{jobId:id.trigger});
  await queue.resume();
  await eventually(()=>queue.getJobState(id.trigger),'failed');
  await eventually(()=>redis.exists(prefix+id.expired),0);
  await eventually(()=>redis.exists(prefix+id.unresolved),0);
  assert.equal(await queue.getJobState(id.fresh),'failed');
  assert.equal(await queue.getJobState(id.active),'active');
  assert.equal(await queue.getJobState(id.completed),'completed');
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[id.expired])).rows[0].status,'error');
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[id.unresolved])).rows[0].status,'processing');
  assert.deepEqual((await db.query('SELECT result_json FROM analyses WHERE id=$1',[id.completed])).rows[0].result_json,{synthetic:true});
  console.log('PASS: native age eviction removed expired hashes, preserved fresh/active jobs and completed SQL result.');
  console.log('OPEN GATE: native lazy eviction also removed an expired job with unresolved SQL state. A guaranteed deadline and long-outage reconciliation are not established.');
} finally {
  releaseActive?.();
  await worker?.close();
  await queue?.close();
  redis.disconnect();
  await db.end();
}
