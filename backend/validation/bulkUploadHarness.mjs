import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { mock } from 'node:test';

// Use an isolated temporary root, real router, auth and SQL; no hosted services.
const root = await fs.mkdtemp(join(tmpdir(), 'bulk-boundary-'));
const previousTmp = process.env.TMPDIR;
process.env.TMPDIR = root;
const inputs = await fs.mkdtemp(join(root, 'fixtures-'));
let providerCalls = 0;
mock.module('@anthropic-ai/sdk', { defaultExport: class Anthropic {
  constructor() { providerCalls++; throw new Error('Hosted AI forbidden'); }
} });
const {config} = await import('../src/config.js');
config.jwtSecret = 'synthetic-bulk-boundary-test-only';
// Exercise the production logic at small synthetic byte limits.
config.maxBulkZipSizeMb = 0.25;
config.maxUadZipSizeMb = 0.0625;
config.maxBulkExpandedSizeMb = 0.2;
const {pool} = await import('../src/db.js');
const {signToken} = await import('../src/auth.js');
const {bulkRouter} = await import('../src/routes/bulk.js');
const {requireTrustedOrigin} = await import('../src/sessionCookie.js');
const db = new PGlite();
const originalQuery = pool.query;
let server, revokeAfterLookup=null, lookupCount=0, failInsert=false, downgradeAfterLookup=false, failSave=false, inspectWorkspace=false, inspectedFiles=0;
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = async (sql, params) => {
    if(inspectWorkspace && /INSERT INTO analyses/.test(sql)){
      const dirs=(await fs.readdir(root)).filter(name=>name!==inputs.split('/').at(-1));
      assert.equal(dirs.length,1);assert.match(dirs[0],/^appraisaliq-zip-/);
      async function inspect(dir){
        assert.equal((await fs.lstat(dir)).mode&0o777,0o700);
        for(const entry of await fs.readdir(dir,{withFileTypes:true})){
          const name=join(dir,entry.name);
          if(entry.isDirectory())await inspect(name);
          else {assert.ok(entry.isFile());assert.equal((await fs.lstat(name)).mode&0o777,0o600);inspectedFiles++;}
        }
      }
      const workspace=join(root,dirs[0]);
      const children=await fs.readdir(workspace);
      assert.ok(children.some(name=>name.startsWith('bulk_')));
      assert.ok(children.some(name=>name.startsWith('uad_')));
      await inspect(workspace);
    }

    if(failInsert && /INSERT INTO analyses/.test(sql)) throw new Error('Synthetic SQL error /tmp/PRIVATE_MARKER');
    if(failSave && /SET status = 'done', result_json/.test(sql)) {
      const row=(await db.query('SELECT file_name FROM analyses WHERE id=$1',[params[0]])).rows[0];
      if(row?.file_name==='failure.zip') throw new Error('Synthetic SQL save failure /tmp/PRIVATE_MARKER');
    }
    const result=await db.query(sql,params);
    if(downgradeAfterLookup && /FROM account_members am/.test(sql)) {
      downgradeAfterLookup=false;
      await db.query("UPDATE accounts SET plan='individual' WHERE owner_id=$1",[params[0]]);
    }
    if(revokeAfterLookup && /FROM account_members am/.test(sql) && ++lookupCount===revokeAfterLookup) {
      await db.query('DELETE FROM account_members WHERE user_id=$1',[params[0]]);
    }
    return result;
  };
  async function account(email, plan) {
    const user = (await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",[email])).rows[0];
    const {id} = (await db.query('INSERT INTO accounts(owner_id,plan,credits_balance_cents,monthly_uploads_included) VALUES ($1,$2,1500,6) RETURNING id',[user.id,plan])).rows[0];
    await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[id,user.id]);
    return user;
  }
  const alice = await account('bulk-a@example.test','team');
  const bob = await account('bulk-b@example.test','team');
  const individual = await account('bulk-c@example.test','individual');
  const orphan = (await db.query("INSERT INTO users(email,password_hash) VALUES ('bulk-orphan@example.test','unused') RETURNING *")).rows[0];
  const fixture = fileURLToPath(new URL('../test/fixtures/uad36/bulk_uad_subzips.zip',import.meta.url));
  execFileSync('python3',['-c',`import zipfile,sys,os
root,fixture = sys.argv[1:]
pdf=b'%PDF-1.7\\nsynthetic fixture'
with zipfile.ZipFile(fixture) as src:
 for filename,source in [('a.zip','SF1.zip'),('b.zip','Condo1.zip'),('mixed.zip','SF1.zip')]:
  with zipfile.ZipFile(os.path.join(root,filename),'w') as out:
   out.writestr('report.zip',src.read(source))
   if filename=='mixed.zip': out.writestr('report.pdf',pdf)
 with zipfile.ZipFile(os.path.join(root,'two.zip'),'w') as out:
  out.writestr('failure.zip',src.read('SF1.zip'))
  out.writestr('success.zip',src.read('Condo1.zip'))
with zipfile.ZipFile(os.path.join(root,'pdf.zip'),'w') as out: out.writestr('report.pdf',pdf)
with zipfile.ZipFile(os.path.join(root,'empty.zip'),'w') as out: out.writestr('readme.txt','unsupported')
with zipfile.ZipFile(os.path.join(root,'unsafe.zip'),'w') as out: out.writestr('../escape.zip','synthetic')
with zipfile.ZipFile(os.path.join(root,'large-nested.zip'),'w',compression=zipfile.ZIP_DEFLATED) as out: out.writestr('report.zip',b'PK'+b'x'*65536)
with zipfile.ZipFile(os.path.join(root,'large-total.zip'),'w',compression=zipfile.ZIP_DEFLATED) as out:
 for i in range(4): out.writestr(f'{i}.zip',b'PK'+b'x'*60000)

`,inputs,fixture]);
  const app = express();
  app.use('/api', requireTrustedOrigin);
  app.use('/api',bulkRouter);
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.status?err.message:'Upload failed'}));
  server = await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.frontendUrl = 'http://127.0.0.1:' + server.address().port;
  const url = config.frontendUrl+'/api/bulk';
  const pdf = Buffer.from('%PDF-1.7\nsynthetic fixture');
  const zip = filename => fs.readFile(join(inputs,filename));
  const oneZip = async (filename) => [['file',await zip(filename),filename]];
  async function upload(user,parts) {
    const body=new FormData();
    for(const [field,bytes,name] of parts) body.append(field,new Blob([bytes]),name);
    const res=await fetch(url,{method:'POST',headers:user?{Authorization:'Bearer '+signToken(user)}:{},body});
    return {status:res.status,body:await res.json()};
  }
  const raw = ['files',pdf,'synthetic.pdf'];
  assert.equal((await upload(null,[raw])).status,401);
  assert.equal((await upload(individual,await oneZip('a.zip'))).status,403);
  assert.deepEqual(await upload(orphan,[['unexpected',pdf,'synthetic.pdf']]),{status:403,body:{error:'Account required'}});
  for(const parts of [[raw],await oneZip('pdf.zip'),[...await oneZip('a.zip'),raw]]) {
    const result=await upload(alice,parts);
    assert.equal(result.status,503);
    assert.match(result.body.error,/Single Upload or Batch Mode.*Hosted AI is disabled/);
  }
  assert.equal((await upload(alice,await oneZip('empty.zip'))).status,400);
  assert.equal((await upload(alice,[['file',pdf,'not-a-zip.zip']])).status,400);
  assert.equal((await upload(alice,await oneZip('mixed.zip'))).status,400);
  assert.match((await upload(alice,await oneZip('unsafe.zip'))).body.error,/unsafe or duplicate/);
  assert.equal((await upload(alice,[['file',Buffer.alloc(262145),'oversized.zip']])).status,413);
  for (const file of ['large-nested.zip','large-total.zip']) {
    const rejected=await upload(alice,await oneZip(file));
    assert.equal(rejected.status,413,JSON.stringify(rejected));
    assert.match(rejected.body.error,/ZIP exceeds extraction size limit/);
  }
  assert.equal((await upload(alice,[...await oneZip('a.zip'),...await oneZip('b.zip')])).status,400);
  // Rejected multipart and expanded-size requests leave no analysis rows.
  for (let i=0;i<50 && (await fs.readdir(root)).length!==1;i++) await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(await fs.readdir(root),[inputs.split('/').at(-1)]);

  assert.equal((await db.query('SELECT id FROM analyses')).rows.length,0);
  assert.equal((await db.query('SELECT id FROM bulk_jobs')).rows.length,0);
  const aliceAccount=(await db.query('SELECT id FROM accounts WHERE owner_id=$1',[alice.id])).rows[0];
  for(const stage of [1,2,3,4]) {
    revokeAfterLookup=stage;lookupCount=0;
    try {
      const denied=await upload(alice,await oneZip('a.zip'));
      if(stage<=2) {assert.equal(denied.status,403,JSON.stringify(denied));assert.match(denied.body.error,/Upload account changed/);}
      else {assert.equal(denied.status,200,JSON.stringify(denied));assert.equal(denied.body.results[0].status,'error');assert.match(denied.body.results[0].error,/Upload account changed/);}
    } finally {
      revokeAfterLookup=null;
      await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[aliceAccount.id,alice.id]);
    }
    assert.equal((await db.query('SELECT id FROM analyses')).rows.length,0);
  }
  downgradeAfterLookup=true;
  try { assert.equal((await upload(alice,await oneZip('a.zip'))).status,403); }
  finally { downgradeAfterLookup=false;await db.query("UPDATE accounts SET plan='team' WHERE id=$1",[aliceAccount.id]); }
  failInsert=true;
  try {
    const failed=await upload(alice,await oneZip('a.zip'));
    assert.equal(failed.status,200);assert.equal(failed.body.results[0].status,'error');
    assert.doesNotMatch(JSON.stringify(failed),/PRIVATE_MARKER|Synthetic SQL error/);
  } finally { failInsert=false; }
  for (let i=0;i<50 && (await fs.readdir(root)).length!==1;i++) await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(await fs.readdir(root),[inputs.split('/').at(-1)]);
  inspectWorkspace=true;
  try {
    const inspected=await upload(alice,await oneZip('a.zip'));
    assert.equal(inspected.status,200,JSON.stringify(inspected));
    assert.equal(inspected.body.results[0].status,'done');
    assert.ok(inspectedFiles>=3);
  } finally {inspectWorkspace=false;}
  for(let i=0;i<50&&(await fs.readdir(root)).length!==1;i++)await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(await fs.readdir(root),[inputs.split('/').at(-1)]);
  // Same nested filename in simultaneous uploads; distinct payloads and owners.
  const [a,b]=await Promise.all([upload(alice,await oneZip('a.zip')),upload(bob,await oneZip('b.zip'))]);
  for(const response of [a,b]) {
    assert.equal(response.status,200,JSON.stringify(response));
    assert.equal(response.body.mode,'uad-subzips');
    assert.equal(response.body.results.length,1);
    assert.equal(response.body.results[0].status,'done',JSON.stringify(response));
    assert.equal(response.body.results[0].fileName,'report.zip');
  }
  const ids=[a.body.results[0].analysisId,b.body.results[0].analysisId];
  assert.notEqual(ids[0],ids[1]);
  const rows=await Promise.all(ids.map(id=>db.query('SELECT user_id,status,result_json FROM analyses WHERE id=$1',[id])));
  assert.equal(rows[0].rows[0].user_id,alice.id);
  assert.equal(rows[1].rows[0].user_id,bob.id);
  assert.notDeepEqual(rows[0].rows[0].result_json.salesComparison,rows[1].rows[0].result_json.salesComparison);
  // Route acknowledgement now follows cleanup, so the next request
  // can immediately use the released capacity.
  assert.deepEqual(await fs.readdir(root),[inputs.split('/').at(-1)]);
  // A failed save in one nested item cannot leak internal details, fabricate
  // an analysis, abort the other item, or remove its source prematurely.
  failSave=true;
  try {
    const mixedResult=await upload(alice,await oneZip('two.zip'));
    assert.equal(mixedResult.status,200,JSON.stringify(mixedResult));
    const failed=mixedResult.body.results.find(item=>item.fileName==='failure.zip');
    const succeeded=mixedResult.body.results.find(item=>item.fileName==='success.zip');
    assert.equal(failed.status,'error');assert.equal(succeeded.status,'done');
    assert.doesNotMatch(JSON.stringify(mixedResult),/PRIVATE_MARKER|Synthetic SQL save failure/);
    const saved=(await db.query("SELECT status,result_json,error_message FROM analyses WHERE user_id=$1 AND file_name='failure.zip'",[alice.id])).rows[0];
    assert.equal(saved.status,'error');assert.equal(saved.result_json,null);assert.doesNotMatch(saved.error_message,/PRIVATE_MARKER/);
    assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[succeeded.analysisId])).rows[0].status,'done');
  } finally {failSave=false;}
  assert.deepEqual((await db.query('SELECT credits_balance_cents,monthly_uploads_used FROM accounts ORDER BY id')).rows,[alice,bob,individual].map(()=>({credits_balance_cents:1500,monthly_uploads_used:0})));
  assert.equal(providerCalls,0);
  for (let i=0;i<30 && (await fs.readdir(root)).length!==1;i++) await new Promise(r=>setTimeout(r,50));
  assert.deepEqual(await fs.readdir(root),[inputs.split('/').at(-1)]);
  console.log('Bulk boundary: isolated simultaneous UAD uploads, rejected PDF/mixed/oversized requests, unchanged credits, no hosted AI, temporary files removed.');
} finally {
  if(server) await new Promise(resolve=>server.close(resolve));
  pool.query=originalQuery;
  await pool.end();
  await db.close();
  if(previousTmp===undefined) delete process.env.TMPDIR; else process.env.TMPDIR=previousTmp;
  await fs.rm(root,{recursive:true,force:true});
}
