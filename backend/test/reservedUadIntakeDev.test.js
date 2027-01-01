import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import {submitReservedUadDev} from '../src/reservedUadIntakeDev.js';
import {pool as unusedPool} from '../src/db.js';

let db,root,workspace,owner,other,accountId,valid,partial,invalid,pool;
let commitCount,loseCommit,failWrite;
const intentKey=randomBytes(32);
before(async()=>{
  root=await mkdtemp(join(tmpdir(),'reserved-uad-test-'));
  workspace=await mkdtemp(join(root,'workspace-'));
  execFileSync('python3',['-c',`
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import sys
root=Path(sys.argv[1])
xml=Path(sys.argv[2]).read_bytes()
for name,data in [('valid',xml),('partial',xml.replace(b'<ListingStatusType>SettledSale</ListingStatusType>',b'<ListingStatusType>Withdrawn</ListingStatusType>',1)),('invalid',b'<invalid/>')]:
    with ZipFile(root/(name+'.zip'),'w',ZIP_DEFLATED) as z:
        z.writestr('report.xml', data)
        z.writestr('report.pdf', b'%PDF-synthetic')
`,root,fileURLToPath(new URL('fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url))]);
  [valid,partial,invalid]=await Promise.all(['valid','partial','invalid'].map(n=>readFile(join(root,n+'.zip'))));
  db=new PGlite();
  await db.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../db/migrations/20270101_upload_reservations_dev.sql',import.meta.url),'utf8'));
  owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('intake-owner@example.test','unused') RETURNING id")).rows[0].id;
  other=(await db.query("INSERT INTO users(email,password_hash) VALUES('intake-other@example.test','unused') RETURNING id")).rows[0].id;
  accountId=(await db.query("INSERT INTO accounts(owner_id,plan,monthly_uploads_included,credits_balance_cents,billing_cycle_reset_at) VALUES($1,'individual',0,2400,now()+interval '1 month') RETURNING id",[owner])).rows[0].id;
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,owner]);
  pool={connect:async()=>({release(){},query:async(sql,params)=>{
    if(failWrite&&sql.includes("UPDATE analyses SET status='done'"))throw new Error('Synthetic write failure');
    const value=await db.query(sql,params);
    if(sql==='COMMIT'&&++commitCount===loseCommit)throw new Error('Synthetic lost commit acknowledgment');
    return value;
  }})};
  commitCount=0;loseCommit=-1;
});
after(async()=>{await db?.close();await unusedPool.end();if(root)await rm(root,{recursive:true,force:true});});
const input=(bytes=valid)=>({accountId,userId:owner,requestId:randomUUID(),fileName:'report.zip',policyContext:{gse:'fannieMae'},bytes});
const submit=payload=>submitReservedUadDev(pool,payload,{intentKey,workspaceRoot:workspace});
const metrics=async()=>{
  const r=(await db.query(`SELECT credits_balance_cents,
    (SELECT count(*)::int FROM upload_reservations) reservations,
    (SELECT count(*)::int FROM credit_transactions) charges,
    (SELECT count(*)::int FROM analyses) reports FROM accounts WHERE id=$1`,[accountId])).rows[0];
  return [Number(r.credits_balance_cents),r.reservations,r.charges,r.reports];
};
const clean=async()=>assert.deepEqual(await readdir(workspace),[]);

test('invalid ZIP, unmappable XML and unauthorized account never reserve or debit',async()=>{
  assert.equal((await submit(input(Buffer.from('invalid')))).status,'rejected');
  assert.equal((await submit(input(invalid))).reason,'unmappable_report');
  await assert.rejects(submit({...input(),userId:other}),/membership required/);
  await db.query("UPDATE accounts SET plan='team' WHERE id=$1",[accountId]);
  try{await assert.rejects(submit(input()),/membership required/);}finally{await db.query("UPDATE accounts SET plan='individual' WHERE id=$1",[accountId]);}
  assert.deepEqual(await metrics(),[2400,0,0,0]);await clean();
});
test('actual ZIP usable result is charged once; exact replay skips parsing, changed intent is rejected',async()=>{
  const request=input(),r=await submit(request);
  assert.equal(r.state,'captured');assert.equal(r.status,'done');assert.equal(r.reason,'core_review_available');
  const report=(await db.query('SELECT result_json FROM analyses WHERE id=$1',[r.analysisId])).rows[0].result_json;
  assert.equal(report.reportMetadata.reportFormat,'3.6');assert.ok(report._scoreDetail);assert.ok(report.biasAnalysis);
  assert.deepEqual(await metrics(),[1800,1,1,1]);
  assert.deepEqual(await submitReservedUadDev(pool,request,{intentKey,workspaceRoot:join(root,'does-not-exist')}),{...r,replayed:true});
  await assert.rejects(submit({...request,bytes:partial}),{name:'UploadIntentConflictError'});
  await assert.rejects(submit({...request,policyContext:{gse:'freddieMac'}}),{name:'UploadIntentConflictError'});
  assert.deepEqual(await metrics(),[1800,1,1,1]);await clean();
});
test('actual partial XML creates an uncharged review with reason, not an artificial score threshold',async()=>{
  const request=input(partial),r=await submit(request);
  assert.equal(r.state,'released');assert.equal(r.status,'done');assert.equal(r.outcome,'unusable');
  assert.equal(r.reason,'unverified_transaction_status');
  assert.deepEqual(await metrics(),[1800,2,1,2]);
  assert.deepEqual(await submit(request),{...r,replayed:true});await clean();
});
test('lost reservation commit acknowledgement resumes the original hold on same-ID retry',async()=>{
  const request=input();loseCommit=commitCount+1;
  const uncertain=await submit(request);loseCommit=-1;
  assert.equal(uncertain.status,'unconfirmed');assert.ok(uncertain.analysisId);
  assert.deepEqual(await metrics(),[1800,3,1,3]);
  const r=await submit(request);
  assert.equal(r.analysisId,uncertain.analysisId);assert.equal(r.state,'captured');
  assert.deepEqual(await metrics(),[1200,3,2,3]);await clean();
});
test('lost settlement commit acknowledgement is read from the ledger without a second debit',async()=>{
  const request=input();loseCommit=commitCount+2;
  const r=await submit(request);loseCommit=-1;
  assert.equal(r.state,'captured');assert.deepEqual(await metrics(),[600,4,3,4]);
  assert.deepEqual(await submit(request),{...r,replayed:true});await clean();
});
test('failed final write stays unconfirmed, rolls back debit, and exact retry settles once',async()=>{
  const request=input();failWrite=true;
  const r=await submit(request);failWrite=false;
  assert.equal(r.status,'unconfirmed');assert.deepEqual(await metrics(),[600,5,3,5]);
  assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[r.analysisId])).rows[0].state,'reserved');
  const completed=await submit(request);assert.equal(completed.analysisId,r.analysisId);assert.equal(completed.state,'captured');
  assert.deepEqual(await metrics(),[0,5,4,5]);await clean();
});
