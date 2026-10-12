// Synthetic auth smoke test against the built frontend and real auth routes.
// Uses an isolated PostgreSQL/PGlite database. No customer data or real email.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import puppeteer from 'puppeteer';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../src/config.js';
import { pool } from '../src/db.js';
import { authRouter } from '../src/routes/auth.js';
import { requireTrustedOrigin } from '../src/sessionCookie.js';
import { hashPassword, generateResetToken, hashResetToken } from '../src/auth.js';

const db = new PGlite();
const dist = new URL('../../frontend/dist/', import.meta.url).pathname;
let server, browser;
let tail = Promise.resolve();
async function acquire() {
  const previous = tail;
  let release;
  tail = new Promise(resolve => { release = resolve; });
  await previous;
  return release;
}
pool.query = async (sql, params) => {
  const release = await acquire();
  try { return await db.query(sql, params); } finally { release(); }
};
pool.connect = async () => {
  const release = await acquire();
  return { query: (sql, params) => db.query(sql, params), release };
};

async function clickText(page, text) {
  await page.waitForFunction(text => [...document.querySelectorAll('button')].some(el => el.textContent.trim() === text), {}, text);
  await page.evaluate(text => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === text).click(), text);
}

try {
  Object.assign(config, { jwtSecret: 'synthetic-browser-auth-secret', bcryptRounds: 4, isProduction: false });
  await db.exec(await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  const email = 'browser-appraiser@example.test';
  const password = 'Independent!Phrase42';
  const result = await db.query('INSERT INTO users (email,password_hash) VALUES ($1,$2) RETURNING id', [email, await hashPassword(password)]);
  const app = express();
  app.use('/api', requireTrustedOrigin);
  app.use(express.json());
  app.use('/api', authRouter);
  // The account card is unrelated to authentication; keep its synthetic data
  // minimal instead of starting Redis, Stripe or analysis workers for this test.
  app.get('/api/account', (req, res) => res.json({ plan: 'individual', subscription_status: null }));
  app.get('/api/report/:id/print-data', (req, res) => res.json({
    status: 'done', quality_score: 0, recommendation: 'approve',
    result_json: { subject: { address: 'Synthetic smoke-test home' }, salesComparison: { comps: [] },
      _scoreDetail: { score: 0, recommendation: 'approve', red: 0, yellow: 0, compScores: [], flags: [] } },
  }));
  app.use(express.static(dist));
  app.get('*', (req, res) => res.sendFile(dist + 'index.html'));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  config.frontendUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({ headless: 'shell', args: ['--no-sandbox'] });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setRequestInterception(true);
  page.on('request', request => request.url().startsWith(config.frontendUrl) ? request.continue() : request.abort());
  const browserErrors = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  await page.goto(config.frontendUrl + '/?signin=true');
  await page.waitForSelector('input[type=email]');
  await page.evaluate(() => localStorage.setItem('appraisal_auth_token', 'obsolete-synthetic-token'));
  await page.type('input[type=email]', email);
  await page.type('input[type=password]', password);
  const loginResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/login'));
  await clickText(page, 'Sign In');
  assert.equal('token' in await (await loginResponse).json(), false);
  await page.waitForFunction(email => document.body.textContent.includes(email), {}, email);
  assert.equal(new URL(page.url()).searchParams.has('signin'), false);
  const sessionCookie = (await context.cookies()).find(cookie => cookie.name === 'appraisal_session');
  assert.ok(sessionCookie?.httpOnly);
  assert.equal(await page.evaluate(() => document.cookie.includes('appraisal_session')), false);
  await page.reload();
  await page.waitForFunction(email => document.body.textContent.includes(email), {}, email);
  assert.equal(await page.evaluate(() => localStorage.getItem('appraisal_auth_token')), null);
  assert.equal(await page.evaluate(async () => (await fetch('/api/auth/me', { credentials: 'include' })).status), 200);
  console.log('PASS: login, HttpOnly cookie isolation, legacy-token cleanup and page reload');
  const printPage = await context.newPage();
  await printPage.goto(config.frontendUrl + '/report/synthetic/print?token=synthetic');
  await printPage.waitForFunction(() => document.body.textContent.includes('Synthetic smoke-test home'));
  const pdf = await printPage.pdf({ format: 'Letter', printBackground: true });
  assert.ok(pdf.byteLength > 5000, 'Report rendering must produce a substantive PDF');
  await printPage.close();
  console.log('PASS: shared report helpers render the print page and PDF');


  await page.goto(config.frontendUrl + '/landing.html');
  await page.waitForFunction(() => document.getElementById('navSignUp').textContent === 'Go to Dashboard');
  const landingLogout = page.waitForResponse(response => response.url().endsWith('/api/auth/logout'));
  await page.click('#navSignOut');
  assert.equal((await landingLogout).status(), 200);
  await page.waitForFunction(() => document.getElementById('navSignIn')?.style.display !== 'none');
  assert.equal((await context.cookies()).some(cookie => cookie.name === 'appraisal_session'), false);
  console.log('PASS: landing-page cookie detection and logout');

  const raw = generateResetToken();
  await db.query('INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1,$2,$3)',
    [result.rows[0].id, hashResetToken(raw), new Date(Date.now() + 3600000)]);
  const newPassword = 'Different!Phrase83';
  const resetPage = await context.newPage();
  resetPage.on('pageerror', error => browserErrors.push(error.message));
  await resetPage.goto(config.frontendUrl + '/reset-password#token=' + raw);
  await resetPage.waitForSelector('input[type=password]');
  assert.equal(new URL(resetPage.url()).hash, '');
  const inputs = await resetPage.$$('input[type=password]');
  for (const input of inputs) await input.type(newPassword);
  const resetResponse = resetPage.waitForResponse(response => response.url().endsWith('/api/auth/reset-password'));
  await clickText(resetPage, 'Reset Password');
  assert.equal((await resetResponse).status(), 200);
  await resetPage.waitForFunction(() => document.body.textContent.includes('Password has been reset.'));
  await resetPage.type('input[type=email]', email);
  await resetPage.type('input[type=password]', newPassword);
  await clickText(resetPage, 'Sign In');
  await resetPage.waitForFunction(email => document.body.textContent.includes(email), {}, email);
  await clickText(resetPage, 'Sign Out');
  await resetPage.waitForFunction(email => !document.body.textContent.includes(email), {}, email);
  assert.equal((await context.cookies()).some(cookie => cookie.name === 'appraisal_session'), false);
  assert.deepEqual(browserErrors, []);
  console.log('PASS: fragment reset link, password change, new login and app logout');
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await db.close();
  await pool.end();
}
