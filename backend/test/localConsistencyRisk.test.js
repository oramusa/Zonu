import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateLocalConsistency } from '../src/localConsistencyRisk.js';

const cell = (value,page=1) => ({value,page,status:'extracted',bbox:[10,20,30,40]});
const imp = () => ({ruleId:'IMP-002',field:'garageCapacity',status:'different',
  policyBasis:'internal_consistency',page:1,evidence:{parkingGarage:cell(true),garageCapacity:cell('0')}});

test('verified improvement discrepancy remains unscored',()=>{
  const r=evaluateLocalConsistency({improvementsChecks:[imp()]});
  assert.equal(r.score,null);
  assert.equal(r.findings.length,1);
  assert.equal(r.findings[0].severity,'yellow');
  assert.equal(r.findings[0].evidence.length,2);
});
test('matching and ambiguous fields do not produce findings',()=>{
  const c=imp(); c.evidence.garageCapacity.status='ambiguous';
  assert.equal(evaluateLocalConsistency({improvementsChecks:[c,{...imp(),status:'match'}]}).findings.length,0);
});
test('invalid source bounds block a finding',()=>{
  const c=imp(); c.evidence.garageCapacity.bbox=[0,0,0,0];
  assert.equal(evaluateLocalConsistency({improvementsChecks:[c]}).findings.length,0);
});
test('duplicate findings are suppressed',()=>{
  assert.equal(evaluateLocalConsistency({improvementsChecks:[imp(),imp()]}).findings.length,1);
});
test('assumed site units do not produce verified findings',()=>{
  const c={field:'siteAreaDimensions',status:'different',reportedEvidence:cell('100'),comparisonEvidence:cell('200'),assumption:'feet'};
  assert.equal(evaluateLocalConsistency({siteAreaChecks:[c]}).findings.length,0);
  assert.equal(evaluateLocalConsistency({siteAreaChecks:[{...c,assumption:null}]}).findings.length,1);
});
test('cross-page evidence must come from distinct pages',()=>{
  const c={field:'bedrooms',status:'different',firstPage:cell('3'),grid:cell('4',2)};
  assert.deepEqual(evaluateLocalConsistency({crossPageChecks:[c]}).findings[0].pages,[1,2]);
  assert.equal(evaluateLocalConsistency({crossPageChecks:[{...c,grid:cell('4')}]}).findings.length,0);
});
test('empty input remains unscored',()=>{
  assert.deepEqual(evaluateLocalConsistency({}),{preliminary:true,score:null,findings:[]});
});

test('certification discrepancy retains both independent sources',()=>{
  const c={field:'appraisedValue',status:'different',policyBasis:'internal_consistency',
    certification:cell('190000',6),comparison:cell('185000',2)};
  const r=evaluateLocalConsistency({certificationChecks:[c]});
  assert.equal(r.score,null);
  assert.equal(r.findings[0].ruleId,'CERT-VALUE-CONSISTENCY');
  assert.deepEqual(r.findings[0].pages,[6,2]);
  assert.equal(evaluateLocalConsistency({certificationChecks:[{...c,status:'match'}]}).findings.length,0);
});

test('subject rights and basement cross-page findings preserve roles and never score',()=>{
  const raw={crossPageChecks:[
    {field:'propertyRights',status:'different',firstPage:cell('Fee Simple',1),grid:cell('Leasehold',2)},
    {field:'basementArea',status:'different',firstPage:cell('1524',1),grid:{...cell('1500',2),sourceValue:'1500sf579sfwo'}},
    {field:'basementArea',status:'match',firstPage:cell('0',1),grid:cell('0',2)}
  ]};
  const r=evaluateLocalConsistency(raw);
  assert.equal(r.score,null);
  assert.equal(r.findings.length,2);
  assert.deepEqual(r.findings[0].evidence.map(e=>[e.sourceRole,e.value,e.page]),[
    ['Subject — first page','Fee Simple',1],['Subject — sales comparison','Leasehold',2]
  ]);
  assert.equal(r.findings[1].evidence[1].sourceValue,'1500sf579sfwo');
  assert.ok(r.findings.every(f=>f.preliminary && f.policyBasis==='internal_consistency'));
});

test('combined report cross-page and non-purchase contract findings abstain',()=>{
  const cross={field:'bedrooms',status:'different',firstPage:cell('3'),grid:cell('4',2)};
  const contract={field:'contractPrice',status:'different',firstPage:cell('495000'),grid:cell('480000',2)};
  const site={field:'siteAreaCrossPage',status:'different',reportedEvidence:cell('1000'),comparisonEvidence:cell('2000',2)};
  const dimensions={...site,field:'siteAreaDimensions',comparisonEvidence:cell('2000')};
  const purchase={assignmentType:cell('Purchase Transaction')};
  assert.equal(evaluateLocalConsistency({firstPageEvidence:[purchase],crossPageChecks:[cross,contract],siteAreaChecks:[site]}).findings.length,3);
  const combined=evaluateLocalConsistency({firstPageEvidence:[purchase,{assignmentType:cell('Refinance Transaction',3)}],crossPageChecks:[cross,contract],siteAreaChecks:[site,dimensions]});
  assert.deepEqual(combined.findings.map(f=>f.field),['siteAreaDimensions']);
  for(const firstPageEvidence of [undefined,[],[{assignmentType:cell('Refinance Transaction')}],[{assignmentType:{...cell('Purchase Transaction'),status:'ambiguous'}}],[{assignmentType:cell('Purchase Transaction',3)}]]) {
    assert.equal(evaluateLocalConsistency({firstPageEvidence,crossPageChecks:[contract]}).findings.length,0);
  }
  assert.equal(evaluateLocalConsistency({siteAreaChecks:[{...site,comparisonEvidence:cell('2000')}]}).findings.length,0);
});
