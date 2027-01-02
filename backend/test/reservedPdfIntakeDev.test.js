import test from 'node:test';
import assert from 'node:assert/strict';
import {submitReservedPdfDev} from '../src/reservedPdfIntakeDev.js';

const neverDb={connect(){assert.fail('Invalid input must not reach the database');}};
const bytes=Buffer.from('%PDF-1.7\n');
test('reserved PDF admission rejects invalid and oversized input before any hold',async()=>{
  for(const invalid of [undefined,'PDF',Buffer.from('not a PDF'),Buffer.alloc(15*1024**2+1)])
    assert.deepEqual(await submitReservedPdfDev(neverDb,{bytes:invalid}),{status:'rejected',reason:'invalid_pdf'});
});
test('reserved PDF admission rejects client-controlled queue and risk options',async()=>{
  await assert.rejects(submitReservedPdfDev(neverDb,{bytes,riskThresholds:{}}),/Invalid PDF upload input/);
  await assert.rejects(submitReservedPdfDev(neverDb,{bytes,sourceRef:'untrusted'}),/Invalid PDF upload input/);
  await assert.rejects(submitReservedPdfDev(neverDb,{bytes}),/adapters are unavailable/);
});
test('reserved PDF admission cannot run in production',async()=>{
  const prev=process.env.NODE_ENV;
  try{
    process.env.NODE_ENV='production';
    await assert.rejects(submitReservedPdfDev(neverDb,{bytes}),/development-only/);
  }finally{if(prev===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=prev;}
});
