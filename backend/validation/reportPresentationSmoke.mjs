// Synthetic source-to-render regression: no provider call, customer PDF or DB.
// Build frontend first, then run: node validation/reportPresentationSmoke.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import puppeteer from 'puppeteer';
import { finalizePdfAnalysis } from '../src/pdfAnalysisResult.js';

const longSource = 'Synthetic county records and independent verification reference ending KEEP-END';
const result = finalizePdfAnalysis({
  subject: { address: 'Synthetic validation property', propertyRights: 'Fee Simple' },
  siteAndImprovements: { grossLivingArea: '1000', bathrooms: '1.0',
    heatingCooling: 'FWA/Central Air Conditioning', garage: 'Garage narrative', otherFeatures: 'Appliance hood' },
  salesComparison: { appraisedValue: '100000', subjectSalePrice: '90000', subjectPricePerSqft: '90.00',
    subjectHeatingCooling: 'GFWA/No Air', subjectGarageCarport: '2gbi1dw', subjectOtherFeatures: 'None', subjectView: 'N;Trees;',
    subjectDesignStyle: 'DT1;Ranch', subjectDataSourceValue: longSource,
    subjectEffectiveDateSource: '02/03/2024', comps: Array.from({ length: 4 }, (_, i) => ({
      compNumber: i + 1, address: `Synthetic comparable ${i + 1}`, salePrice: '100000',
      grossLivingArea: '1000', pricePerSqft: '100.00 sq. ft.', aboveGradeBaths: i ? '1.0' : '1.1',
      view: 'N;Trees;', designStyle: 'DT1;Ranch', dataSourceValue: longSource,
      effectiveDateSource: '02/03/2024', basementFinished: '400sf200sfwo',
    })) },
});
const dist = new URL('../../frontend/dist/', import.meta.url).pathname;
let server, browser;
const output = await fs.mkdtemp(path.join(os.tmpdir(), 'report-presentation-'));
try {
  const app = express();
  app.get('/api/report/:id/print-data', (req, res) => res.json({ status: 'done',
    quality_score: result.qualityScore, recommendation: result.recommendation, result_json: result }));
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(dist + 'index.html'));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith(origin) ? request.continue() : request.abort());
  await page.goto(origin + '/report/synthetic/print?token=synthetic');
  await page.waitForFunction(() => document.body.textContent.includes('Synthetic validation property'));
  await page.emulateMediaType('print');
  const rendered = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('tr')];
    const sources = rows.filter(row => row.textContent.includes('KEEP-END'));
    const rates = rows.filter(row => row.textContent.includes('Price per Sq Ft'));
    return {
      text: document.body.textContent,
      sources: sources.map(row => [...row.querySelectorAll('td')].slice(1).map(cell => ({
        text: cell.textContent, whiteSpace: getComputedStyle(cell).whiteSpace,
        overflow: getComputedStyle(cell).overflow,
        fits: cell.scrollWidth <= cell.clientWidth + 1,
      }))),
      rates: rates.map(row => row.textContent),
      legendInHeader: [...document.querySelectorAll('thead th')].some(cell =>
        cell.textContent.includes('Major field difference — see field explanation')),
      orphanLegends: [...document.querySelectorAll('span')].filter(el =>
        el.textContent.trim() === 'Major field difference — see field explanation' && !el.closest('thead')).length,
    };
  });
  assert.ok(rendered.text.includes('Lower Score Band'));
  assert.ok(rendered.text.includes('1 full / 1 half'));
  assert.ok(rendered.text.includes('02/03/2024'));
  assert.ok(rendered.text.includes('N;Trees;'));
  assert.ok(rendered.text.includes('DT1;Ranch'));
  assert.equal(rendered.sources.length, 1);
  for (const cell of rendered.sources[0]) {
    assert.ok(cell.text.endsWith('KEEP-END'));
    assert.equal(cell.fits, true);
    assert.notEqual(cell.whiteSpace, 'nowrap');
    assert.notEqual(cell.overflow, 'hidden');
  }
  assert.ok(rendered.rates[0].includes('$100.00/sq ft'));
  assert.ok(rendered.rates[0].includes('$90.00/sq ft'));
  assert.ok(rendered.text.includes('Subject source conflict: Heating/Cooling'));
  assert.ok(rendered.text.includes('neither value was overwritten'));
  assert.ok(rendered.text.includes('$90K'));
  assert.ok(!rendered.rates[0].includes('100.00 sq. ft.'));
  assert.equal(rendered.legendInHeader, true);
  assert.equal(rendered.orphanLegends, 0);
  assert.deepEqual(errors, []);
  const pdf = path.join(output, 'synthetic-report.pdf');
  await page.pdf({ path: pdf, format: 'Letter', printBackground: true });
  assert.ok((await fs.stat(pdf)).size > 5000);
  console.log('PASS: bath-count explanation, subject references, currency units, neutral headline and untruncated print cells');
  console.log(`Synthetic PDF: ${pdf}`);
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
}
