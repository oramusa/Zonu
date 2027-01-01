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

const closedRule=(f,ctx=context)=>evaluateFannieMaeComparablePolicy(f,ctx)?.rules.find(r=>r.code==='FN-CLOSED-COMPS');
function withDates(values) {
  const f=fixture();
  f.extractionAudit.evidence.comparables.forEach((comp,i)=>{
    if (values[i]!=null) comp.descriptions={saleDate:{...cell(values[i]),raw:values[i]}};
  });
  return f;
}
test('reported settled statuses count, but never certify distinct transactions or eligibility',()=>{
  const r=closedRule(withDates(['s10/26;c09/26','s11/26;Unk','s12/26;c12/26']));
  assert.equal(r.status,'observed_minimum');
  assert.equal(r.reportedClosed,3);
  assert.equal(r.reportedNonclosed,0);
  assert.equal(r.unverified,0);
  assert.match(r.message,/not a compliance determination/);
  assert.deepEqual(r.evidence.map(e=>[e.compNumber,e.page,e.format]),[[1,2,'text'],[2,2,'text'],[3,2,'text']]);
});
test('active, contract, expired and withdrawn listings are not closed sales',()=>{
  for(const value of ['Active','c12/26','e12/26','w12/26']){
    const r=closedRule(withDates(['s10/26;c09/26','s11/26;Unk',value]));
    assert.equal(r.status,'review_required');
    assert.equal(r.reportedClosed,2);
    assert.equal(r.reportedNonclosed,1);
    assert.equal(r.unverified,0);
  }
});
test('malformed or incomplete dates and missing source cannot establish settled status',()=>{
  for(const value of [null,'s13/26;Unk','s00/26;c12/26','s12/26','s12/26;c00/26','Pending','12/26','s12/26;Unk extra']){
    const r=closedRule(withDates(['s10/26;c09/26','s11/26;Unk',value]));
    assert.equal(r.status,'not_assessed');
    assert.equal(r.reportedClosed,2);
    assert.equal(r.unverified,1);
  }
  for(const mutate of [e=>e.page=3,e=>e.raw='Active',e=>e.bbox=null,e=>e.status='ambiguous']){
    const f=withDates(['s10/26;c09/26','s11/26;Unk','s12/26;Unk']);
    mutate(f.extractionAudit.evidence.comparables[2].descriptions.saleDate);
    assert.equal(closedRule(f).status,'not_assessed');
  }
});
test('status count is independent of indicated value but abstains on unresolved report identity',()=>{
  const f=withDates(['s10/26;c09/26','s11/26;Unk','Active']);
  f.extractionAudit.evidence.indicatedSalesComparisonValue=null;
  assert.equal(closedRule(f).status,'review_required');
  assert.equal(getRange(f).status,'not_assessed');
  f.extractionAudit.evidence.comparables[1].number=1;
  assert.equal(closedRule(f).status,'not_assessed');
  assert.equal(closedRule(withDates(['s10/26;c09/26','s11/26;Unk','Active']),{...context,gse:null}).status,'not_assessed');
});

function datedFixture(statuses,date='2026-12-10',printed='12/10/2026') {
  const f=withDates(statuses), raw=f.extractionAudit.evidence;
  raw.firstPageEvidence=[Object.fromEntries(
    ['propertyAddress','city','state','zipCode'].map((k,i)=>[k,cell(['1 A ST','OVIEDO','FL','32765'][i],1)]))];
  raw.certificationEvidence=[{page:4,fields:{
    subjectAddress:cell('1 A ST, OVIEDO FL 32765',4),
    effectiveDate:{...cell(date,4),raw:printed}
  }}];
  return f;
}
const ageRule=(f,ctx=context)=>evaluateFannieMaeComparablePolicy(f,ctx)?.rules.find(r=>r.code==='FN-COMP-AGE');
test('uses matched appraisal effective date rather than submission or signature date',()=>{
  const r=ageRule(datedFixture(['s10/25;c09/25','s11/26;Unk','Active']));
  assert.equal(r.status,'review_required');
  assert.equal(r.effectiveDate,'2026-12-10');
  assert.deepEqual([r.older,r.recent,r.unverified,r.nonclosed],[1,1,0,1]);
  assert.deepEqual(r.evidence.map(e=>[e.compNumber,e.page]),[[undefined,4],[1,2],[2,2]]);
  assert.match(r.message,/Narrative sufficiency has not been assessed/);
});
test('twelve-month boundary, same-month and future dates abstain without exact settlement day',()=>{
  for(const value of ['s12/25;Unk','s12/26;Unk','s01/27;Unk','s01/99;Unk']){
    const r=ageRule(datedFixture([value,'s11/26;Unk','Active']));
    assert.equal(r.status,'not_assessed');
    assert.equal(r.older,0);
    assert.equal(r.unverified,1);
  }
  const r=ageRule(datedFixture(['s01/26;Unk','s11/26;Unk','Active']));
  assert.equal(r.status,'observed_recent');
  assert.equal(r.recent,2);
});
test('older sale prompts review even if another status is unknown; no narrative compliance inferred',()=>{
  const r=ageRule(datedFixture(['s11/25;Unk',null,'Active']));
  assert.equal(r.status,'review_required');
  assert.equal(r.older,1);
  assert.equal(r.unverified,1);
});
test('effective-date review abstains on absent, unrelated, ambiguous and impossible certification evidence',()=>{
  const statuses=['s10/25;Unk','s11/26;Unk','Active'];
  for(const mutate of [
    r=>delete r.certificationEvidence,
    r=>r.certificationEvidence.push(r.certificationEvidence[0]),
    r=>r.certificationEvidence[0].fields.subjectAddress.value='2 A ST OVIEDO FL 32765',
    r=>r.firstPageEvidence[0].zipCode.page=2,
    r=>r.certificationEvidence[0].fields.effectiveDate.page=3,
    r=>r.certificationEvidence[0].fields.effectiveDate.raw='12/11/2026',
    r=>r.certificationEvidence[0].fields.effectiveDate.bbox=null,
  ]){
    const f=datedFixture(statuses);
    mutate(f.extractionAudit.evidence);
    const r=ageRule(f);
    assert.equal(r.status,'not_assessed');
    assert.equal(r.effectiveDate,undefined);
  }
  for(const [date,printed] of [['2026-02-30','02/30/2026'],['2027-02-01','02/01/2027']]){
    assert.equal(ageRule(datedFixture(statuses,date,printed)).effectiveDate,undefined);
  }
});

const distanceRule=(f,ctx=context)=>evaluateFannieMaeComparablePolicy(f,ctx)?.rules.find(r=>r.code==='FN-PROXIMITY');
function withProximities(values) {
  const f=fixture();
  f.extractionAudit.evidence.comparables.forEach((comp,i)=>{
    if (values[i]!=null) comp.descriptions={proximity:{...cell(values[i]),raw:values[i]}};
  });
  return f;
}
test('reported positive miles and compass direction are observed regardless of distance magnitude',()=>{
  const r=distanceRule(withProximities(['0.35 miles NE','1.2 mi W','45.25 miles SW']));
  assert.equal(r.status,'observed_proximity');
  assert.equal(r.complete,3);
  assert.match(r.message,/not verified/);
  assert.deepEqual(r.evidence.map(e=>[e.compNumber,e.page,e.format]),[[1,2,'text'],[2,2,'text'],[3,2,'text']]);
});
test('explicit positive miles without direction prompts review, not an eligibility decision',()=>{
  const r=distanceRule(withProximities(['0.35 miles NE','1.2 miles','45.25 miles SW']));
  assert.equal(r.status,'review_required');
  assert.deepEqual([r.complete,r.missingDirection,r.unverified],[2,1,0]);
});
test('unsupported, zero, missing or uncertain proximity does not become an incorrect directional finding',()=>{
  for(const value of [null,'0 miles','1.2 km NE','1.2 miles Northeast','1.2 miles NE extra','1.2','<1 mile NE']){
    const r=distanceRule(withProximities(['0.35 miles NE',value,'45.25 miles SW']));
    assert.equal(r.status,'not_assessed');
    assert.equal(r.unverified,1);
    assert.equal(r.missingDirection,0);
  }
  for(const mutate of [p=>p.page=3,p=>p.bbox=null,p=>p.raw='1.2 miles W',p=>p.status='ambiguous']){
    const f=withProximities(['0.35 miles NE','1.2 miles','45.25 miles SW']);
    mutate(f.extractionAudit.evidence.comparables[1].descriptions.proximity);
    assert.equal(distanceRule(f).status,'not_assessed');
  }
});
test('proximity review remains context and identity gated and independent from price arithmetic',()=>{
  const f=withProximities(['0.35 miles NE','1.2 miles','45.25 miles SW']);
  f.extractionAudit.evidence.indicatedSalesComparisonValue=null;
  assert.equal(distanceRule(f).status,'review_required');
  assert.equal(getRange(f).status,'not_assessed');
  assert.equal(distanceRule(f,{...context,gse:null}).status,'not_assessed');
  f.extractionAudit.evidence.ignoredPages.push(4);
  assert.equal(distanceRule(f).status,'not_assessed');
});

function withSources(pairs) {
  const f=withDates(['s10/26;c09/26','s11/26;Unk','Active']);
  f.extractionAudit.evidence.comparables.forEach((c,i)=>{
    for(const [j,key] of ['dataSource','verificationSource'].entries()){
      if(pairs[i]?.[j]===undefined) continue;
      const value=pairs[i][j];
      c.descriptions[key]=value===null?{...cell(null),status:'missing',raw:''}:{...cell(value),raw:value};
    }
  });
  return f;
}
const sourceRule=(f,ctx=context)=>evaluateFannieMaeComparablePolicy(f,ctx)?.rules.find(r=>r.code==='FN-SOURCES');
test('both populated source cells count only as reported, not independent verification',()=>{
  const r=sourceRule(withSources([['MLS #123','Deed record'],['MLS #456','Agent'],[null,null]]));
  assert.equal(r.status,'observed_sources');
  assert.deepEqual([r.reportedSources,r.sourceReview,r.unverified,r.nonclosed],[2,0,0,1]);
  assert.equal(r.evidence.length,4);
  assert.match(r.message,/independence/);
});
test('a physically bounded blank, placeholder or broad public-records data source requests review',()=>{
  for(const pair of [['Public Records','Agent'],['MLS #456',null],['MLS #456','Unknown'],['MLS #456','N/A']]){
    const r=sourceRule(withSources([['MLS #123','Deed record'],pair,[]]));
    assert.equal(r.status,'review_required');
    assert.deepEqual([r.reportedSources,r.sourceReview,r.unverified,r.nonclosed],[1,1,0,1]);
  }
});
test('missing extraction differs from a blank; wrong-page cells are not verified source evidence',()=>{
  const r=sourceRule(withSources([['MLS #123','Deed record'],['MLS #456'],[]]));
  assert.equal(r.status,'not_assessed');
  assert.deepEqual([r.reportedSources,r.sourceReview,r.unverified],[1,0,1]);
  for(const mutate of [e=>e.bbox=null,e=>e.page=3,e=>e.raw='unexpected',e=>e.status='ambiguous']){
    const f=withSources([['MLS #123','Deed record'],['MLS #456','N/A'],[]]);
    mutate(f.extractionAudit.evidence.comparables[1].descriptions.verificationSource);
    assert.equal(sourceRule(f).status,'not_assessed');
  }
});
test('source check does not treat unknown sale status or non-Fannie context as verified',()=>{
  const f=withSources([['MLS #123','Deed record'],['MLS #456','Agent'],[]]);
  delete f.extractionAudit.evidence.comparables[1].descriptions.saleDate;
  assert.equal(sourceRule(f).status,'not_assessed');
  assert.equal(sourceRule(f,{...context,gse:null}).status,'not_assessed');
  assert.equal(sourceRule(f,{...context,gse:'freddieMac'}),undefined);
});
