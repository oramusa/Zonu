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
