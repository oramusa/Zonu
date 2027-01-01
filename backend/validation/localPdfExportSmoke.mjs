/** Offline smoke test: actual browser PDF export, with a local print-data stub.
 * Usage (after frontend build): node validation/localPdfExportSmoke.mjs [public-total-sample.pdf]
 * Requires installed Python parser/test dependencies, Puppeteer Chromium and pdftotext.
 * No production services or paid AI. Do not pass confidential customer reports.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from '../src/config.js';
import { extractLocalPdf } from '../src/localPdf.js';
import { renderAnalysisPdf, closeBrowser, EmptyPdfError } from '../src/reportExport.js';

const run = promisify(execFile);
const dist = fileURLToPath(new URL('../../frontend/dist/', import.meta.url));
const parserDir = fileURLToPath(new URL('../local_pdf/', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'local-pdf-export-smoke-'));
const reports = new Map();
let server;

try {
  const synthetic = join(dir, 'certification.pdf');
  await run(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c',
    'from pathlib import Path; from test_certification_layout import fixture; import sys; Path(sys.argv[1]).write_bytes(fixture().getvalue())',
    synthetic], { cwd: parserDir, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  for (const [id, path] of [['certification', synthetic], ['total', process.argv[2]]]) {
    if (!path) continue;
    const result = await extractLocalPdf((await readFile(path)).toString('base64'));
    assert.equal(result.qualityScore, null);
    assert.equal(result.extractionAudit.providerCalls, 0);
    reports.set(id, result);
  }
  const app = express();
  app.get('/api/report/:id/print-data', (req, res) => {
    const result = reports.get(req.params.id);
    if (!result || req.query.token !== 'synthetic-token') return res.status(403).json({ error: 'Synthetic denied print request' });
    res.json({ status: 'done', quality_score: null, recommendation: 'review', result_json: result });
  });
  app.use(express.static(dist));
  // Keep the smoke test offline; the deployed page still uses its normal fonts.
  const html = (await readFile(join(dist, 'index.html'), 'utf8'))
    .replace(/<link\b[^>]*https:\/\/fonts\.(googleapis|gstatic)\.com[^>]*>/g, '');
  app.get('/report/:id/print', (_, res) => res.type('html').send(html));
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  config.frontendUrl = `http://127.0.0.1:${server.address().port}`;

  for (const id of reports.keys()) {
    const output = join(dir, id + '-export.pdf');
    const pdf = await renderAnalysisPdf(id, 'synthetic-token');
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    await writeFile(output, pdf);
    const { stdout } = await run('pdftotext', ['-layout', output, '-']);
    const content = stdout.replace(/\s+/g, ' ');
    for (const needle of ['Not Scored', 'Review Required', 'Hosted AI calls: 0', 'Source verification required', 'Not assessed', 'No Fair Housing conclusion', 'Local deterministic extraction']) {
      assert.ok(content.includes(needle), `${id}: missing ${needle}`);
    }
    assert.doesNotMatch(content, /appraisal looks clean|No Concerns Found|No concerning language found/i);
    if (id === 'certification') {
      for (const needle of ['Subject inspection type', 'Comparable sales inspection type', 'Exterior from street', '2026-12-01', '2026-12-02', 'not independently verified']) {
        assert.ok(content.toLowerCase().includes(needle.toLowerCase()), `${id}: missing ${needle}`);
      }
      assert.ok(!content.includes('2026-12-03'), 'Unselected date must not be exported');
    } else {
      assert.match(content, /Comp #4/);
      assert.match(content, /Comp #5/);
      assert.doesNotMatch(content, /Comp #6/);
      assert.match(content, /516,000|516000/);
      assert.match(content, /568,900|568900/);
      assert.match(content, /Preliminary internal risk indicators/);
      assert.match(content, /Comp #4 · condition: .*? · Page 5 · Bounds:/);
    }
    console.log(`${id}: actual PDF export passed (${pdf.length} bytes)`);
  }
  await assert.rejects(() => renderAnalysisPdf('denied', 'synthetic-token'), EmptyPdfError);
  console.log('denied print-data: rejected before PDF generation');
} finally {
  await closeBrowser();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
