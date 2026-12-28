import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { pool } from '../src/db.js';
import { config } from '../src/config.js';
import { signToken, signPrintToken } from '../src/auth.js';
import { uadRouter } from '../src/routes/uad.js';
import { historyRouter } from '../src/routes/history.js';
import { reportRouter } from '../src/routes/report.js';

// Real HTTP, middleware, SQL and persistence, isolated from production services.
let db, server, base, owner, other, zip;
const savedQuery = pool.query;
const savedSecret = config.jwtSecret;
const context = { programProfile: 'fha', fhaLoanProgram: 'titleII', fhaCaseNumber: 'SYNTHETIC-CASE-A',
  reportFormat: '2.6', submissionType: 'new', currentSubmissionDate: '2026-10-18' };
before(async () => {
  config.jwtSecret = 'synthetic-policy-route-secret';
  db = new PGlite();
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = (sql, params) => db.query(sql, params);
  owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('owner@example.test','unused') RETURNING *")).rows[0];
  other = (await db.query("INSERT INTO users(email,password_hash) VALUES ('other@example.test','unused') RETURNING *")).rows[0];
  const xml = await fs.readFile(new URL('fixtures/uad36/SF1_Appraisal_v1.4.xml', import.meta.url), 'utf8');
  zip = execFileSync('python', ['-c', 'import sys,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); z.writestr("report.xml",sys.stdin.read()); z.writestr("report.pdf","%PDF-1.7"); z.close(); sys.stdout.buffer.write(b.getvalue())'], { input: xml });
  await db.query("INSERT INTO accounts(owner_id,billing_type) VALUES ($1,'invoiced') RETURNING id", [owner.id]).then(async r => db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')", [r.rows[0].id,owner.id]));
  pool.connect = async () => ({ query: (sql, params) => db.query(sql, params), release() {} });
  const app = express();
  app.use(express.json());
  app.use('/api', reportRouter, uadRouter, historyRouter);
  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  pool.query = savedQuery;
  config.jwtSecret = savedSecret;
  if (db) await db.close();
  await pool.end();
});
async function upload(policyContext, user = owner) {
  const body = new FormData();
  body.append('file', new Blob([zip]), 'synthetic.zip');
  body.append('policyContext', typeof policyContext === 'string' ? policyContext : JSON.stringify(policyContext));
  return fetch(base + '/uad', { method: 'POST', body,
    headers: user ? { Authorization: 'Bearer ' + signToken(user) } : {} });
}
async function history(user) {
  const response = await fetch(base + '/history', { headers: { Authorization: 'Bearer ' + signToken(user) } });
  assert.equal(response.status, 200);
  return response.json();
}
test('FHA upload persists detected format, case evidence and provenance through history and scoped print retrieval', async () => {
  const response = await upload(context);
  assert.equal(response.status, 200);
  const { id } = await response.json();
  const row = (await history(owner)).find(r => r.id === id);
  assert.equal(row.status, 'done');
  const review = row.result_json.complianceReview;
  assert.equal(review.portal, 'FHA EAD');
  assert.equal(review.status, 'permitted');
  assert.equal(review.context.reportFormat, '3.6', 'detected XML overrides supplied 2.6');
  assert.equal(review.context.originalFhaCaseNumber, context.fhaCaseNumber);
  assert.equal(review.context.originalReportFormat, '3.6');
  assert.deepEqual(review.propertyFindings, []);
  assert.equal(row.result_json.analysisAudit.extraction.method, 'deterministic-xml');
  assert.ok(review.packageFindings.some(f => f.code === 'SCHEMA_NOT_VALIDATED'));
  assert.equal((await history(other)).some(r => r.id === id), false);
  const print = await fetch(base + '/report/' + id + '/print-data?token=' + signPrintToken(id));
  assert.equal(print.status, 200);
  assert.deepEqual((await print.json()).result_json, row.result_json);
  const wrong = await fetch(base + '/report/' + id + '/print-data?token=' + signPrintToken(other.id));
  assert.equal(wrong.status, 403);
  const unauthed = await fetch(base + '/report/' + id + '/print-data');
  assert.equal(unauthed.status, 401);
});
test('invalid context and unauthenticated upload never create analysis rows', async () => {
  const beforeCount = (await db.query('SELECT count(*)::int AS n FROM analyses')).rows[0].n;
  for (const invalid of ['{bad', { currentSubmissionDate: '2026-02-30' }]) {
    assert.equal((await upload(invalid)).status, 400);
  }
  assert.equal((await upload(context, null)).status, 401);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM analyses')).rows[0].n, beforeCount);
});
test('missing workflow context is persisted as undetermined rather than compliant', async () => {
  const response = await upload({});
  assert.equal(response.status, 200);
  const { id } = await response.json();
  const row = (await history(owner)).find(r => r.id === id);
  assert.equal(row.result_json.complianceReview.status, 'undetermined');
});

