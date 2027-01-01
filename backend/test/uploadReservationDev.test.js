import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {extractLocalPdf} from '../src/localPdf.js';
import {randomUUID,randomBytes} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {reserveUploadDev,settleUploadDev,createReservedUploadWriterDev} from '../src/uploadReservationDev.js';
import {pool as unusedPgPool} from '../src/db.js';
import {uadBytes,usableUad,unusableUad} from '../validation/uploadSettlementFixture.js';

let db,owner,accountId,other;
let pool;
before(async()=>{
  db=new PGlite();
  await db.exec(readFileSync(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.exec(readFileSync(new URL('../db/migrations/20270101_upload_reservations_dev.sql',import.meta.url),'utf8'));
  pool={connect:async()=>({query:(...args)=>db.query(...args),release(){}})};
  owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('billing-owner@example.test','unused') RETURNING id")).rows[0].id;
  other=(await db.query("INSERT INTO users(email,password_hash) VALUES('billing-other@example.test','unused') RETURNING id")).rows[0].id;
  accountId=(await db.query(`INSERT INTO accounts(owner_id,plan,monthly_uploads_included,credits_balance_cents,billing_cycle_reset_at)
    VALUES($1,'individual',1,1200,now()+interval '1 month') RETURNING id`,[owner])).rows[0].id;
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,owner]);
});
after(async()=>{await db?.close();await unusedPgPool.end();});
const intentKey=randomBytes(32);
const request=(requestId=randomUUID())=>({accountId,userId:owner,requestId,fileName:'synthetic.zip',ingestionPath:'uad36-zip',bytes:uadBytes,policyContext:{gse:'fannieMae'}});
const reserve=async(r=request())=>reserveUploadDev(pool,r,{intentKey});
const balances=async()=>{const {rows:[r]}=await db.query('SELECT monthly_uploads_used,credits_balance_cents FROM accounts WHERE id=$1',[accountId]);return [r.monthly_uploads_used,Number(r.credits_balance_cents)];};
const settle=(r,outcome,result=null,override={})=>settleUploadDev(pool,{analysisId:r.analysis_id,accountId,userId:owner,event:outcome==='terminal_failure'?'terminal_failure':'completed',result,...override});
const usable=usableUad();
usable.resultJson.flags=[{field:'Actual appraisal discrepancy'}];
const unusable=unusableUad();

test('holds do not debit, duplicate request reuses analysis, capacity cannot be oversubscribed',async()=>{
  const input=request();
  const a=await reserve(input),b=await reserve(),c=await reserve();
  assert.equal(a.source,'included');assert.equal(b.source,'credits');assert.equal(c.source,'credits');
  assert.deepEqual(await balances(),[0,1200]);
  const replay=await reserve(input);
  assert.equal(replay.analysis_id,a.analysis_id);assert.equal(replay.replayed,true);
  await assert.rejects(reserve(),/No unreserved upload capacity/);
  await assert.rejects(reserve({...request(),userId:other}),/membership required/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM analyses')).rows[0].n,3);
  assert.equal((await settle(a,'usable',usable)).state,'captured');
  assert.equal((await settle(b,'terminal_failure')).state,'released');
  assert.equal((await settle(c,'unusable',unusable)).state,'released');
  assert.deepEqual(await balances(),[1,1200]);
  assert.equal((await settle(b,'usable',usable)).state,'released');
  assert.equal((await settle(a,'terminal_failure')).state,'captured');
  assert.deepEqual(await balances(),[1,1200]);
  const failed=(await db.query('SELECT status FROM analyses WHERE id=$1',[b.analysis_id])).rows[0];
  assert.equal(failed.status,'error');
});

test('successful prepaid charge is atomic and idempotent; failed result releases capacity',async()=>{
  const a=await reserve();
  assert.equal(a.source,'credits'); assert.deepEqual(await balances(),[1,1200]);
  await assert.rejects(settle(a,'usable',usable,{userId:other}),/not found/);
  assert.equal((await settle(a,'usable',usable)).state,'captured');
  assert.deepEqual(await balances(),[1,600]);
  assert.equal((await settle(a,'usable',usable)).replayed,true);
  const tx=(await db.query('SELECT amount_cents,balance_after_cents FROM credit_transactions')).rows;
  assert.deepEqual(tx.map(x=>[Number(x.amount_cents),Number(x.balance_after_cents)]),[[-600,600]]);
  const b=await reserve();
  await settle(b,'terminal_failure');
  assert.deepEqual(await balances(),[1,600]);
});

test('old cycle reservation cannot consume new cycle allowance',async()=>{
  await db.query('UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=now()+interval \'1 month\' WHERE id=$1',[accountId]);
  const a=await reserve();
  await db.query("UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=now()+interval '2 months' WHERE id=$1",[accountId]);
  const b=await reserve();
  assert.equal(a.source,'included');assert.equal(b.source,'included');
  await settle(a,'usable',usable);
  assert.deepEqual(await balances(),[0,600]);
  await settle(b,'usable',usable);
  assert.deepEqual(await balances(),[1,600]);
});

test('unexpected balance change fails settlement atomically and leaves the hold for repair',async()=>{
  const a=await reserve();
  await db.query('UPDATE accounts SET credits_balance_cents=0 WHERE id=$1',[accountId]);
  await assert.rejects(settle(a,'usable',usable),/Reserved credit balance unavailable/);
  assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[a.analysis_id])).rows[0].state,'reserved');
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[a.analysis_id])).rows[0].status,'pending');
  await settle(a,'terminal_failure');
  assert.deepEqual(await balances(),[1,0]);
});

test('same request is bound to normalized context, owner, file bytes and ingestion; replay returns existing state',async()=>{
  // Start a new disposable billing cycle without touching prior ledgers.
  await db.query("UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=now()+interval '3 months' WHERE id=$1",[accountId]);
  const input=request();
  const a=await reserve(input);
  assert.equal(a.analysis_status,'pending');
  assert.equal('intent_digest' in a,false);
  const r=await reserve({...input,policyContext:JSON.stringify({gse:'fannieMae'})});
  assert.equal(r.analysis_id,a.analysis_id);
  assert.equal(r.replayed,true);
  const n=(await db.query('SELECT count(*)::int n FROM analyses')).rows[0].n;
  for(const changes of [
    {bytes:Buffer.from('%PDF-different')},
    {fileName:'other.pdf'},
    {policyContext:{gse:'freddieMac'}},
    {ingestionPath:'legacy-pdf'},
  ])await assert.rejects(reserve({...input,...changes}),{name:'UploadIntentConflictError'});
  await assert.rejects(reserveUploadDev(pool,input,{intentKey:randomBytes(32)}),{name:'UploadIntentConflictError'});
  await assert.rejects(reserveUploadDev(pool,input),/Invalid upload intent/);
  await assert.rejects(reserve({...input,bytes:'attacker-supplied-digest'}),/Invalid upload intent/);
  await assert.rejects(reserve({...input,requestId:'bad'}),/Invalid upload intent/);
  await assert.rejects(reserve({...input,userId:other}),/membership required/);
  assert.equal((await db.query('SELECT count(*)::int n FROM analyses')).rows[0].n,n);
  await settle(a,'terminal_failure');
  const retry=await reserve(input);
  assert.equal(retry.analysis_id,a.analysis_id);assert.equal(retry.analysis_status,'error');assert.equal(retry.state,'released');
  assert.equal('intent_digest' in retry,false);
  const b=await reserve(request());
  const {rows}=await db.query('SELECT intent_digest FROM upload_reservations WHERE analysis_id IN ($1,$2)',[a.analysis_id,b.analysis_id]);
  assert.equal(new Set(rows.map(x=>x.intent_digest)).size,2);
  await settle(b,'usable',usable);
  const done=await reserve({...request(b.request_id)});
  assert.equal(done.analysis_id,b.analysis_id);assert.equal(done.analysis_status,'done');assert.equal(done.state,'captured');
  await db.query('DELETE FROM analyses WHERE id=$1',[b.analysis_id]);
  const deleted=await reserve(request(b.request_id));
  assert.equal(deleted.analysis_id,b.analysis_id);assert.equal(deleted.analysis_status,'deleted');
  assert.equal((await db.query('SELECT count(*)::int n FROM analyses')).rows[0].n,n);
});

test('expired or initially missing cycle is advanced once; repeated reservations cannot reset usage',async()=>{
  for(const expired of [null,new Date('2026-01-01T00:00:00Z')]){
    await db.query('UPDATE accounts SET monthly_uploads_used=1,billing_cycle_reset_at=$2 WHERE id=$1',[accountId,expired]);
    const first=await reserve();
    assert.equal(first.source,'included');
    assert.ok(new Date(first.cycle_reset_at)>new Date());
    await settle(first,'usable',usable);
    assert.deepEqual(await balances(),[1,0]);
    await assert.rejects(reserve(),/No unreserved upload capacity/);
    assert.deepEqual(await balances(),[1,0]);
  }
});

test('ledger derives no-charge outcome from bound ingestion path, not caller-supplied eligibility',async()=>{
  await db.query("UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=now()+interval '4 months' WHERE id=$1",[accountId]);
  const a=await reserve();
  await assert.rejects(settleUploadDev(pool,{analysisId:a.analysis_id,accountId,userId:owner,event:'completed',outcome:'usable',result:unusable}),/Invalid upload settlement/);
  const outcome=await settle(a,'unusable',unusable);
  assert.equal(outcome.state,'released');assert.equal(outcome.reason,'unverified_transaction_amount');assert.equal(outcome.outcome,'unusable');
  assert.match(outcome.version,/upload-usability-v/);
  const row=(await db.query('SELECT settlement_outcome,settlement_reason,classifier_version FROM upload_reservations WHERE analysis_id=$1',[a.analysis_id])).rows[0];
  assert.equal(row.settlement_outcome,'unusable');assert.equal(row.settlement_reason,outcome.reason);assert.equal(row.classifier_version,outcome.version);
  assert.deepEqual(await balances(),[0,0]);
  const replay=await settle(a,'usable',usable);
  assert.deepEqual(replay,{...outcome,replayed:true});
  const pdf=await reserve({...request(),ingestionPath:'legacy-pdf',bytes:Buffer.from('%PDF-synthetic'),fileName:'synthetic.pdf'});
  assert.equal((await settle(pdf,'usable',usable)).reason,'unverified_extraction');
  assert.deepEqual(await balances(),[0,0]);
});

test('actual local PDF parser: unreadable report is free; one-cent source discrepancy is billable once',async()=>{
  await db.query("UPDATE accounts SET monthly_uploads_included=0,monthly_uploads_used=0,credits_balance_cents=600 WHERE id=$1",[accountId]);
  const dir=mkdtempSync(join(tmpdir(),'upload-settlement-pdf-'));
  try{
    execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c',`
from pathlib import Path
from test_parser import fixture
import sys
d=Path(sys.argv[1])
fixture(d/'penny.pdf',contiguous=True,first_gla='1,850',cert_effective_date='01/01/2027',adjusted_price='$295,000.01')
fixture(d/'scan.pdf',scan=True)
`,dir],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
    for(const name of ['scan','penny']){
      const bytes=readFileSync(join(dir,name+'.pdf'));
      const input={...request(),fileName:name+'.pdf',ingestionPath:'legacy-pdf',bytes};
      const r=await reserve(input);
      assert.equal(r.source,'credits');
      const parsed=await extractLocalPdf(bytes.toString('base64'));
      const result={resultJson:parsed,qualityScore:parsed.qualityScore,recommendation:parsed.recommendation};
      const settled=await createReservedUploadWriterDev(pool,'legacy-pdf').complete({analysisId:r.analysis_id,userId:owner,result});
      if(name==='scan'){
        assert.equal(settled.state,'released');assert.equal(settled.reason,'ocr_required');
        assert.deepEqual(await balances(),[0,600]);
      }else{
        assert.equal(settled.state,'captured');assert.equal(settled.reason,'core_review_available');
        assert.ok(parsed.extractionAudit.evidence.issues.some(i=>i.difference==='0.01'));
        assert.deepEqual(await balances(),[0,0]);
        assert.equal((await reserve(input)).state,'captured');
        assert.deepEqual(await balances(),[0,0]);
      }
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('development guard blocks legacy result, error and delete paths; confirmed settlement remains atomic',async()=>{
  await db.query("UPDATE accounts SET monthly_uploads_included=0,monthly_uploads_used=0,credits_balance_cents=600 WHERE id=$1",[accountId]);
  const a=await reserve();
  const id=a.analysis_id;
  for(const sql of [
    "UPDATE analyses SET status='done',result_json='{}',completed_at=now() WHERE id=$1",
    "UPDATE analyses SET status='error',error_message='Queue acknowledgement uncertain',completed_at=now() WHERE id=$1",
    "UPDATE analyses SET status='error',error_message='Legacy terminal failure',completed_at=now() WHERE id=$1",
    "UPDATE analyses SET result_json='{}' WHERE id=$1",
    "DELETE FROM analyses WHERE id=$1",
    "UPDATE analyses SET user_id=NULL WHERE id=$1"
  ])await assert.rejects(db.query(sql,[id]),/Reserved upload|Pending upload reservation|Reserved analysis identity/);
  await db.query("UPDATE analyses SET status='processing' WHERE id=$1",[id]);
  assert.deepEqual(await balances(),[0,600]);
  assert.equal((await db.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[id])).rows[0].state,'reserved');
  await settle(a,'usable',usable);
  assert.deepEqual(await balances(),[0,0]);
  for(const sql of [
    "UPDATE analyses SET status='error',error_message='Late failure' WHERE id=$1",
    "UPDATE analyses SET status='processing',completed_at=NULL WHERE id=$1",
    "UPDATE analyses SET result_json='{}' WHERE id=$1",
    "UPDATE analyses SET quality_score=42 WHERE id=$1"
  ])await assert.rejects(db.query(sql,[id]),/Settled upload result is immutable/);
  await db.query('UPDATE analyses SET favorite=true,shared=true WHERE id=$1',[id]);
  const row=(await db.query('SELECT status,favorite,shared FROM analyses WHERE id=$1',[id])).rows[0];
  assert.deepEqual(row,{status:'done',favorite:true,shared:true});
  await db.query('DELETE FROM analyses WHERE id=$1',[id]);
  await assert.rejects(db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'reuse.zip')",[id,owner]),/Reserved analysis identity cannot be reused/);
  // Non-reservation reports still follow the pre-existing path.
  const legacy=(await db.query("INSERT INTO analyses(user_id,file_name) VALUES($1,'legacy.pdf') RETURNING id",[owner])).rows[0].id;
  await db.query("UPDATE analyses SET status='done',result_json='{}',completed_at=now() WHERE id=$1",[legacy]);
  await db.query('DELETE FROM analyses WHERE id=$1',[legacy]);
});

test('path-bound result writer resolves original account, leaves uncertainty pending, and never falls back to legacy writes',async()=>{
  const uad=createReservedUploadWriterDev(pool,'uad36-zip'),pdf=createReservedUploadWriterDev(pool,'legacy-pdf');
  assert.throws(()=>createReservedUploadWriterDev(pool,'arbitrary'),/Invalid reserved upload writer/);
  await db.query("UPDATE accounts SET monthly_uploads_included=0,monthly_uploads_used=0,credits_balance_cents=600 WHERE id=$1",[accountId]);
  const incomplete=await reserve();
  const free=await uad.complete({analysisId:incomplete.analysis_id,userId:owner,result:unusable});
  assert.equal(free.state,'released');assert.equal(free.reason,'unverified_transaction_amount');
  assert.deepEqual(await balances(),[0,600]);
  const r=await reserve(),id=r.analysis_id;
  const identity={analysisId:id,userId:owner};
  const pending={state:'reserved',status:'pending',outcome:null,reason:null,version:null};
  assert.deepEqual(await uad.observe(identity),pending);
  assert.deepEqual(await uad.observe(identity),pending);
  assert.deepEqual(await balances(),[0,600]);
  await assert.rejects(pdf.complete({...identity,result:usable}),/reservation not found/);
  await assert.rejects(uad.complete({...identity,userId:other,result:usable}),/reservation not found/);
  await assert.rejects(uad.complete({...identity,accountId,result:usable}),/Invalid reserved upload completion/);
  await assert.rejects(uad.complete({...identity,outcome:'usable',result:usable}),/Invalid reserved upload completion/);
  await assert.rejects(uad.observe({...identity,reason:'no job'}),/Invalid reserved upload observation/);
  await assert.rejects(uad.complete({...identity,result:null}),/Invalid upload settlement/);
  const legacy=(await db.query("INSERT INTO analyses(user_id,file_name) VALUES($1,'legacy.zip') RETURNING id",[owner])).rows[0].id;
  await assert.rejects(uad.complete({analysisId:legacy,userId:owner,result:usable}),/reservation not found/);
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[legacy])).rows[0].status,'pending');
  assert.deepEqual(await uad.observe(identity),pending);
  // Membership may be revoked after an accepted upload; completion must
  // settle its original reservation rather than discover a new account.
  await db.query('DELETE FROM account_members WHERE account_id=$1 AND user_id=$2',[accountId,owner]);
  try{
    const first=await uad.complete({...identity,result:usable});
    assert.equal(first.state,'captured');
    assert.deepEqual(await balances(),[0,0]);
    assert.deepEqual(await uad.complete({...identity,result:unusable}),{...first,replayed:true});
    assert.deepEqual(await uad.observe(identity),{state:'captured',status:'done',outcome:first.outcome,reason:first.reason,version:first.version});
    await db.query('DELETE FROM analyses WHERE id=$1',[id]);
    assert.equal((await uad.observe(identity)).status,'deleted');
    assert.deepEqual(await uad.complete({...identity,result:usable}),{...first,replayed:true});
    assert.deepEqual(await balances(),[0,0]);
  }finally{
    await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,owner]);
  }
});
