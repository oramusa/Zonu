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
let server;
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = (sql, params) => db.query(sql, params);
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
with zipfile.ZipFile(os.path.join(root,'pdf.zip'),'w') as out: out.writestr('report.pdf',pdf)
with zipfile.ZipFile(os.path.join(root,'empty.zip'),'w') as out: out.writestr('readme.txt','unsupported')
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
  assert.equal((await upload(alice,await oneZip('mixed.zip'))).status,400);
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
