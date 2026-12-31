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
