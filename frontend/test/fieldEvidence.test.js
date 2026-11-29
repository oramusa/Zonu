import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
test('screen/print policy panel shows evidence without inventing missing coordinates', async () => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, include: [] } });
  try {
    const { PolicyReviewPanel } = await server.ssrLoadModule('/src/PolicyReview.jsx');
    const result = { fieldReconciliation: { version: 'pdf-xml-fields-v1', reviewRequired: true, fields: [{ field: 'grossLivingArea', status: 'MISMATCH', pdf: { value: 1850, documentId: 'synthetic', rawValue: '<untrusted>' }, xml: { value: 1580, xmlPath: '/synthetic' } }] } };
    for (const print of [false, true]) {
      const html = renderToStaticMarkup(React.createElement(PolicyReviewPanel, { result, print }));
      assert.ok(html.includes('MISMATCH')); assert.ok(html.includes('page unavailable'));
      assert.ok(html.includes('/synthetic')); assert.ok(html.includes('&lt;untrusted&gt;'));
      assert.ok(!html.includes('<untrusted>'));
    }
  } finally { await server.close(); }
});
