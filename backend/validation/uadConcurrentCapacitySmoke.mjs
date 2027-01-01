// Offline test of four parser work units using real HTTP, route, private
// files and SQL. Report sizes are synthetic; do not interpret these
// observations as a production SLA or multi-instance capacity guarantee.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { openAsBlob } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

assert.equal(process.argv[2],'--synthetic-only');
const root=await fs.mkdtemp(join(tmpdir(),'uad-capacity-'));
const inputs=await fs.mkdtemp(join(root,'inputs-'));
const previousTmp=process.env.TMPDIR;
process.env.TMPDIR=root;
const {config}=await import('../src/config.js');
config.jwtSecret='synthetic-uad-capacity-test-only';
const {pool}=await import('../src/db.js');
const {signToken}=await import('../src/auth.js');
const {uadRouter}=await import('../src/routes/uad.js');
const {bulkRouter}=await import('../src/routes/bulk.js');
const db=new PGlite();
let server,timer,release;
const originalQuery=pool.query;
let peakWorkspaceBytes=0, peakWorkspaces=0, peakRss=0, sampling=false;
const workspaceNames=async()=>(await fs.readdir(root)).filter(n=>n.startsWith('appraisaliq-zip-'));
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function bytes(dir){
  let total=0;
  for(const entry of await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;})){
    const p=join(dir,entry.name);
    if(entry.isDirectory())total+=await bytes(p);
    else if(entry.isFile())total+=(await fs.stat(p).catch(e=>{if(e.code==='ENOENT')return {size:0};throw e;})).size;
  }
  return total;
}
async function sample(){
  if(sampling)return;
  sampling=true;
  try{
    peakRss=Math.max(peakRss,process.memoryUsage().rss);
    const dirs=await workspaceNames();
    peakWorkspaces=Math.max(peakWorkspaces,dirs.length);
    peakWorkspaceBytes=Math.max(peakWorkspaceBytes,(await Promise.all(dirs.map(d=>bytes(join(root,d))))).reduce((a,b)=>a+b,0));
  }finally{sampling=false;}
}
try{
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  let reached=0;
  const gate=new Promise(r=>{release=r;});
  let hold=true;
  pool.query=async(sql,params)=>{
    if(hold&&/INSERT INTO analyses/.test(sql)){reached++;await gate;}
    return db.query(sql,params);
  };
  const users=[];
  for(let i=0;i<4;i++){
    const user=(await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",['capacity-'+i+'@example.test'])).rows[0];
    const account=(await db.query("INSERT INTO accounts(owner_id,plan,monthly_uploads_included) VALUES ($1,'team',10) RETURNING id",[user.id])).rows[0];
    await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,user.id]);
    users.push(user);
  }
  const xml=fileURLToPath(new URL('../test/fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url));
  execFileSync('python3',['-c',`import os,sys,zipfile
root,xml=sys.argv[1:]
payload=b'x'*(16*1024**2)
for n,count in [('single.zip',4),('nested.zip',2)]:
 with zipfile.ZipFile(os.path.join(root,n),'w',compression=zipfile.ZIP_STORED) as z:
  z.write(xml,'report.xml')
  z.writestr('report.pdf','%PDF-1.7')
  for i in range(count): z.writestr(f'Images/photo{i}.jpg',payload)
with zipfile.ZipFile(os.path.join(root,'bulk.zip'),'w',compression=zipfile.ZIP_STORED) as z:
 for i in range(2): z.write(os.path.join(root,'nested.zip'),f'report-{i}.zip')
`,inputs,xml]);
  const app=express();
  app.use('/api',bulkRouter,uadRouter);
  app.use((e,req,res,next)=>res.status(e.status||500).json({error:'Synthetic request failed.'}));
  server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  const base='http://127.0.0.1:'+server.address().port+'/api/';
  const baselineRss=process.memoryUsage().rss;
  timer=setInterval(()=>void sample().catch(()=>{}),50);
  async function upload(kind,index,file){
    const form=new FormData();
    form.append('file',await openAsBlob(join(inputs,file),{type:'application/zip'}),'same-name.zip');
    const start=performance.now();
    const response=await fetch(base+kind,{method:'POST',headers:{Authorization:'Bearer '+signToken(users[index])},body:form,signal:AbortSignal.timeout(90000)});
    return {status:response.status,data:await response.json(),elapsedMs:Math.round(performance.now()-start),retryAfter:response.headers.get('retry-after')};
  }
  const pending=[upload('uad',0,'single.zip'),upload('uad',1,'single.zip'),upload('bulk',2,'bulk.zip')];
  try{
    const deadline=Date.now()+45000;
    while(reached<4&&Date.now()<deadline)await pause(50);
    assert.equal(reached,4,'Expected two single and two nested analyses to reach persistence');
    await sample();
    const denied=await upload('uad',3,'nested.zip');
    assert.equal(denied.status,503,JSON.stringify(denied));
    assert.equal(denied.retryAfter,'15');
    assert.match(denied.data.error,/No upload allowance was consumed/);
    assert.equal((await workspaceNames()).length,3);
    assert.equal((await db.query('SELECT id FROM analyses')).rows.length,0);
  }finally{hold=false;release();}
  const results=await Promise.all(pending);
  for(const r of results)assert.equal(r.status,200,JSON.stringify(r));
  const bulk=results[2].data.results;
  assert.equal(bulk.length,2);
  assert.ok(bulk.every(x=>x.status==='done'));
  const rows=(await db.query('SELECT id,user_id,status,result_json FROM analyses')).rows;
  assert.equal(rows.length,4);
  const expected=new Map([[results[0].data.id,users[0].id],[results[1].data.id,users[1].id],...bulk.map(x=>[x.analysisId,users[2].id])]);
  for(const row of rows){
    assert.equal(row.user_id,expected.get(row.id));
    assert.equal(row.status,'done');
    assert.ok(row.result_json.salesComparison.comps.length>0);
  }
  for(let i=0;i<100&&(await workspaceNames()).length;i++)await pause(50);
  assert.deepEqual(await workspaceNames(),[]);
  const retried=await upload('uad',3,'nested.zip');
  assert.equal(retried.status,200);
  for(let i=0;i<100&&(await workspaceNames()).length;i++)await pause(50);
  assert.deepEqual(await workspaceNames(),[]);
  console.log(JSON.stringify({baselineRss,peakRss,peakWorkspaceBytes,peakWorkspaces,
    completed:rows.length,rejectedBeforeStorage:1,retrySucceeded:true,
    elapsedMs:results.map(r=>r.elapsedMs),scope:'one process, local HTTP and PGlite; synthetic ZIPs'},null,2));
}finally{
  release?.();
  clearInterval(timer);
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  pool.query=originalQuery;
  await pool.end();
  await db.close();
  if(previousTmp===undefined)delete process.env.TMPDIR;else process.env.TMPDIR=previousTmp;
  await fs.rm(root,{recursive:true,force:true});
}
