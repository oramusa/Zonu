import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertPdfSourceAvailable, createPdfSourceExpirySweep, PDF_QUEUE_RETENTION_OPTIONS } from '../src/pdfSourceExpiry.js';

test('source expiry has a bounded rotation, skips legacy IDs and never reads payloads', async () => {
  const ids=Array.from({length:26},()=>randomUUID()); ids[0]='123';
  const calls=[], replacements=[];
  const redis={
    time:async()=>['2000000000','0'],
    zrangebyscore:async (...args)=>{calls.push(args);return ids.slice(args[4],args[4]+args[5]);},
    eval:async (script,count,...args)=>{
      assert.equal(count,3);
      assert.match(script,/ZSCORE/);
      assert.match(script,/finishedOn/);
      assert.match(script,/EXISTS/);
      assert.doesNotMatch(script,/HGET[^\n]*'data'/);
      assert.equal(args[4],86400000);
      replacements.push(JSON.parse(args[5]));
      return 1;
    },
  };
  const sweep=createPdfSourceExpirySweep(redis);
  assert.deepEqual(await sweep(),{checked:25,expired:24,busy:false});
  assert.deepEqual(await sweep(),{checked:1,expired:1,busy:false});
  await sweep();
  assert.deepEqual(calls.map(x=>x.slice(3)),[['LIMIT',0,25],['LIMIT',25,25],['LIMIT',0,25]]);
  assert.deepEqual(replacements.slice(0,25),ids.slice(1).map(analysisId=>({analysisId,sourceExpired:true})));
  assert.equal(PDF_QUEUE_RETENTION_OPTIONS.removeOnComplete,true);
  assert.equal(PDF_QUEUE_RETENTION_OPTIONS.removeOnFail,false);
});

test('overlapping expiry scans are skipped; failed scan does not advance its cursor', async ()=>{
  let release,fail=true;
  const gate=new Promise(r=>{release=r;});
  const redis={time:async()=>{await gate;if(fail)throw new Error('offline');return ['2000000000','0'];},zrangebyscore:async(...args)=>{assert.equal(args[4],0);return[];}};
  const sweep=createPdfSourceExpirySweep(redis);
  const first=sweep();
  assert.deepEqual(await sweep(),{checked:0,expired:0,busy:true});
  release();
  await assert.rejects(first,/offline/);
  fail=false;
  assert.deepEqual(await sweep(),{checked:0,expired:0,busy:false});
});

test('an expired source is unrecoverable before a processor can touch report state', () => {
  assert.throws(() => assertPdfSourceAvailable({data:{sourceExpired:true}}),
    error => error.name === 'UnrecoverableError' && /source has expired/.test(error.message));
  assert.doesNotThrow(() => assertPdfSourceAvailable({data:{base64Pdf:'synthetic'}}));
});
