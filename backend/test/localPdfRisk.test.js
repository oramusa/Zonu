import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateLocalComparableFields} from '../src/localPdfRisk.js';

function fixture() {
  return {
    extractionAudit:{evidence:{issues:[]}},
    _scoreDetail:{subjectValues:{grossLivingArea:'1000',actualAge:'0',qualityOfConstruction:'Q3',condition:'C3'}},
    salesComparison:{comps:[{compNumber:1,grossLivingArea:'1180',actualAge:'10',qualityOfConstruction:'Q2',condition:'C3',salePrice:'100000',netAdjustment:'-18000',adjustedValue:'82000',grossAdjustmentPct:'18'}]}
  };
}
const flag=(r,key)=>r.flags.find(f=>f.fieldKey===key);
test('standard thresholds classify negative net adjustment by magnitude',()=>{
  const r=evaluateLocalComparableFields(fixture());
  assert.equal(flag(r,'netAdjustmentPct').severity,'red');
  assert.equal(flag(r,'netAdjustmentPct').points,15);
  assert.equal(r.score,null);
  assert.equal(r.compScores[0].score,null);
  assert.equal(r.recommendation,'review');
});
test('custom net thresholds change severity without changing data',()=>{
  const input=fixture(), before=JSON.stringify(input);
  const r=evaluateLocalComparableFields(input,{netAdjustmentPct:{minor:10,major:20}});
  assert.equal(flag(r,'netAdjustmentPct').severity,'yellow');
  assert.equal(flag(r,'netAdjustmentPct').points,6);
  assert.equal(r.riskProfile.thresholds.netAdjustmentPct.major,20);
  assert.equal(flag(evaluateLocalComparableFields(input,{netAdjustmentPct:{minor:20,major:25}}),'netAdjustmentPct'),undefined);
  assert.equal(JSON.stringify(input),before);
});
test('GLA, age zero and ordinal comparisons respect custom thresholds',()=>{
  const r=evaluateLocalComparableFields(fixture());
  assert.equal(flag(r,'grossLivingArea').severity,'yellow');
  assert.equal(flag(r,'actualAge').severity,'red');
  assert.equal(flag(r,'interiorQuality').severity,'yellow');
  const custom=evaluateLocalComparableFields(fixture(),{grossLivingArea:{minor:5,major:10},actualAge:{minor:11,major:20},quality:{minor:2,major:3}});
  assert.equal(flag(custom,'grossLivingArea').severity,'red');
  assert.equal(flag(custom,'actualAge'),undefined);
  assert.equal(flag(custom,'interiorQuality'),undefined);
});
test('extraction issues block financial checks regardless of profile',()=>{
  const input=fixture();
  input.extractionAudit.evidence.issues=[{code:'partial_coordinate_grid'}];
  const r=evaluateLocalComparableFields(input);
  assert.ok(r.compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  assert.equal(flag(r,'netAdjustmentPct'),undefined);
  assert.equal(r.score,null);
});
test('missing fields remain unevaluated, not clean',()=>{
  const input=fixture();
  input.salesComparison.comps[0].grossLivingArea=null;
  input.salesComparison.comps[0].netAdjustment=null;
  const r=evaluateLocalComparableFields(input);
  assert.ok(r.compScores[0].unevaluatedFields.includes('grossLivingArea'));
  assert.ok(r.compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
});
test('dynamic comparable count and identifiers are preserved',()=>{
  const input=fixture();
  input.salesComparison.comps=Array.from({length:6},(_,i)=>({...input.salesComparison.comps[0],compNumber:i+1}));
  const r=evaluateLocalComparableFields(input);
  assert.deepEqual(r.compScores.map(c=>c.compNumber),[1,2,3,4,5,6]);
  assert.ok(r.compScores.every(c=>c.score===null));
});
