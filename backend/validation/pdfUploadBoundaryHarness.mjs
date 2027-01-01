import assert from 'node:assert/strict';
import { mock } from 'node:test';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs/promises';

// Real authenticated HTTP and multipart middleware, isolated SQL and queue
// transport. No external service, real report or hosted AI is used.
const jobs = [];
let providerCalls = 0;
mock.module('ioredis', { defaultExport: class Redis { status = 'ready'; } });
mock.module('bullmq', { namedExports: {
  UnrecoverableError: class UnrecoverableError extends Error {},
  Queue: class Queue {
    on() {} async add(name, data, options) { jobs.push({name,data,options}); return {id:String(jobs.length)}; } },
  Worker: class Worker { on() {} },
} });
mock.module('@anthropic-ai/sdk', { defaultExport: class Anthropic { constructor(){providerCalls++;throw new Error('Hosted AI forbidden');} } });
const {config} = await import('../src/config.js');
config.jwtSecret = 'synthetic-pdf-boundary-only';
assert.equal(config.maxFileSizeMb,15);
config.maxFileSizeMb = 0.0625; // 64 KiB exercises the real configured limits cheaply.
const {pool} = await import('../src/db.js');
const {signToken} = await import('../src/auth.js');
const {requireTrustedOrigin} = await import('../src/sessionCookie.js');
const {analyzeRouter} = await import('../src/routes/analyze.js');
const db = new PGlite();
const originalQuery = pool.query, originalConnect = pool.connect;
let server, failAccountLookup = false, revokeAfterLookup = false;
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  pool.query = async (sql,params) => {
    if (failAccountLookup && /FROM account_members am/.test(sql)) throw new Error('Synthetic lookup failure');
    const result = await db.query(sql,params);
    if (revokeAfterLookup && /FROM account_members am/.test(sql)) {
      revokeAfterLookup = false;
      // Return the first valid account, but remove membership before the
      // handler's second check. No capacity may be charged to the old account.
      await db.query('DELETE FROM account_members WHERE user_id=$1',[params[0]]);
    }
    return result;
  };
  pool.connect = async () => ({query:(sql,params)=>db.query(sql,params),release(){}});
  async function user(email,plan) {
    const u=(await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",[email])).rows[0];
    if(plan) {
      const account=(await db.query('INSERT INTO accounts(owner_id,plan,monthly_uploads_included) VALUES ($1,$2,2) RETURNING id',[u.id,plan])).rows[0];
      await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,u.id]);
    }
    return u;
  }
  const owner=await user('pdf-boundary-owner@example.test','individual');
  const orphan=await user('pdf-boundary-orphan@example.test');
  const app=express();
  app.use('/api',requireTrustedOrigin,analyzeRouter);
  app.use((err,req,res,next)=>res.status(500).json({error:'Upload failed'}));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.frontendUrl='http://127.0.0.1:'+server.address().port;
  const base=config.frontendUrl+'/api/analyze';
  const bytes=Buffer.from('%PDF-1.7\nSynthetic signature fixture');
  const headers=u=>u?{Authorization:'Bearer '+signToken(u)}:{};
  const form=({fileField='file',file=bytes,mime='application/pdf',fields=[['policyContext','{}']],extraFile=false,omitFile=false}={})=>{
    const body=new FormData();
    if(!omitFile) body.append(fileField,new Blob([file],{type:mime}),'synthetic.pdf');
    if(extraFile) body.append('file',new Blob([bytes],{type:'application/pdf'}),'second.pdf');
    for(const [key,value] of fields) body.append(key,value);
    return body;
  };
  const upload=async(u, options)=>{
    const r=await fetch(base,{method:'POST',headers:headers(u),body:form(options)});
    return {status:r.status,data:await r.json()};
  };
  const rejected=async(u,options,status)=>{
    const response=await upload(u,options);
    assert.equal(response.status,status,JSON.stringify(response));
    return response.data;
  };
  const account=async()=> (await db.query('SELECT monthly_uploads_used,credits_balance_cents FROM accounts WHERE owner_id=$1',[owner.id])).rows[0];
  const count=async()=> (await db.query('SELECT count(*)::int AS n FROM analyses')).rows[0].n;
  // Invalid multipart would have reached Multer before authorization in the
  // old accountless-session flow; require account membership first.
  await rejected(null,{fileField:'unexpected'},401);
  assert.deepEqual(await rejected(orphan,{fileField:'unexpected'},403),{error:'Account required'});
  failAccountLookup=true;
  try { await rejected(owner,{fileField:'unexpected'},500); } finally { failAccountLookup=false; }
  const oversized=Buffer.alloc(65537);bytes.copy(oversized);
  assert.match((await rejected(owner,{file:oversized},413)).error,/file size limit/);
  for(const options of [
    {fields:[['policyContext','x'.repeat(65537)]]},
    {fields:[['policyContext','{}'],['policyContext','{}']]},
    {fields:[['unexpected','{}']]},
    {fields:[['policyContext[gse]','fannieMae']]},
    {fileField:'unexpected'},
    {extraFile:true},
    {omitFile:true},
    {mime:'text/plain'},
    {file:Buffer.from('not a PDF')},
    {fields:[['policyContext','{broken']]},
    {fields:[['policyContext','']]},
    {fields:[['policyContext','{"currentSubmissionDate":"2026-02-30"}']]},
  ]) await rejected(owner,options,400);
  for(const [type,body] of [
    ['multipart/form-data','missing boundary'],
    ['multipart/form-data; boundary=synthetic','--synthetic\r\nContent-Disposition: form-data; name="file"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7'],
  ]) {
    const r=await fetch(base,{method:'POST',headers:{...headers(owner),'Content-Type':type},body});
    assert.equal(r.status,400,await r.text());
  }
  revokeAfterLookup = true;
  assert.match((await rejected(owner,{},403)).error,/Upload account changed/);
  const oldAccount=(await db.query('SELECT id FROM accounts WHERE owner_id=$1',[owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[oldAccount.id,owner.id]);
  assert.deepEqual(await account(),{monthly_uploads_used:0,credits_balance_cents:0});
  assert.equal(await count(),0);
  assert.equal(jobs.length,0);
  const valid=await upload(owner,{fields:[['policyContext','{"gse":"fannieMae","reportFormat":"2.6"}']]});
  assert.equal(valid.status,200,JSON.stringify(valid));
  assert.equal(valid.data.status,'pending');
  assert.equal(jobs.length,1);
  assert.deepEqual(Buffer.from(jobs[0].data.base64Pdf,'base64'),bytes);
  assert.equal(jobs[0].data.policyContext.gse,'fannieMae');
  assert.equal((await account()).monthly_uploads_used,1);
  assert.equal(await count(),1);
  const row=(await db.query('SELECT user_id,status FROM analyses WHERE id=$1',[valid.data.id])).rows[0];
  assert.equal(row.user_id,owner.id);
  assert.equal(row.status,'pending');
  assert.equal((await fetch(base+'/'+valid.data.id,{headers:headers(orphan)})).status,403);
  // A near-cap file, without optional metadata, keeps existing support.
  const nearLimit=Buffer.alloc(65535);bytes.copy(nearLimit);
  assert.equal((await upload(owner,{file:nearLimit,fields:[]})).status,200);
  assert.equal((await account()).monthly_uploads_used,2);
  assert.equal((await upload(owner)).status,402);
  assert.equal(jobs.length,2);
  assert.equal(await count(),2);
  assert.equal(providerCalls,0);
  console.log('PDF upload boundary validation passed');
} finally {
  if(server) await new Promise(resolve=>server.close(resolve));
  pool.query=originalQuery;pool.connect=originalConnect;
  await db.close();await pool.end();
}
