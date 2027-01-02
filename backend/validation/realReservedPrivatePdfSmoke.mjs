// Real disposable PostgreSQL + private source store + local PDF parser.
// Queue references are synthetic; no live queue, routes, or billing services.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import pg from 'pg';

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
let child,db,pool;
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
}finally{
  await pool?.end();await db?.end();
  if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}
  await rm(root,{recursive:true,force:true});
}
