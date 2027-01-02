// Real disposable PostgreSQL + private source store + local PDF parser.
// Optional Redis test uses a new disposable local instance; no live services.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer,createConnection} from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import pg from 'pg';
import IORedis from 'ioredis';
import {Queue, Worker, UnrecoverableError} from 'bullmq';

assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
assert.equal(process.env.NODE_ENV,'test');
const bin=process.env.APPRAISAL_TEST_PG_BIN,share=process.env.APPRAISAL_TEST_PG_SHARE;
assert.ok(bin&&share&&isAbsolute(bin)&&isAbsolute(share));
const root=await mkdtemp(join(tmpdir(),'reserved-private-pdf-smoke-'));
const data=join(root,'pgdata');
const port=await new Promise((resolve,reject)=>{
  const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
});
const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH||'',LANG:'C'};
const role='appraisal_pdf_test';
let child,db,pool,redisChild,redis,queue,worker;
try{
  execFileSync(join(bin,'initdb'),['-D',data,'-L',share,'-U',role,'-A','trust','--no-locale'],{cwd:root,env,stdio:'ignore',timeout:45000});
  child=spawn(join(bin,'postgres'),['-D',data,'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories=','-c','fsync=on','-c','synchronous_commit=on'],{cwd:root,env,stdio:'ignore'});
  const url='postgresql://'+role+'@127.0.0.1:'+port+'/postgres';
  db=new pg.Pool({connectionString:url,connectionTimeoutMillis:500,max:12});
  let ready=false;
  for(let i=0;i<100;i++){try{ready=(await db.query('SHOW data_directory')).rows[0].data_directory===data;break;}catch{await sleep(100);}}
  assert.ok(ready,'Disposable database identity must match');
  for(const file of ['schema.sql','migrations/20270101_upload_reservations_dev.sql','migrations/20270101_private_pdf_sources_dev.sql'])
    await db.query(await readFile(new URL('../db/'+file,import.meta.url),'utf8'));
  process.env.DATABASE_URL=url;
  const dir=await mkdtemp(join(root,'sources-'));
  process.env.LOCAL_PDF_SOURCE_DIR=dir;
  ({pool}=await import('../src/db.js'));
  const api=await import('../src/privatePdfQueueSource.js');
  const {reserveUploadDev}=await import('../src/uploadReservationDev.js');
  const {processReservedPrivatePdfDev}=await import('../src/reservedPrivatePdfWorkerDev.js');
  execFileSync('python3',['-c',`
from pathlib import Path
import sys
from test_parser import fixture
root=Path(sys.argv[1])
fixture(root/'usable.pdf',first_gla='1,850',cert_effective_date='2027-01-01',contiguous=True)
fixture(root/'scan.pdf',scan=True)
`,root],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  const [valid,scan]=await Promise.all(['usable','scan'].map(n=>readFile(join(root,n+'.pdf'))));
  const userId=(await db.query("INSERT INTO users(email,password_hash) VALUES('reserved-pdf@example.test','unused') RETURNING id")).rows[0].id;
  const accountId=(await db.query("INSERT INTO accounts(owner_id,plan,monthly_uploads_included,credits_balance_cents,billing_cycle_reset_at) VALUES($1,'individual',0,1800,now()+interval '1 month') RETURNING id",[userId])).rows[0].id;
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,userId]);
  const intentKey=randomBytes(32),policyContext={gse:'fannieMae'},riskThresholds={};
  const stage=async(bytes,stagedBytes=bytes)=>{
    const r=await reserveUploadDev(pool,{accountId,userId,requestId:randomUUID(),fileName:'report.pdf',bytes,policyContext,ingestionPath:'legacy-pdf'},{intentKey});
    const source=await api.stagePrivatePdfSource(r.analysis_id,userId,stagedBytes,{policyContext,riskThresholds});
    const c=await api.claimPrivatePdfSubmission({analysisId:r.analysis_id,ownerId:userId,...source});
    assert.ok(c);
    return {name:'analyze-reference',id:r.analysis_id,data:{analysisId:r.analysis_id,sourceRef:source.sourceRef,
      submissionToken:c.submissionToken,submissionDigest:c.submissionDigest,policyContext:c.policyContext,riskThresholds:c.riskThresholds}};
  };
  const adapters={intentKey,resolveSource:api.resolvePrivatePdfSource,readSource:api.readPrivatePdfSource,cleanupSource:api.cleanupCommittedPrivatePdfSource};
  const processJob=(job,overrides={})=>processReservedPrivatePdfDev(pool,job,{...adapters,...overrides});
  const balance=async()=>Number((await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[accountId])).rows[0].credits_balance_cents);
  const job=await stage(valid);
  await assert.rejects(processJob({...job,data:{...job.data,submissionToken:randomUUID()}}),/association is unavailable/);
  await assert.rejects(processJob({...job,data:{...job.data,policyContext:{gse:'freddieMac'}}}),/association is unavailable/);
  const results=await Promise.all(Array.from({length:4},()=>processJob(job)));
  assert.ok(results.every(r=>r.state==='captured'&&r.status==='done'));
  assert.equal(await balance(),1200);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM credit_transactions')).rows[0].n,1);
  assert.deepEqual(await readdir(dir),[]);
  assert.equal((await processJob(job,{readSource:()=>assert.fail('Terminal retry must not read source')})).state,'captured');
  const imageJob=await stage(scan);
  const released=await processJob(imageJob);
  assert.equal(released.state,'released');assert.equal(released.reason,'ocr_required');
  assert.equal(await balance(),1200);assert.deepEqual(await readdir(dir),[]);
  const wrong=await stage(valid,scan);
  await assert.rejects(processJob(wrong),/unconfirmed/);
  assert.deepEqual(await readdir(dir),[wrong.data.sourceRef+'.source']);
  assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[wrong.id])).rows[0].state,'reserved');
  assert.equal(await balance(),1200);
  console.log('PASS: real PostgreSQL, trusted private source binding, four concurrent PDF completions one debit, OCR release, source cleanup and mismatch hold.');
  const redisBin=process.env.APPRAISAL_TEST_REDIS_SERVER;
  if(redisBin){
    assert.ok(isAbsolute(redisBin));
    const redisPort=await new Promise((resolve,reject)=>{
      const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
    });
    redisChild=spawn(redisBin,['--bind','127.0.0.1','--port',String(redisPort),'--dir',root,'--save','','--appendonly','no'],{cwd:root,env,stdio:'ignore'});
    let redisReady=false;
    for(let i=0;i<100;i++){
      redisReady=await new Promise(resolve=>{
        const probe=createConnection({host:'127.0.0.1',port:redisPort});
        probe.once('connect',()=>{probe.destroy();resolve(true);});
        probe.once('error',()=>{probe.destroy();resolve(false);});
      });
      if(redisReady)break;
      await sleep(50);
    }
    assert.ok(redisReady,'Disposable Redis must be reachable');
    redis=new IORedis({host:'127.0.0.1',port:redisPort,maxRetriesPerRequest:null,lazyConnect:true,retryStrategy:n=>n<10?100:null});
    redis.on('error',()=>{});
    await redis.connect();assert.equal(await redis.dbsize(),0);
    queue=new Queue('reserved-pdf-proof',{connection:redis,defaultJobOptions:{removeOnFail:false}});
    worker=new Worker('reserved-pdf-proof',async job=>{
      if(job.data.reservedTerminalFailure){
        // Invoke the real adapter: fenced payload cannot reach the parser.
        await assert.rejects(processJob(job),/unconfirmed/);
        throw new UnrecoverableError('Terminal reservation already fenced');
      }
      throw new UnrecoverableError('Synthetic terminal failure');
    },{connection:redis});
    await worker.waitUntilReady();
    const {createReservedPdfFailureReconcilerDev,createReservedPdfFailureSweepDev}=await import('../src/reservedPdfFailureDev.js');
    const reconcile=createReservedPdfFailureReconcilerDev(pool,redis,'bull:reserved-pdf-proof');
    const sweep=createReservedPdfFailureSweepDev(pool,redis,'bull:reserved-pdf-proof');
    const add=async(data,opts={})=>queue.add('analyze-reference',data,{jobId:data.analysisId,...opts});
    const failed=async id=>{
      for(let i=0;i<100;i++){if(await queue.getJobState(id)==='failed')return;await sleep(50);}
      assert.fail('Expected persisted failed state');
    };
    // Missing jobs and delayed/retryable jobs cannot release credits.
    assert.equal(await reconcile(wrong.id),false);
    const waiting=await stage(valid);await add(waiting.data,{delay:60000});
    assert.equal(await reconcile(waiting.id),false);
    const wrongPayload={...wrong.data,submissionToken:randomUUID()};
    await add(wrongPayload);await failed(wrong.id);
    assert.equal(await reconcile(wrong.id),false);
    await (await queue.getJob(wrong.id)).remove();
    await add(wrong.data);await failed(wrong.id);
    // Corrupt/ambiguous membership or a live lock must not permit release.
    await redis.lpush('bull:reserved-pdf-proof:paused',wrong.id);
    assert.equal(await reconcile(wrong.id),false);
    await redis.lrem('bull:reserved-pdf-proof:paused',0,wrong.id);
    await redis.set('bull:reserved-pdf-proof:'+wrong.id+':lock','synthetic-lock');
    assert.equal(await reconcile(wrong.id),false);
    await redis.del('bull:reserved-pdf-proof:'+wrong.id+':lock');

    // A failed SQL write after the Redis claim must not release the hold,
    // and the original job is fenced from reprocessing on manual retry.
    await db.query("ALTER TABLE analyses ADD CONSTRAINT synthetic_terminal_failure CHECK (status <> 'error')");
    await assert.rejects(reconcile(wrong.id),/synthetic_terminal_failure/);
    assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[wrong.id])).rows[0].state,'reserved');
    const fenced=await queue.getJob(wrong.id);
    assert.equal(fenced.data.reservedTerminalFailure,true);assert.equal(fenced.data.submissionToken,undefined);
    await fenced.retry();await failed(wrong.id);
    await db.query('ALTER TABLE analyses DROP CONSTRAINT synthetic_terminal_failure');
    const settled=await Promise.all([reconcile(wrong.id),reconcile(wrong.id)]);
    assert.ok(settled.some(Boolean));assert.equal(await balance(),1200);
    const {rows:[releasedRow]}=await db.query(`SELECT r.state,r.settlement_outcome,a.status,a.result_json
      FROM upload_reservations r JOIN analyses a ON a.id=r.analysis_id WHERE r.analysis_id=$1`,[wrong.id]);
    assert.deepEqual(releasedRow,{state:'released',settlement_outcome:'terminal_failure',status:'error',result_json:null});
    assert.equal(await reconcile(wrong.id),false);
    assert.ok((await readdir(dir)).includes(wrong.data.sourceRef+'.source'));
    // Delayed work remains reserved; sweep recovers another proven failure.
    await (await queue.getJob(waiting.id)).promote();await failed(waiting.id);
    assert.equal((await sweep()).released,1);assert.equal(await balance(),1200);
    assert.equal((await db.query('SELECT count(*)::int n FROM credit_transactions')).rows[0].n,1);
    console.log('PASS: real Redis/BullMQ terminal failure, missing/delayed/wrong token held, SQL rollback, fenced manual retry, idempotent release and sweep; no debit.');
    // Exercise actual reserved PDF admission with the same durable store
    // and queue, then run the real offline worker. All data is disposable.
    await worker.close();worker=null;
    await queue.pause();
    await db.query('UPDATE accounts SET credits_balance_cents=6000 WHERE id=$1',[accountId]);
    const {submitReservedPdfDev}=await import('../src/reservedPdfIntakeDev.js');
    const source={stage:api.stagePrivatePdfSource,read:api.readPrivatePdfSource,
      claim:api.claimPrivatePdfSubmission,confirm:api.confirmPrivatePdfSubmission,digest:api.privatePdfSubmissionDigest};
    let submits=0;
    const submit=async(...args)=>{submits++;return queue.add(...args);};
    const options={intentKey,source,redis,submit,prefix:'bull:reserved-pdf-proof'};
    const request={accountId,userId,requestId:randomUUID(),fileName:'intake.pdf',bytes:valid,policyContext};
    const admit=(input=request,overrides={})=>submitReservedPdfDev(pool,input,{...options,...overrides});
    assert.equal((await admit({...request,bytes:Buffer.from('not a PDF')})).reason,'invalid_pdf');
    const copies=await Promise.all(Array.from({length:6},()=>admit()));
    assert.equal(new Set(copies.map(c=>c.analysisId)).size,1);
    const admittedId=copies[0].analysisId;
    assert.equal(submits,1);
    assert.equal((await admit()).submission,'confirmed');
    assert.equal((await queue.getJob(admittedId)).data.base64Pdf,undefined);
    await assert.rejects(admit({...request,bytes:scan}),/different submission/);
    assert.equal(await balance(),6000);

    // Lost enqueue acknowledgement: exact queue observation recovers it,
    // while a changed server profile cannot alter the original retry.
    const ackRequest={...request,requestId:randomUUID(),bytes:scan};
    const ack=await admit(ackRequest,{submit:async(...args)=>{await submit(...args);throw Error('Lost acknowledgement');}});
    assert.equal(ack.status,'unconfirmed');
    const ackRetry=await admit(ackRequest,{riskThresholds:{salePrice:{minor:20,major:30}}});
    assert.equal(ackRetry.submission,'confirmed');assert.equal(submits,2);
    assert.equal((await queue.getJob(ack.analysisId)).data.riskThresholds.salePrice.minor,10);

    // Failed stage before any durable association: same-ID retry resumes.
    const stageRequest={...request,requestId:randomUUID(),bytes:scan};
    const interrupted=await admit(stageRequest,{source:{...source,stage:async()=>{throw Error('Stage interrupted');}}});
    assert.equal(interrupted.status,'unconfirmed');
    const stagedRetry=await admit(stageRequest);
    assert.equal(stagedRetry.analysisId,interrupted.analysisId);
    assert.equal(stagedRetry.submission,'confirmed');assert.equal(submits,3);

    // Failure after submission claim but before enqueue: absence is not
    // proof of non-admission; never retry queue.add or release capacity.
    const noAckRequest={...request,requestId:randomUUID()};
    const noAck=await admit(noAckRequest,{submit:async()=>{submits++;throw Error('Queue unavailable');}});
    assert.equal(noAck.status,'unconfirmed');
    assert.equal((await admit(noAckRequest)).status,'unconfirmed');
    assert.equal(submits,4);assert.equal(await queue.getJob(noAck.analysisId),undefined);

    // A mismatched staged file cannot reach the queue.
    const mismatchRequest={...request,requestId:randomUUID()};
    const mismatch=await admit(mismatchRequest,{source:{...source,stage:(id,owner,bytes,context)=>source.stage(id,owner,scan,context)}});
    assert.equal(mismatch.status,'unconfirmed');
    assert.equal((await admit(mismatchRequest)).status,'unconfirmed');
    assert.equal(submits,4);assert.equal(await balance(),6000);

    worker=new Worker('reserved-pdf-proof',processJob,{connection:redis});
    await worker.waitUntilReady();await queue.resume();
    for(const id of [admittedId,ack.analysisId,interrupted.analysisId]){
      for(let i=0;i<200&&await queue.getJobState(id)!=='completed';i++)await sleep(50);
      assert.equal(await queue.getJobState(id),'completed');
    }
    assert.equal((await admit()).state,'captured');
    assert.equal((await admit(ackRequest)).state,'released');
    assert.equal((await admit(stageRequest)).state,'released');
    assert.equal(await balance(),5400);
    assert.equal((await db.query('SELECT count(*)::int n FROM credit_transactions')).rows[0].n,2);
    for(const id of [noAck.analysisId,mismatch.analysisId]){
      assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[id])).rows[0].state,'reserved');
    }
    console.log('PASS: reserved PDF intake, six concurrent same-ID admissions, one enqueue, stable retry context, lost ack recovery, stage retry, missing job and byte mismatch held; actual offline worker captures once and releases scans.');

  }

}finally{
  await worker?.close();await queue?.close();redis?.disconnect();
  if(redisChild&&redisChild.exitCode===null&&redisChild.signalCode===null){redisChild.kill('SIGTERM');await new Promise(resolve=>redisChild.once('exit',resolve));}
  await pool?.end();await db?.end();
  if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}
  await rm(root,{recursive:true,force:true});
}
