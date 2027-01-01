import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateLocalComparableFields} from '../src/localPdfRisk.js';

const cell = value => ({value,status:'extracted',page:4,bbox:[10,20,30,40]});
function fixture() {
  return {
    extractionAudit:{evidence:{issues:[],subjectGla:cell('1000'),subjectDescriptionEvidence:[{actualAge:cell('0'),quality:cell('Q3'),condition:cell('C3')}],comparables:[{number:1,fields:{grossLivingArea:cell('1180'),salePrice:cell('100000'),netAdjustment:cell('-18000'),adjustedValue:cell('82000')},descriptions:{actualAge:cell('10'),quality:cell('Q2'),condition:cell('C3')},grossAdjustmentPercent:cell('18')}]}},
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
  input.extractionAudit.evidence.comparables=Array.from({length:6},(_,i)=>({...input.extractionAudit.evidence.comparables[0],number:i+1}));
  const r=evaluateLocalComparableFields(input);
  assert.deepEqual(r.compScores.map(c=>c.compNumber),[1,2,3,4,5,6]);
  assert.ok(r.compScores.every(c=>c.score===null));
});

test('missing or mismatched provenance prevents field flags',()=>{
  const input=fixture();
  input.extractionAudit.evidence.comparables[0].fields.grossLivingArea.value='1190';
  input.extractionAudit.evidence.comparables[0].descriptions.actualAge.bbox=null;
  const r=evaluateLocalComparableFields(input);
  assert.ok(r.compScores[0].unevaluatedFields.includes('grossLivingArea'));
  assert.ok(r.compScores[0].unevaluatedFields.includes('actualAge'));
});
test('duplicate comparable source prevents evaluation',()=>{
  const input=fixture();
  input.extractionAudit.evidence.comparables.push(input.extractionAudit.evidence.comparables[0]);
  assert.equal(evaluateLocalComparableFields(input).compScores[0].total,0);
});
test('conflicting subject evidence prevents ordinal evaluation',()=>{
  const input=fixture();
  input.extractionAudit.evidence.subjectDescriptionEvidence.push({quality:cell('Q4')});
  assert.equal(flag(evaluateLocalComparableFields(input),'interiorQuality'),undefined);
});

test('nested subject GLA consensus requires matching physical evidence',()=>{
  const input=fixture();
  input.extractionAudit.evidence.subjectGla={value:'1000',status:'extracted',evidence:[cell('1000')]};
  assert.equal(flag(evaluateLocalComparableFields(input),'grossLivingArea').severity,'yellow');
  input.extractionAudit.evidence.subjectGla.evidence.push(cell('1001'));
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('grossLivingArea'));
  input.extractionAudit.evidence.subjectGla.evidence=[];
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('grossLivingArea'));
});
test('legacy ratings produce one finding per rating with combined weights',()=>{
  const r=evaluateLocalComparableFields(fixture());
  const q=r.flags.filter(f=>/Quality/.test(f.field));
  assert.equal(q.length,1);
  assert.equal(q[0].field,'Quality of Construction');
  assert.equal(q[0].points,6);
});

function partialFixture() {
  const input=fixture();
  const raw=input.extractionAudit.evidence;
  raw.issues=[{code:'partial_coordinate_grid',page:4}];
  const c=raw.comparables[0];
  const labels=['Financing','Date of Sale','Location','Leasehold','Site','View','Design','Quality','Actual Age','Condition','Above Grade','Room Count','Gross Living Area','Basement','Rooms Below Grade','Functional Utility','Heating','Energy Efficient','Garage','Porch'];
  c.adjustments=labels.map((label,i)=>({label,page:4,bbox:[20,100+i*10,30,110+i*10],raw:i===0?'-18000':'',value:i===0?'-18000':null,status:i===0?'extracted':'missing'}));
  c.fields.netAdjustment.bbox=[10,302,30,312];
  return input;
}
test('reconciled partial grid permits preliminary financial checks',()=>{
  const r=evaluateLocalComparableFields(partialFixture());
  assert.equal(flag(r,'netAdjustmentPct').severity,'red');
  assert.ok(r.compScores[0].evaluatedFields.includes('grossAdjustmentPct'));
  assert.equal(r.score,null);
});
test('partial grid rejects missing cells, gaps, ambiguous amounts and incorrect totals',()=>{
  for(const mutate of [
    c=>c.adjustments.splice(3,1),
    c=>c.adjustments[2].bbox[1]+=2,
    c=>c.adjustments[1].status='ambiguous',
    c=>c.adjustments[0].value='-17000',
    c=>c.adjustments[1].raw='unreadable'
  ]){
    const input=partialFixture();
    mutate(input.extractionAudit.evidence.comparables[0]);
    assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  }
});
test('additional extraction issue blocks reconciled partial grid',()=>{
  const input=partialFixture();
  input.extractionAudit.evidence.issues.push({code:'net_sign_conflict',comparable:1});
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
});
test('partial grid rejects inconsistent printed gross percentage',()=>{
  const input=partialFixture();
  input.salesComparison.comps[0].grossAdjustmentPct='19';
  input.extractionAudit.evidence.comparables[0].grossAdjustmentPercent.value='19';
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('grossAdjustmentPct'));
});

test('risk findings record exact checked source cells and internal policy basis',()=>{
  const input=fixture();
  const source=input.extractionAudit.evidence;
  source.subjectGla={value:'1000',status:'extracted',evidence:[{...cell('1000'),page:2},{...cell('1000'),page:4}]};
  source.comparables[0].fields.grossLivingArea={...cell('1180'),page:5,bbox:[60,100,80,120]};
  const result=evaluateLocalComparableFields(input);
  const gla=flag(result,'grossLivingArea');
  assert.equal(gla.policyBasis,'internal_review_threshold');
  assert.deepEqual(gla.fieldEvidence.map(e=>[e.role,e.compNumber,e.page,e.value]),[
    ['subject',undefined,2,'1000'],['subject',undefined,4,'1000'],['comparable',1,5,'1180']
  ]);
  assert.deepEqual(gla.fieldEvidence[2].bbox,[60,100,80,120]);
  const net=flag(result,'netAdjustmentPct');
  assert.deepEqual(net.fieldEvidence.map(e=>[e.field,e.compNumber,e.value]),[
    ['salePrice',1,'100000'],['netAdjustment',1,'-18000'],['adjustedValue',1,'82000']
  ]);
  assert.equal(net.fieldEvidence.some(e=>e.role==='subject'),false);
  assert.equal(flag(result,'interiorQuality').fieldEvidence.every(e=>e.field==='quality'),true);
  // The saved evidence is independent of later mutation of source bounds.
  source.comparables[0].fields.grossLivingArea.bbox[0]=999;
  assert.equal(gla.fieldEvidence[2].bbox[0],60);
});

test('continuation finding cannot borrow another comparable source or invalid bounds',()=>{
  const input=fixture();
  const raw=input.extractionAudit.evidence;
  const c4=structuredClone(raw.comparables[0]);
  c4.number=4;
  c4.fields.grossLivingArea={...cell('1400'),page:5,bbox:[90,20,110,40]};
  raw.comparables.push(c4);
  input.salesComparison.comps.push({...input.salesComparison.comps[0],compNumber:4,grossLivingArea:'1400'});
  let result=evaluateLocalComparableFields(input);
  let finding=result.flags.find(f=>f.comp===4 && f.fieldKey==='grossLivingArea');
  assert.deepEqual(finding.fieldEvidence.at(-1),{role:'comparable',field:'grossLivingArea',compNumber:4,value:'1400',raw:null,page:5,bbox:[90,20,110,40],status:'extracted'});
  c4.fields.grossLivingArea.bbox=[-1,20,110,40];
  result=evaluateLocalComparableFields(input);
  assert.equal(result.flags.some(f=>f.comp===4 && f.fieldKey==='grossLivingArea'),false);
  assert.ok(result.flags.some(f=>f.comp===1 && f.fieldKey==='grossLivingArea'));
});

test('financial checks reject a cent-level adjusted price mismatch or foreign page source',()=>{
  for (const mutate of [
    input=>{input.salesComparison.comps[0].adjustedValue='82000.01'; input.extractionAudit.evidence.comparables[0].fields.adjustedValue.value='82000.01';},
    input=>{input.extractionAudit.evidence.comparables[0].fields.netAdjustment.page=5;},
    input=>{input.extractionAudit.evidence.comparables[0].numberEvidence={page:5};},
  ]){
    const input=fixture();
    mutate(input);
    const r=evaluateLocalComparableFields(input);
    assert.ok(r.compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
    assert.ok(r.compScores[0].unevaluatedFields.includes('grossAdjustmentPct'));
    assert.equal(flag(r,'netAdjustmentPct'),undefined);
    if(input.extractionAudit.evidence.comparables[0].numberEvidence) {
      assert.equal(r.compScores[0].total,0);
      assert.equal(flag(r,'grossLivingArea'),undefined);
    } else assert.equal(flag(r,'grossLivingArea').severity,'yellow');
  }
});

test('financial percentages use exact cents and reject impossible gross smaller than net',()=>{
  const input=fixture();
  const comp=input.salesComparison.comps[0], source=input.extractionAudit.evidence.comparables[0];
  Object.assign(comp,{salePrice:'100000.25',netAdjustment:'-18000.10',adjustedValue:'82000.15',grossAdjustmentPct:'18.0'});
  for(const k of ['salePrice','netAdjustment','adjustedValue']) source.fields[k].value=comp[k];
  source.grossAdjustmentPercent.value=comp.grossAdjustmentPct;
  assert.equal(flag(evaluateLocalComparableFields(input),'netAdjustmentPct').severity,'red');
  comp.grossAdjustmentPct=source.grossAdjustmentPercent.value='17.9';
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('grossAdjustmentPct'));
  source.grossAdjustmentPercent.page=5;
  const foreignGross=evaluateLocalComparableFields(input);
  assert.ok(foreignGross.compScores[0].evaluatedFields.includes('netAdjustmentPct'));
  assert.ok(foreignGross.compScores[0].unevaluatedFields.includes('grossAdjustmentPct'));
});

test('partial grid does not tolerate a dollar mismatch or round a tie downward',()=>{
  const input=partialFixture(), comp=input.salesComparison.comps[0], source=input.extractionAudit.evidence.comparables[0];
  source.adjustments[0].value='-18001';
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  source.adjustments[0].value='-18050';
  comp.netAdjustment=source.fields.netAdjustment.value='-18050';
  comp.adjustedValue=source.fields.adjustedValue.value='81950';
  comp.grossAdjustmentPct=source.grossAdjustmentPercent.value='18.0';
  assert.ok(evaluateLocalComparableFields(input).compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  comp.grossAdjustmentPct=source.grossAdjustmentPercent.value='18.1';
  assert.ok(evaluateLocalComparableFields(input).compScores[0].evaluatedFields.includes('netAdjustmentPct'));
});

test('multiple first-page records abstain from all comparable risk evaluations',()=>{
  for(const mode of ['records','issue']){
    const input=fixture(), raw=input.extractionAudit.evidence;
    if(mode==='records') raw.firstPageEvidence=[{},{}];
    else raw.issues=[{code:'cross_page_subject_identity_unverified'}];
    const r=evaluateLocalComparableFields(input);
    assert.equal(r.abstentionReason,'multiple_first_page_records');
    assert.equal(r.score,null);
    assert.deepEqual(r.flags,[]);
    assert.equal(r.compScores[0].total,0);
    assert.deepEqual(r.compScores[0].evaluatedFields,[]);
    assert.ok(r.compScores[0].unevaluatedFields.includes('grossLivingArea'));
    assert.ok(r.compScores[0].unevaluatedFields.includes('netAdjustmentPct'));
  }
});

test('comparable header identity and physical page anchor all risk checks',()=>{
  const input=fixture(), raw=input.extractionAudit.evidence;
  const comp=input.salesComparison.comps[0], source=raw.comparables[0];
  comp.page=4;
  source.numberEvidence=cell(1);
  assert.equal(flag(evaluateLocalComparableFields(input),'grossLivingArea').severity,'yellow');
  source.fields.grossLivingArea.page=5;
  source.descriptions.actualAge.page=5;
  let r=evaluateLocalComparableFields(input);
  assert.ok(r.compScores[0].unevaluatedFields.includes('grossLivingArea'));
  assert.ok(r.compScores[0].unevaluatedFields.includes('actualAge'));
  assert.equal(flag(r,'netAdjustmentPct').severity,'red');
  source.numberEvidence.value=2;
  r=evaluateLocalComparableFields(input);
  assert.equal(r.compScores[0].total,0);
  assert.deepEqual(r.flags,[]);
});

test('disputed subject site area abstains without suppressing independent fields',()=>{
  const input=fixture(), raw=input.extractionAudit.evidence;
  input._scoreDetail.subjectValues.site='10000';
  raw.subjectDescriptionEvidence[0].site=cell('10000');
  input.salesComparison.comps[0].site='40000';
  raw.comparables[0].descriptions.site=cell('40000');
  assert.ok(evaluateLocalComparableFields(input).compScores[0].evaluatedFields.includes('site'));
  raw.siteAreaChecks=[{field:'siteAreaCrossPage',status:'different',reportedEvidence:{...cell('9000'),page:1},comparisonEvidence:cell('10000')}];
  const r=evaluateLocalComparableFields(input);
  assert.ok(r.compScores[0].unevaluatedFields.includes('site'));
  assert.equal(flag(r,'site'),undefined);
  assert.equal(flag(r,'grossLivingArea').severity,'yellow');
});
