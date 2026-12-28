import { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

// Replace external transports only. Production route, PDF analysis/parser,
// worker processor, scoring, policy rules and SQL persistence run unchanged.
// This is not a live Redis/BullMQ scheduling or provider-accuracy test.
const jobs = [];
let processor, providerCalls = 0;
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
  messages = { create: async () => { providerCalls++; throw new Error('Hosted AI forbidden'); } };
} });
const { config } = await import('../src/config.js');
config.jwtSecret = 'synthetic-pdf-queue-test-secret';
const { pool } = await import('../src/db.js');
const { signToken } = await import('../src/auth.js');
const { analyzeRouter } = await import('../src/routes/analyze.js');
const db = new PGlite();
const originalQuery = pool.query;
const originalConnect = pool.connect;
const fixtureDir = await fs.mkdtemp(join(tmpdir(), 'pdf-queue-test-'));
let server;
try {
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = (sql, params) => db.query(sql, params);
  pool.connect = async () => ({ query: (sql, params) => db.query(sql, params), release() {} });
  const fixturePath = join(fixtureDir, 'fixture.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c', 'from test_parser import fixture; import sys; fixture(sys.argv[1])', fixturePath], { cwd: fileURLToPath(new URL('../local_pdf/', import.meta.url)), timeout: 30000 });
  const pdf = await fs.readFile(fixturePath);
  const owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-owner@example.test','unused') RETURNING *")).rows[0];
  const other = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-other@example.test','unused') RETURNING *")).rows[0];
  const account = (await db.query('INSERT INTO accounts(owner_id, monthly_uploads_included) VALUES ($1, 3) RETURNING id', [owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')", [account.id, owner.id]);
  const app = express();
  app.use('/api', analyzeRouter);
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/analyze';
  const headers = user => ({ Authorization: 'Bearer ' + signToken(user) });
  async function upload(context, user = owner, bytes = pdf) {
    const body = new FormData();
    body.append('file', new Blob([bytes], { type: 'application/pdf' }), 'synthetic.pdf');
    body.append('policyContext', typeof context === 'string' ? context : JSON.stringify(context));
    return fetch(base, { method: 'POST', headers: headers(user), body });
  }
  const context = { programProfile: 'fha', fhaLoanProgram: 'titleII', fhaCaseNumber: 'SYNTHETIC-PDF-CASE',
    reportFormat: '2.6', submissionType: 'new', currentSubmissionDate: '2026-10-18' };
  assert.equal((await upload(context, other)).status, 403);
  assert.equal(jobs.length, 0);
  const custom = {grossLivingArea:{minor:3,major:5}};
  await db.query('INSERT INTO account_risk_profiles(account_id,thresholds) VALUES ($1,$2::jsonb)',[account.id,JSON.stringify(custom)]);
  const response = await upload(context);
  assert.equal(response.status, 200);
  const { id } = await response.json();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].data.policyContext.fhaCaseNumber, context.fhaCaseNumber);
  assert.equal(jobs[0].options.attempts, 3);
  const pending = await fetch(base + '/' + id, { headers: headers(owner) });
  assert.equal((await pending.json()).status, 'pending');
  assert.deepEqual(jobs[0].data.riskThresholds.grossLivingArea,custom.grossLivingArea);
  await db.query('DELETE FROM account_risk_profiles WHERE account_id=$1',[account.id]);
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
  assert.equal(result.analysisAudit.extraction.method, 'local-pdfplumber');
  assert.equal(result.analysisAudit.extraction.providerCalls, 0);
  assert.equal(result.salesComparison.appraisedValue, '305000');
  assert.equal(result.siteAndImprovements.grossLivingArea, '1850');
  assert.equal(result.salesComparison.comps.length, 3);
  assert.deepEqual(result._scoreDetail.riskProfile.thresholds.grossLivingArea,custom.grossLivingArea);
  assert.ok(result._scoreDetail.compScores.some(c=>c.flags.some(f=>f.fieldKey==='grossLivingArea' && f.severity==='red')));
  assert.equal(result.qualityScore, null);
  assert.equal(row.quality_score, null);
  assert.equal(result.recommendation, 'review');
  assert.equal(result.analysisAudit.extraction.responseCreatedAt, undefined);
  assert.equal(result.analysisAudit.reportMetadata.reportFormat, '2.6');
  assert.equal(result.qualityScore, row.quality_score);
  assert.equal(result.recommendation, row.recommendation);
  assert.equal((await fetch(base + '/' + id, { headers: headers(other) })).status, 403);
  assert.equal((await fetch(base + '/' + id)).status, 401);
  assert.equal(providerCalls, 0);
  for (const invalid of ['{bad', { currentSubmissionDate: '2026-02-30' }]) {
    assert.equal((await upload(invalid)).status, 400);
  }
  assert.equal(jobs.length, 1);
  assert.equal(providerCalls, 0);
  const standardUpload = await upload(context);
  assert.equal(standardUpload.status,200);
  const standardId = (await standardUpload.json()).id;
  await processor(jobs[1]);
  const standardRow = await (await fetch(base+'/'+standardId,{headers:headers(owner)})).json();
  assert.deepEqual(standardRow.result_json._scoreDetail.riskProfile.thresholds.grossLivingArea,{minor:15,major:20});
  assert.ok(!standardRow.result_json._scoreDetail.compScores.some(c=>c.flags.some(f=>f.fieldKey==='grossLivingArea')));
  const historical = await (await fetch(base+'/'+id,{headers:headers(owner)})).json();
  assert.deepEqual(historical.result_json._scoreDetail,result._scoreDetail);
  // A later provider failure must not leave a misleading completed report.
  const failedUpload = await upload({}, owner, Buffer.from('%PDF-1.7\nInvalid PDF'));
  assert.equal(failedUpload.status, 200);
  const failedId = (await failedUpload.json()).id;
  await assert.rejects(processor(jobs[2]), /Local PDF extraction failed/);
  const failed = await fetch(base + '/' + failedId, { headers: headers(owner) });
  const failedRow = await failed.json();
  assert.equal(failedRow.status, 'error');
  assert.equal(failedRow.result_json, null);
  assert.equal((await upload(context)).status, 402);
  assert.equal(jobs.length, 3);
  assert.equal(providerCalls, 0);
  console.log('PDF queue validation passed');
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await fs.rm(fixtureDir, { recursive: true, force: true });
  await db.close();
  await pool.end();
}
