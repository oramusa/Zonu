import { before, after, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import { PGlite } from '@electric-sql/pglite';
import { pool, resetPasswordWithToken } from '../src/db.js';
import { config } from '../src/config.js';
import { hashPassword, verifyPassword, generateResetToken, hashResetToken, signToken, signPrintToken } from '../src/auth.js';
import { authRouter } from '../src/routes/auth.js';
import { historyRouter } from '../src/routes/history.js';
import { authLimiter, signupLimiter, passwordResetLimiter } from '../src/middleware/rateLimit.js';
import { requireTrustedOrigin, readSessionCookie } from '../src/sessionCookie.js';
import { sendPasswordResetEmail } from '../src/authEmail.js';

// Real PostgreSQL SQL/transactions in an isolated in-memory PGlite database.
// A serialized pool adapter models checked-out clients without opening a live
// customer database. No email is sent: only the mail transport is intercepted.
const actualFetch = globalThis.fetch;
const savedConfig = { ...config };
const originalQuery = pool.query;
const originalConnect = pool.connect;
let db, server, base, deliveries, logs;
let tail = Promise.resolve();
async function acquire() {
  const previous = tail;
  let release;
  tail = new Promise(resolve => { release = resolve; });
  await previous;
  return release;
}
const password = 'Independent!Phrase42';
const newPassword = 'Different!Phrase83';
const origin = 'http://localhost:5173';

before(async () => {
  db = new PGlite();
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  pool.query = async (sql, params) => {
    const release = await acquire();
    try { return await db.query(sql, params); } finally { release(); }
  };
  pool.connect = async () => {
    const release = await acquire();
    return { query: (sql, params) => db.query(sql, params), release };
  };
  const app = express();
  app.use(cors({ origin, credentials: true }));
  app.use('/api', requireTrustedOrigin);
  app.use(express.json());
  app.use('/api', authRouter);
  app.use('/api', historyRouter);
  app.use((err, req, res, next) => res.status(500).json({ error: 'Test request failed.' }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

beforeEach(async t => {
  Object.assign(config, savedConfig, {
    jwtSecret: 'synthetic-auth-security-test-secret', bcryptRounds: 4,
    frontendUrl: origin, isProduction: false,
    resendApiKey: 'synthetic-mail-key', authEmailFrom: 'AppraisalIQ <auth@example.test>',
  });
  authLimiter.resetKey('127.0.0.1');
  signupLimiter.resetKey('127.0.0.1');
  passwordResetLimiter.resetKey('127.0.0.1');
  await db.exec('TRUNCATE users CASCADE');
  deliveries = [];
  logs = [];
  t.mock.method(console, 'log', (...args) => logs.push(args.join(' ')));
  t.mock.method(console, 'error', (...args) => logs.push(args.join(' ')));
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'https://api.resend.com/emails');
    deliveries.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: 'synthetic-message-id' }), { status: 200 });
  });
});

afterEach(() => Object.assign(config, savedConfig));
after(async () => {
  await new Promise(resolve => server.close(resolve));
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await db.close();
  await pool.end();
});

async function request(path, { method = 'GET', body, cookie, requestOrigin = origin, bearer } = {}) {
  const headers = {};
  if (requestOrigin !== null) headers.Origin = requestOrigin;
  if (body) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await actualFetch(base + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  return { response, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function createUser(email = 'appraiser@example.test') {
  const passwordHash = await hashPassword(password);
  const result = await db.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING *', [email, passwordHash]);
  return result.rows[0];
}

async function makeReset(userId, expired = false) {
  const raw = generateResetToken();
  await db.query('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)',
    [userId, hashResetToken(raw), new Date(Date.now() + (expired ? -3600000 : 3600000))]);
  return raw;
}

test('signup returns an HttpOnly cookie, bcrypt hash and no JavaScript-readable token', async () => {
  const result = await request('/auth/signup', { method: 'POST', body: { email: 'new@example.test', password, termsAccepted: true } });
  assert.equal(result.response.status, 201);
  assert.equal('token' in result.data, false);
  assert.equal('password_hash' in result.data.user, false);
  assert.match(result.response.headers.get('set-cookie'), /HttpOnly/);
  assert.match(result.response.headers.get('set-cookie'), /SameSite=Lax/);
  assert.match(result.response.headers.get('set-cookie'), /Path=\/api/);
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  const stored = (await db.query('SELECT * FROM users')).rows[0];
  assert.match(stored.password_hash, /^\$2[aby]\$/);
  assert.notEqual(stored.password_hash, password);
  assert.equal((await request('/auth/me', { cookie: result.cookie })).response.status, 200);
});

test('production sessions are Secure and auth/me accepts their HttpOnly cookie', async () => {
  config.isProduction = true;
  await createUser();
  const login = await request('/auth/login', { method: 'POST', body: { email: 'appraiser@example.test', password } });
  assert.equal(login.response.status, 200);
  assert.match(login.response.headers.get('set-cookie'), /; Secure/);
  assert.equal('token' in login.data, false);
  assert.equal((await request('/auth/me', { cookie: login.cookie })).data.user.email, 'appraiser@example.test');
});

test('forgot-password sends only the email recipient a one-hour reset fragment and stores only its hash', async () => {
  await createUser();
  const result = await request('/auth/forgot-password', { method: 'POST', body: { email: 'appraiser@example.test' } });
  assert.equal(result.response.status, 200);
  assert.equal(deliveries.length, 1);
  assert.deepEqual(deliveries[0].to, ['appraiser@example.test']);
  const link = deliveries[0].text.match(/http[^\s]+/)[0];
  const url = new URL(link);
  const raw = new URLSearchParams(url.hash.slice(1)).get('token');
  assert.match(raw, /^[a-f0-9]{64}$/);
  assert.equal(url.search, '');
  assert.equal(url.pathname, '/reset-password');
  assert.equal(JSON.stringify(result.data).includes(raw), false);
  assert.equal('devResetLink' in result.data, false);
  assert.equal(logs.join('\n').includes(raw), false);
  const stored = (await db.query('SELECT token_hash, expires_at FROM password_resets')).rows[0];
  assert.equal(stored.token_hash, hashResetToken(raw));
  assert.ok(Math.abs(new Date(stored.expires_at).getTime() - Date.now() - 3600000) < 5000);
  const unknown = await request('/auth/forgot-password', { method: 'POST', body: { email: 'unknown@example.test' } });
  assert.deepEqual(unknown.data, result.data);
  assert.equal(deliveries.length, 1);
});

test('missing email configuration returns the same unavailable response for known and unknown users', async () => {
  await createUser();
  config.resendApiKey = undefined;
  const known = await request('/auth/forgot-password', { method: 'POST', body: { email: 'appraiser@example.test' } });
  const unknown = await request('/auth/forgot-password', { method: 'POST', body: { email: 'unknown@example.test' } });
  assert.equal(known.response.status, 503);
  assert.deepEqual(known.data, unknown.data);
  assert.equal((await db.query('SELECT * FROM password_resets')).rows.length, 0);
  assert.equal(deliveries.length, 0);
});

test('provider errors cannot leak reset links or credentials into logs or responses', async t => {
  await createUser();
  t.mock.method(globalThis, 'fetch', async (url, options) => { throw new Error(options.body); });
  const result = await request('/auth/forgot-password', { method: 'POST', body: { email: 'appraiser@example.test' } });
  assert.equal(result.response.status, 200);
  assert.equal('devResetLink' in result.data, false);
  assert.deepEqual(logs, ['Password reset email delivery failed. Check email service configuration.']);
  await assert.rejects(() => sendPasswordResetEmail('someone@example.test', 'https://example.test/reset-password#token=secret', async () => new Response('echoed secret', { status: 422 })),
    { message: 'Password reset email delivery failed.' });
});

test('reset revokes every old cookie and bearer session, including pre-migration JWTs, and allows the new password', async () => {
  const user = await createUser();
  const login = await request('/auth/login', { method: 'POST', body: { email: user.email, password } });
  const otherSession = signToken(user);
  const legacySession = jwt.sign({ sub: user.id, email: user.email }, config.jwtSecret, { expiresIn: '1h' });
  const raw = await makeReset(user.id);
  const otherReset = await makeReset(user.id);
  const reset = await request('/auth/reset-password', { method: 'POST', body: { token: raw, newPassword }, cookie: login.cookie });
  assert.equal(reset.response.status, 200);
  assert.match(reset.response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
  assert.equal((await request('/auth/me', { cookie: login.cookie })).response.status, 401);
  assert.equal((await request('/auth/me', { bearer: otherSession })).response.status, 401);
  assert.equal((await request('/auth/me', { bearer: legacySession })).response.status, 401);
  assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token: otherReset, newPassword } })).response.status, 400);
  const stored = (await db.query('SELECT * FROM users WHERE id = $1', [user.id])).rows[0];
  assert.equal(stored.auth_version, 1);
  assert.equal(await verifyPassword(newPassword, stored.password_hash), true);
  assert.equal(await verifyPassword(password, stored.password_hash), false);
  const newLogin = await request('/auth/login', { method: 'POST', body: { email: user.email, password: newPassword } });
  assert.equal(newLogin.response.status, 200);
  assert.equal((await request('/auth/me', { cookie: newLogin.cookie })).response.status, 200);
});

test('reset rejects expired/malformed tokens and weak passwords without consuming a valid link', async () => {
  const user = await createUser();
  const expired = await makeReset(user.id, true);
  const valid = await makeReset(user.id);
  for (const token of [expired, 'malformed', { nested: 'token' }]) {
    assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token, newPassword } })).response.status, 400);
  }
  assert.equal((await request('/auth/reset-password', { method: 'POST', body: { token: valid, newPassword: 'short' } })).response.status, 400);
  assert.equal((await db.query('SELECT used_at FROM password_resets WHERE token_hash=$1', [hashResetToken(valid)])).rows[0].used_at, null);
  assert.equal((await db.query('SELECT auth_version FROM users')).rows[0].auth_version, 0);
});

test('a reset token can succeed only once even when two requests race', async () => {
  const user = await createUser();
  const token = await makeReset(user.id);
  const hash = await hashPassword(newPassword);
  const results = await Promise.all([resetPasswordWithToken(hashResetToken(token), hash), resetPasswordWithToken(hashResetToken(token), hash)]);
  assert.deepEqual(results.sort(), [false, true]);
  assert.equal((await db.query('SELECT auth_version FROM users')).rows[0].auth_version, 1);
});

test('database failure rolls back password, session version and token consumption together', async () => {
  const user = await createUser();
  const token = await makeReset(user.id);
  await db.exec(`CREATE FUNCTION fail_reset_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic failure'; END $$;
    CREATE TRIGGER fail_reset_write BEFORE UPDATE ON password_resets FOR EACH ROW EXECUTE FUNCTION fail_reset_write();`);
  try {
    await assert.rejects(() => resetPasswordWithToken(hashResetToken(token), 'new-hash'), /synthetic failure/);
    const stored = (await db.query('SELECT * FROM users')).rows[0];
    assert.equal(stored.password_hash, user.password_hash);
    assert.equal(stored.auth_version, 0);
    assert.equal((await db.query('SELECT used_at FROM password_resets')).rows[0].used_at, null);
  } finally {
    await db.exec('DROP TRIGGER fail_reset_write ON password_resets; DROP FUNCTION fail_reset_write();');
  }
});

test('logout clears and revokes a valid cookie and also clears an already-invalid cookie', async () => {
  const user = await createUser();
  const cookie = `appraisal_session=${signToken(user)}`;
  const result = await request('/auth/logout', { method: 'POST', cookie });
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
  assert.equal((await request('/auth/me', { cookie })).response.status, 401);
  const expired = await request('/auth/logout', { method: 'POST', cookie: 'appraisal_session=invalid' });
  assert.equal(expired.response.status, 401);
  assert.match(expired.response.headers.get('set-cookie'), /Expires=Thu, 01 Jan 1970/);
});

test('CSRF checks reject untrusted login origins and cookie writes without an Origin', async () => {
  const user = await createUser();
  const cookie = `appraisal_session=${signToken(user)}`;
  for (const requestOrigin of ['https://attacker.example', 'null']) {
    assert.equal((await request('/auth/login', { method: 'POST', requestOrigin, body: { email: user.email, password } })).response.status, 403);
  }
  assert.equal((await request('/auth/logout', { method: 'POST', cookie, requestOrigin: null })).response.status, 403);
  assert.equal((await request('/auth/me', { cookie })).response.status, 200);
  assert.equal((await request('/auth/logout', { method: 'POST', cookie })).response.status, 200);
});

test('cookie parsing fails closed on malformed or duplicate cookies; print tokens cannot be sessions', async () => {
  assert.equal(readSessionCookie({ headers: { cookie: 'appraisal_session=%broken' } }), null);
  assert.equal(readSessionCookie({ headers: { cookie: 'appraisal_session=one; appraisal_session=two' } }), null);
  assert.equal((await request('/auth/me', { bearer: signPrintToken('analysis-id') })).response.status, 401);
});

test('existing database migration is idempotent and preserves password hashes', async () => {
  const user = await createUser();
  await db.exec('ALTER TABLE users DROP COLUMN auth_version');
  const migration = await fs.readFile(new URL('../db/migrations/20261007_auth_version.sql', import.meta.url), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  const stored = (await db.query('SELECT * FROM users')).rows[0];
  assert.equal(stored.auth_version, 0);
  assert.equal(stored.password_hash, user.password_hash);
});


test('login rejects malformed credentials without server errors', async () => {
  await createUser();
  for (const body of [{ email: {}, password }, { email: 'appraiser@example.test', password: {} }, { email: 'appraiser@example.test', password: 'a'.repeat(73) }]) {
    assert.equal((await request('/auth/login', { method: 'POST', body })).response.status, 400);
  }
});

test('successful signups consume the registration rate limit', async () => {
  for (let i = 0; i < 10; i++) {
    const result = await request('/auth/signup', { method: 'POST', body: { email: `signup${i}@example.test`, password, termsAccepted: true } });
    assert.equal(result.response.status, 201);
  }
  const blocked = await request('/auth/signup', { method: 'POST', body: { email: 'blocked@example.test', password, termsAccepted: true } });
  assert.equal(blocked.response.status, 429);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM users")).rows[0].count, 10);
});


test('both shared-history endpoints respect named recipients, search and revocation', async () => {
  const owner = await createUser('owner@example.test');
  const recipient = await createUser('recipient@example.test');
  const outsider = await createUser('outsider@example.test');
  const report = (await db.query("INSERT INTO analyses (user_id,file_name,shared) VALUES ($1,'private-report.pdf',true) RETURNING id", [owner.id])).rows[0];
  await db.query('INSERT INTO analysis_recipients (analysis_id,recipient_email,added_by) VALUES ($1,$2,$3)', [report.id, recipient.email, owner.id]);
  await db.query('UPDATE users SET verified_email=email,email_verified_at=now() WHERE id=$1',[recipient.id]);
  for (const path of ['/history/shared', '/history/shared-with-me']) {
    const allowed = await request(path, { bearer: signToken(recipient) });
    assert.equal(allowed.response.status, 200);
    assert.deepEqual(allowed.data.map(row => row.id), [report.id]);
    const denied = await request(path, { bearer: signToken(outsider) });
    assert.deepEqual(denied.data, []);
  }
  assert.deepEqual((await request('/history/shared?search=unmatched', { bearer: signToken(recipient) })).data, []);
  assert.equal((await request('/history/shared?search=private', { bearer: signToken(recipient) })).data.length, 1);
  await db.query('DELETE FROM analysis_recipients WHERE analysis_id=$1', [report.id]);
  assert.deepEqual((await request('/history/shared', { bearer: signToken(recipient) })).data, []);
});
