import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('Bulk Upload advertises only supported UAD bundles and directs PDF users to local Batch Mode', async () => {
  const server = await createServer({server:{middlewareMode:true,hmr:false},appType:'custom',optimizeDeps:{noDiscovery:true,include:[]}});
  try {
    const {default:Tab} = await server.ssrLoadModule('/src/BulkUploadTab.jsx');
    const html = renderToStaticMarkup(React.createElement(Tab,{}));
    assert.match(html,/Upload UAD 3.6 ZIP Bundle/);
    assert.match(html,/Single Upload or Batch Mode/);
    assert.match(html,/maximum 256 MB per bundle, 100 MB per UAD ZIP/);
    assert.match(html,/hosted AI is disabled/);
    assert.doesNotMatch(html,/bulkPdfInput|Upload Multiple PDFs|Anthropic/);
    assert.match(html,/id="bulkZipInput"[^>]*accept="\.zip"/);
  } finally { await server.close(); }
});
