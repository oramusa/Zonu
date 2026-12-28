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
        {compNumber:7,total:1,evaluatedFields:['interiorQuality'],red:1,flags:[{fieldKey:'interiorQuality',severity:'red',preliminary:true}]},
        {compNumber:4,total:1,evaluatedFields:['interiorQuality'],yellow:1,flags:[{fieldKey:'interiorQuality',severity:'yellow',preliminary:true},{fieldKey:'interiorCondition',severity:'red',preliminary:true}]}
      ]}
    };
    const render = () => renderToStaticMarkup(React.createElement(CompareTable,{result,printMode:true}));
    const html = render();
    assert.match(html, /Comp #4/);
    assert.match(html, /Comp #7/);
    assert.match(html, /background:#fffbeb[^>]*>Q2<\/td>/);
    assert.match(html, /background:#fef2f2[^>]*>Q4<\/td>/);
    assert.match(html, /background:transparent[^>]*>C2<\/td>/);
    assert.doesNotMatch(html, />risk score<\/div>/);
    result._scoreDetail.preliminary = false;
    assert.doesNotMatch(render(), /background:#(?:fffbeb|fef2f2)/);
  } finally { await server.close(); }
});
