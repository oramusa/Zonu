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
