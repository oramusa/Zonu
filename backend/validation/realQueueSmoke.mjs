// Opt-in, destructive-to-test-data-only smoke: fresh disposable local services.
// Intentionally does not accept DATABASE_URL/REDIS_URL from the environment.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import IORedis from 'ioredis';
import jwt from 'jsonwebtoken';

if (!process.argv.includes('--disposable-local-services')) {
  throw new Error('Requires --disposable-local-services and fresh dedicated local test services. See validation/README.md.');
}
const DATABASE_URL = 'postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
const REDIS_URL = 'redis://127.0.0.1:56379/15';
const PORT = '55555';
const secret = randomUUID() + randomUUID();
const dir = await mkdtemp(join(tmpdir(), 'appraisal-real-smoke-'));
const db = new pg.Client({connectionString: DATABASE_URL, connectionTimeoutMillis: 3000});
const redis = new IORedis(REDIS_URL, {lazyConnect:true, maxRetriesPerRequest:1, connectTimeout:3000, commandTimeout:3000, retryStrategy:()=>null});
redis.on('error', () => {});
let child;
async function eventually(action, predicate, ms=30000) {
  const deadline = Date.now()+ms;
  for (;;) {
    const result = await action();
    if (predicate(result)) return result;
    if (Date.now()>=deadline) throw new Error('Timed out waiting for expected smoke-test state.');
    await sleep(250);
  }
}
try {
  // Refuse to reuse an existing service on the dedicated API port.
  await new Promise((resolve,reject)=>{const probe=createServer();probe.once('error',reject);probe.listen(Number(PORT),'127.0.0.1',()=>probe.close(resolve));});
  await db.connect();
  await redis.connect();
  // Refuse to write anything to a non-empty database or Redis logical DB.
  const tables = await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'");
  assert.equal(tables.rowCount, 0, 'Refusing to use a non-empty test database');
  assert.equal(await redis.dbsize(), 0, 'Refusing to use a non-empty test Redis database');
  await db.query(await readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('real-queue-owner@example.test','unused') RETURNING *")).rows[0];
  const other = (await db.query("INSERT INTO users(email,password_hash) VALUES ('real-queue-other@example.test','unused') RETURNING *")).rows[0];
  const account = (await db.query('INSERT INTO accounts(owner_id,monthly_uploads_included) VALUES ($1,4) RETURNING id',[owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,owner.id]);
  const file = join(dir,'synthetic.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c','from test_parser import fixture; import sys; fixture(sys.argv[1])',file], {
    cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)), timeout:30000,
    env:{PATH:process.env.PATH, PYTHONDONTWRITEBYTECODE:'1'},
  });
  const pdf = await readFile(file);
  // Run the actual Express server and its real BullMQ worker with no provider,
  // billing or email credentials. Use a temporary cwd so dotenv cannot load
  // the developer's actual .env file.
  child = spawn(process.execPath,[fileURLToPath(new URL('../src/server.js',import.meta.url))],{
    cwd:dir, env:{PATH:process.env.PATH, HOME:dir, TMPDIR:dir, NODE_ENV:'test', DATABASE_URL, REDIS_URL, PORT,
      JWT_SECRET:secret, FRONTEND_URL:'http://127.0.0.1:'+PORT, QUEUE_CONCURRENCY:'2',
      LOCAL_PDF_PYTHON:process.env.LOCAL_PDF_PYTHON || 'python3', PYTHONDONTWRITEBYTECODE:'1'},
    stdio:'ignore',
  });
  const api='http://127.0.0.1:'+PORT;
  const headers=user=>({Authorization:'Bearer '+jwt.sign({sub:user.id,email:user.email,role:user.role,authVersion:user.auth_version,jti:randomUUID()},secret,{expiresIn:'5m'})});
  await eventually(async()=>{if(child.exitCode!==null)throw new Error('API exited');try{return await fetch(api+'/health',{signal:AbortSignal.timeout(1000)});}catch{return null;}},r=>r?.ok);
  // Wait for the production queue metadata on the fresh Redis service.
  await eventually(()=>redis.exists('bull:appraisal-analysis:meta'),Boolean);
  async function upload(bytes,name,user=owner) {
    const body=new FormData();body.append('file',new Blob([bytes],{type:'application/pdf'}),name);
    return fetch(api+'/api/analyze',{method:'POST',headers:headers(user),body,signal:AbortSignal.timeout(15000)});
  }
  const get=async id=>{const res=await fetch(api+'/api/analyze/'+id,{headers:headers(owner),signal:AbortSignal.timeout(5000)});assert.equal(res.status,200);return res.json();};
  assert.equal((await upload(pdf,'denied.pdf',other)).status,403);
  // Two simultaneous legitimate reports exercise actual Redis transport and
  // separate pg connections; no private files or hosted AI are involved.
  const responses=await Promise.all([upload(pdf,'one.pdf'),upload(pdf,'two.pdf')]);
  const ids=[];
  for (const response of responses) {assert.equal(response.status,200);ids.push((await response.json()).id);}
  const done=await Promise.all(ids.map(id=>eventually(()=>get(id),r=>r.status==='done',90000)));
  for(const row of done){assert.equal(row.result_json.extractionAudit.providerCalls,0);assert.equal(row.quality_score,null);assert.equal(row.result_json.salesComparison.appraisedValue,'305000');}
  assert.equal((await fetch(api+'/api/analyze/'+ids[0],{headers:headers(other)})).status,403);
  // BullMQ removes successful jobs and their raw PDF payloads.
  await eventually(()=>redis.keys('bull:appraisal-analysis:[0-9]*'),keys=>keys.length===0);
  const invalid=await upload(Buffer.from('%PDF-1.7\nInvalid PDF'),'invalid.pdf');
  assert.equal(invalid.status,200);
  const failedId=(await invalid.json()).id;
  const failed=await eventually(()=>get(failedId),r=>r.status==='error',90000);
  assert.equal(failed.result_json,null);
  assert.match(failed.error_message,/processing attempts/);
  await eventually(()=>redis.zcard('bull:appraisal-analysis:failed'),n=>n===1);
  const [failedJobId]=await redis.zrange('bull:appraisal-analysis:failed',0,-1);
  assert.equal(Number(await redis.hget('bull:appraisal-analysis:'+failedJobId,'atm')),3);
  // Verify that the worker removed temporary parser files even for failures.
  assert.equal((await readdir(dir)).filter(name=>name.startsWith('local-appraisal-')).length,0);
  console.log('PASS: real PostgreSQL + Redis + BullMQ, two concurrent uploads, owner isolation, successful-job removal and three failed attempts; zero hosted AI.');
} finally {
  if (child && child.exitCode===null) {
    child.kill('SIGTERM');
    const deadline=Date.now()+5000;
    while(child.exitCode===null && child.signalCode===null && Date.now()<deadline) await sleep(100);
    if(child.exitCode===null && child.signalCode===null) child.kill('SIGKILL');
  }
  redis.disconnect();
  await db.end().catch(()=>{});
  await rm(dir,{recursive:true,force:true});
}
