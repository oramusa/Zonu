// Bounded, repeatable local smoke benchmark. Uses synthetic Form 1004 and
// committed public UAD samples only; no Redis, hosted AI or real reports.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import express from 'express';
import unzipper from 'unzipper';
import { PGlite } from '@electric-sql/pglite';

const root = await fs.mkdtemp(join(tmpdir(),'upload-throughput-'));
const previousTmp = process.env.TMPDIR;
process.env.TMPDIR = root;
let processor, workerConcurrency, providerCalls=0, running=0, maxRunning=0;
const queued=[], completed=new Map(), failed=new Map();
function dispatch() {
  while(processor && running<workerConcurrency && queued.length) {
    const task=queued.shift();
    running++;
    maxRunning=Math.max(maxRunning,running);
    const started=performance.now();
    Promise.resolve(processor(task)).then(()=>{
      completed.set(task.data.analysisId,{queueMs:started-task.enqueued,workerMs:performance.now()-started,finished:performance.now()});
    }).catch(err=>failed.set(task.data.analysisId,err)).finally(()=>{running--;dispatch();});
  }
}
mock.module('ioredis',{defaultExport:class Redis{status='ready';}});
mock.module('bullmq',{namedExports:{
  UnrecoverableError: class UnrecoverableError extends Error {},
  Queue:class Queue{on(){};async add(name,data){queued.push({name,data,enqueued:performance.now()});setImmediate(dispatch);return {id:data.analysisId};}},
  Worker:class Worker{constructor(name,fn,options){processor=fn;workerConcurrency=options.concurrency;}on(){}}
}});
mock.module('@anthropic-ai/sdk',{defaultExport:class Anthropic{constructor(){providerCalls++;throw new Error('Hosted AI forbidden');}}});
const {config}=await import('../src/config.js');
config.jwtSecret='synthetic-throughput-secret-only';
const {pool}=await import('../src/db.js');
const {signToken}=await import('../src/auth.js');
const {analyzeRouter}=await import('../src/routes/analyze.js');
const {uadRouter}=await import('../src/routes/uad.js');
const {requireTrustedOrigin}=await import('../src/sessionCookie.js');
const db=new PGlite();
const originalQuery=pool.query, originalConnect=pool.connect;
let server, sampleTimer, releaseTransaction;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const ms=n=>Math.round(n);
const mib=n=>Math.round(n/1024**2*10)/10;
const median=values=>{const a=[...values].sort((x,y)=>x-y);return (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2;};
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  pool.query=(sql,params)=>db.query(sql,params);
  // PGlite uses one connection; serialize BEGIN through release. Real
  // PostgreSQL and Redis concurrency are intentionally not simulated.
  let lock=Promise.resolve();
  pool.connect=async()=>{
    const prior=lock;
    let unlock;
    lock=new Promise(resolve=>{unlock=resolve;});
    await prior;
    releaseTransaction=unlock;
    return {query:(sql,params)=>db.query(sql,params),release(){releaseTransaction=null;unlock();}};
  };
  const users=[];
  for(let i=0;i<4;i++){
    const user=(await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",[`synthetic-throughput-${i}@example.test`])).rows[0];
    const account=(await db.query("INSERT INTO accounts(owner_id,plan,monthly_uploads_included) VALUES ($1,'individual',100) RETURNING id",[user.id])).rows[0];
    await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,user.id]);
    users.push(user);
  }
  const pdfPath=join(root,'synthetic.pdf');
  const appendixPages=process.argv.includes('--large')?27:0;
  execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c','from test_parser import fixture; import sys; fixture(sys.argv[1],first_gla="1,850",contiguous=True,synthetic_appendix_pages=int(sys.argv[2]))',pdfPath,String(appendixPages)],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),timeout:30000});
  const pdf=await fs.readFile(pdfPath);
  const pages=Number(execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c','import pdfplumber,sys; print(len(pdfplumber.open(sys.argv[1]).pages))',pdfPath],{encoding:'utf8'}).trim());
  const archive=await unzipper.Open.file(fileURLToPath(new URL('../test/fixtures/uad36/bulk_uad_subzips.zip',import.meta.url)));
  const zips=await Promise.all(['SF1.zip','Condo1.zip','Coop1.zip','MH1.zip'].map(name=>archive.files.find(e=>e.path===name).buffer()));
  const app=express();
  app.use('/api',requireTrustedOrigin,analyzeRouter,uadRouter);
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:'Synthetic request failed'}));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.frontendUrl='http://127.0.0.1:'+server.address().port;
  const headers=user=>({Authorization:'Bearer '+signToken(user)});
  async function upload(kind,user,index,trial){
    const start=performance.now();
    const form=new FormData();
    form.append('file',new Blob([kind==='pdf'?pdf:zips[index]],{type:kind==='pdf'?'application/pdf':'application/zip'}),`synthetic-${kind}-${trial}-${index}.${kind==='pdf'?'pdf':'zip'}`);
    form.append('policyContext','{}');
    const response=await fetch(config.frontendUrl+'/api/'+(kind==='pdf'?'analyze':'uad'),{method:'POST',headers:headers(user),body:form,signal:AbortSignal.timeout(70000)});
    const data=await response.json();
    assert.equal(response.status,200,JSON.stringify(data));
    const accepted=performance.now();
    if(kind==='pdf') {
      const deadline=performance.now()+70000;
      while(!completed.has(data.id)&&!failed.has(data.id)&&performance.now()<deadline) await delay(10);
      assert.ok(!failed.has(data.id),String(failed.get(data.id)));
      assert.ok(completed.has(data.id),'PDF worker timeout');
    }
    const finished=kind==='pdf'?completed.get(data.id).finished:accepted;
    const status=await fetch(config.frontendUrl+'/api/analyze/'+data.id,{headers:headers(user)});
    assert.equal(status.status,200);
    const row=await status.json();
    assert.equal(row.user_id,user.id);
    assert.equal(row.status,'done');
    assert.equal(row.result_json.analysisAudit.extraction.method,kind==='pdf'?'local-pdfplumber':'deterministic-xml');
    if(kind==='pdf'){
      assert.equal(row.quality_score,null);
      assert.equal(row.result_json.salesComparison.comps.length,3);
      assert.equal(row.result_json.extractionAudit.providerCalls,0);
    }
    const cross=await fetch(config.frontendUrl+'/api/analyze/'+data.id,{headers:headers(users[(index+1)%4])});
    assert.equal(cross.status,403);
    return {id:data.id,acceptMs:accepted-start,totalMs:finished-start,queueMs:completed.get(data.id)?.queueMs,workerMs:completed.get(data.id)?.workerMs};
  }
  // One warm-up per path excluded from the timed runs.
  await upload('pdf',users[0],0,'warmup');
  await upload('uad',users[0],0,'warmup');
  const baseline=process.memoryUsage().rss;
  let peak=baseline;
  sampleTimer=setInterval(()=>{peak=Math.max(peak,process.memoryUsage().rss);},10);
  const results=[];
  const ids=new Set();
  for(const kind of ['pdf','uad']){
    for(const concurrency of [1,2,4]){
      let records=[],batchTimes=[];
      for(let trial=0;trial<3;trial++){
        const started=performance.now();
        const batch=await Promise.all(Array.from({length:concurrency},(_,i)=>upload(kind,users[i],i,trial)));
        batchTimes.push(performance.now()-started);
        for(const r of batch){assert.ok(!ids.has(r.id));ids.add(r.id);}
        records.push(...batch);
      }
      const row={kind,concurrency,reports:records.length,acceptMedianMs:ms(median(records.map(x=>x.acceptMs))),completionMedianMs:ms(median(records.map(x=>x.totalMs))),completionMaxMs:ms(Math.max(...records.map(x=>x.totalMs))),batchWallMedianMs:ms(median(batchTimes))};
      if(kind==='pdf'){row.queueMedianMs=ms(median(records.map(x=>x.queueMs)));row.workerMedianMs=ms(median(records.map(x=>x.workerMs)));}
      results.push(row);
    }
  }
  assert.equal(ids.size,42);
  assert.equal(providerCalls,0);
  assert.equal(maxRunning,Math.min(2,workerConcurrency));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM analyses WHERE status=\'done\'')).rows[0].n,44);
  for(let i=0;i<100&&(await fs.readdir(root)).length!==1;i++)await delay(20);
  assert.deepEqual(await fs.readdir(root),['synthetic.pdf']);
  clearInterval(sampleTimer);
  console.log(JSON.stringify({node:process.version,pdfBytes:pdf.length,pdfPages:pages,syntheticAppendixPages:appendixPages,uadZipSizes:zips.map(b=>b.length),workerConcurrency,maxRunning,providerCalls,timedReports:ids.size,warmupReports:2,nodeBaselineMiB:mib(baseline),nodePeakSampledMiB:mib(peak),results},null,2));
}finally{
  clearInterval(sampleTimer);
  if(server)await new Promise(resolve=>server.close(resolve));
  if(releaseTransaction)releaseTransaction();
  pool.query=originalQuery;pool.connect=originalConnect;
  await pool.end();await db.close();
  if(previousTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previousTmp;
  await fs.rm(root,{recursive:true,force:true});
}
