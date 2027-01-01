import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPdfTombstoneCompactionSweep, createReferenceTombstoneCompactionSweep, hasSafeTerminalReport } from '../src/pdfTombstoneCompaction.js';

const error={status:'error',hasResult:false,hasCompletion:true,hasError:true,hasScoreOrRecommendation:false};
const done={status:'done',hasResult:true,hasCompletion:true,hasError:false};
test('only consistent terminal SQL evidence authorizes compaction',()=>{
  assert.equal(hasSafeTerminalReport(error),true);
  assert.equal(hasSafeTerminalReport(done),true);
  for(const row of [null,{...error,status:'processing'},{...error,hasResult:true},
    {...error,hasScoreOrRecommendation:true},{...done,hasCompletion:false},{...done,hasError:true},{}]){
    assert.equal(hasSafeTerminalReport(row),false);
  }
});

test('compactor is bounded; checks small marker and terminal SQL before atomic compare-and-delete',async()=>{
  const ids=Array.from({length:25},()=>randomUUID());ids[0]='123';
  const looked=[], scripts=[], offsets=[];
  const redis={
    time:async()=>['2000000000','0'],
    zrangebyscore:async(...args)=>{offsets.push(args[5]);return ids.flatMap(id=>[id,'1999900000000']);},
    hget:async(id,field)=>{assert.equal(field,'pdfSourceExpired');return id.endsWith(ids[1])?'0':'1';},
    eval:async(script,count,...args)=>{
      assert.equal(count,15);
      assert.match(script,/tonumber\(score\) ~= tonumber\(ARGV\[2\]\)/);
      assert.match(script,/LPOS/);
      assert.equal(args[16],1999900000000);
      assert.equal(args[17],86400000);
      assert.deepEqual(JSON.parse(args[18]),{analysisId:args[15],sourceExpired:true});
      scripts.push(args[15]);return 1;
    }
  };
  const compact=createPdfTombstoneCompactionSweep(redis,async id=>{looked.push(id);return id===ids[2]?null:error;});
  assert.deepEqual(await compact(),{checked:25,compacted:22,busy:false});
  await compact();
  assert.deepEqual(offsets,[0,3]);
  assert.deepEqual(looked.slice(0,23),ids.slice(2));
  assert.deepEqual(scripts.slice(0,22),ids.slice(3));
});

test('SQL interruption or a concurrent Redis state change cannot authorize compaction',async()=>{
  const id=randomUUID();let fail=true,mutations=0;
  const redis={time:async()=>['2000000000','0'],zrangebyscore:async()=>[id,'1999900000000'],
    hget:async()=> '1',eval:async()=>{mutations++;return 0;}};
  const compact=createPdfTombstoneCompactionSweep(redis,async()=>{if(fail)throw new Error('offline');return error;});
  await assert.rejects(compact(),/offline/);
  assert.equal(mutations,0);
  fail=false;
  assert.deepEqual(await compact(),{checked:1,compacted:0,busy:false});
  assert.equal(mutations,1);
});


test('reference compaction requires aged exact finalization markers and durable SQL proof',async()=>{
  const ids=Array.from({length:5},()=>randomUUID()), ref=randomUUID();
  const old='1999900000000', fresh='1999999999999';
  const looked=[], mutated=[];
  const redis={time:async()=>['2000000000','0'],
    zrangebyscore:async()=>ids.flatMap(id=>[id,old]),
    hget:async(key,field)=>{
      const i=ids.indexOf(key.split(':').at(-1));
      if(field==='name')return i===0?'analyze':'analyze-reference';
      if(field==='pdfSourceExpired')return '1';
      if(field==='pdfSourceExpiredRef')return i===1?null:ref;
      if(field==='pdfSourceExpiredAt')return i===2?fresh:old;
      throw Error('Unexpected metadata read');
    },
    eval:async(script,count,...args)=>{
      assert.equal(count,16);
      assert.match(script,/pdfSourceExpiredRef/);
      assert.match(script,/pdfSourceExpiredAt/);
      assert.match(script,/pdfSourceExpiryClaim/);
      assert.equal(args[15],'bull:appraisal-analysis:private-source-expiry-claims');
      assert.deepEqual(args.slice(16),[ids[4],Number(old),86400000,JSON.stringify({analysisId:ids[4],sourceExpired:true}),'analyze-reference',ref,old,JSON.stringify({analysisId:ids[4],sourceRef:ref})]);
      mutated.push(args[16]);return 1;
    }};
  const compact=createReferenceTombstoneCompactionSweep(redis,async(id,sourceRef)=>{
    looked.push([id,sourceRef]);return id===ids[3]?null:error;
  });
  assert.deepEqual(await compact(),{checked:5,compacted:1,busy:false});
  assert.deepEqual(looked,[[ids[3],ref],[ids[4],ref]]);
  assert.deepEqual(mutated,[ids[4]]);
});
