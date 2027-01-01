import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {extractLocalPdf} from '../src/localPdf.js';
import {mapUadToInternalSchema,parseUadXml} from '../src/uadMapping.js';
import {classifyUploadResult,summarizeLocalPdfSourceCoverage} from '../src/uploadResultUsability.js';

const dir=mkdtempSync(join(tmpdir(),'upload-usability-'));
const pdfs={};
const classify=(p,path='legacy-pdf')=>classifyUploadResult(p,path);
const sample=name=>mapUadToInternalSchema(parseUadXml(readFileSync(new URL('./fixtures/uad36/'+name+'_Appraisal_v1.4.xml',import.meta.url),'utf8')));

before(async()=>{
  // Real deterministic parser output from authored synthetic PDF fixtures,
  // never customer reports or paid AI.
  execFileSync(process.env.LOCAL_PDF_PYTHON||'python3',['-c',`
from pathlib import Path
from test_parser import fixture
import sys
d=Path(sys.argv[1])
base=dict(contiguous=True,first_gla='1,850',cert_effective_date='01/01/2027')
fixture(d/'valid.pdf',**base)
fixture(d/'penny.pdf',adjusted_price='$295,000.01',**base)
fixture(d/'scan.pdf',scan=True)
fixture(d/'incomplete.pdf',continuation=False,first_gla='1,850',cert_effective_date='01/01/2027')
fixture(d/'contradictory.pdf',conflict=True,**base)
`,dir],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},timeout:30000});
  for(const name of ['valid','penny','scan','incomplete','contradictory']){
    pdfs[name]=await extractLocalPdf(readFileSync(join(dir,name+'.pdf')).toString('base64'));
  }
});
after(()=>rmSync(dir,{recursive:true,force:true}));

test('unscored but source-grounded PDF review and real penny discrepancy are charge-eligible',()=>{
  for(const name of ['valid','penny']){
    assert.equal(pdfs[name].qualityScore,null);
    assert.equal(classify(pdfs[name]).outcome,'usable',name);
  }
  assert.ok(pdfs.penny.extractionAudit.evidence.issues.some(i=>i.code==='adjusted_price_discrepancy'&&i.difference==='0.01'));
});
test('OCR required, incomplete comparable coverage, and contradictory source are not charged',()=>{
  assert.equal(classify(pdfs.scan).reason,'ocr_required');
  assert.equal(classify(pdfs.incomplete).outcome,'unusable');
  assert.equal(classify(pdfs.contradictory).outcome,'unusable');
});
test('duplicate, missing, or ungrounded PDF data cannot authorize charge',()=>{
  for(const mutate of [
    p=>p.extractionAudit.evidence.firstPageEvidence.push(p.extractionAudit.evidence.firstPageEvidence[0]),
    p=>p.extractionAudit.evidence.comparables[0].numberEvidence.bbox=null,
    p=>p.extractionAudit.evidence.comparables[0].fields.netAdjustment.page=99,
    p=>p.salesComparison.comps[0].adjustedValue='1',
    p=>p.extractionAudit.evidence.issues.push({code:'new_unknown_parser_warning'}),
    p=>p.extractionAudit.evidence.ignoredPages.push(9),
    p=>p.extractionAudit.evidence.subjectGla.evidence[0].value='1',
  ]){
    const p=structuredClone(pdfs.valid);mutate(p);
    assert.equal(classify(p).outcome,'unusable');
  }
});
test('supported UAD examples are charge-eligible regardless of risk or genuine findings; pending listing is not sold',()=>{
  for(const name of ['SF1','MH2']){
    const p=sample(name);
    p.qualityScore=100;p.flags=[{field:'Actual appraisal discrepancy'}];p.recommendation='reject';
    assert.equal(classify(p,'uad36-zip').outcome,'usable');
    if(name==='MH2'){
      const c=p.salesComparison.comps[3];
      assert.equal(c.uadComparableEvidence.listingStatus,'Pending');
      assert.equal(c.salePrice,'');assert.equal(c.uadComparableEvidence.listPrice,'285000');
    }
  }
});
test('all six public XML samples resolve current sale amounts and explicit source ordinals',()=>{
  const expected={
    SF1:['460000','450000','520000'],MH1:['435000','499900','345000'],
    MH2:['325000','219950','247000',''],Condo1:['778000','794000','765000',''],
    Coop1:['600000','621000','570000'],'2to4unit':['279000','200500','249750']
  };
  for(const [name,amounts] of Object.entries(expected)){
    const p=sample(name);
    assert.equal(classify(p,'uad36-zip').reason,'core_review_available',name);
    assert.deepEqual(p.salesComparison.comps.map(c=>c.salePrice),amounts,name);
    assert.deepEqual(p.salesComparison.comps.map(c=>c.compNumber),amounts.map((_,i)=>i+1),name);
  }
  const comps=sample('MH1').salesComparison.comps;
  assert.deepEqual(comps.map(c=>c.uadComparableEvidence.propertyPath),[4,3,2].map(i=>'VALUATION_ANALYSIS/PROPERTIES/PROPERTY['+i+']'));
  assert.deepEqual(comps.map(c=>c.dateOfSale),['2019-08-05','2019-07-04','2019-05-10']);
});
test('sale and date selection is independent of order; ambiguous current or prior history is not charged',()=>{
  const variant=mutate=>{
    const parsed=parseUadXml(readFileSync(new URL('./fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url),'utf8'));
    const props=parsed.MESSAGE.DOCUMENT_SETS.DOCUMENT_SET.DOCUMENTS.DOCUMENT.DEAL_SETS.DEAL_SET.DEALS.DEAL.SERVICES.SERVICE.VALUATION.VALUATION_RESPONSE.VALUATION_ANALYSES.VALUATION_ANALYSIS.PROPERTIES.PROPERTY;
    const comp=props.find(p=>p['@_ValuationUseType']==='SalesComparable');
    mutate(comp,comp.SALES_HISTORIES.SALES_HISTORY,props);
    return mapUadToInternalSchema(parsed);
  };
  const reordered=variant((_,h)=>h.reverse());
  const comp=reordered.salesComparison.comps[0];
  assert.equal(comp.salePrice,'460000');
  assert.equal(comp.dateOfSale,'2019-08-17');
  assert.match(comp.uadComparableEvidence.currentSalePath,/SALES_HISTORY\[2\]$/);
  assert.equal(classify(reordered,'uad36-zip').outcome,'usable');
  for(const mutate of [
    (_,h)=>{h[1].OwnershipTransferDate=h[0].OwnershipTransferDate},
    (_,h)=>{h[1].OwnershipTransferDate='2020-01-01'},
    (_,h)=>{h[1].OwnershipTransferDate='2018-02-30'},
    (_,h)=>{delete h[1].OwnershipTransferDate},
    (_,h)=>{delete h[1]['@_xlink:label']},
    (_,h)=>{h[0].OwnershipTransferTransactionType='DeedTransferOnly'},
    (_,h)=>{h[0]['@_xlink:label']='SALES_HISTORY_PriorSales'},
    (c)=>{c.LISTING_INFORMATIONS.LISTING_INFORMATION.LISTING_INFORMATION_DETAIL.ListingStatusType='Pending'}
  ]){
    const p=variant(mutate);
    assert.equal(p.salesComparison.comps[0].salePrice,'');
    assert.equal(p.salesComparison.comps[0].dateOfSale,'');
    assert.equal(classify(p,'uad36-zip').outcome,'unusable');
  }
  const duplicate=variant(c=>{(Array.isArray(c.COMPARABLE)?c.COMPARABLE[0]:c.COMPARABLE).COMPARABLE_DETAIL.PropertyOrdinalNumber='2'});
  assert.equal(classify(duplicate,'uad36-zip').reason,'unverified_comparable_identity');
});
test('unknown format, incomplete UAD result, absent identity or mismatched transaction amount cannot authorize charge',()=>{
  assert.equal(classify(null,'uad36-zip').reason,'missing_result');
  assert.equal(classify(sample('SF1'),'hosted-ai').reason,'unsupported_ingestion');
  for(const mutate of [
    p=>p.reportMetadata.reportFormat='2.6',
    p=>p.uadBillingEvidence.valuationServiceCount=2,
    p=>p.uadBillingEvidence.subjectCount=2,
    p=>p.salesComparison.comps.pop(),
    p=>p.salesComparison.comps[0].uadComparableEvidence.currentSaleCandidateCount=2,
    p=>p.salesComparison.comps[0].uadComparableEvidence.ordinal=2,
    p=>p.salesComparison.comps[0].uadComparableEvidence.listingStatus='Unknown',
    p=>p.salesComparison.comps[0].salePrice='999999',
    p=>p.salesComparison.comps[0].adjustedValue='',
  ]){
    const p=sample('SF1');mutate(p);assert.equal(classify(p,'uad36-zip').outcome,'unusable');
  }
});

test('coverage measures specific critical and additional fields without changing eligibility',()=>{
  const p=structuredClone(pdfs.valid);
  const initial=p.extractionAudit.sourceCoverage;
  assert.equal(initial.eligibility.outcome,'usable');
  assert.equal(initial.core.supported,initial.core.total);
  assert.ok(initial.core.total>=21);
  assert.equal(initial.core.notVerified,0);
  assert.ok(initial.otherFirstPageFields.total>0);
  // A missing optional field does not gate an otherwise source-grounded review.
  const first=p.extractionAudit.evidence.firstPageEvidence[0];
  const extra=Object.keys(first).find(k=>!['propertyAddress','city','state','zipCode','grossLivingArea'].includes(k)&&first[k].status==='extracted'&&first[k].bbox);
  assert.ok(extra);
  first[extra].status='missing';
  first[extra].value=null;
  let coverage=summarizeLocalPdfSourceCoverage(p);
  assert.equal(coverage.eligibility.outcome,'usable');
  assert.equal(coverage.otherFirstPageFields.supported,initial.otherFirstPageFields.supported-1);
  // One missing critical amount blocks a charge even if almost all measured fields are supported.
  p.extractionAudit.evidence.comparables[0].fields.salePrice.status='missing';
  coverage=summarizeLocalPdfSourceCoverage(p);
  assert.equal(coverage.core.notVerified,1);
  assert.equal(coverage.eligibility.outcome,'unusable');
  assert.deepEqual(coverage.core.groups[1].fields.find(f=>f.field==='salePrice'),{field:'salePrice',status:'not_verified'});
  // A report-level issue matters even with 100% of measured core evidence.
  const unknown=structuredClone(pdfs.valid);
  unknown.extractionAudit.evidence.issues.push({code:'new_unknown_parser_warning'});
  coverage=summarizeLocalPdfSourceCoverage(unknown);
  assert.equal(coverage.core.notVerified,0);
  assert.equal(coverage.eligibility.outcome,'unusable');
  assert.equal(pdfs.scan.extractionAudit.sourceCoverage,null);
});
