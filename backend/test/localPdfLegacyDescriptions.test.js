import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapLocalPdfResult } from '../src/localPdf.js';

const box = [10,20,80,30];
const normal = (value, page=2) => ({raw:String(value),value,status:'extracted',page,bbox:box});
const legacy = (raw, page=2) => ({raw,value:null,status:'ambiguous',legacyReportedText:raw,page,bbox:box});
const desc = page => ({
  site:legacy('0.5 ACRES',page), actualAge:legacy('30 +/- YEARS',page),
  quality:legacy('BRICK',page), condition:legacy('AVERAGE',page),
  basement:legacy('FULL, PR',page), financing:legacy('CONVENTIONAL',page),
});
const raw = () => ({
  status:'review_required', score:null, providerCalls:0, ignoredPages:[], issues:[],
  subjectDescriptionEvidence:[desc(2),desc(3)],
  comparables:[{
    number:1, numberEvidence:normal(1), fields:{
      salePrice:normal('300000'),grossLivingArea:normal('1200'),netAdjustment:normal('-7000'),adjustedValue:normal('293000')
    }, descriptions:desc(2), adjustments:[{label:'Date of Sale/Time',...normal('-7000')}]
  }]
});

test('legacy raw descriptions are displayed but never counted as normalized preliminary checks',()=>{
  const result=mapLocalPdfResult(raw());
  const c=result.salesComparison.comps[0], s=result._scoreDetail.subjectValues;
  for(const v of [c,s]){
    assert.equal(v.site,'0.5 ACRES');assert.equal(v.actualAge,'30 +/- YEARS');
    assert.equal(v.qualityOfConstruction,'BRICK');assert.equal(v.condition,'AVERAGE');
    assert.equal(v.basementFinished,'FULL, PR');
    assert.equal(v.saleOrFinancingConcessions,'CONVENTIONAL');
  }
  assert.equal(c.timeAdjustment,'-7000');
  assert.notEqual(result._scoreDetail.compScores[0].evaluatedFields.length,7);
  for(const k of ['site','actualAge','interiorQuality','exteriorQuality','interiorCondition','exteriorCondition'])
    assert.ok(!result._scoreDetail.compScores[0].evaluatedFields.includes(k),k);
  assert.equal(result.qualityScore,null);
  assert.equal(result.extractionAudit.providerCalls,0);
});

test('conflicting subject legacy cells, misplaced text, mismatched raw and duplicate time rows abstain',()=>{
  const input=raw();
  input.subjectDescriptionEvidence[1].site=legacy('0.7 ACRES',3);
  input.comparables[0].descriptions.site=legacy('0.7 ACRES',3);
  input.comparables[0].descriptions.condition.legacyReportedText='GOOD';
  input.comparables[0].descriptions.quality.bbox=null;
  input.comparables[0].adjustments.push({...input.comparables[0].adjustments[0]});
  const result=mapLocalPdfResult(input);
  const c=result.salesComparison.comps[0];
  assert.equal(result._scoreDetail.subjectValues.site,null);
  assert.equal(c.site,null); assert.equal(c.condition,null);assert.equal(c.qualityOfConstruction,null);assert.equal(c.timeAdjustment,null);
});

test('zero time adjustment is not blank; wrong-page evidence and missing cells are not shown',()=>{
  const input=raw();
  input.comparables[0].adjustments[0]={label:'Date of Sale/Time',...normal('0')};
  assert.equal(mapLocalPdfResult(input).salesComparison.comps[0].timeAdjustment,'0');
  input.comparables[0].adjustments[0].page=3;
  assert.equal(mapLocalPdfResult(input).salesComparison.comps[0].timeAdjustment,null);
  input.comparables[0].adjustments=[];
  assert.equal(mapLocalPdfResult(input).salesComparison.comps[0].timeAdjustment,null);
});
