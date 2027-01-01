// Synthetic-only test of durable submission intent and at-most-once
// attempt fencing on explicitly dedicated local PostgreSQL and Redis.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';
import { createPrivatePdfSubmissionRecovery } from '../src/privatePdfSubmission.js';
import { auditPrivatePdfLifecycle } from './privatePdfLifecycleAudit.mjs';
import { PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';
assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
assert.equal(process.env.NODE_ENV,'test');
const DATABASE_URL='postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL='redis://127.0.0.1:56379/15';
process.env.DATABASE_URL=DATABASE_URL;
const dir=await mkdtemp(join(tmpdir(),'reference-submission-smoke-'));
process.env.LOCAL_PDF_SOURCE_DIR=dir;
const db=new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:3000});
const redis=new IORedis(REDIS_URL,{lazyConnect:true,maxRetriesPerRequest:null,connectTimeout:3000,retryStrategy:()=>null});
redis.on('error',()=>{});
let queue,pool;
const names=['never','lostAck','attemptNoJob','old','wrongRef','wrongToken','orphanHash','fresh','deleted','terminal','competing','normal','workerObserved','submitTimeout'];
const refs={};
const bytes=Buffer.from('%PDF-1.7\nSynthetic submission fixture');
const context={policyContext:{gse:'fannieMae',reportFormat:'2.6',currentSubmissionDate:'2026-10-10'},riskThresholds:{salePrice:{minor:7,major:12}}};
try {
  await db.connect();await redis.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  assert.equal(await redis.dbsize(),0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.query(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  ({pool}=await import('../src/db.js'));
  const api=await import('../src/privatePdfQueueSource.js');
  const ownerId=(await db.query("INSERT INTO users(email,password_hash) VALUES('submission@example.test','unused') RETURNING id")).rows[0].id;
  queue=new Queue('appraisal-analysis',{connection:redis,defaultJobOptions:PDF_QUEUE_RETENTION_OPTIONS});
  await queue.pause();
  for(const name of names){
    const analysisId=randomUUID();
    await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'synthetic.pdf')",[analysisId,ownerId]);
    const source=await api.stagePrivatePdfSource(analysisId,ownerId,bytes,name==='old'?null:context);
    refs[name]={analysisId,ownerId,...source};
    if(name!=='fresh')await db.query("UPDATE private_pdf_sources SET ready_at=now()-interval '1 minute' WHERE analysis_id=$1",[analysisId]);
  }
  const state=async name=>(await db.query('SELECT * FROM private_pdf_sources WHERE analysis_id=$1',[refs[name].analysisId])).rows[0];
  const job=async name=>queue.getJob(refs[name].analysisId);
  const add=async (claim,override={})=>queue.add('analyze-reference',{
    analysisId:claim.analysisId,sourceRef:claim.sourceRef,submissionToken:claim.submissionToken,submissionDigest:claim.submissionDigest,
    policyContext:claim.policyContext,riskThresholds:claim.riskThresholds,...override
  },{jobId:claim.analysisId,attempts:3,backoff:{type:'exponential',delay:5000}});
  const attempted=[];
  const recovery=createPrivatePdfSubmissionRecovery(redis,{claim:api.claimPrivatePdfSubmission,confirm:api.confirmPrivatePdfSubmission,
    list:api.listUnconfirmedPrivatePdfSubmissions,unconfirmed:api.recordPrivatePdfSubmissionUnconfirmed},
    async(name,data,opts)=>{
      assert.equal(name,'analyze-reference');assert.equal(opts.jobId,data.analysisId);
      assert.equal(data.base64Pdf,undefined);
      attempted.push(data.analysisId);
      const result=await queue.add(name,data,opts);
      if(data.analysisId===refs.submitTimeout.analysisId)throw Error('Synthetic lost add acknowledgement');
      return result;
    });
  await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message=$2 WHERE id=$1",[refs.never.analysisId,api.PRIVATE_STAGE_UNCONFIRMED]);
  await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message='Terminal parser failure' WHERE id=$1",[refs.terminal.analysisId]);
  await db.query('DELETE FROM analyses WHERE id=$1',[refs.deleted.analysisId]);
  for(const name of ['lostAck','attemptNoJob','wrongRef','wrongToken','orphanHash','workerObserved']){
    const claimed=await api.claimPrivatePdfSubmission(refs[name]);assert.ok(claimed);
    if(name==='attemptNoJob') continue;
    await add(claimed,name==='wrongRef'?{sourceRef:refs.old.sourceRef}:name==='wrongToken'?{submissionToken:randomUUID()}:{});
  }
  for(const state of ['wait','paused','active']){
    await redis.lrem('bull:appraisal-analysis:'+state,0,refs.orphanHash.analysisId);
    assert.equal(await redis.lpos('bull:appraisal-analysis:'+state,refs.orphanHash.analysisId),null);
  }
  // BullMQ's state helper may fall back to 'waiting' for an orphan
  // hash, so verify the actual lists/sorted sets instead.
  for(const state of ['delayed','prioritized','failed','completed','waiting-children'])
    assert.equal(await redis.zscore('bull:appraisal-analysis:'+state,refs.orphanHash.analysisId),null);
  assert.ok(await job('orphanHash'));
  // The read-only audit sees exact metadata and actual membership without
  // confirming any durable intent, moving any job, or reading source files.
  const beforeAudit=(await db.query('SELECT * FROM private_pdf_sources ORDER BY analysis_id')).rows;
  const queueBefore=await redis.dbsize();
  const audit=await auditPrivatePdfLifecycle(db,redis);
  assert.deepEqual(audit.submission,{legacyOrMissingIntent:1,neverAttempted:7,attemptedUnconfirmed:6,confirmed:0,inconsistentIntent:0});
  assert.deepEqual(audit.uncertainQueueEvidence,{matchingMetadata:2,notProven:4,unavailable:0,notEligibleForObservation:0});
  assert.equal(audit.retainedWithoutMatchingHistory,1);
  assert.equal(audit.retainedContext,13);
  assert.deepEqual((await db.query('SELECT * FROM private_pdf_sources ORDER BY analysis_id')).rows,beforeAudit);
  assert.equal(await redis.dbsize(),queueBefore);
  assert.deepEqual((await auditPrivatePdfLifecycle(db,redis)),audit);
  const cli=execFileSync(process.execPath,[fileURLToPath(new URL('./auditPrivatePdfLifecycle.mjs',import.meta.url)),'--disposable-local-services'],{encoding:'utf8',timeout:35000});
  assert.deepEqual(JSON.parse(cli),audit);
  console.log('PASS: bounded, read-only private PDF lifecycle audit',JSON.stringify(audit));
  for(const name of names)assert.ok(!JSON.stringify(audit).includes(refs[name].analysisId));

  for(const name of ['wrongRef','wrongToken'])await assert.rejects(api.resolvePrivatePdfSource(await job(name)),/association is unavailable/);
  await api.resolvePrivatePdfSource(await job('workerObserved'));
  assert.ok((await state('workerObserved')).submission_confirmed_at);
  const competing=await Promise.all([recovery.submitOnce(refs.competing),recovery.submitOnce(refs.competing)]);
  assert.equal(competing.filter(Boolean).length,1);
  await recovery.submitOnce(refs.normal);
  await recovery.sweep();
  assert.ok((await state('submitTimeout')).submission_started_at);
  assert.equal((await state('submitTimeout')).submission_confirmed_at,null);
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[refs.submitTimeout.analysisId])).rows[0].status,'error');
  await recovery.sweep();
  for(const name of ['never','lostAck','competing','normal','workerObserved','submitTimeout']){
    const row=await state(name);
    assert.ok(row.submission_confirmed_at);
    assert.equal(row.submission_context,null);
    assert.equal((await job(name)).data.policyContext.gse,'fannieMae');
    assert.deepEqual((await job(name)).data.riskThresholds.salePrice,{minor:7,major:12});
  }
  for(const name of ['attemptNoJob','wrongRef','wrongToken','orphanHash','old','fresh','deleted','terminal']){
    assert.equal((await state(name)).submission_confirmed_at,null);
    assert.ok((await readdir(dir)).includes(refs[name].sourceRef+'.source'));
  }
  for(const name of ['attemptNoJob','old','fresh','deleted','terminal'])assert.equal(await job(name),undefined);
  assert.deepEqual(attempted.sort(),['never','competing','normal','submitTimeout'].map(name=>refs[name].analysisId).sort());
  console.log('PASS: real submission CAS allowed one queue add per never-attempted reference, recovered lost acknowledgements by exact observation, preserved uncertain missing/wrong jobs, old/fresh/deleted/terminal rows and original policy/risk context; temporary context cleared only on proof.');
} finally {
  await queue?.close();redis.disconnect();await db.end();await pool?.end();await rm(dir,{force:true,recursive:true});
}
