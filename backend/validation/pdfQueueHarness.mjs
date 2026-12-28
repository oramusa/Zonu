import { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

// Replace external transports only. Production route, PDF analysis/parser,
// worker processor, scoring, policy rules and SQL persistence run unchanged.
// This is not a live Redis/BullMQ scheduling or provider-accuracy test.
const jobs = [];
let processor, providerCalls = 0, failProvider = false;
mock.module('ioredis', { defaultExport: class Redis {} });
mock.module('bullmq', { namedExports: {
  Queue: class Queue {
    constructor(name, options) { this.options = options; }
    async add(name, data, options) { jobs.push({ name, data, options }); return { id: String(jobs.length) }; }
  },
  Worker: class Worker {
    constructor(name, fn) { processor = fn; }
    on() {}
  },
} });
mock.module('@anthropic-ai/sdk', { defaultExport: class Anthropic {
  messages = { create: async request => {
    providerCalls++;
    assert.equal(request.messages[0].content[0].source.media_type, 'application/pdf');
    assert.equal(Buffer.from(request.messages[0].content[0].source.data, 'base64').subarray(0, 5).toString(), '%PDF-');
    if (failProvider) throw new Error('Synthetic provider failure');
    return { id: 'synthetic-response', model: 'synthetic-model', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({
        subject: { address: 'Synthetic Test Property' }, siteAndImprovements: {},
        salesComparison: { appraisedValue: '300000', comps: [{ compNumber: 1, salePrice: '300000' }] },
        narrativeTexts: { neighborhoodDescription: 'Synthetic narrative for source verification.' },
      }) }] };
  } };
} });
const { config } = await import('../src/config.js');
config.jwtSecret = 'synthetic-pdf-queue-test-secret';
const { pool } = await import('../src/db.js');
const { signToken } = await import('../src/auth.js');
const { analyzeRouter } = await import('../src/routes/analyze.js');
const db = new PGlite();
const originalQuery = pool.query;
let server;
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = (sql, params) => db.query(sql, params);
  const owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-owner@example.test','unused') RETURNING *")).rows[0];
  const other = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-other@example.test','unused') RETURNING *")).rows[0];
  const account = (await db.query("INSERT INTO accounts(owner_id,monthly_uploads_included,billing_cycle_reset_at) VALUES ($1,3,now()+interval '1 month') RETURNING id", [owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[account.id,owner.id]);
  pool.connect = async () => ({ query: (sql, params) => db.query(sql, params), release() {} });
  const app = express();
  app.use('/api', analyzeRouter);
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/analyze';
  const headers = user => ({ Authorization: 'Bearer ' + signToken(user) });
  async function upload(context) {
    const body = new FormData();
    body.append('file', new Blob(['%PDF-1.7\nSynthetic test payload'], { type: 'application/pdf' }), 'synthetic.pdf');
    body.append('policyContext', typeof context === 'string' ? context : JSON.stringify(context));
    return fetch(base, { method: 'POST', headers: headers(owner), body });
  }
  const context = { programProfile: 'fha', fhaLoanProgram: 'titleII', fhaCaseNumber: 'SYNTHETIC-PDF-CASE',
    reportFormat: '2.6', submissionType: 'new', currentSubmissionDate: '2026-10-18' };
  const response = await upload(context);
  assert.equal(response.status, 200);
  const { id } = await response.json();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].data.policyContext.fhaCaseNumber, context.fhaCaseNumber);
  assert.equal(jobs[0].options.attempts, 3);
  const pending = await fetch(base + '/' + id, { headers: headers(owner) });
  assert.equal((await pending.json()).status, 'pending');
  await processor(jobs[0]);
  const polled = await fetch(base + '/' + id, { headers: headers(owner) });
  assert.equal(polled.status, 200);
  const row = await polled.json();
  assert.equal(row.status, 'done');
  const result = row.result_json;
  assert.equal(result.complianceReview.portal, 'FHA EAD');
  assert.equal(result.complianceReview.status, 'permitted');
  assert.equal(result.complianceReview.context.originalFhaCaseNumber, context.fhaCaseNumber);
  assert.equal(result.complianceReview.context.originalReportFormat, '2.6');
  assert.equal(result.analysisAudit.extraction.method, 'probabilistic-ai-extraction');
  assert.equal(result.analysisAudit.extraction.model, 'synthetic-model');
  assert.ok(result.analysisAudit.extraction.auditRecordedAt);
  assert.equal(result.analysisAudit.extraction.responseCreatedAt, undefined);
  assert.equal(result.analysisAudit.reportMetadata.reportFormat, '2.6');
  assert.equal(result.qualityScore, row.quality_score);
  assert.equal(result.recommendation, row.recommendation);
  assert.equal((await fetch(base + '/' + id, { headers: headers(other) })).status, 403);
  assert.equal((await fetch(base + '/' + id)).status, 401);
  assert.equal(providerCalls, 1);
  for (const invalid of ['{bad', { currentSubmissionDate: '2026-02-30' }]) {
    assert.equal((await upload(invalid)).status, 400);
  }
  assert.equal(jobs.length, 1);
  assert.equal(providerCalls, 1);
  // A later provider failure must not leave a misleading completed report.
  failProvider = true;
  const failedUpload = await upload({});
  const failedId = (await failedUpload.json()).id;
  await assert.rejects(processor(jobs[1]), /Synthetic provider failure/);
  const failed = await fetch(base + '/' + failedId, { headers: headers(owner) });
  const failedRow = await failed.json();
  assert.equal(failedRow.status, 'error');
  assert.equal(failedRow.result_json, null);
  console.log('PDF queue validation passed');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  pool.query = originalQuery;
  await db.close();
  await pool.end();
}
