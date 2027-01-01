import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import express from 'express';
import unzipper from 'unzipper';
import { PGlite } from '@electric-sql/pglite';

// Exercise the real multipart middleware, route and database calls against
// isolated fixtures and SQL. Never contact Railway, Redis, Stripe or AI.
let root, db, server, base, pool, owner, orphan, individual, zip, signToken;
let originalQuery, originalConnect;
const previousTmp = process.env.TMPDIR;
let injectedFailure = null, revokeAfterLookup = null, lookupCount = 0, inspectWorkspace=false, inspectedFiles=0;

before(async () => {
  root = await fs.mkdtemp(join(tmpdir(),'uad-upload-boundary-'));
  process.env.TMPDIR = root; // configure before importing Multer route
  const {config} = await import('../src/config.js');
  config.jwtSecret = 'synthetic-uad-boundary-only';
  config.maxUadZipSizeMb = 0.0625;
  config.maxUadEntrySizeMb = 0.5;
  config.maxUadExpandedSizeMb = 0.75;
  config.maxUadXmlSizeMb = 0.25;
  ({pool} = await import('../src/db.js'));
  ({signToken} = await import('../src/auth.js'));
  const {uadRouter} = await import('../src/routes/uad.js');
  const {requireTrustedOrigin} = await import('../src/sessionCookie.js');
  originalQuery = pool.query;
  originalConnect = pool.connect;
  db = new PGlite();
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  pool.query = async (sql, params) => {
    if(inspectWorkspace && /INSERT INTO analyses/.test(sql)){
      const dirs=await fs.readdir(root);
      assert.equal(dirs.length,1);
      assert.match(dirs[0],/^appraisaliq-zip-/);
      async function inspect(dir){
        assert.equal((await fs.lstat(dir)).mode&0o777,0o700);
        for(const entry of await fs.readdir(dir,{withFileTypes:true})){
          const name=join(dir,entry.name);
          if(entry.isDirectory())await inspect(name);
          else {assert.ok(entry.isFile());assert.equal((await fs.lstat(name)).mode&0o777,0o600);inspectedFiles++;}
        }
      }
      await inspect(join(root,dirs[0]));
    }

    if (injectedFailure === 'account' && /FROM account_members am/.test(sql)) throw new Error('Synthetic account lookup failure');
    if (injectedFailure === 'insert' && /INSERT INTO analyses/.test(sql)) throw new Error('Synthetic insert failure /tmp/PRIVATE_MARKER');
    const result=await db.query(sql,params);
    if (revokeAfterLookup && /FROM account_members am/.test(sql) && ++lookupCount === revokeAfterLookup) {
      await db.query('DELETE FROM account_members WHERE user_id=$1',[params[0]]);
    }
    return result;
  };
  pool.connect = async () => {
    if (injectedFailure === 'capacity') throw new Error('Synthetic database connection failure');
    return {query:(sql,params)=>db.query(sql,params),release(){}};
  };
  async function user(email, plan) {
    const u = (await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",[email])).rows[0];
    if (plan) {
      const account = (await db.query('INSERT INTO accounts(owner_id,plan,monthly_uploads_included) VALUES ($1,$2,6) RETURNING id',[u.id,plan])).rows[0];
      await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,u.id]);
    }
    return u;
  }
  owner = await user('uad-team@example.test','team');
  individual = await user('uad-individual@example.test','individual');
  orphan = await user('uad-orphan@example.test');
  const archive = await unzipper.Open.file(fileURLToPath(new URL('fixtures/uad36/bulk_uad_subzips.zip',import.meta.url)));
  zip = await archive.files.find(entry=>entry.path==='SF1.zip').buffer();
  const app = express();
  app.use('/api',requireTrustedOrigin,uadRouter);
  app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.status?err.message:'Upload failed'}));
  server = await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.frontendUrl = 'http://127.0.0.1:'+server.address().port;
  base = config.frontendUrl+'/api/uad';
});

after(async () => {
  if(server) await new Promise(resolve=>server.close(resolve));
  if(pool) {pool.query=originalQuery;pool.connect=originalConnect;await pool.end();}
  if(db) await db.close();
  if(previousTmp===undefined) delete process.env.TMPDIR; else process.env.TMPDIR=previousTmp;
  if(root) await fs.rm(root,{recursive:true,force:true});
});

async function upload(user, {bytes=zip, field='file', context='{}', contextField='policyContext'}={}) {
  const body = new FormData();
  body.append(field,new Blob([bytes]),'synthetic.zip');
  body.append(contextField,context);
  const response=await fetch(base,{method:'POST',headers:user?{Authorization:'Bearer '+signToken(user)}:{},body});
  return {status:response.status,data:await response.json()};
}

async function expectClean() {
  for (let i=0;i<50 && (await fs.readdir(root)).length;i++) await new Promise(resolve=>setTimeout(resolve,20));
  assert.deepEqual(await fs.readdir(root),[]);
}

async function countAnalyses() {
  return (await db.query('SELECT count(*)::int AS n FROM analyses')).rows[0].n;
}

test('single UAD rejects missing auth and account membership before multipart handling', async () => {
  // Unexpected field would otherwise make Multer reject, proving the account
  // gate runs ahead of multipart parsing rather than after it has written.
  assert.equal((await upload(null,{field:'unexpected'})).status,401);
  assert.deepEqual(await upload(orphan,{field:'unexpected'}),{status:403,data:{error:'Account required'}});
  assert.equal(await countAnalyses(),0);
  await expectClean();
});

test('single UAD cleans invalid context, invalid signature and broken archive', async () => {
  assert.equal((await upload(owner,{context:'{bad'})).status,400);
  assert.equal((await upload(owner,{contextField:'unexpected'})).status,400);
  assert.equal((await upload(owner,{contextField:'policyContext[gse]',context:'fannieMae'})).status,400);
  await expectClean();
  assert.equal((await upload(owner,{bytes:Buffer.from('%PDF-1.7')})).status,400);
  await expectClean();
  assert.equal((await upload(owner,{bytes:Buffer.from([0x50,0x4b,0x03,0x04,0xff])})).status,500);
  await expectClean();
  const unsafe=execFileSync('python3',['-c',`import io,zipfile,sys
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w') as z: z.writestr('../escape.xml','synthetic')
sys.stdout.buffer.write(buf.getvalue())`]);
  const rejected=await upload(owner,{bytes:unsafe});
  assert.equal(rejected.status,400);assert.match(rejected.data.error,/unsafe or duplicate/);
  await expectClean();
  assert.equal(await countAnalyses(),0);
});

test('single UAD bounds multipart bytes, expanded entries, aggregate bytes and XML parsing', async () => {
  const beforeCount=await countAnalyses();
  assert.equal((await upload(owner,{bytes:Buffer.alloc(65537)})).status,413);
  await expectClean();
  assert.equal((await upload(owner,{context:'x'.repeat(65537)})).status,400);
  await expectClean();
  const archives = [
    ['entry', [['report.xml', 524289]]],
    ['total', [['a.jpg', 420000],['b.jpg', 420000]]],
    ['xml', [['report.xml', 262145]]],
  ];
  for (const [type,entries] of archives) {
    const bytes=execFileSync('python3',['-c',`import io,json,sys,zipfile
buf=io.BytesIO()
with zipfile.ZipFile(buf,'w',compression=zipfile.ZIP_DEFLATED) as z:
 for name,size in json.loads(sys.argv[1]): z.writestr(name,b'x'*size)
sys.stdout.buffer.write(buf.getvalue())`,JSON.stringify(entries)]);
    const denied=await upload(owner,{bytes});
    assert.equal(denied.status,413,JSON.stringify(denied));
    assert.match(denied.data.error,type==='xml'?/XML exceeds/:/ZIP exceeds/);
    await expectClean();
  }
  assert.equal(await countAnalyses(),beforeCount);
});

test('single UAD cleans failed account lookup, capacity connection and analysis insert', async () => {
  for (const [failure,user] of [['account',owner],['capacity',individual],['insert',owner]]) {
    injectedFailure=failure;
    try { const result=await upload(user); assert.equal(result.status,500); assert.doesNotMatch(JSON.stringify(result),/PRIVATE_MARKER|Synthetic insert failure/); }
    finally { injectedFailure=null; }
    await expectClean();
    assert.equal(await countAnalyses(),0);
  }
  assert.deepEqual((await db.query('SELECT monthly_uploads_used FROM accounts ORDER BY id')).rows,[{monthly_uploads_used:0},{monthly_uploads_used:0}]);
});

test('single UAD revalidates membership after upload and immediately before result creation', async () => {
  const ownerAccount=(await db.query('SELECT id FROM accounts WHERE owner_id=$1',[owner.id])).rows[0];
  for (const stage of [1,2]) {
    revokeAfterLookup=stage;lookupCount=0;
    try {
      const result=await upload(owner);
      assert.equal(result.status,403,JSON.stringify(result));
      assert.match(result.data.error,/Upload account changed/);
    } finally {
      revokeAfterLookup=null;
      await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[ownerAccount.id,owner.id]);
    }
    assert.equal(await countAnalyses(),0);
    await expectClean();
  }
});

test('single UAD still saves a deterministic result and clears private source files', async () => {
  inspectWorkspace=true;
  let response;
  try{response=await upload(owner);}finally{inspectWorkspace=false;}
  assert.ok(inspectedFiles>=2);
  assert.equal(response.status,200,JSON.stringify(response));
  const row=(await db.query('SELECT user_id,status,result_json FROM analyses WHERE id=$1',[response.data.id])).rows[0];
  assert.equal(row.user_id,owner.id);
  assert.equal(row.status,'done');
  assert.equal(row.result_json.analysisAudit.extraction.method,'deterministic-xml');
  await expectClean();
});

test('single UAD preserves existing Individual allowance and cleans capacity rejection', async () => {
  const response=await upload(individual);
  assert.equal(response.status,200,JSON.stringify(response));
  const account=(await db.query('SELECT id,monthly_uploads_used,credits_balance_cents FROM accounts WHERE owner_id=$1',[individual.id])).rows[0];
  assert.equal(account.monthly_uploads_used,1);
  assert.equal(account.credits_balance_cents,0);
  await expectClean();
  const beforeCount=await countAnalyses();
  await db.query('UPDATE accounts SET monthly_uploads_used=monthly_uploads_included WHERE id=$1',[account.id]);
  const denied=await upload(individual);
  assert.equal(denied.status,402);
  assert.equal(denied.data.error,'insufficient_upload_capacity');
  assert.equal(await countAnalyses(),beforeCount);
  await expectClean();
});
