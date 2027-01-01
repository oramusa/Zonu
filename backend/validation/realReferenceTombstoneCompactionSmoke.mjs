// Synthetic-only fixture on explicitly dedicated empty local services.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import IORedis from 'ioredis';
import { Queue, Worker } from 'bullmq';
import { createPrivatePdfFailureExpirySweep } from '../src/privatePdfFailureExpiry.js';
import { createReferenceTombstoneCompactionSweep, createPdfTombstoneCompactionSweep } from '../src/pdfTombstoneCompaction.js';
import { createRetentionReaders, FAILED_PDF_RETENTION_SECONDS } from '../src/pdfRetentionAudit.js';
import { assertPdfSourceAvailable, PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';
assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
assert.equal(process.env.NODE_ENV,'test');
const DATABASE_URL='postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL='redis://127.0.0.1:56379/15';
process.env.DATABASE_URL=DATABASE_URL;
const dir=await mkdtemp(join(tmpdir(),'reference-compaction-smoke-'));
process.env.LOCAL_PDF_SOURCE_DIR=dir;
const db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});
const redis=new IORedis(REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:null,connectTimeout:3000,retryStrategy:()=>null});
redis.on('error',()=>{});
let queue,worker,pool;
const prefix='bull:appraisal-analysis';
const names=['eligible','fresh','oldMarker','wrongRef','missingSql','missingRemoval','wrongOwner','dependency','claim','retry','changedMarker','mixedMembership'];
const ids=Object.fromEntries(names.map(name=>[name,randomUUID()]));
const refs={};
const key=name=>prefix+':'+ids[name];
const bytes=Buffer.from('%PDF-1.7\nSynthetic reference compaction fixture');
async function eventually(check,value) {
  const end=Date.now()+15000;
  while(Date.now()<end){if(await check()===value)return;await sleep(40);}
  throw new Error('Synthetic state timeout.');
}
try {
  await db.connect();await redis.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  assert.equal(await redis.dbsize(),0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.query(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  ({pool}=await import('../src/db.js'));
  const api=await import('../src/privatePdfQueueSource.js');
  const owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('compaction@example.test','unused') RETURNING id")).rows[0].id;
  const other=(await db.query("INSERT INTO users(email,password_hash) VALUES('other@example.test','unused') RETURNING id")).rows[0].id;
  queue=new Queue('appraisal-analysis',{connection:redis,defaultJobOptions:PDF_QUEUE_RETENTION_OPTIONS});
  worker=new Worker('appraisal-analysis',async job=>{
    assertPdfSourceAvailable(job);throw new Error('Synthetic failed attempt.');
  },{connection:redis,concurrency:2});
  worker.on('error',()=>{});await worker.waitUntilReady();
  const aged=Date.now()-FAILED_PDF_RETENTION_SECONDS*1000-10000;
  for(const name of names) {
    await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'synthetic.pdf')",[ids[name],owner]);
    refs[name]=(await api.stagePrivatePdfSource(ids[name],owner,bytes)).sourceRef;
    await queue.add('analyze-reference',{analysisId:ids[name],sourceRef:refs[name]},{jobId:ids[name]});
    await eventually(()=>queue.getJobState(ids[name]),'failed');
    await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message='Synthetic failure' WHERE id=$1",[ids[name]]);
    await redis.zadd(prefix+':failed',aged,ids[name]);
    await redis.hset(key(name),'finishedOn',aged);
  }
  const expiry=createPrivatePdfFailureExpirySweep(redis,{getFailedSource:api.getFailedPrivatePdfSource,expireClaim:api.expireClaimedPrivatePdfSource});
  assert.equal((await expiry()).finalized,names.length);
  assert.equal(await redis.zcard(prefix+':private-source-expiry-claims'),0);
  for(const name of names) {
    assert.equal(await redis.hget(key(name),'pdfSourceExpiredRef'),refs[name]);
    assert.ok(Number(await redis.hget(key(name),'pdfSourceExpiredAt'))>aged);
    assert.deepEqual(JSON.parse(await redis.hget(key(name),'data')),{analysisId:ids[name],sourceExpired:true});
  }
  // Newly finalized tombstones are retained for another 24 hours.
  const compactNow=createReferenceTombstoneCompactionSweep(redis,api.getRemovedPrivatePdfSourceMetadata);
  assert.equal((await compactNow()).compacted,0);
  for(const name of names.filter(n=>n!=='fresh')) await redis.hset(key(name),'pdfSourceExpiredAt',aged);
  // Only the legacy inline sweep may handle inline tombstones.
  await redis.hset(key('wrongRef'),'name','analyze');
  assert.equal((await createPdfTombstoneCompactionSweep(redis,createRetentionReaders(redis,db).getReportMetadata)()).compacted,0);
  await redis.hset(key('wrongRef'),'name','analyze-reference');
  await redis.hdel(key('oldMarker'),'pdfSourceExpiredRef','pdfSourceExpiredAt');
  await redis.hset(key('wrongRef'),'pdfSourceExpiredRef',refs.eligible);
  await db.query('DELETE FROM analyses WHERE id=$1',[ids.missingSql]);
  await db.query('UPDATE private_pdf_sources SET removed_at=NULL WHERE analysis_id=$1',[ids.missingRemoval]);
  await db.query('UPDATE analyses SET user_id=$2 WHERE id=$1',[ids.wrongOwner,other]);
  await redis.sadd(key('dependency')+':dependencies','synthetic-dependency');
  const claim=JSON.stringify({analysisId:ids.claim,sourceRef:refs.claim});
  await redis.zadd(prefix+':private-source-expiry-claims',aged,claim);
  // Introduce a corrupt mixed membership without allowing the worker to run it.
  await queue.pause();await worker.pause();
  await redis.lpush(prefix+':paused',ids.mixedMembership);
  const offline=createReferenceTombstoneCompactionSweep(redis,async()=>{throw Error('SQL offline');});
  await assert.rejects(offline(),/SQL offline/);
  assert.equal(await redis.exists(key('eligible')),1);
  let retried=false,changed=false;
  const compact=createReferenceTombstoneCompactionSweep(redis,async(id,ref)=>{
    const evidence=await api.getRemovedPrivatePdfSourceMetadata(id,ref);
    if(id===ids.retry&&!retried){
      retried=true;await (await queue.getJob(id)).retry('failed',{resetAttemptsMade:true,resetAttemptsStarted:true});
    }
    if(id===ids.changedMarker&&!changed){
      changed=true;await redis.hset(key('changedMarker'),'pdfSourceExpiredRef',randomUUID());
    }
    return evidence;
  });
  const result=await compact();assert.equal(result.compacted,1);
  assert.equal(await queue.getJobState(ids.eligible),'unknown');
  for(const name of names.filter(n=>!['eligible','retry'].includes(n))) assert.equal(await redis.exists(key(name)),1);
  assert.equal(await queue.getJobState(ids.retry),'waiting');
  assert.ok(await redis.zscore(prefix+':private-source-expiry-claims',claim));
  const row=(await db.query('SELECT a.status,s.removed_at,s.expiry_claimed_at,s.source_ref FROM analyses a JOIN private_pdf_sources s ON a.id=s.analysis_id WHERE a.id=$1',[ids.eligible])).rows[0];
  assert.equal(row.status,'error');assert.ok(row.removed_at&&row.expiry_claimed_at);assert.equal(row.source_ref,refs.eligible);
  console.log('PASS: only aged exact reference tombstone with durable SQL removal evidence compacted; fresh, old-marker, wrong-reference, missing report/removal, wrong-owner, dependent, pending claim, actual retry, changed marker and mixed membership preserved; ledger retained.');
} finally {
  await worker?.close();await queue?.close();redis.disconnect();await db.end();await pool?.end();await rm(dir,{force:true,recursive:true});
}
