import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('local Form 1004 preserves unscored status and source evidence', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { computeScore, buildSubjectValues, plainLanguageSummary, scoreColor } = await server.ssrLoadModule('/src/reportHelpers.js');
    const { default: Panel } = await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const result = {
      qualityScore: null, recommendation: 'review',
      siteAndImprovements: { grossLivingArea: '1192' },
      salesComparison: { appraisedValue: '520000', comps: [{ compNumber: 1, salePrice: '550000', grossLivingArea: '1300' }] },
      extractionAudit: { method: 'local-pdfplumber', providerCalls: 0, evidence: {
        issues: [{ code: 'partial_coordinate_grid', page: 4 }],
        comparables: [{ number: 1, adjustments: [
          { label: 'Site', value: '0', status: 'extracted', page: 4 },
          { label: 'Quality', value: '-15000', status: 'extracted', page: 4 },
          { label: 'Condition', value: '15000', status: 'extracted', page: 4 },
          { label: 'Heating', value: null, raw: '', bbox: [1,2,3,4], status: 'missing', page: 4 }
        ] }]
      } }
    };
    assert.equal(computeScore(result).score, null);
    assert.deepEqual(computeScore(result).compScores, []);
    assert.equal(buildSubjectValues(result).salePrice, '—');
    assert.equal(buildSubjectValues(result).grossLivingArea, '1192');
    assert.equal(scoreColor(null), '#64748b');
    assert.match(plainLanguageSummary(result), /no risk score/);
    const html = renderToStaticMarkup(React.createElement(Panel, { result }));
    for (const expected of ['Hosted AI calls: 0', 'Adjustment cells captured: 4', 'Partial grid extraction', 'Blank source cell', '-$15,000', '+$15,000', '>$0</div>', 'page 4']) assert.ok(html.includes(expected), expected);
    assert.equal(renderToStaticMarkup(React.createElement(Panel, { result: { qualityScore: 12 } })), '');
    assert.equal(computeScore({ salesComparison: { comps: [] } }).score, 0);
  } finally { await server.close(); }
});

test('CompareTable renders only verified preliminary flags by comparable identity', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { CompareTable } = await server.ssrLoadModule('/src/App.jsx');
    const result = {
      extractionAudit: { method: 'local-pdfplumber' },
      salesComparison: { comps: [{compNumber: 4, qualityOfConstruction:'Q2', condition:'C2', grossLivingArea:'1300'}, {compNumber: 7, qualityOfConstruction:'Q4', condition:'C4'}] },
      _scoreDetail: { score:null, preliminary:true, subjectValues:{qualityOfConstruction:'Q3',condition:'C3'}, compScores:[
        {compNumber:7,total:1,evaluatedFields:['interiorQuality','exteriorQuality'],unevaluatedFields:['interiorCondition','exteriorCondition'],red:1,flags:[{fieldKey:'interiorQuality',severity:'red',preliminary:true}]},
        {compNumber:4,total:1,evaluatedFields:['interiorQuality','exteriorQuality','grossLivingArea'],unevaluatedFields:['interiorCondition','exteriorCondition'],yellow:1,flags:[{fieldKey:'interiorQuality',severity:'yellow',preliminary:true},{fieldKey:'interiorCondition',severity:'red',preliminary:true}]}
      ]}
    };
    const render = () => renderToStaticMarkup(React.createElement(CompareTable,{result,printMode:true}));
    const html = render();
    assert.match(html, /Comp #4/);
    assert.match(html, /Comp #7/);
    assert.match(html, /data-risk-state="minor" data-risk-field="qualityOfConstruction" data-risk-comp="4"[^>]*background:#fffbeb[^>]*>Q2<div[^>]*>Minor<\/div>/);
    assert.match(html, /data-risk-state="major" data-risk-field="qualityOfConstruction" data-risk-comp="7"[^>]*background:#fef2f2[^>]*>Q4<div[^>]*>Major<\/div>/);
    assert.match(html, /data-risk-state="not-assessed" data-risk-field="condition" data-risk-comp="4"[^>]*>C2<div[^>]*>Not assessed<\/div>/);
    assert.match(html, /data-risk-state="checked" data-risk-field="grossLivingArea" data-risk-comp="4"[^>]*>1,300 sq ft<div[^>]*>Checked<\/div>/);
    assert.match(html, /data-comp-coverage="4">2 \/ 7 assessed/);
    assert.match(html, /data-comp-coverage="7">1 \/ 7 assessed/);
    assert.doesNotMatch(html, /data-risk-field="salePrice"/);
    assert.doesNotMatch(html, />risk score<\/div>/);
    result._scoreDetail.abstentionReason='multiple_first_page_records';
    assert.doesNotMatch(render(),/data-risk-state="(?:checked|major|minor)"/);
    delete result._scoreDetail.abstentionReason;
    result._scoreDetail.compScores.push({...result._scoreDetail.compScores[1]});
    assert.match(render(), /data-comp-coverage="4">Coverage unavailable/);
    result._scoreDetail.compScores.pop();
    result._scoreDetail.preliminary = false;
    assert.doesNotMatch(render(), /background:#(?:fffbeb|fef2f2)/);
    assert.doesNotMatch(render(), /data-risk-state="checked"/);
  } finally { await server.close(); }
});

test('screen and print retain continuation identities and preliminary certification dates', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { default: Panel } = await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const { CompareTable } = await server.ssrLoadModule('/src/App.jsx');
    const { computeScore } = await server.ssrLoadModule('/src/reportHelpers.js');
    const selectionEvidence = { value: true, raw: 'X', status: 'extracted', page: 9, bbox: [316,190,324,198] };
    const date = (value, page) => ({ value, status: 'extracted', page, bbox: [430,200,475,210], selectionEvidence });
    const comps = [1, 2, 3, 4, 5];
    const result = {
      qualityScore: null, recommendation: 'review',
      salesComparison: { comps: comps.map(compNumber => ({ compNumber, salePrice: '400000' })) },
      extractionAudit: {
        method: 'local-pdfplumber', providerCalls: 0,
        evidence: {
          issues: [{ code: 'partial_coordinate_grid', page: 5 }],
          comparables: comps.map(number => ({
            number,
            adjustments: [{ label: 'Site', value: '0', raw: '0', status: 'extracted', page: number > 3 ? 5 : 4 }]
          })),
          certificationEvidence: [{
            page: 9, status: 'preliminary',
            signatureVerification: 'not_performed', licenseVerification: 'not_performed',
            inspectionFields: {
              subjectInspectionType: { value: 'Exterior from street', status: 'extracted', page: 9, bbox: [316,190,560,198], selectionEvidence },
              subjectInspectionDate: date('2026-12-01', 9),
              comparablesInspectionDate: date('2026-12-02', 9)
            }
          }]
        }
      }
    };
    for (const printMode of [false, true]) {
      const panel = renderToStaticMarkup(React.createElement(Panel, { result, printMode }));
      const table = renderToStaticMarkup(React.createElement(CompareTable, { result, printMode }));
      assert.match(panel, /Comparables extracted: 5/);
      assert.match(panel, /Comp #4/);
      assert.match(panel, /Comp #5/);
      assert.doesNotMatch(panel, /Comp #6/);
      assert.match(table, /Comp #4/);
      assert.match(table, /Comp #5/);
      assert.doesNotMatch(table, /Comp #6/);
      assert.match(panel, /Subject inspection type/);
      assert.match(panel, /Exterior from street · Page 9/);
      assert.match(panel, /Selected checkbox · Page 9 · Bounds: 316.00, 190.00, 324.00, 198.00/);
      assert.match(panel, /2026-12-01 · Page 9/);
      assert.match(panel, /2026-12-02 · Page 9/);
      assert.match(panel, /Signature authenticity and license validity have not been verified/);
      assert.match(panel, /no risk score has been produced/);
      assert.equal(computeScore(result).score, null);
    }
  } finally { await server.close(); }
});

test('local risk review shows exact comparable provenance and never declares an unassessed report clean', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { LocalPdfRiskFindings, LocalPdfFairHousingPending } = await server.ssrLoadModule('/src/LocalPdfRiskReview.jsx');
    const flags = [
      {comp:4, field:'Gross Living Area', severity:'red', explanation:'Internal review threshold', fieldEvidence:[
        {role:'subject',field:'grossLivingArea',value:'1000',page:4,bbox:[10,20,30,40]},
        {role:'comparable',compNumber:4,field:'grossLivingArea',value:'1400',page:5,bbox:[90,20,110,40]}
      ]},
      {comp:5,field:'Condition', severity:'yellow',explanation:'Older saved finding'}
    ];
    const render = (value) => renderToStaticMarkup(React.createElement(LocalPdfRiskFindings,{result:{flags:value}}));
    const markup=render(flags);
    assert.match(markup,/Major · Comp #4 · Gross Living Area/);
    assert.match(markup,/Subject · grossLivingArea: 1000 · Page 4 · Bounds: 10.00, 20.00, 30.00, 40.00/);
    assert.match(markup,/Comp #4 · grossLivingArea: 1400 · Page 5 · Bounds: 90.00, 20.00, 110.00, 40.00/);
    assert.match(markup,/Field-level source evidence unavailable/);
    assert.match(render([]),/Source review remains required/);
    assert.doesNotMatch(render([]),/looks clean/i);
    const bias=renderToStaticMarkup(React.createElement(LocalPdfFairHousingPending));
    assert.match(bias,/Not assessed/);
    assert.match(bias,/No Fair Housing conclusion/);
    assert.doesNotMatch(bias,/No Concerns Found|No concerning language found/);
  } finally { await server.close(); }
});

test('local comparable coverage counts legacy ratings once and does not infer absent check data', async () => {
  const server = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const { LocalPdfRiskFindings } = await server.ssrLoadModule('/src/LocalPdfRiskReview.jsx');
    const result = {flags:[],salesComparison:{comps:[{compNumber:1},{compNumber:4,grossLivingArea:'1000',qualityOfConstruction:'Q3',condition:'C3'},{compNumber:5}]},_scoreDetail:{preliminary:true,compScores:[
      {compNumber:4,flags:[],evaluatedFields:['grossLivingArea','interiorQuality','exteriorQuality','interiorCondition'],unevaluatedFields:['exteriorCondition','site','actualAge','netAdjustmentPct','grossAdjustmentPct']},
      {compNumber:1,flags:[],evaluatedFields:[],unevaluatedFields:['grossLivingArea']},
    ]}};
    const render = r => renderToStaticMarkup(React.createElement(LocalPdfRiskFindings,{result:r}));
    const markup = render(result);
    assert.match(markup,/Comp #1: 0 of 7 preliminary checks evaluated/);
    assert.match(markup,/Comp #4: 2 of 7 preliminary checks evaluated/);
    assert.match(markup,/Checked: Gross living area, Quality of construction/);
    assert.match(markup,/Not checked: Actual age, Site, Condition, Net adjustment %, Gross adjustment %/);
    assert.match(markup,/Comp #5: Coverage unavailable/);
    assert.doesNotMatch(markup,/Comp #2:/);
    assert.match(markup,/Checked does not mean compliant/);
    assert.match(render({flags:[]}),/Comparable check coverage unavailable/);
    result._scoreDetail.compScores.push({...result._scoreDetail.compScores[0]});
    assert.match(render(result),/Comp #4: Coverage unavailable/);
  } finally { await server.close(); }
});

test('source discrepancies show expected, reported, difference and exact comparable in screen and print', async () => {
  const server = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {default:Panel} = await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const result = {extractionAudit:{method:'local-pdfplumber',providerCalls:0,evidence:{issues:[
      {code:'adjusted_price_discrepancy',comparable:4,page:5,calculated:'480000',printed:'480000.01',difference:'0.01'},
      {code:'gross_adjustment_discrepancy',comparable:2,page:4,calculated:'18.1',printed:'18.0',difference:'-0.1'},
      {code:'net_adjustment_discrepancy',comparable:5},
      {code:'nonpositive_comparable_value',comparable:1,field:'salePrice'}
    ]}}};
    for (const printMode of [false,true]) {
      const html = renderToStaticMarkup(React.createElement(Panel,{result,printMode}));
      for (const expected of ['Comp #4 · Adjusted sale price mismatch (page 5)','Expected (calculated): $480,000.00','Reported in PDF: $480,000.01','Difference (reported − expected): +$0.01','Comp #2 · Gross adjustment percentage mismatch (page 4)','Expected (calculated): 18.1%','Reported in PDF: 18.0%','Difference (reported − expected): -0.1 pp','Comp #5 · Net adjustment mismatch','Expected (calculated): Unavailable','Comp #1 · nonpositive comparable value','Field: salePrice']) assert.ok(html.includes(expected),expected);
    }
  } finally { await server.close(); }
});

test('Compare Homes shows source arithmetic only in the identified comparable and field', async () => {
  const server = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {CompareTable} = await server.ssrLoadModule('/src/App.jsx');
    const issues = [
      {code:'adjusted_price_discrepancy',comparable:4,page:5,calculated:'480000',printed:'480000.01',difference:'0.01'},
      {code:'gross_adjustment_discrepancy',comparable:2,page:4,calculated:'18.1',printed:'18.0',difference:'-0.1'},
      {code:'net_adjustment_discrepancy',comparable:4,page:5,calculated:'-20000',printed:'-19999',difference:'1'},
      {code:'price_per_sqft_discrepancy',comparable:2,page:4,calculated:'150.00',printed:'150.01',difference:'0.01'},
      {code:'price_per_sqft_discrepancy',field:'subject',page:4,calculated:'150',printed:'151',difference:'1'},
      {code:'adjusted_price_discrepancy',comparable:3,page:4},
    ];
    const result = {extractionAudit:{method:'local-pdfplumber',evidence:{issues,comparables:[{number:4},{number:2}]}},
      salesComparison:{comps:[{compNumber:4,adjustedValue:'480000.01',netAdjustment:'-19999'},{compNumber:2,grossAdjustmentPct:'18.0',pricePerSqFt:'150.01'}]}};
    const render = (printMode) => renderToStaticMarkup(React.createElement(CompareTable,{result,printMode}));
    for (const printMode of [false,true]) {
      const html = render(printMode);
      assert.equal((html.match(/data-source-mismatch=/g)||[]).length,4);
      assert.match(html,/data-source-mismatch="adjusted_price_discrepancy" data-comp-number="4"[^>]*><strong>Source mismatch · Page 5<\/strong><div>Expected: \$480,000\.00<\/div><div>Reported: \$480,000\.01<\/div><div>Difference: \+\$0\.01<\/div>/);
      assert.match(html,/data-source-mismatch="gross_adjustment_discrepancy" data-comp-number="2"[^>]*>.*?Difference: -0\.1 pp/);
      assert.match(html,/data-source-mismatch="net_adjustment_discrepancy" data-comp-number="4"/);
      assert.match(html,/data-source-mismatch="price_per_sqft_discrepancy" data-comp-number="2"/);
      assert.doesNotMatch(html,/data-comp-number="3"/);
      assert.match(html,/not risk findings/);
    }
    result.extractionAudit.evidence.comparables.push({number:4});
    assert.doesNotMatch(render(false),/data-comp-number="4"/);
    result.extractionAudit.evidence.comparables.pop();
    result.extractionAudit.evidence.issues.push({...issues[0]});
    assert.doesNotMatch(render(true),/data-source-mismatch="adjusted_price_discrepancy"/);
    result.salesComparison.comps.push({compNumber:2});
    assert.doesNotMatch(render(true),/data-comp-number="2"/);
  } finally { await server.close(); }
});

test('subject and contract checkbox source review preserves blank, false and ambiguous states', async () => {
  const server = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {default:Panel}=await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const selected=(value)=>({value,status:'extracted',page:3,bbox:[100,110,110,120]});
    const options=[{selected:false,status:'extracted',bbox:[200,210,210,220]},{selected:false,status:'extracted',bbox:[240,210,250,220]}];
    const result={extractionAudit:{method:'local-pdfplumber',providerCalls:0,evidence:{firstPageEvidence:[{
      assignmentType:selected('Purchase Transaction'),
      offeredForSale:selected('No'),
      pud:selected(false),
      financialAssistance:{value:null,status:'missing',page:3,options},
      contractAnalyzed:{value:null,status:'ambiguous',page:3},
      sellerOwnerOfRecord:{value:'Yes',status:'extracted',page:3,bbox:null}
    }]}}};
    for(const printMode of [false,true]){
      const html=renderToStaticMarkup(React.createElement(Panel,{result,printMode}));
      for(const expected of ['Subject and contract source review','Reported value','Purchase Transaction','Unchecked','Not marked','Ambiguous','Not verified','Bounds: 100.00, 110.00, 110.00, 120.00','Not marked ≠ No','Source details']) assert.ok(html.includes(expected),expected);
      for(const [key,value] of [['assignmentType','Purchase Transaction'],['pud','Unchecked'],['offeredForSale','No'],['financialAssistance','Not marked'],['contractAnalyzed','Ambiguous'],['sellerOwnerOfRecord','Not verified']]){
        const row=html.match(new RegExp('<tr[^>]*data-subject-field="'+key+'"[\\s\\S]*?</tr>'))?.[0];
        assert.ok(row?.includes('>'+value+'</td>'),key);
        assert.ok(row?.includes('>3</td>'),key);
        assert.doesNotMatch(row,/Bounds:/);
      }
      const detail=html.match(/<details[^>]*data-subject-source-details[^>]*>/)?.[0];
      assert.ok(detail);
      assert.equal(detail.includes('open=""'),printMode);
    }
    result.extractionAudit.evidence.firstPageEvidence=[{}];
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(Panel,{result})),/Subject and contract source review/);
  } finally { await server.close(); }
});

test('cross-page subject mismatches identify first-page and sales-comparison reported values', async () => {
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try{
    const {default:Panel}=await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const result={extractionAudit:{method:'local-pdfplumber',providerCalls:0,consistencyReview:{findings:[
      {ruleId:'CROSS-PAGE-CONSISTENCY',field:'propertyRights',explanation:'Reported values differ across form pages; review both sources.',evidence:[
        {sourceRole:'Subject — first page',page:3,value:'Fee Simple',bbox:[1,2,3,4]},
        {sourceRole:'Subject — sales comparison',page:4,value:'Leasehold',bbox:[5,6,7,8]}
      ]},
      {ruleId:'CROSS-PAGE-CONSISTENCY',field:'basementArea',explanation:'Reported values differ across form pages; review both sources.',evidence:[
        {sourceRole:'Subject — first page',page:3,value:'1524',bbox:[1,2,3,4]},
        {sourceRole:'Subject — sales comparison',page:4,value:'1500',bbox:[5,6,7,8]}
      ]}
    ]}}};
    for(const printMode of [false,true]){
      const html=renderToStaticMarkup(React.createElement(Panel,{result,printMode}));
      for(const expected of ['Property rights','Basement area (sq ft)','Subject — first page · Page 3: Fee Simple','Subject — sales comparison · Page 4: Leasehold','Subject — first page · Page 3: 1524','Subject — sales comparison · Page 4: 1500'])assert.ok(html.includes(expected),expected);
      assert.match(html,/no risk score has been produced/);
    }
  }finally{await server.close();}
});

test('multiple first-page records visibly abstain from cross-page checks', async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try{
    const {default:Panel}=await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const result={_scoreDetail:{abstentionReason:'multiple_first_page_records'},extractionAudit:{method:'local-pdfplumber',providerCalls:0,
      evidence:{issues:[{code:'cross_page_subject_identity_unverified',pages:[1,3],firstPageRecords:2}]},
      consistencyReview:{score:null,preliminary:true,findings:[]}}};
    for(const printMode of [false,true]){
      const html=renderToStaticMarkup(React.createElement(Panel,{result,printMode}));
      assert.match(html,/Multiple first-page records — cross-page subject checks not assessed/);
      assert.match(html,/Comparable risk checks not assessed — multiple first-page records/);
      assert.match(html,/Verify each report separately \(first-page records: 1, 3\)/);
      assert.match(html,/no risk score has been produced/);
    }
  }finally{await server.close();}
});

test('source coverage presents critical missing fields separately from supplemental source counts',async()=>{
  const server=await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try{
    const {default:Panel}=await server.ssrLoadModule('/src/LocalPdfReviewPanel.jsx');
    const render=coverage=>renderToStaticMarkup(React.createElement(Panel,{printMode:true,result:{extractionAudit:{method:'local-pdfplumber',sourceCoverage:coverage}}}));
    const data={version:'local-pdf-source-coverage-v1',core:{supported:20,total:21,notVerified:1,groups:[{section:'comparable',number:3,fields:[{field:'salePrice',status:'not_verified'}]}]},
      otherFirstPageFields:{supported:55,total:60,notVerified:5,fields:[{field:'heatingFuel',status:'not_verified'}]},eligibility:{outcome:'unusable'}};
    const html=render(data);
    assert.match(html,/20 \/ 21<\/strong> core fields source-supported · 1 not verified/);
    assert.match(html,/55 \/ 60<\/strong> additional first-page fields source-supported · 5 not verified/);
    assert.match(html,/Comp #3:<\/strong> Sale price/);
    assert.match(html,/Core review eligibility not established/);
    assert.match(html,/not the entire PDF or appraisal compliance/);
    assert.doesNotMatch(html,/credit charged|% complete/i);
    assert.match(render(null),/Field-level extraction coverage unavailable/);
  }finally{await server.close();}
});

test('legacy source descriptions and signed time adjustments survive screen and print without ratings', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { CompareTable } = await server.ssrLoadModule('/src/App.jsx');
    const descriptions = {site:'0.5 ACRES',actualAge:'30 +/- YEARS',qualityOfConstruction:'BRICK',condition:'AVERAGE',basementFinished:'FULL, PR',saleOrFinancingConcessions:'CONVENTIONAL'};
    const result = {
      extractionAudit:{method:'local-pdfplumber'},
      salesComparison:{comps:[{compNumber:4,...descriptions,timeAdjustment:'-2500'}]},
      _scoreDetail:{score:null,preliminary:true,subjectValues:descriptions,compScores:[{compNumber:4,total:0,evaluatedFields:[],flags:[]}]}
    };
    for (const printMode of [false,true]) {
      const html=renderToStaticMarkup(React.createElement(CompareTable,{result,printMode}));
      for (const v of [...Object.values(descriptions),'-$2,500']) assert.ok(html.includes(v),v);
      for (const key of ['site','actualAge','qualityOfConstruction','condition']) {
        assert.match(html,new RegExp('data-risk-state="not-assessed" data-risk-field="'+key+'" data-risk-comp="4"'));
      }
      assert.doesNotMatch(html,/data-risk-state="(?:checked|major|minor)"/);
    }
  } finally { await server.close(); }
});
