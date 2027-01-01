import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateFannieMaeComparablePolicy} from '../src/fannieMaeComparablePolicy.js';
import {attachPolicyReview} from '../src/policyReview.js';

const context={programProfile:'gse',gse:'fannieMae',reportFormat:'2.6',currentSubmissionDate:'2027-01-01'};
const cell=(value,page=2)=>({value,status:'extracted',page,bbox:[10,20,30,40]});
function fixture(indicated='350000') {
  const comps=['300000','350000','400000'].map((v,i)=>({number:i+1,numberEvidence:cell(i+1),
    fields:{salePrice:cell(v),netAdjustment:cell('0'),adjustedValue:cell(v)}}));
  return {qualityScore:null,_scoreDetail:{score:null,flags:[]},extractionAudit:{method:'local-pdfplumber',evidence:{
    firstPageEvidence:[{}],comparables:comps,issues:[],ignoredPages:[],
    indicatedSalesComparisonValue:{value:indicated,status:'extracted',evidence:[cell(indicated)]},
    appraisedValue:{value:'350000',status:'extracted',evidence:[cell('350000')]}
  }}};
}
const getRange=(result,ctx=context)=>evaluateFannieMaeComparablePolicy(result,ctx)?.rules.find(r=>r.code==='FN-SCA-RANGE');
test('Fannie Mae range uses indicated approach value, not final appraised value; exact cent and boundary',()=>{
  for(const v of ['300000','400000','350000']) assert.equal(getRange(fixture(v)).status,'observed_in_range');
  for(const v of ['299999.99','400000.01']) {
    const r=getRange(fixture(v));
    assert.equal(r.status,'review_required');
    assert.equal(r.indicatedValue,v);
    assert.equal(r.minimum,'300000.00');
    assert.equal(r.maximum,'400000.00');
    assert.deepEqual(r.evidence.map(e=>[e.compNumber,e.page]),[[undefined,2],[1,2],[2,2],[3,2]]);
  }
});
test('Fannie policy range abstains on missing evidence or unreliable grids',()=>{
  for(const mutate of [
    r=>r.firstPageEvidence.push({}),
    r=>r.comparables.pop(),
    r=>r.comparables[1].number=4,
    r=>r.comparables[1].numberEvidence.value=9,
    r=>r.comparables[1].fields.adjustedValue.page=3,
    r=>r.comparables[1].fields.adjustedValue.value='350000.01',
    r=>r.comparables[1].fields.adjustedValue.bbox=null,
    r=>r.indicatedSalesComparisonValue.evidence=[],
    r=>r.indicatedSalesComparisonValue.status='missing',
    r=>r.issues.push({code:'unverified_grid'}),
    r=>r.ignoredPages.push(4),
  ]){
    const f=fixture('500000'); mutate(f.extractionAudit.evidence);
    assert.equal(getRange(f).status,'not_assessed');
  }
});
test('legacy Fannie policy requires selected investor, format and reference date; no inference for other programs',()=>{
  for(const ctx of [{...context,gse:null},{...context,reportFormat:'3.6'},{...context,currentSubmissionDate:null},{...context,currentSubmissionDate:'2025-06-03'}])
    assert.equal(getRange(fixture(),ctx).status,'not_assessed');
  for(const ctx of [{...context,programProfile:'fha'},{...context,gse:'freddieMac'}])
    assert.equal(evaluateFannieMaeComparablePolicy(fixture(),ctx),null);
  const nonLocal=fixture(); nonLocal.extractionAudit.method='deterministic-xml';
  assert.equal(evaluateFannieMaeComparablePolicy(nonLocal,context),null);
});
test('policy reference does not make risky adjustments a violation or alter scoring',()=>{
  const f=fixture('500000');
  const before=structuredClone(f._scoreDetail);
  attachPolicyReview(f,context);
  assert.deepEqual(f._scoreDetail,before);
  assert.equal(f.qualityScore,null);
  const rev=f.complianceReview.fannieMaeComparableReview;
  assert.equal(rev.scoringImpact,'none');
  assert.ok(rev.advisoryOnly);
  assert.equal(rev.rules.find(r=>r.code==='FN-ADJUSTMENTS').status,'information');
  assert.equal(rev.rules.find(r=>r.code==='FN-CLOSED-COMPS').status,'not_assessed');
  assert.equal(rev.rules.find(r=>r.code==='FN-COMP-AGE').status,'not_assessed');
});
