import {before,after,test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {pool,isSharedWithUser,createAnalysisRow,saveResult,addRecipient,checkAndConsumeUpload,createIndividualAccountForUser} from '../src/db.js';
import {config} from '../src/config.js';
import {signToken,hashResetToken} from '../src/auth.js';
import {createEmailVerification,consumeEmailVerification} from '../src/emailVerification.js';
import {historyRouter} from '../src/routes/history.js';
import {computeScore} from '../src/scoring.js';

let db,server,base,owner,afterAuthRead;
const savedQuery=pool.query,savedConnect=pool.connect,savedSecret=config.jwtSecret;
let tail=Promise.resolve();
async function acquire(){const previous=tail;let release;tail=new Promise(resolve=>{release=resolve;});await previous;return release;}
before(async()=>{
  db=new PGlite();await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  config.jwtSecret='synthetic-final-review-secret';
  pool.query=async(sql,params)=>{const release=await acquire();try{
    const result=await db.query(sql,params);
    if(afterAuthRead && sql.includes('SELECT id, email, org_name, role, created_at, auth_version')){
      const hook=afterAuthRead;afterAuthRead=null;await hook();
    }
    return result;
  }finally{release();}};
  pool.connect=async()=>{const release=await acquire();return{query:(sql,params)=>db.query(sql,params),release};};
  owner=(await db.query("INSERT INTO users(email,password_hash) VALUES ('review-owner@example.test','unused') RETURNING *")).rows[0];
  const app=express();app.use('/api',historyRouter);
  app.use((err,req,res,next)=>res.status(500).json({error:'Synthetic review request failed.'}));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  base='http://127.0.0.1:'+server.address().port+'/api';
});
after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));pool.query=savedQuery;pool.connect=savedConnect;config.jwtSecret=savedSecret;await db.close();await pool.end();});

test('incoming sharing proof belongs to the requesting user, including email reassignment during a request',async()=>{
  let n=0;
  for(const endpoint of ['/history/shared-with-me','/history/shared']){
    n++;const email=`reassigned-${n}@example.test`;
    const claimant=(await db.query('INSERT INTO users(email,password_hash) VALUES ($1,$2) RETURNING *',[email,'unused'])).rows[0];
    const id=await createAnalysisRow({userId:owner.id,fileName:'synthetic-reassignment.pdf'});
    await saveResult(id,{resultJson:{subject:{address:'SYNTHETIC PRIVATE'}},qualityScore:null,recommendation:'review'});
    await addRecipient(id,owner.id,email);
    const headers={Authorization:'Bearer '+signToken(claimant)};
    assert.deepEqual(await(await fetch(base+endpoint,{headers})).json(),[]);
    // req.user was read before the email change. The address is subsequently
    // verified by a DIFFERENT principal; an in-flight request must not borrow it.
    afterAuthRead=async()=>{
      await db.query('UPDATE users SET email=$1 WHERE id=$2',[`changed-${n}@example.test`,claimant.id]);
      await db.query('INSERT INTO users(email,password_hash,verified_email,email_verified_at) VALUES ($1,$2,$1,now())',[email,'unused']);
    };
    const response=await fetch(base+endpoint,{headers});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),[]);
    assert.equal((await fetch(base+endpoint,{headers})).status,401,'subsequent requests use the revoked auth_version');
    const verifiedPrincipal=(await db.query('SELECT id FROM users WHERE email=$1',[email])).rows[0];
    assert.equal(await isSharedWithUser(id,claimant.id),false);
    assert.equal(await isSharedWithUser(id,verifiedPrincipal.id),true);
  }
});

test('numeric strings that overflow are not valid critical scoring evidence',()=>{
  const huge='9'.repeat(400);
  const score=computeScore({siteAndImprovements:{grossLivingArea:huge},salesComparison:{appraisedValue:huge,comps:[{salePrice:huge,grossLivingArea:huge}]}});
  assert.equal(score.score,null);assert.equal(score.recommendation,'review');
});

test('mixed included/credit reservations roll back in full and existing active rights remain usable',async()=>{
  await createIndividualAccountForUser(owner.id);
  const id=(await db.query('SELECT id FROM accounts WHERE owner_id=$1',[owner.id])).rows[0].id;
  await db.query("UPDATE accounts SET subscription_status='active',monthly_uploads_included=1,credits_balance_cents=600,billing_cycle_reset_at=now()+interval '1 month' WHERE id=$1",[id]);
  await assert.rejects(checkAndConsumeUpload(id,{count:3}),{name:'InsufficientUploadCapacityError'});
  let row=(await db.query('SELECT * FROM accounts WHERE id=$1',[id])).rows[0];
  assert.equal(row.monthly_uploads_used,0);assert.equal(Number(row.credits_balance_cents),600);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM credit_transactions WHERE account_id=$1',[id])).rows[0].n,0);
  const reserved=await checkAndConsumeUpload(id,{count:2});assert.equal(reserved.source,'mixed');
  row=(await db.query('SELECT * FROM accounts WHERE id=$1',[id])).rows[0];
  assert.equal(row.subscription_status,'active');assert.equal(row.monthly_uploads_used,1);assert.equal(Number(row.credits_balance_cents),0);
  await db.query("UPDATE accounts SET status='suspended',monthly_uploads_included=5 WHERE id=$1",[id]);
  await assert.rejects(checkAndConsumeUpload(id),{name:'InsufficientUploadCapacityError'});
});

test('verification failure rolls back both consumption and ownership updates',async()=>{
  const raw='d'.repeat(64),hash=hashResetToken(raw);
  await createEmailVerification(owner.id,hash,new Date(Date.now()+60000));
  const connect=pool.connect;
  pool.connect=async()=>{
    const client=await connect();
    return{...client,query:(sql,params)=>{
      if(sql.startsWith('UPDATE users SET verified_email'))throw new Error('Synthetic write failure');
      return client.query(sql,params);
    }};
  };
  try{await assert.rejects(consumeEmailVerification(owner.id,hash),/Synthetic write failure/);}
  finally{pool.connect=connect;}
  const token=(await db.query('SELECT used_at FROM email_verifications WHERE token_hash=$1',[hash])).rows[0];
  assert.equal(token.used_at,null);
  assert.equal((await db.query('SELECT email_verified_at FROM users WHERE id=$1',[owner.id])).rows[0].email_verified_at,null);
  assert.equal(await consumeEmailVerification(owner.id,hash),true);
});

test('migration upgrades populated legacy tables, preserves data, and is repeatable after verification',async()=>{
  const legacy=new PGlite();
  try{
    await legacy.exec(`CREATE TABLE users(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),email TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,auth_version INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE accounts(id SERIAL PRIMARY KEY,owner_id UUID REFERENCES users(id),credits_balance_cents BIGINT NOT NULL,subscription_status TEXT);
      CREATE TABLE analyses(id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID REFERENCES users(id),result_json JSONB,quality_score INT);`);
    const user=(await legacy.query("INSERT INTO users(email,password_hash,auth_version) VALUES ('legacy-snapshot@example.test','synthetic-stable-hash',7) RETURNING *")).rows[0];
    await legacy.query("INSERT INTO accounts(owner_id,credits_balance_cents,subscription_status) VALUES ($1,2400,'active')",[user.id]);
    await legacy.query("INSERT INTO analyses(user_id,result_json,quality_score) VALUES ($1,'{\"subject\":{\"address\":\"SYNTHETIC\"}}',42)",[user.id]);
    const before={user,accounts:(await legacy.query('SELECT * FROM accounts')).rows,analyses:(await legacy.query('SELECT * FROM analyses')).rows};
    const sql=await fs.readFile(new URL('../db/migrations/20261026_email_verification.sql',import.meta.url),'utf8');
    await legacy.exec(sql);await legacy.exec(sql);
    const upgraded=(await legacy.query('SELECT * FROM users')).rows[0];
    assert.equal(upgraded.email_verified_at,null);assert.equal(upgraded.verified_email,null);
    const{email_verified_at,verified_email,...unchanged}=upgraded;assert.deepEqual(unchanged,before.user);
    assert.deepEqual((await legacy.query('SELECT * FROM accounts')).rows,before.accounts);
    assert.deepEqual((await legacy.query('SELECT * FROM analyses')).rows,before.analyses);
    await legacy.query('UPDATE users SET verified_email=email,email_verified_at=now()');
    const verified=(await legacy.query('SELECT * FROM users')).rows[0];await legacy.exec(sql);
    assert.deepEqual((await legacy.query('SELECT * FROM users')).rows[0],verified);
  }finally{await legacy.close();}
});
