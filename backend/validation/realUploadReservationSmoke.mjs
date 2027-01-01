// Disposable PostgreSQL concurrency proof for the development-only ledger.
// Never accepts or uses an existing database URL.
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import pg from 'pg';
import unzipper from 'unzipper';
import {submitReservedUadDev} from '../src/reservedUadIntakeDev.js';
import {reserveUploadDev,settleUploadDev,createReservedUploadWriterDev} from '../src/uploadReservationDev.js';
import {pool as unusedPool} from '../src/db.js';
import {uadBytes,usableUad,unusableUad} from './uploadSettlementFixture.js';

assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
const bin=process.env.APPRAISAL_TEST_PG_BIN,share=process.env.APPRAISAL_TEST_PG_SHARE;
assert.ok(bin&&share&&isAbsolute(bin)&&isAbsolute(share));
const root=await mkdtemp(join(tmpdir(),'appraisal-reservation-smoke-'));
const data=join(root,'pgdata');
const port=await new Promise((resolve,reject)=>{
  const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
});
const env={PATH:process.env.PATH,HOME:root,TMPDIR:root,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH||'',LANG:'C'};
const role='appraisal_billing_test';
let child,pool;
try{
  execFileSync(join(bin,'initdb'),['-D',data,'-L',share,'-U',role,'-A','trust','--no-locale'],{cwd:root,env,stdio:'ignore',timeout:45000});
  child=spawn(join(bin,'postgres'),['-D',data,'-h','127.0.0.1','-p',String(port),'-c','unix_socket_directories=','-c','fsync=on','-c','synchronous_commit=on'],{cwd:root,env,stdio:'ignore'});
  pool=new pg.Pool({host:'127.0.0.1',port,user:role,database:'postgres',connectionTimeoutMillis:500,max:12});
  let ready=false;
  for(let i=0;i<100;i++){try{ready=(await pool.query('SHOW data_directory')).rows[0].data_directory===data;break;}catch{await sleep(100);}}
  assert.ok(ready,'Disposable database identity must match');
  await pool.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await pool.query(await readFile(new URL('../db/migrations/20270101_upload_reservations_dev.sql',import.meta.url),'utf8'));
  const userId=(await pool.query("INSERT INTO users(email,password_hash) VALUES('reservation-test@example.test','unused') RETURNING id")).rows[0].id;
  const accountId=(await pool.query(`INSERT INTO accounts(owner_id,plan,monthly_uploads_included,credits_balance_cents,billing_cycle_reset_at)
    VALUES($1,'individual',1,600,now()+interval '1 month') RETURNING id`,[userId])).rows[0].id;
  await pool.query("INSERT INTO account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,userId]);
  const intentKey=randomBytes(32);
  const params=(requestId=randomUUID())=>({accountId,userId,requestId,fileName:'synthetic.zip',ingestionPath:'uad36-zip',bytes:uadBytes,policyContext:{gse:'fannieMae'}});
  const reserve=(p)=>reserveUploadDev(pool,p,{intentKey});
  const id=params();
  const duplicates=await Promise.all(Array.from({length:8},()=>reserve(id)));
  assert.equal(new Set(duplicates.map(r=>r.analysis_id)).size,1);
  assert.equal(duplicates.filter(r=>!r.replayed).length,1);
  assert.ok(duplicates.every(r=>r.analysis_status==='pending'&&!('intent_digest' in r)));
  const conflicts=await Promise.allSettled(Array.from({length:8},()=>reserve({...id,bytes:Buffer.from('%PDF-other')})));
  assert.ok(conflicts.every(r=>r.status==='rejected'&&r.reason.name==='UploadIntentConflictError'));
  assert.equal((await pool.query('SELECT count(*)::int n FROM analyses')).rows[0].n,1);
  const requests=await Promise.allSettled(Array.from({length:8},()=>reserve(params())));
  const successful=requests.filter(r=>r.status==='fulfilled');
  assert.equal(successful.length,1);
  assert.ok(requests.filter(r=>r.status==='rejected').every(r=>r.reason.name==='InsufficientUploadCapacityError'));
  const included=duplicates[0],credit=successful[0].value;
  const balances=async()=>{const {rows:[r]}=await pool.query('SELECT monthly_uploads_used,credits_balance_cents FROM accounts WHERE id=$1',[accountId]);return [r.monthly_uploads_used,Number(r.credits_balance_cents)];};
  assert.deepEqual(await balances(),[0,600]);
  const settle=(r,outcome)=>settleUploadDev(pool,{analysisId:r.analysis_id,accountId,userId,event:outcome==='terminal_failure'?'terminal_failure':'completed',
    result:outcome==='usable'?usableUad():outcome==='unusable'?unusableUad():null});
  // Fail the SQL write *after* the debit and transaction insert. A single
  // rollback must restore both balance and pending reservation.
  await pool.query('ALTER TABLE analyses ADD CONSTRAINT synthetic_result_failure CHECK (quality_score <> 99)');
  await assert.rejects(settleUploadDev(pool,{analysisId:credit.analysis_id,accountId,userId,event:'completed',
    result:{...usableUad(),qualityScore:99}}),/synthetic_result_failure/);
  assert.deepEqual(await balances(),[0,600]);
  assert.equal((await pool.query('SELECT count(*)::int n FROM credit_transactions')).rows[0].n,0);
  assert.equal((await pool.query('SELECT state FROM upload_reservations WHERE analysis_id=$1',[credit.analysis_id])).rows[0].state,'reserved');
  // Concurrent duplicate settlements must create exactly one debit and never
  // turn an already captured report into a released failed one.
  const legacyWrites=[
    "UPDATE analyses SET status='done',result_json='{}',completed_at=now() WHERE id=$1",
    "UPDATE analyses SET status='error',error_message='Unconfirmed enqueue',completed_at=now() WHERE id=$1",
    "UPDATE analyses SET status='error',error_message='Legacy terminal failure',completed_at=now() WHERE id=$1"
  ];
  for(const sql of [...legacyWrites,"DELETE FROM analyses WHERE id=$1"])
    await assert.rejects(pool.query(sql,[credit.analysis_id]),/Reserved upload|Pending upload reservation/);
  // Race all old result writers against the legitimate capture. They must
  // fail regardless of whether they observe the pending or terminal state.
  const writes=Promise.allSettled(legacyWrites.map(sql=>pool.query(sql,[credit.analysis_id])));
  const writer=createReservedUploadWriterDev(pool,'uad36-zip');
  const wrongWriter=createReservedUploadWriterDev(pool,'legacy-pdf');
  const identity={analysisId:credit.analysis_id,userId};
  assert.deepEqual(await writer.observe(identity),{state:'reserved',status:'pending',outcome:null,reason:null,version:null});
  await assert.rejects(wrongWriter.complete({...identity,result:usableUad()}),/reservation not found/);
  // Build the deterministic parser output before timing concurrent database
  // operations; eight synchronous XML parses must not block pool callbacks.
  const parsedResult=usableUad();
  const captures=await Promise.all(Array.from({length:8},()=>writer.complete({...identity,result:parsedResult})));
  assert.ok((await writes).every(r=>r.status==='rejected'&&
    /Reserved upload|Settled upload result/.test(r.reason.message)));
  assert.equal(captures.filter(r=>!r.replayed).length,1);
  assert.ok(captures.every(r=>r.state==='captured'));
  assert.equal((await writer.observe(identity)).status,'done');
  assert.equal((await settle(credit,'terminal_failure')).state,'captured');
  const releases=await Promise.all(Array.from({length:8},()=>settle(included,'terminal_failure')));
  assert.equal(releases.filter(r=>!r.replayed).length,1);
  assert.ok(releases.every(r=>r.state==='released'));
  assert.deepEqual(await balances(),[0,0]);
  const retry=await reserve(params());
  assert.equal(retry.source,'included');
  await settle(retry,'usable');
  assert.deepEqual(await balances(),[1,0]);
  assert.equal((await pool.query('SELECT count(*)::int n FROM credit_transactions')).rows[0].n,1);
  const replay=await reserve(id);
  assert.equal(replay.analysis_id,included.analysis_id);assert.equal(replay.analysis_status,'error');assert.equal(replay.state,'released');
  const completed=await reserve(params(retry.request_id));
  assert.equal(completed.analysis_status,'done');assert.equal(completed.state,'captured');
  await pool.query("UPDATE accounts SET billing_cycle_reset_at=now()-interval '1 day' WHERE id=$1",[accountId]);
  const next=await reserve(params());
  assert.ok(new Date(next.cycle_reset_at)>new Date());
  await settle(next,'usable');
  await assert.rejects(reserve(params()),{name:'InsufficientUploadCapacityError'});
  assert.deepEqual(await balances(),[1,0]);
  await pool.query("UPDATE accounts SET billing_cycle_reset_at=now()-interval '1 day' WHERE id=$1",[accountId]);
  const incomplete=await reserve(params());
  const uncharged=await settle(incomplete,'unusable');
  assert.equal(uncharged.state,'released');assert.equal(uncharged.reason,'unverified_transaction_amount');
  assert.equal((await pool.query('SELECT settlement_reason FROM upload_reservations WHERE analysis_id=$1',[incomplete.analysis_id])).rows[0].settlement_reason,uncharged.reason);
  assert.deepEqual(await balances(),[0,0]);
  assert.equal((await pool.query('SELECT status FROM analyses WHERE id=$1',[credit.analysis_id])).rows[0].status,'done');
  await assert.rejects(pool.query("UPDATE analyses SET result_json='{}' WHERE id=$1",[incomplete.analysis_id]),/Settled upload result is immutable/);
  // Exercise the complete synchronous intake with a real ZIP containing
  // the public synthetic UAD sample, not a caller-supplied parsed object.
  await pool.query("UPDATE accounts SET monthly_uploads_included=0,monthly_uploads_used=0,credits_balance_cents=600 WHERE id=$1",[accountId]);
  const archive=await unzipper.Open.buffer(await readFile(new URL('../test/fixtures/uad36/bulk_uad_subzips.zip',import.meta.url)));
  const zip=await archive.files.find(entry=>entry.path==='SF1.zip').buffer();
  const actual={accountId,userId,requestId:randomUUID(),fileName:'SF1.zip',bytes:zip,policyContext:{gse:'fannieMae'}};
  const concurrent=await Promise.all(Array.from({length:4},()=>submitReservedUadDev(pool,actual,{intentKey,workspaceRoot:root})));
  assert.equal(new Set(concurrent.map(r=>r.analysisId)).size,1);
  assert.ok(concurrent.every(r=>r.state==='captured'&&r.status==='done'));
  assert.equal(concurrent.filter(r=>!r.replayed).length,1);
  assert.deepEqual(await balances(),[0,0]);
  assert.equal((await pool.query('SELECT count(*)::int n FROM credit_transactions')).rows[0].n,2);
  assert.equal((await submitReservedUadDev(pool,actual,{intentKey,workspaceRoot:root})).replayed,true);
  console.log('PASS: actual UAD ZIP, four concurrent identical requests, one report and one debit.');
  console.log('PASS: real PostgreSQL, legacy writers fenced and raced against settlement, 8 duplicate submissions, 8 conflicting intents, 8 capacity contenders, 8 captures, 8 releases, one paid debit, atomic rollback, replay status and cycle rollover.');
}finally{
  await pool?.end();
  await unusedPool.end();
  if(child&&child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}
  await rm(root,{recursive:true,force:true});
}
