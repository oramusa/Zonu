// Synthetic-only fixture on explicitly dedicated empty local services.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import IORedis from 'ioredis';
import { Queue,Worker } from 'bullmq';
import { createPrivatePdfFailureExpirySweep } from '../src/privatePdfFailureExpiry.js';
import { createPdfSourceExpirySweep,assertPdfSourceAvailable,PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';
import { FAILED_PDF_RETENTION_SECONDS } from '../src/pdfRetentionAudit.js';
assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
assert.equal(process.env.NODE_ENV,'test');
const DATABASE_URL='postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL='redis://127.0.0.1:56379/15';
process.env.DATABASE_URL=DATABASE_URL;
const dir=await mkdtemp(join(tmpdir(),'reference-expiry-smoke-'));
process.env.LOCAL_PDF_SOURCE_DIR=dir;
const db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});
const redis=new IORedis(REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:null,connectTimeout:3000,retryStrategy:()=>null});
redis.on('error',()=>{});
let queue,worker,pool,releaseActive;
const prefix='bull:appraisal-analysis';
const names=['expired','fresh','active','waiting','locked','race','storage','preSql','lostAck','mismatch','legacy'];
const ids=Object.fromEntries(names.map(key=>[key,randomUUID()]));
const refs={};
const bytes=Buffer.from('%PDF-1.7\nSynthetic expiry fixture');
const data=async name=>JSON.parse(await redis.hget(prefix+':'+ids[name],'data'));
const ledger=async name=>(await db.query('SELECT * FROM private_pdf_sources WHERE analysis_id=$1',[ids[name]])).rows[0];
const present=async name=>(await readdir(dir)).includes(refs[name]+'.source');
async function eventually(check,value) {
  const end=Date.now()+15000;
  while(Date.now()<end) {if(await check()===value)return;await sleep(50);}
  throw new Error('Synthetic state timeout.');
}
async function age(name) {
  const time=Date.now()-FAILED_PDF_RETENTION_SECONDS*1000-5000;
  await redis.zadd(prefix+':failed',time,ids[name]);
  await redis.hset(prefix+':'+ids[name],'finishedOn',time);
}
try {
  await db.connect();await redis.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  assert.equal(await redis.dbsize(),0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.query(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  ({pool}=await import('../src/db.js'));
  const api=await import('../src/privatePdfQueueSource.js');
  const owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('reference-expiry@example.test','unused') RETURNING id")).rows[0].id;
  for(const name of names.filter(n=>n!=='legacy')) {
    await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'synthetic.pdf')",[ids[name],owner]);
    refs[name]=(await api.stagePrivatePdfSource(ids[name],owner,bytes)).sourceRef;
  }
  queue=new Queue('appraisal-analysis',{connection:redis,defaultJobOptions:PDF_QUEUE_RETENTION_OPTIONS});
  const gate=new Promise(r=>{releaseActive=r;});
  let reads=0;
  worker=new Worker('appraisal-analysis',async job=>{
    assertPdfSourceAvailable(job);
    if(job.data.active){await gate;return;}
    reads++;
    throw new Error('Synthetic failing attempt.');
  },{connection:redis,concurrency:2});
  worker.on('error',()=>{});await worker.waitUntilReady();
  for(const name of ['expired','fresh','locked','race','storage','preSql','lostAck','mismatch','legacy']) {
    const payload=name==='legacy'?{analysisId:ids[name],base64Pdf:bytes.toString('base64')}:
      {analysisId:ids[name],sourceRef:name==='mismatch'?refs.fresh:refs[name]};
    await queue.add(name==='legacy'?'analyze':'analyze-reference',payload,{jobId:ids[name]});
    await eventually(()=>queue.getJobState(ids[name]),'failed');
    if(name!=='legacy')await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message='Synthetic failure' WHERE id=$1",[ids[name]]);
  }
  for(const name of ['expired','locked','race','storage','preSql','lostAck','mismatch','legacy'])await age(name);
  await redis.set(prefix+':'+ids.locked+':lock','synthetic-lock','PX',60000);
  await queue.add('analyze-reference',{analysisId:ids.active,sourceRef:refs.active,active:true},{jobId:ids.active});
  await eventually(()=>queue.getJobState(ids.active),'active');
  await queue.pause();
  await queue.add('analyze-reference',{analysisId:ids.waiting,sourceRef:refs.waiting},{jobId:ids.waiting});
  await eventually(()=>queue.getJobState(ids.waiting),'waiting');
  // Force an actual filesystem refusal after the first claim. A separate
  // simulated lost acknowledgement happens after SQL+unlink completed.
  await chmod(join(dir,refs.storage+'.source'),0o644);
  let raceInjected=false,lostAck=true,preSql=true;
  const sweep=createPrivatePdfFailureExpirySweep(redis,{
    getFailedSource:async id=>{
      const source=await api.getFailedPrivatePdfSource(id);
      if(id===ids.race&&!raceInjected) {
        raceInjected=true;
        await (await queue.getJob(id)).retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
      }
      return source;
    },
    expireClaim:async claim=>{
      if(claim.analysisId===ids.preSql&&preSql){preSql=false;throw new Error('Synthetic interruption after Redis claim before SQL.');}
      const result=await api.expireClaimedPrivatePdfSource(claim);
      if(claim.analysisId===ids.lostAck&&lostAck){lostAck=false;throw new Error('Synthetic lost cleanup acknowledgement.');}
      return result;
    },
  });
  const first=await sweep();
  assert.equal(first.claimed,4);assert.equal(first.finalized,1);
  assert.deepEqual(await data('expired'),{analysisId:ids.expired,sourceExpired:true});
  assert.equal(await present('expired'),false);
  assert.ok((await ledger('expired')).removed_at);
  assert.equal(await present('storage'),true);
  assert.ok((await ledger('storage')).expiry_claimed_at);
  assert.equal((await ledger('storage')).removed_at,null);
  assert.equal((await data('storage')).sourceRef,refs.storage);
  assert.equal((await data('storage')).sourceExpired,true);
  assert.equal(await present('preSql'),true);
  assert.equal((await ledger('preSql')).expiry_claimed_at,null);
  assert.equal((await data('preSql')).sourceExpired,true);
  assert.equal(await present('lostAck'),false);
  assert.ok((await ledger('lostAck')).removed_at);
  assert.equal((await data('lostAck')).sourceRef,refs.lostAck);
  for(const name of ['fresh','active','waiting','locked','race','mismatch']) {
    assert.equal(await present(name),true);
    assert.equal((await ledger(name)).expiry_claimed_at,null);
  }
  assert.equal(await queue.getJobState(ids.race),'waiting');
  // Legacy expiry remains independent, does not touch reference pointers.
  assert.equal((await createPdfSourceExpirySweep(redis)()).expired,1);
  assert.equal((await data('legacy')).sourceExpired,true);
  // A claimed job cannot reopen the source even if manually retried;
  // SQL also refuses an older payload that predates the Redis claim.
  await assert.rejects(api.resolvePrivatePdfSource({name:'analyze-reference',id:ids.storage,data:{analysisId:ids.storage,sourceRef:refs.storage}}),/association is unavailable/);
  await (await queue.getJob(ids.storage)).retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
  assert.equal((await data('storage')).sourceExpired,true);
  assert.equal(await queue.getJobState(ids.storage),'waiting');
  // Recreate the sweeper to lose in-memory cursors and recover both
  // durable claims; SQL-only cleanup works even before Redis finalization.
  await chmod(join(dir,refs.storage+'.source'),0o600);
  await api.sweepClaimedPrivatePdfSources();
  assert.equal(await present('storage'),false);
  const resumed=createPrivatePdfFailureExpirySweep(redis,{getFailedSource:api.getFailedPrivatePdfSource,expireClaim:api.expireClaimedPrivatePdfSource});
  const second=await resumed();
  assert.equal(second.finalized,3);
  assert.equal(await present('preSql'),false);
  assert.ok((await ledger('preSql')).removed_at);
  assert.equal(await redis.zcard(prefix+':private-source-expiry-claims'),0);
  assert.deepEqual(await data('storage'),{analysisId:ids.storage,sourceExpired:true});
  assert.deepEqual(await data('lostAck'),{analysisId:ids.lostAck,sourceExpired:true});
  // Stop parser work for unrelated waiting jobs while allowing the
  // expired retry to run; it must fail before any source access.
  const before=reads;
  releaseActive();
  await worker.pause();
  await queue.resume();
  // A direct worker guard plus a real BullMQ retry in a second isolated
  // worker with only the expired job left waiting.
  await queue.pause();
  for(const name of ['waiting','race']) {
    const job=await queue.getJob(ids[name]);await job.remove();
  }
  await worker.resume();await queue.resume();
  await eventually(()=>queue.getJobState(ids.storage),'failed');
  assert.match((await queue.getJob(ids.storage)).failedReason,/source has expired/);
  assert.equal(reads,before);
  console.log('PASS: aged reference expiry claimed and cleaned only verified sources; fresh, active, waiting, locked, wrong-reference and actual concurrent retry preserved. Storage failure and lost cleanup acknowledgement resumed; expired retry never reached source access. Legacy inline expiry intact.');
} finally {
  releaseActive?.();await worker?.close();await queue?.close();redis.disconnect();await db.end();await pool?.end();await rm(dir,{recursive:true,force:true});
}
