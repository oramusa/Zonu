import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../src/config.js';
import { pool, createAnalysisRow, saveResult, addRecipient, createIndividualAccountForUser } from '../src/db.js';
import { signToken, signPrintToken, hashResetToken } from '../src/auth.js';
import { reportRouter } from '../src/routes/report.js';
import { createEmailVerification, consumeEmailVerification } from '../src/emailVerification.js';
import { finalizePdfAnalysis } from '../src/pdfAnalysisResult.js';
import { parseUadXml, mapUadToInternalSchema } from '../src/uadMapping.js';
import { authRouter } from '../src/routes/auth.js';
import { accountRouter } from '../src/routes/account.js';
import { historyRouter } from '../src/routes/history.js';
import { uadRouter } from '../src/routes/uad.js';
import { parseModelJson } from '../src/aiAnalysis.js';
import { computeScore } from '../src/scoring.js';

// Real HTTP/SQL with synthetic data only; no provider/payment/email calls.
let db, server, base, owner, sharedId, zip;
const savedConfig = { ...config }, savedQuery = pool.query, savedConnect = pool.connect;
let tail = Promise.resolve();
async function acquire() {
  const prior = tail; let release;
  tail = new Promise(resolve => { release = resolve; });
  await prior; return release;
}
before(async () => {
  db = new PGlite();
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = async (sql, params) => { const release = await acquire(); try { return await db.query(sql, params); } finally { release(); } };
  pool.connect = async () => { const release = await acquire(); return { query: (sql, params) => db.query(sql, params), release }; };
  Object.assign(config, { jwtSecret: 'synthetic-mvp-safety-secret', bcryptRounds: 4, resendApiKey: undefined, stripeSecretKey: undefined });
  owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('mvp-owner@example.test','unused') RETURNING *")).rows[0];
  await createIndividualAccountForUser(owner.id);
  sharedId = await createAnalysisRow({ userId: owner.id, fileName: 'synthetic-private.pdf' });
  await saveResult(sharedId, { resultJson: { subject: { address: 'SYNTHETIC-PRIVATE' } }, qualityScore: null, recommendation: 'review' });
  await addRecipient(sharedId, owner.id, 'unverified-recipient@example.test');
  const xml = await fs.readFile(new URL('fixtures/uad36/SF1_Appraisal_v1.4.xml', import.meta.url), 'utf8');
  zip = execFileSync('python', ['-c', 'import sys,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); z.writestr("report.xml",sys.stdin.read()); z.close(); sys.stdout.buffer.write(b.getvalue())'], { input: xml });
  const app = express(); app.use(express.json()); app.use('/api', reportRouter, authRouter, accountRouter, uadRouter, historyRouter);
  app.use((err, req, res, next) => res.status(500).json({ error: 'Synthetic request failed.' }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  pool.query = savedQuery; pool.connect = savedConnect; Object.assign(config, savedConfig);
  await db.close(); await pool.end();
});

test('claiming a pre-shared email at signup does not disclose the report', async () => {
  const signup = await fetch(base + '/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'unverified-recipient@example.test', password: 'Audit!RandomPhrase274', termsAccepted: true, emailVerified: true }) });
  assert.equal(signup.status, 201);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  for (const path of ['/history/shared-with-me', '/history/shared']) {
    const response = await fetch(base + path, { headers: { Cookie: cookie } });
    const body = await response.json();
    assert.ok(response.status === 403 || (Array.isArray(body) && !body.some(row => row.id === sharedId)), 'unverified claimed email must not read incoming reports');
  }
});

test('changing Individual plan cannot bypass zero upload capacity', async () => {
  const headers = { Authorization: 'Bearer ' + signToken(owner) };
  async function upload() {
    const form = new FormData(); form.append('file', new Blob([zip]), 'synthetic.zip');
    return fetch(base + '/uad', { method: 'POST', headers, body: form });
  }
  assert.equal((await upload()).status, 402);
  await fetch(base + '/account/upgrade', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal((await upload()).status, 402, 'plan change must not grant upload entitlement');
});

test('incomplete repaired AI JSON is unscored review, never zero-risk approve or reject', () => {
  const parsed = parseModelJson('{"subject":{},"siteAndImprovements":{},"salesComparison":{"appraisedValue":"300000","comps":[{"salePrice":"300000"}]},"qualityScore":0');
  const result = computeScore(parsed);
  assert.equal(result.score, null);
  assert.equal(result.recommendation, 'review');
  assert.equal(result.assessment.status, 'insufficient-data');
});

test('verification is hashed, account-bound, one-time; verified access is revocable', async t => {
  const recipient = (await db.query('SELECT * FROM users WHERE email=$1', ['unverified-recipient@example.test'])).rows[0];
  const headers = { Authorization: 'Bearer ' + signToken(recipient), 'Content-Type': 'application/json' };
  const actualFetch = globalThis.fetch;
  let delivery;
  Object.assign(config, { resendApiKey: 'synthetic-mail-key', authEmailFrom: 'auth@example.test' });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.resend.com/emails') { delivery = JSON.parse(options.body); return new Response('{}', { status: 200 }); }
    assert.ok(String(url).startsWith(base), 'external network is forbidden in this test');
    return actualFetch(url, options);
  });
  const requested = await fetch(base + '/auth/request-email-verification', { method: 'POST', headers, body: '{}' });
  assert.equal(requested.status, 200);
  const responseText = await requested.text();
  const link = new URL(delivery.text.match(/https?:\/\/\S+/)[0]);
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  assert.equal(delivery.to[0], recipient.email);
  assert.equal(link.pathname, '/verify-email');
  assert.equal(link.search, '');
  assert.equal(responseText.includes(token), false);
  const stored = (await db.query('SELECT * FROM email_verifications WHERE user_id=$1 AND used_at IS NULL',[recipient.id])).rows[0];
  assert.equal(stored.token_hash, hashResetToken(token));
  assert.notEqual(stored.token_hash, token);
  assert.ok(new Date(stored.expires_at) > new Date());
  const wrongAccount = await fetch(base + '/auth/verify-email', { method: 'POST', headers: { ...headers, Authorization: 'Bearer ' + signToken(owner) }, body: JSON.stringify({ token }) });
  assert.equal(wrongAccount.status, 400);
  const verified = await fetch(base + '/auth/verify-email', { method: 'POST', headers, body: JSON.stringify({ token }) });
  assert.equal(verified.status, 200);
  assert.equal((await fetch(base + '/auth/verify-email', { method: 'POST', headers, body: JSON.stringify({ token }) })).status, 400);
  for (const path of ['/history/shared-with-me','/history/shared']) {
    assert.deepEqual((await (await fetch(base + path, { headers })).json()).map(row => row.id), [sharedId]);
  }
  // Verification does not grant owner-only export authority or arbitrary print credentials.
  assert.equal((await fetch(base + '/history/' + sharedId + '/export', { method: 'POST', headers })).status, 403);
  assert.equal((await fetch(base + '/report/' + sharedId + '/print-data', { headers })).status, 401);
  assert.equal((await fetch(base + '/report/' + sharedId + '/print-data?token=' + signPrintToken(sharedId))).status, 200);
  const revoked = await fetch(base + '/history/' + sharedId + '/recipients/' + encodeURIComponent(recipient.email), { method: 'DELETE', headers: { Authorization: 'Bearer ' + signToken(owner) } });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await (await fetch(base + '/history/shared-with-me', { headers })).json(), []);
  assert.ok((await (await fetch(base + '/history', { headers: { Authorization: 'Bearer ' + signToken(owner) } })).json()).some(row => row.id === sharedId));
});

test('verification expires, latest link wins, and email changes revoke ownership and old sessions', async () => {
  const user = (await db.query('SELECT * FROM users WHERE id=$1',[owner.id])).rows[0];
  const first = 'a'.repeat(64), latest = 'b'.repeat(64), expired = 'c'.repeat(64);
  await createEmailVerification(user.id,hashResetToken(first),new Date(Date.now()+60000));
  await createEmailVerification(user.id,hashResetToken(latest),new Date(Date.now()+60000));
  assert.equal(await consumeEmailVerification(user.id,hashResetToken(first)),false);
  const outcomes = await Promise.all([consumeEmailVerification(user.id,hashResetToken(latest)),consumeEmailVerification(user.id,hashResetToken(latest))]);
  assert.deepEqual(outcomes.sort(),[false,true]);
  await createEmailVerification(user.id,hashResetToken(expired),new Date(Date.now()-1000));
  assert.equal(await consumeEmailVerification(user.id,hashResetToken(expired)),false);
  await db.query('UPDATE users SET email=$1 WHERE id=$2',['changed-owner@example.test',user.id]);
  const changed = (await db.query('SELECT * FROM users WHERE id=$1',[user.id])).rows[0];
  assert.equal(changed.email_verified_at,null);
  assert.equal(changed.verified_email,null);
  assert.equal((await fetch(base + '/auth/me',{headers:{Authorization:'Bearer '+signToken(user)}})).status,401);
  assert.equal(await consumeEmailVerification(user.id,hashResetToken(expired)),false);
  owner = changed;
});

test('Team capacity remains atomic, consumes existing included/credit rights and fails closed without an account', async () => {
  const accountId = (await db.query('SELECT id FROM accounts WHERE owner_id=$1',[owner.id])).rows[0].id;
  await db.query("UPDATE accounts SET monthly_uploads_included=1,monthly_uploads_used=0,credits_balance_cents=0,billing_cycle_reset_at=now()+interval '1 month' WHERE id=$1",[accountId]);
  const headers = { Authorization:'Bearer '+signToken(owner) };
  async function upload() { const form = new FormData(); form.append('file',new Blob([zip]),'synthetic.zip'); return fetch(base+'/uad',{method:'POST',headers,body:form}); }
  assert.deepEqual((await Promise.all([upload(),upload()])).map(r=>r.status).sort(),[200,402]);
  const { OVERAGE_CREDIT_COST_CENTS } = await import('../src/db.js');
  await db.query('UPDATE accounts SET credits_balance_cents=$1 WHERE id=$2',[OVERAGE_CREDIT_COST_CENTS,accountId]);
  assert.deepEqual((await Promise.all([upload(),upload()])).map(r=>r.status).sort(),[200,402]);
  assert.equal(Number((await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[accountId])).rows[0].credits_balance_cents),0);
  await db.query('DELETE FROM account_members WHERE user_id=$1',[owner.id]);
  assert.equal((await upload()).status,402);
});

test('missing versus true zero values and optional property fields do not manufacture risk', () => {
  const valid = { siteAndImprovements:{grossLivingArea:'1000',aboveGradeBedrooms:0}, salesComparison:{appraisedValue:'200000',comps:[{compNumber:1,salePrice:'200000',grossLivingArea:'1000',pricePerSqft:'200',netAdjustment:0,roomsBelowGrade:''}]} };
  const good = finalizePdfAnalysis(structuredClone(valid));
  assert.equal(good.assessment.status,'ready');
  assert.equal(typeof good.qualityScore,'number');
  for (const value of [undefined,null,'',0,'unknown','-1000']) {
    const data = structuredClone(valid); data.siteAndImprovements.grossLivingArea=value;
    const result = finalizePdfAnalysis(data);
    assert.equal(result.qualityScore,null);
    assert.equal(result.recommendation,'review');
  }
});

test('all six supported XML property fixtures remain scoreable without PDF-only rate requirements', async () => {
  for (const name of ['SF1','Condo1','Coop1','MH1','MH2','2to4unit']) {
    const xml = await fs.readFile(new URL(`fixtures/uad36/${name}_Appraisal_v1.4.xml`,import.meta.url),'utf8');
    const result=computeScore(mapUadToInternalSchema(parseUadXml(xml)));
    assert.equal(result.assessment.status,'ready',name);
    assert.equal(typeof result.score,'number',name);
  }
});

test('repaired or truncated model output cannot pass merely because its numeric fields are consistent', () => {
  const source={siteAndImprovements:{grossLivingArea:'1000'},salesComparison:{appraisedValue:'200000',comps:[{compNumber:1,salePrice:'200000',grossLivingArea:'1000',pricePerSqft:'200'}]}};
  const repaired=parseModelJson(JSON.stringify(source).slice(0,-1));
  const result=finalizePdfAnalysis(repaired);
  assert.equal(result.qualityScore,null);
  assert.equal(result.recommendation,'review');
  const truncated={...source,_modelOutputTruncated:true};
  assert.equal(finalizePdfAnalysis(truncated).qualityScore,null);
  for (const json of ['null','[]','42','"not an appraisal"']) {
    const invalid=finalizePdfAnalysis(parseModelJson(json));
    assert.equal(invalid.qualityScore,null);
    assert.equal(invalid.assessment.status,'insufficient-data');
    assert.equal(invalid.recommendation,'review');
  }
});

test('verification migration is idempotent and never verifies legacy users', async () => {
  const legacy=(await db.query("INSERT INTO users(email,password_hash) VALUES ('legacy-unverified@example.test','synthetic-hash') RETURNING *")).rows[0];
  const sql=await fs.readFile(new URL('../db/migrations/20261026_email_verification.sql',import.meta.url),'utf8');
  await db.exec(sql);await db.exec(sql);
  const stored=(await db.query('SELECT * FROM users WHERE id=$1',[legacy.id])).rows[0];
  assert.equal(stored.email_verified_at,null);assert.equal(stored.verified_email,null);
  assert.equal(stored.password_hash,'synthetic-hash');assert.equal(stored.auth_version,legacy.auth_version);
});

test('verification failures do not expose provider echoes or leave live credentials', async t => {
  const user=(await db.query("SELECT * FROM users WHERE email='legacy-unverified@example.test'")).rows[0];
  const headers={Authorization:'Bearer '+signToken(user),'Content-Type':'application/json'};
  const actualFetch=globalThis.fetch;
  Object.assign(config,{resendApiKey:'synthetic-mail-key',authEmailFrom:'auth@example.test'});
  let echo;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(url==='https://api.resend.com/emails'){echo=options.body;throw new Error(echo);}
    assert.ok(String(url).startsWith(base));return actualFetch(url,options);
  });
  const response=await fetch(base+'/auth/request-email-verification',{method:'POST',headers,body:'{}'});
  assert.equal(response.status,503);
  assert.equal((await response.text()).includes(echo),false);
  assert.equal((await db.query('SELECT * FROM email_verifications WHERE user_id=$1 AND used_at IS NULL',[user.id])).rows.length,0);
});
