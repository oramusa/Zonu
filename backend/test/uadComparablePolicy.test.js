import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseUadXml,mapUadToInternalSchema} from '../src/uadMapping.js';
import {attachPolicyReview} from '../src/policyReview.js';

const xml=readFileSync(new URL('./fixtures/uad36/Condo1_Appraisal_v1.4.xml',import.meta.url),'utf8');
const ctx={gse:'fannieMae',currentSubmissionDate:'2027-01-01'};
const fixture=(input=xml)=>mapUadToInternalSchema(parseUadXml(input));
const review=(p,context=ctx,path='uad36-zip')=>attachPolicyReview(p,context,{ingestionPath:path}).complianceReview.fannieMaeComparableReview;

test('Condo1 official sample reports three settled sales and an active listing, never a fourth sale',()=>{
  const p=fixture();
  assert.deepEqual(p.salesComparison.comps.map(c=>[c.uadComparableEvidence.ordinal,c.uadComparableEvidence.listingStatus,c.salePrice,c.uadComparableEvidence.listPrice,c.netAdjustment,c.adjustedValue]),[
    [1,'SettledSale','778000','778000','0','778000'],
    [2,'SettledSale','794000','790000','25000','819000'],
    [3,'SettledSale','765000','768000','-10000','755000'],
    [4,'Active','','769000','20000','789000'],
  ]);
  p.qualityScore=70;
  const r=review(p);
  assert.equal(p.qualityScore,70);
  assert.equal(r.coverage,'uad36-xml');
  assert.equal(r.scoringImpact,'none');
  assert.equal(r.rules[0].status,'observed_minimum');
  assert.deepEqual([r.rules[0].reportedClosed,r.rules[0].reportedNonclosed,r.rules[0].unverified],[3,1,0]);
  assert.ok(r.rules.slice(1).every(rule=>rule.status==='not_assessed'));
  const status=r.rules[0].evidence.find(e=>e.compNumber===4&&e.field==='Reported listing status');
  assert.equal(status.value,'Active');
  assert.equal(status.xmlPath,'VALUATION_ANALYSIS/PROPERTIES/PROPERTY[5]/LISTING_INFORMATIONS/LISTING_INFORMATION/LISTING_INFORMATION_DETAIL/ListingStatusType');
  assert.equal(status.page,undefined);
});

test('missing or duplicate ordinals and missing or conflicting status fields abstain',()=>{
  const variants=[
    xml.replace('<PropertyOrdinalNumber>2</PropertyOrdinalNumber>','<PropertyOrdinalNumber>1</PropertyOrdinalNumber>'),
    xml.replace('<PropertyOrdinalNumber>2</PropertyOrdinalNumber>',''),
    xml.replace('<ListingStatusType>SettledSale</ListingStatusType>',''),
    xml.replace('<ListingStatusType>SettledSale</ListingStatusType>','<ListingStatusType>SettledSale</ListingStatusType><ListingStatusType>Active</ListingStatusType>'),
    xml.replace('<ListingStatusType>Active</ListingStatusType>','<ListingStatusType>Unknown</ListingStatusType>'),
  ];
  for(const v of variants) assert.equal(review(fixture(v)).rules[0].status,'not_assessed');
});

test('pending status is not closed even if the XML contains a sale price; fewer than three triggers review only',()=>{
  const p=fixture(xml.replace('<ListingStatusType>SettledSale</ListingStatusType>','<ListingStatusType>Pending</ListingStatusType>'));
  const r=review(p).rules[0];
  assert.equal(r.status,'review_required');
  assert.deepEqual([r.reportedClosed,r.reportedNonclosed,r.unverified],[2,2,0]);
  assert.match(r.message,/exceptions/);
});

test('explicit source numbering survives reordering and unsupported context cannot assert policy result',()=>{
  const p=fixture(); p.salesComparison.comps.reverse();
  assert.equal(review(p).rules[0].status,'observed_minimum');
  for(const context of [{},{...ctx,currentSubmissionDate:'2026-12-08'}]){
    assert.equal(review(fixture(),context).rules[0].status,'not_assessed');
  }
  for(const context of [{...ctx,gse:'freddieMac'},{...ctx,programProfile:'fha'}]){
    assert.equal(review(fixture(),context),undefined);
  }
  assert.equal(review(fixture(),ctx,'legacy-pdf'),undefined);
});
