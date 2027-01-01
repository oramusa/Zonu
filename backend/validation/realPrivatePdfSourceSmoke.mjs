// Prototype only: independent durable Redis and private local source
// directory. No existing service URL, API, SQL database or customer PDF.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import IORedis from 'ioredis';
import { Queue, Worker } from 'bullmq';
import { createPrivatePdfSourceStore } from '../src/privatePdfSourceStore.js';
import { extractLocalPdf } from '../src/localPdf.js';

assert.deepEqual(process.argv.slice(2), ['--disposable-local-services']);
assert.equal(process.env.NODE_ENV, 'test');
const redisBin = process.env.APPRAISAL_TEST_REDIS_SERVER;
assert.ok(redisBin && isAbsolute(redisBin));
const directory = await mkdtemp(join(tmpdir(), 'appraisal-private-source-smoke-'));
const storageDir = join(directory, 'sources'), redisDir = join(directory, 'redis');
const binding = { analysisId: randomUUID(), ownerId: randomUUID() };
const port = await new Promise((resolve,reject) => {
  const s = createServer();s.once('error',reject);
  s.listen(0,'127.0.0.1',()=>{ const p=s.address().port;s.close(()=>resolve(p)); });
});
const connection = { host:'127.0.0.1',port,db:15,maxRetriesPerRequest:null };
const queueName = 'private-source-prototype';
let redisChild, redis, queue, worker;
async function eventual(check, accept, timeout=30000) {
  const until=Date.now()+timeout;
  while(Date.now()<until) {
    const value=await check();if(accept(value))return value;
    await sleep(100);
  }
  throw new Error('Disposable service state timeout.');
}
async function startRedis(fresh = false) {
  redisChild=spawn(redisBin,['--bind','127.0.0.1','--port',String(port),'--dir',redisDir,
    '--appendonly','yes','--appendfsync','always','--aof-use-rdb-preamble','no','--save',''],{
    cwd:directory, env:{ PATH:process.env.PATH,LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH||'',HOME:directory },stdio:'ignore',
  });
  redisChild.on('error',()=>{});
  redis=await eventual(async()=>{
    assert.equal(redisChild.exitCode,null);
    const client=new IORedis({...connection,lazyConnect:true,maxRetriesPerRequest:1,connectTimeout:500,retryStrategy:()=>null});
    client.on('error',()=>{});
    try { await client.connect();return client; } catch { client.disconnect();return null; }
  },Boolean);
  assert.match(await redis.info('server'),new RegExp('process_id:'+redisChild.pid+'\\r?\\n'));
  if(fresh) assert.equal(await redis.dbsize(),0);
  queue=new Queue(queueName,{connection:redis});
  await queue.waitUntilReady();
}
async function stopRedis(signal) {
  await queue?.close();queue=undefined;
  redis?.disconnect();redis=undefined;
  if(redisChild?.pid && redisChild.exitCode===null && redisChild.signalCode===null) {
    redisChild.kill(signal);
    await eventual(()=>redisChild.exitCode!==null || redisChild.signalCode!==null, Boolean,10000);
  }
}
async function aofContains(needle) {
  const aof=join(redisDir,'appendonlydir');
  for(const name of await readdir(aof)) {
    if(name.endsWith('.aof') && (await readFile(join(aof,name))).includes(needle))return true;
  }
  return false;
}
try {
  await mkdir(storageDir,{mode:0o700});await mkdir(redisDir,{mode:0o700});
  const sample=join(directory,'synthetic.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c','from test_parser import fixture; import sys; fixture(sys.argv[1])',sample],
    {cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{PATH:process.env.PATH,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
  const bytes=await readFile(sample);
  let store=await createPrivatePdfSourceStore(storageDir);
  const sourceRef=await store.put(bytes,binding);
  await startRedis(true);
  await queue.add('reference-only',{analysisId:binding.analysisId,sourceRef},{
    jobId:binding.analysisId,attempts:2,backoff:{type:'fixed',delay:300},removeOnComplete:true,
  });
  assert.equal(await aofContains(Buffer.from(sourceRef)),true);
  assert.equal(await aofContains(bytes),false);
  assert.equal(await aofContains(Buffer.from(bytes.toString('base64'))),false);
  await stopRedis('SIGKILL');
  store=await createPrivatePdfSourceStore(storageDir);
  await startRedis();
  assert.equal(await queue.getJobState(binding.analysisId),'waiting');
  const persisted=await queue.getJob(binding.analysisId);
  assert.deepEqual(persisted.data,{analysisId:binding.analysisId,sourceRef});
  let attempts=0, completedResult;
  worker=new Worker(queueName,async job=>{
    assert.equal(job.data.analysisId,binding.analysisId);
    const original=await store.read(job.data.sourceRef,binding);
    assert.deepEqual(original,bytes);
    if(++attempts===1) throw new Error('Synthetic retry probe.');
    const parsed=await extractLocalPdf(original.toString('base64'));
    assert.equal(parsed.extractionAudit.providerCalls,0);
    assert.equal(parsed.salesComparison.appraisedValue,'305000');
    // No source content returned to Redis.
    completedResult={value:parsed.salesComparison.appraisedValue,providerCalls:0};
  },{connection});
  worker.on('error',()=>{});
  await eventual(()=>completedResult,Boolean,60000);
  await eventual(()=>queue.getJobState(binding.analysisId),v=>v==='unknown');
  assert.equal(attempts,2);
  assert.equal(await aofContains(Buffer.from(sourceRef)),true);
  assert.equal(await aofContains(bytes),false);
  assert.equal(await aofContains(Buffer.from(bytes.toString('base64'))),false);
  assert.equal(await store.remove(sourceRef,binding),true);
  assert.deepEqual(await readdir(storageDir),[]);
  console.log('PASS: reference-only job survived hard Redis restart and a real BullMQ retry; local parser returned expected value with zero hosted AI calls. Exact raw and base64 source bytes absent from disposable plain AOF, opaque reference present; private file removed after completion.');
} finally {
  await worker?.close();
  await stopRedis('SIGTERM');
  await rm(directory,{recursive:true,force:true});
}
