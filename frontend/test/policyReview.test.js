import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('policy form exposes separate direct Seller exceptions and date inputs', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { PolicyContextForm } = await server.ssrLoadModule('/src/PolicyReview.jsx');
    const html = renderToStaticMarkup(React.createElement(PolicyContextForm, { value: {}, onChange() {} }));
    assert.ok(html.includes('Fannie Mae direct Seller exception'));
    assert.ok(html.includes('Freddie Mac direct Seller exception'));
    assert.equal((html.match(/type="date"/g) || []).length, 2);
    assert.ok(html.includes('not the appraiser or AMC'));
    assert.ok(html.includes('does not independently verify it'));
    assert.ok(!html.includes('personally received'));
  } finally { await server.close(); }
});

test('unknown context and human-review notice visible in print; old results still render', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { PolicyReviewPanel } = await server.ssrLoadModule('/src/PolicyReview.jsx');
    const result = { complianceReview: { status: 'undetermined', phase: 'exception', findings: [{ message: 'Confirm the Seller’s applicable GSE exception and investor requirements.' }] }, analysisAudit: { notice: 'Human review required' } };
    const html = renderToStaticMarkup(React.createElement(PolicyReviewPanel, { result, print: true }));
    assert.ok(html.includes('undetermined')); assert.ok(html.includes('Human review required')); assert.ok(html.includes('separate') || html.includes('Separate'));
    assert.ok(html.includes('user-supplied and not independently verified'));
    assert.ok(html.includes('appraiser or AMC cannot authorize a Seller exception'));
    assert.ok(html.includes('<details open="">'));
    assert.equal(renderToStaticMarkup(React.createElement(PolicyReviewPanel, { result: {} })), '');
  } finally { await server.close(); }
});

test('FHA form and report use EAD case context without GSE Seller-exception controls', async () => {
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { PolicyContextForm, PolicyReviewPanel } = await server.ssrLoadModule('/src/PolicyReview.jsx');
    const form = renderToStaticMarkup(React.createElement(PolicyContextForm, { value: { programProfile: 'fha' }, onChange() {} }));
    assert.ok(form.includes('Current FHA case number')); assert.ok(form.includes('HECM'));
    assert.ok(!form.includes('Fannie Mae direct Seller exception'));
    assert.ok(!form.includes('Current Document File Identifier'));
    const report = renderToStaticMarkup(React.createElement(PolicyReviewPanel, { result: { complianceReview: { portal: 'FHA EAD', status: 'permitted', phase: 'optional-broad-production', findings: [] } } }));
    assert.ok(report.includes('FHA EAD policy review')); assert.ok(report.includes('Not announced'));
  } finally { await server.close(); }
});

test('separate Fannie Mae comparable review shows source and abstention in screen and print', async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {FannieMaeComparableReviewPanel}=await server.ssrLoadModule('/src/PolicyReview.jsx');
    const review={sourceDate:'2025-06-04',applicability:'selected',rules:[
      {code:'FN-SCA-RANGE',label:'Indicated sales comparison value range',status:'review_required',message:'Review the reported evidence.',source:'https://selling-guide.fanniemae.com/sel/b4-1.3-09/adjustments-comparable-sales',section:'B4-1.3-09',indicatedValue:'500000.01',minimum:'300000.00',maximum:'500000.00',evidence:[{compNumber:4,field:'Adjusted sale price',value:'500000',page:5,bbox:[1,2,3,4]}]},
      {code:'FN-CLOSED-COMPS',label:'Minimum closed comparable sales',status:'not_assessed',message:'Closed-sale status not verified.',source:'https://selling-guide.fanniemae.com/sel/b4-1.3-08/comparable-sales',section:'B4-1.3-08'}
    ]};
    for(const print of [false,true]){
      const html=renderToStaticMarkup(React.createElement(FannieMaeComparableReviewPanel,{review,print}));
      for(const phrase of ['Fannie Mae Policy Review','Review required','Not assessed','$500,000.01','$300,000.00','$500,000.00','Comp #4 · Adjusted sale price: $500,000.00 · Page 5','B4-1.3-09','No compliance certification']) assert.ok(html.includes(phrase),phrase);
      assert.equal(html.includes('<details open=""'),print);
    }
  } finally {await server.close();}
});

test('UAD 3.6 policy panel labels XML provenance and never invents a PDF page',async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {FannieMaeComparableReviewPanel}=await server.ssrLoadModule('/src/PolicyReview.jsx');
    const review={coverage:'uad36-xml',sourceDate:'2026-12-09',applicability:'selected',rules:[
      {code:'FN-CLOSED-COMPS',label:'Minimum closed comparable sales',status:'observed_minimum',message:'Reported only.',source:'https://singlefamily.fanniemae.com/media/42571/display#page=109',section:'SB4-1.3-08',reportedClosed:3,reportedNonclosed:1,unverified:0,evidence:[{compNumber:4,field:'Reported listing status',format:'text',value:'Active',xmlPath:'VALUATION_ANALYSIS/PROPERTIES/PROPERTY[5]/LISTING_INFORMATIONS/LISTING_INFORMATION/LISTING_INFORMATION_DETAIL/ListingStatusType'}]}
    ]};
    for(const print of [false,true]){
      const html=renderToStaticMarkup(React.createElement(FannieMaeComparableReviewPanel,{review,print}));
      assert.match(html,/UAD 3.6 XML reported status only/);
      assert.match(html,/Comp #4 · Reported listing status: Active · XML:/);
      assert.ok(!html.includes('Page undefined'));
      assert.ok(!html.includes('Selected legacy Form 1004'));
      assert.equal(html.includes('<details open=""'),print);
    }
  } finally {await server.close();}
});
