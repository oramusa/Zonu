import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {reserveUploadDev,settleUploadDev} from '../src/uploadReservationDev.js';
import {pool as unusedPgPool} from '../src/db.js';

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
const request=(requestId=randomUUID())=>({accountId,userId:owner,requestId,fileName:'synthetic.pdf'});
const reserve=async(r=request())=>reserveUploadDev(pool,r);
const balances=async()=>{const {rows:[r]}=await db.query('SELECT monthly_uploads_used,credits_balance_cents FROM accounts WHERE id=$1',[accountId]);return [r.monthly_uploads_used,Number(r.credits_balance_cents)];};
const settle=(r,outcome,result=null,override={})=>settleUploadDev(pool,{analysisId:r.analysis_id,accountId,userId:owner,outcome,result,...override});
const usable={resultJson:{flags:[{field:'Actual appraisal discrepancy'}]},qualityScore:90,recommendation:'review'};
const unusable={resultJson:{extractionAudit:{status:'ocr_needed'}},qualityScore:null,recommendation:'review'};

test('holds do not debit, duplicate request reuses analysis, capacity cannot be oversubscribed',async()=>{
  const input=request();
  const a=await reserve(input),b=await reserve(),c=await reserve();
  assert.equal(a.source,'included');assert.equal(b.source,'credits');assert.equal(c.source,'credits');
  assert.deepEqual(await balances(),[0,1200]);
  const replay=await reserve(input);
  assert.equal(replay.analysis_id,a.analysis_id);assert.equal(replay.replayed,true);
  await assert.rejects(reserve(),/No unreserved upload capacity/);
  await assert.rejects(reserveUploadDev(pool,{...request(),userId:other}),/membership required/);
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
