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
let processor, providerCalls = 0, enqueueFailure = null;
const redisClients = [];
mock.module('ioredis', { defaultExport: class Redis { status = 'ready'; constructor(url, options) { this.options = options; redisClients.push(this); } } });
mock.module('bullmq', { namedExports: {
  UnrecoverableError: class UnrecoverableError extends Error {},
  Queue: class Queue {
    on() {}
    constructor(name, options) { this.options = options; }
    async add(name, data, options) {
      const job = { name, data, options, opts: options, attemptsMade: 0 };
      const failure = enqueueFailure;
      enqueueFailure = null;
      if (failure === 'before') throw new Error('Synthetic transport failure');
      jobs.push(job);
      if (failure === 'after') throw new Error('Synthetic lost acknowledgement');
      if (failure === 'completed') {
        await processor(job);
        throw new Error('Synthetic lost acknowledgement after completion');
      }
      return { id: String(jobs.length) };
    }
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
const { pool, beginPdfProcessing, markPdfTerminalError, listUnfinishedPdfCandidates } = await import('../src/db.js');
const { signToken, signPrintToken, hashPassword } = await import('../src/auth.js');
const { analyzeRouter } = await import('../src/routes/analyze.js');
const { authRouter } = await import('../src/routes/auth.js');
const { historyRouter } = await import('../src/routes/history.js');
const { reportRouter } = await import('../src/routes/report.js');
const { closeBrowser } = await import('../src/reportExport.js');
const { requireTrustedOrigin } = await import('../src/sessionCookie.js');
const browserEnabled = process.argv.includes('--browser');
let browser, browserPage;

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
  config.bcryptRounds = 4;
  const password = 'Synthetic!Browser42';
  const owner = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-owner@example.test',$1) RETURNING *", [await hashPassword(password)])).rows[0];
  const other = (await db.query("INSERT INTO users(email,password_hash) VALUES ('pdf-other@example.test','unused') RETURNING *")).rows[0];
  const account = (await db.query('INSERT INTO accounts(owner_id, monthly_uploads_included) VALUES ($1, 6) RETURNING id', [owner.id])).rows[0];
  await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')", [account.id, owner.id]);
  const app = express();
  app.use('/api', requireTrustedOrigin);
  app.use(express.json());
  app.use('/api', authRouter);
  app.use('/api', reportRouter);
  app.use('/api', analyzeRouter);
  app.use('/api', historyRouter);
  if (browserEnabled) {
    // Account overview is unrelated to extraction. Do not start billing services.
    app.get('/api/account', (req,res) => res.json({plan:'individual',subscription_status:null}));
    const dist = fileURLToPath(new URL('../../frontend/dist/', import.meta.url));
    const html = (await fs.readFile(join(dist,'index.html'),'utf8'))
      .replace(/<link\b[^>]*https:\/\/fonts\.(googleapis|gstatic)\.com[^>]*>/g,'');
    app.use(express.static(dist,{index:false}));
    app.get(['/', '/report/:id/print'], (req,res) => res.type('html').send(html));
  }

  app.use((err, req, res, next) => res.status(500).json({ error: err.message }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  config.frontendUrl = 'http://127.0.0.1:' + server.address().port;
  const base = config.frontendUrl + '/api/analyze';
  const headers = user => ({ Authorization: 'Bearer ' + signToken(user) });
  async function upload(context, user = owner, bytes = pdf, filename = "synthetic.pdf") {
    const body = new FormData();
    body.append('file', new Blob([bytes], { type: 'application/pdf' }), filename);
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
  assert.equal(jobs[0].options.jobId,id);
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
  assert.ok(result.flags.some(f=>f.fieldEvidence?.some(e=>e.role==='comparable' && e.compNumber===f.comp)));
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
  if (browserEnabled) {
    const { default: puppeteer } = await import('puppeteer');
    browser = await puppeteer.launch({headless:'shell',args:['--no-sandbox']});
    const page = browserPage = await browser.newPage();
    const browserErrors = [];
    page.on('pageerror', err => browserErrors.push(err.message));
    await page.setRequestInterception(true);
    page.on('request', request => request.url().startsWith(config.frontendUrl) ? request.continue() : request.abort());
    const contains = async text => {
      try { await page.waitForFunction(text=>document.body.innerText.includes(text),{timeout:15000},text); }
      catch (err) {
        console.error('Missing expected synthetic screen text:', text, 'Browser errors:', browserErrors);
        console.error((await page.evaluate(()=>document.body.innerText)).slice(0,1200));
        throw err;
      }
    };
    const click = async text => {
      await page.waitForFunction(text=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()===text),{},text);
      await page.evaluate(text=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===text).click(),text);
    };
    await page.goto(config.frontendUrl+'/?signin=true');
    await page.waitForSelector('input[type=email]');
    await page.type('input[type=email]', owner.email);
    await page.type('input[type=password]', password);
    await click('Sign In');
    await contains(owner.email);
    await contains('15 MB limit');
    await click('Batch Mode');
    await contains('15 MB per PDF');
    await click('History');
    await contains('synthetic.pdf');
    await contains('Not Scored');
    await contains('Review Required');
    // Filter for review must retain unscored completed reports.
    const select = await page.evaluate(()=>[...document.querySelectorAll('select')].findIndex(el=>[...el.options].some(o=>o.value==='review')));
    assert.ok(select>=0);
    await (await page.$$('select'))[select].select('review');
    await contains('synthetic.pdf');
    await click('View');
    await contains('Source verification required');
    await click('Compare Homes');
    await contains('Comp #4');
    const comparableHeaders = await page.$$eval('th', elements=>elements.map(el=>el.innerText).filter(t=>/^Comp #/.test(t)));
    assert.ok(comparableHeaders.some(t=>t.startsWith('Comp #4')));
    assert.equal(comparableHeaders.some(t=>t.startsWith('Comp #3')),false);
    const coverageHeaders=await page.$$eval('[data-comp-coverage]',els=>els.map(e=>[Number(e.dataset.compCoverage),e.innerText]));
    assert.deepEqual(coverageHeaders,result._scoreDetail.compScores.map(c=>[c.compNumber,c.total+' / 7 assessed']));
    const actualRiskCells=await page.$$eval('[data-risk-state]',els=>els.map(e=>({comp:Number(e.dataset.riskComp),field:e.dataset.riskField,state:e.dataset.riskState,text:e.innerText})));
    assert.equal(actualRiskCells.length,7*result.salesComparison.comps.length);
    for(const c of result._scoreDetail.compScores) {
      const cells=actualRiskCells.filter(e=>e.comp===c.compNumber);
      assert.equal(cells.filter(e=>e.state!=='not-assessed').length,c.total);
      for(const flag of c.flags) {
        const field=({interiorQuality:'qualityOfConstruction',interiorCondition:'condition'})[flag.fieldKey]||flag.fieldKey;
        assert.equal(cells.find(e=>e.field===field)?.state,flag.severity==='red'?'major':'minor');
      }
    }
    assert.ok(actualRiskCells.some(e=>e.state==='not-assessed'&&e.text.includes('Not assessed')));
    assert.ok(actualRiskCells.some(e=>e.state==='major'&&e.text.includes('Major')));
    if(process.env.LOCAL_PDF_COVERAGE_SCREENSHOT) {
      await page.setViewport({width:1440,height:900});
      await page.evaluate(()=>document.querySelector('[data-risk-field="grossLivingArea"]').scrollIntoView({block:'center'}));
      await page.screenshot({path:process.env.LOCAL_PDF_COVERAGE_SCREENSHOT});
    }
    await click('Flags ('+result.flags.length+')');
    await contains('Preliminary internal risk indicators');
    await contains('Bounds:');
    await contains('Comparable check coverage');
    for (const comp of result._scoreDetail.compScores) {
      await contains('Comp #'+comp.compNumber+': '+comp.total+' of 7 preliminary checks evaluated');
    }
    const csvResponse = await fetch(config.frontendUrl+'/api/history/export-csv',{headers:headers(owner)});
    assert.equal(csvResponse.status,200);
    const csvText = await csvResponse.text();
    assert.match(csvText,/synthetic\.pdf,[^\r\n]*Not assessed/);
    assert.match(csvText,/Completed Without Score,1/);
    assert.match(csvText,/Total Red Flags,\r\nTotal Yellow Flags,\r\n/);
    await click('Fair Housing');
    await contains('Not assessed');
    assert.doesNotMatch(await page.evaluate(()=>document.body.innerText), /No Concerns Found|appraisal looks clean/i);
    // The real frontend button calls the real owner-checked export route.
    const exported = page.waitForResponse(r=>r.url().endsWith('/api/history/'+id+'/export'),{timeout:60000});
    await click('Download Report');
    const exportResponse = await exported;
    assert.equal(exportResponse.status(),200);
    assert.match(exportResponse.headers()['content-type'],/application\/pdf/);
    const output = join(fixtureDir,'download.pdf');
    await fs.writeFile(output,Buffer.from(await exportResponse.buffer()));
    const pdfText = execFileSync('pdftotext',['-layout',output,'-'],{encoding:'utf8'});
    assert.match(pdfText,/Not Scored/);
    assert.match(pdfText,/Not assessed/);
    assert.match(pdfText,/Bounds:/);
    assert.match(pdfText,/Comparable check coverage/);
    assert.match(pdfText,/\d+ \/ 7 assessed/);
    assert.match(pdfText,/Checked does not mean compliant/);
    assert.doesNotMatch(pdfText,/No Concerns Found|appraisal looks clean/i);
    assert.equal((await fetch(config.frontendUrl+'/api/history/'+id+'/export',{method:'POST',headers:headers(other)})).status,403);
    assert.equal((await fetch(config.frontendUrl+'/api/history/'+id+'/export',{method:'POST'})).status,401);
    assert.equal((await fetch(config.frontendUrl+'/api/report/wrong-id/print-data?token='+encodeURIComponent(signPrintToken(id)))).status,403);
    assert.deepEqual(browserErrors,[]);
    console.log('PASS: real saved-history dashboard, review filter, source evidence, unassessed state, authenticated PDF export and denied access');
  }
  // Run a second actual extraction with a one-cent arithmetic discrepancy.
  const mismatchPath = join(fixtureDir,'arithmetic-mismatch.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c', 'from test_parser import fixture; import sys; fixture(sys.argv[1], adjusted_price="$295,000.01")', mismatchPath], {cwd: fileURLToPath(new URL('../local_pdf/', import.meta.url)), timeout:30000});
  const standardUpload = await upload(context, owner, await fs.readFile(mismatchPath),'arithmetic-mismatch.pdf');
  assert.equal(standardUpload.status,200);
  const standardId = (await standardUpload.json()).id;
  await processor(jobs[1]);
  const standardRow = await (await fetch(base+'/'+standardId,{headers:headers(owner)})).json();
  assert.deepEqual(standardRow.result_json._scoreDetail.riskProfile.thresholds.grossLivingArea,{minor:15,major:20});
  assert.ok(!standardRow.result_json._scoreDetail.compScores.some(c=>c.flags.some(f=>f.fieldKey==='grossLivingArea')));
  const mismatchIssues = standardRow.result_json.extractionAudit.evidence.issues.filter(i=>i.code==='adjusted_price_discrepancy');
  assert.deepEqual(mismatchIssues.map(i=>[i.comparable,i.page,i.calculated,i.printed,i.difference]),[
    [1,1,'295000','295000.01','0.01'],[2,1,'295000','295000.01','0.01'],[4,2,'295000','295000.01','0.01']
  ]);
  assert.equal(standardRow.result_json.qualityScore,null);
  if (browserEnabled) {
    const page = browserPage;
    await page.goto(config.frontendUrl+'/');
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='History'));
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='History').click());
    await page.waitForFunction(()=>[...document.querySelectorAll('tr.hist-row')].some(el=>el.innerText.includes('arithmetic-mismatch.pdf')));
    await page.evaluate(()=>{const row=[...document.querySelectorAll('tr.hist-row')].find(el=>el.innerText.includes('arithmetic-mismatch.pdf')); [...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='View').click();});
    for (const text of ['Comp #4 · Adjusted sale price mismatch (page 2)','Expected (calculated): $295,000.00','Reported in PDF: $295,000.01','Difference (reported − expected): +$0.01']) {
      await page.waitForFunction(text=>document.body.innerText.includes(text),{},text);
    }
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Compare Homes').click());
    await page.waitForSelector('[data-source-mismatch="adjusted_price_discrepancy"][data-comp-number="4"]');
    const cells = await page.$$eval('[data-source-mismatch="adjusted_price_discrepancy"]', els=>els.map(e=>({comp:e.dataset.compNumber,text:e.innerText})));
    assert.deepEqual(cells.map(c=>c.comp),['1','2','4']);
    assert.match(cells[2].text,/Source mismatch · Page 2/);
    assert.match(cells[2].text,/Expected: \$295,000\.00/);
    assert.match(cells[2].text,/Reported: \$295,000\.01/);
    assert.match(cells[2].text,/Difference: \+\$0\.01/);
    const standardStates=await page.$$eval('[data-risk-comp="4"]',els=>Object.fromEntries(els.map(e=>[e.dataset.riskField,e.dataset.riskState])));
    assert.equal(standardStates.grossLivingArea,'checked');
    assert.equal(standardStates.netAdjustmentPct,'not-assessed');
    assert.equal(standardStates.grossAdjustmentPct,'not-assessed');
    const exported = page.waitForResponse(r=>r.url().endsWith('/api/history/'+standardId+'/export'),{timeout:60000});
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Download Report').click());
    const download = await exported;
    assert.equal(download.status(),200);
    const output = join(fixtureDir,'mismatch-download.pdf');
    await fs.writeFile(output,Buffer.from(await download.buffer()));
    const text = execFileSync('pdftotext',['-layout',output,'-'],{encoding:'utf8'});
    assert.match(text,/Comp #4 · Adjusted sale price mismatch \(page 2\)/);
    assert.match(text,/Expected \(calculated\): \$295,000\.00/);
    assert.match(text,/Reported in PDF: \$295,000\.01/);
    assert.match(text,/Difference \(reported − expected\): \+\$0\.01/);
    const rawText = execFileSync('pdftotext',[output,'-'],{encoding:'utf8'});
    const printedCards = [...rawText.matchAll(/Source mismatch\s*·\s*Page (\d+)\s+Expected:\s*\$295,000\.00\s+Reported:\s*\$295,000\.01\s+Difference:\s*\+\$0\.01/g)];
    assert.deepEqual(printedCards.map(card=>card[1]),['1','1','2']);
    assert.match(rawText,/\bChecked\b/);
    assert.match(rawText,/Not assessed/);
    console.log('PASS: actual one-cent mismatch in evidence panel, exact Compare Homes cells and PDF');
  }

  // A separate two-page source PDF contains two subject cross-page conflicts.
  // Neither value is declared correct, and neither comparison generates a score.
  const subjectConflictPath = join(fixtureDir,'subject-conflict.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c', 'from test_continuation_layout import fixture; from pathlib import Path; import sys; Path(sys.argv[1]).write_bytes(fixture(subject_conflict=True, reconciliation=True).getvalue())', subjectConflictPath], {cwd: fileURLToPath(new URL('../local_pdf/', import.meta.url)), timeout:30000});
  const subjectUpload = await upload(context, owner, await fs.readFile(subjectConflictPath),'subject-conflict.pdf');
  assert.equal(subjectUpload.status,200);
  const subjectId = (await subjectUpload.json()).id;
  await processor(jobs[2]);
  const subjectRow = await (await fetch(base+'/'+subjectId,{headers:headers(owner)})).json();
  assert.equal(subjectRow.status,'done');
  assert.equal(subjectRow.result_json.qualityScore,null);
  assert.equal(subjectRow.result_json.analysisAudit.extraction.providerCalls,0);
  const findings = subjectRow.result_json.extractionAudit.consistencyReview.findings
    .filter(f=>f.ruleId==='CROSS-PAGE-CONSISTENCY');
  assert.deepEqual(findings.map(f=>[f.field,f.severity,...f.evidence.map(e=>[e.sourceRole,e.page,e.value])]),[
    ['propertyRights','yellow',['Subject — first page',1,'Fee Simple'],['Subject — sales comparison',2,'Leasehold']],
    ['basementArea','yellow',['Subject — first page',1,'1524'],['Subject — sales comparison',2,'1500']]
  ]);
  assert.equal(findings[1].evidence[1].sourceValue,'1500sf579sfwo');
  for (const finding of findings) assert.ok(finding.evidence.every(e=>e.bbox.length===4));
  if (browserEnabled) {
    const page = browserPage;
    await page.goto(config.frontendUrl+'/');
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='History'));
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='History').click());
    await page.waitForFunction(()=>[...document.querySelectorAll('tr.hist-row')].some(el=>el.innerText.includes('subject-conflict.pdf')));
    await page.evaluate(()=>{const row=[...document.querySelectorAll('tr.hist-row')].find(el=>el.innerText.includes('subject-conflict.pdf')); [...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='View').click();});
    const expected = [
      'CROSS-PAGE-CONSISTENCY — Property rights',
      'CROSS-PAGE-CONSISTENCY — Basement area (sq ft)',
      'Subject — first page · Page 1: Fee Simple',
      'Subject — sales comparison · Page 2: Leasehold',
      'Subject — first page · Page 1: 1524',
      'Subject — sales comparison · Page 2: 1500'
    ];
    await page.waitForFunction(()=>[...document.querySelectorAll('summary')].some(el=>el.innerText.startsWith('Internal consistency review')));
    await page.evaluate(()=>{
      const summary=[...document.querySelectorAll('summary')].find(el=>el.innerText.startsWith('Internal consistency review'));
      if (!summary.parentElement.open) summary.click();
    });
    for(const text of expected) {
      try { await page.waitForFunction(text=>document.body.innerText.includes(text),{timeout:15000},text); }
      catch(error) { console.error('Missing visible cross-page evidence:',text); throw error; }
    }
    const exported = page.waitForResponse(r=>r.url().endsWith('/api/history/'+subjectId+'/export'),{timeout:60000});
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Download Report').click());
    const download = await exported;
    assert.equal(download.status(),200);
    const output = join(fixtureDir,'subject-conflict-download.pdf');
    await fs.writeFile(output,Buffer.from(await download.buffer()));
    const pdfText = execFileSync('pdftotext',['-layout',output,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
    for(const text of expected) assert.ok(pdfText.includes(text),'Missing print evidence: '+text);
    assert.match(pdfText,/Not Scored/);
    console.log('PASS: subject cross-page conflicts preserve both values and source pages in dashboard and exported PDF');
  }

  // Two first pages in one uploaded PDF cannot establish one subject identity.
  const combinedPath=join(fixtureDir,'combined-report.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3', ['-c','from test_continuation_layout import fixture; from pathlib import Path; import sys; Path(sys.argv[1]).write_bytes(fixture(subject_conflict=True, duplicate_first_page=True, reconciliation=True).getvalue())',combinedPath], {cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),timeout:30000});
  const combinedUpload=await upload(context,owner,await fs.readFile(combinedPath),'combined-report.pdf');
  assert.equal(combinedUpload.status,200);
  const combinedId=(await combinedUpload.json()).id;
  await processor(jobs[3]);
  const combinedRow=await (await fetch(base+'/'+combinedId,{headers:headers(owner)})).json();
  assert.equal(combinedRow.status,'done');
  assert.equal(combinedRow.result_json.qualityScore,null);
  const combinedScore=combinedRow.result_json._scoreDetail;
  assert.equal(combinedScore.abstentionReason,'multiple_first_page_records');
  assert.deepEqual(combinedScore.flags,[]);
  assert.ok(combinedScore.compScores.length > 0);
  assert.ok(combinedScore.compScores.every(c=>c.total===0 && c.score===null && c.evaluatedFields.length===0));
  const combinedAudit=combinedRow.result_json.extractionAudit;
  assert.deepEqual(combinedAudit.evidence.crossPageChecks,[]);
  assert.ok(!combinedAudit.consistencyReview.findings.some(f=>f.ruleId==='CROSS-PAGE-CONSISTENCY'||f.field==='siteAreaCrossPage'));
  assert.deepEqual(combinedAudit.evidence.issues.find(i=>i.code==='cross_page_subject_identity_unverified').pages,[1,2]);
  if(browserEnabled) {
    const page=browserPage;
    await page.goto(config.frontendUrl+'/');
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='History'));
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='History').click());
    await page.waitForFunction(()=>[...document.querySelectorAll('tr.hist-row')].some(el=>el.innerText.includes('combined-report.pdf')));
    await page.evaluate(()=>{const row=[...document.querySelectorAll('tr.hist-row')].find(el=>el.innerText.includes('combined-report.pdf')); [...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='View').click();});
    const notice='Multiple first-page records — cross-page subject checks not assessed';
    await page.waitForFunction(text=>document.body.innerText.includes(text),{timeout:15000},notice);
    const riskNotice='Comparable risk checks not assessed — multiple first-page records.';
    await page.waitForFunction(text=>document.body.innerText.includes(text),{timeout:15000},riskNotice);
    const exported=page.waitForResponse(r=>r.url().endsWith('/api/history/'+combinedId+'/export'),{timeout:60000});
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Download Report').click());
    const download=await exported;
    assert.equal(download.status(),200);
    const output=join(fixtureDir,'combined-report-download.pdf');
    await fs.writeFile(output,Buffer.from(await download.buffer()));
    const pdfText=execFileSync('pdftotext',['-layout',output,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
    assert.ok(pdfText.includes(notice));
    assert.ok(pdfText.includes(riskNotice));
    assert.doesNotMatch(pdfText,/CROSS-PAGE-CONSISTENCY — (Property rights|Basement area)/);
    assert.match(pdfText,/Not Scored/);
    console.log('PASS: combined source PDF abstains from cross-page checks, with visible screen and PDF notice');
  }

  // A contiguous, identified Form 1004 PDF tests the official range rule
  // separately from the internal flags. The final opinion is not substituted.
  const fanniePath=join(fixtureDir,'fannie-range.pdf');
  execFileSync(process.env.LOCAL_PDF_PYTHON || 'python3',['-c','from test_parser import fixture; import sys; fixture(sys.argv[1],first_gla="1,850",contiguous=True,indicated_value="299,000",sale_statuses={1:"s10/25;c09/25",2:"s11/26;Unk",3:"Active"},cert_effective_date="12/10/2026",proximities={1:"0.35 miles NE",2:"1.12 miles",3:"4.10 miles SW"},sources={1:("MLS #123","Deed record"),2:("Public Records",""),3:("MLS #456","Agent")})',fanniePath],{cwd:fileURLToPath(new URL('../local_pdf/',import.meta.url)),timeout:30000});
  const fannieContext={programProfile:'gse',gse:'fannieMae',reportFormat:'2.6',currentSubmissionDate:'2027-01-01',submissionType:'new',sellerExceptions:{fannieMae:'approved'}};
  const fannieUpload=await upload(fannieContext,owner,await fs.readFile(fanniePath),'fannie-range.pdf');
  assert.equal(fannieUpload.status,200);
  const fannieId=(await fannieUpload.json()).id;
  await processor(jobs[4]);
  const fannieRow=await (await fetch(base+'/'+fannieId,{headers:headers(owner)})).json();
  assert.equal(fannieRow.status,'done');
  assert.equal(fannieRow.result_json.qualityScore,null);
  const fannieReview=fannieRow.result_json.complianceReview.fannieMaeComparableReview;
  assert.equal(fannieReview.applicability,'selected');
  const range=fannieReview.rules.find(r=>r.code==='FN-SCA-RANGE');
  assert.equal(range.status,'review_required');
  assert.equal(range.indicatedValue,'299000.00');
  assert.equal(range.minimum,'295000.00');
  assert.equal(range.maximum,'295000.00');
  assert.deepEqual(range.evidence.map(e=>[e.compNumber,e.page]),[[undefined,2],[1,2],[2,2],[3,3]]);
  const closed=fannieReview.rules.find(r=>r.code==='FN-CLOSED-COMPS');
  assert.equal(closed.status,'review_required');
  assert.deepEqual([closed.reportedClosed,closed.reportedNonclosed,closed.unverified],[2,1,0]);
  assert.deepEqual(closed.evidence.map(e=>[e.compNumber,e.page,e.value]),[[1,2,'s10/25;c09/25'],[2,2,'s11/26;Unk'],[3,3,'Active']]);
  const age=fannieReview.rules.find(r=>r.code==='FN-COMP-AGE');
  assert.equal(age.status,'review_required');
  assert.equal(age.effectiveDate,'2026-12-10');
  assert.deepEqual([age.older,age.recent,age.unverified,age.nonclosed],[1,1,0,1]);
  assert.deepEqual(age.evidence.map(e=>[e.compNumber,e.page]),[[undefined,4],[1,2],[2,2]]);
  const proximity=fannieReview.rules.find(r=>r.code==='FN-PROXIMITY');
  assert.equal(proximity.status,'review_required');
  assert.deepEqual([proximity.complete,proximity.missingDirection,proximity.unverified],[2,1,0]);
  assert.deepEqual(proximity.evidence.map(e=>[e.compNumber,e.page,e.value]),[[1,2,'0.35 miles NE'],[2,2,'1.12 miles'],[3,3,'4.10 miles SW']]);
  const sources=fannieReview.rules.find(r=>r.code==='FN-SOURCES');
  assert.equal(sources.status,'review_required');
  assert.deepEqual([sources.reportedSources,sources.sourceReview,sources.unverified,sources.nonclosed],[1,1,0,1]);
  assert.deepEqual(sources.evidence.map(e=>[e.compNumber,e.page,e.value]),[[1,2,'MLS #123'],[1,2,'Deed record'],[2,2,'Public Records'],[2,2,'(blank)']]);
  assert.equal(fannieReview.scoringImpact,'none');
  if(browserEnabled){
    const page=browserPage;
    await page.goto(config.frontendUrl+'/');
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='History'));
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='History').click());
    await page.waitForFunction(()=>[...document.querySelectorAll('tr.hist-row')].some(el=>el.innerText.includes('fannie-range.pdf')));
    await page.evaluate(()=>{const row=[...document.querySelectorAll('tr.hist-row')].find(el=>el.innerText.includes('fannie-range.pdf')); [...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='View').click();});
    const texts=['Fannie Mae Policy Review — Comparable Sales','Indicated sales comparison value range','Review required','Indicated Sales Comparison Approach value: $299,000.00','Verified reported adjusted range: $295,000.00 to $295,000.00','B4-1.3-09 — Fannie Mae Selling Guide','Reported closed: 2 · Non-closed: 1 · Unverified: 0','B4-1.3-08 — Fannie Mae Selling Guide','Appraisal effective date: 2026-12-10 · Older than 12 months: 1 · Recent: 1 · Unverified: 0','Distance and direction: 2 · Missing direction: 1 · Unverified: 0','Both source fields reported: 1 · Review: 1 · Unverified: 0','B4-1.3-07 — Fannie Mae Selling Guide'];
    for(const text of texts) await page.waitForFunction(t=>document.querySelector('[aria-label="Fannie Mae comparable policy review"]')?.innerText.includes(t),{timeout:15000},text);
    const exported=page.waitForResponse(r=>r.url().endsWith('/api/history/'+fannieId+'/export'),{timeout:60000});
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Download Report').click());
    const download=await exported;
    assert.equal(download.status(),200);
    const output=join(fixtureDir,'fannie-range-download.pdf');
    await fs.writeFile(output,Buffer.from(await download.buffer()));
    const pdfText=execFileSync('pdftotext',['-layout',output,'-'],{encoding:'utf8'}).replace(/\s+/g,' ');
    for(const text of texts) assert.ok(pdfText.includes(text),'Missing policy print evidence: '+text);
    assert.match(pdfText,/Comp #2 · Reported verification source: \(blank\) · Page 2/);
    assert.match(pdfText,/Comp #2 · Reported data source: Public Records · Page 2/);
    assert.match(pdfText,/Comp #2 · Reported proximity to subject: 1.12 miles · Page 2/);
    assert.match(pdfText,/Appraisal effective date: 2026-12-10 · Page 4/);
    assert.match(pdfText,/Comp #1 · Reported settlement status \(older than 12 months\): s10\/25;c09\/25 · Page 2/);
    assert.match(pdfText,/Comp #3 · Reported Date of Sale\/Time: Active · Page 3/);
    assert.match(pdfText,/Comp #3 · Adjusted sale price: \$295,000.00 · Page 3/);
    assert.match(pdfText,/Not Scored/);
    console.log('PASS: Fannie Mae indicated-value rule verified in actual upload, saved review, browser and PDF export');
  }

  const historical = await (await fetch(base+'/'+id,{headers:headers(owner)})).json();
  assert.deepEqual(historical.result_json._scoreDetail,result._scoreDetail);
  // A later provider failure must not leave a misleading completed report.
  const failedUpload = await upload({}, owner, Buffer.from('%PDF-1.7\nInvalid PDF'));
  assert.equal(failedUpload.status, 200);
  const failedId = (await failedUpload.json()).id;
  for (let attempt = 0; attempt < 3; attempt++) {
    jobs[5].attemptsMade = attempt;
    await assert.rejects(processor(jobs[5]), /Local PDF extraction failed/);
    const interim = await (await fetch(base + '/' + failedId, { headers: headers(owner) })).json();
    assert.equal(interim.status, attempt === 2 ? 'error' : 'processing');
    assert.equal(interim.result_json, null);
    if (attempt < 2) {
      assert.equal(interim.error_message, null);
      assert.equal(interim.completed_at, null);
    }
  }
  const failed = await fetch(base + '/' + failedId, { headers: headers(owner) });
  const failedRow = await failed.json();
  assert.equal(failedRow.status, 'error');
  assert.equal(failedRow.result_json, null);
  assert.equal((await upload(context)).status, 402);
  assert.equal(jobs.length, 6);
  // Restore test-only capacity for independent transport-failure scenarios.
  await db.query('UPDATE accounts SET monthly_uploads_included=12 WHERE id=$1',[account.id]);
  const producer = redisClients.find(c => c.options.enableOfflineQueue === false);
  const consumer = redisClients.find(c => c.options.maxRetriesPerRequest === null);
  assert.ok(producer && consumer && producer !== consumer);
  assert.equal(producer.options.maxRetriesPerRequest, 1);
  assert.equal(producer.options.commandTimeout, 5000);
  const beforeUnavailable = (await db.query('SELECT count(*)::int AS count FROM analyses')).rows[0].count;
  const allowanceBefore = (await db.query('SELECT * FROM accounts WHERE id=$1',[account.id])).rows[0];
  producer.status = 'reconnecting';
  const unavailable = await upload({},owner,pdf,'queue-unavailable.pdf');
  assert.equal(unavailable.status,503);
  assert.match((await unavailable.json()).error,/temporarily unavailable/);
  assert.equal(jobs.length,6);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM analyses')).rows[0].count,beforeUnavailable);
  assert.deepEqual((await db.query('SELECT * FROM accounts WHERE id=$1',[account.id])).rows[0],allowanceBefore);
  producer.status = 'ready';
  for (const failure of ['before', 'after', 'completed']) {
    enqueueFailure = failure;
    const response = await upload({}, owner, pdf, 'queue-' + failure + '.pdf');
    assert.equal(response.status, failure === 'completed' ? 200 : 503);
    const body = await response.json();
    const read = async () => (await (await fetch(base + '/' + body.id, {headers:headers(owner)})).json());
    let saved = await read();
    if (failure !== 'completed') {
      assert.equal(saved.status,'error');
      assert.match(body.error,/Check History before uploading again/);
      assert.equal(saved.error_message,body.error);
      assert.ok(saved.completed_at);
      assert.equal(saved.result_json,null);
      assert.equal((await fetch(base + '/' + body.id, {headers:headers(other)})).status,403);
    }
    if (failure === 'after') {
      await processor(jobs.at(-1));
      saved = await read();
    }
    if (failure !== 'before') {
      assert.equal(saved.status,'done');
      assert.equal(saved.error_message,null);
      assert.ok(saved.result_json);
      assert.equal(saved.quality_score,null);
    }
  }
  // A genuinely transient parsing failure can recover on a later attempt.
  const transient = await upload({},owner,pdf,'queue-recovered.pdf');
  assert.equal(transient.status,200);
  const transientId = (await transient.json()).id;
  const transientJob = jobs.at(-1);
  const validPayload = transientJob.data.base64Pdf;
  transientJob.data.base64Pdf = Buffer.from('%PDF-1.7\nInvalid PDF').toString('base64');
  await assert.rejects(processor(transientJob),/Local PDF extraction failed/);
  assert.equal((await (await fetch(base+'/'+transientId,{headers:headers(owner)})).json()).status,'processing');
  transientJob.attemptsMade=1;
  transientJob.data.base64Pdf=validPayload;
  await processor(transientJob);
  const recovered=await (await fetch(base+'/'+transientId,{headers:headers(owner)})).json();
  assert.equal(recovered.status,'done');
  assert.equal(recovered.error_message,null);
  // A replay must not clear a saved result, and a late failure may not
  // replace that completed report. Test the real conditional SQL.
  assert.equal(await beginPdfProcessing(transientId),false);
  assert.equal(await markPdfTerminalError(transientId,'synthetic terminal failure'),false);
  await processor(transientJob);
  assert.deepEqual(await (await fetch(base+'/'+transientId,{headers:headers(owner)})).json(),recovered);
  assert.equal(await markPdfTerminalError(failedId,'different error'),false);
  const stale=(await db.query("INSERT INTO analyses(user_id,file_name,status,created_at) VALUES ($1,'synthetic-stale.pdf','processing',now()-interval '2 minutes') RETURNING id",[owner.id])).rows[0].id;
  assert.ok((await listUnfinishedPdfCandidates(null,25)).some(row=>row.id===stale));
  assert.equal(await markPdfTerminalError(stale,'synthetic proven terminal failure'),true);
  assert.equal(await markPdfTerminalError(stale,'duplicate failure'),false);
  const staleRow=(await db.query('SELECT * FROM analyses WHERE id=$1',[stale])).rows[0];
  assert.equal(staleRow.status,'error');
  assert.equal(staleRow.error_message,'synthetic proven terminal failure');
  assert.equal(staleRow.result_json,null);
  assert.equal(staleRow.quality_score,null);
  assert.equal((await listUnfinishedPdfCandidates(null,25)).some(row=>row.id===stale),false);
  if (browserEnabled) {
    const page = browserPage;
    await db.query("INSERT INTO analyses(user_id,file_name,status) VALUES ($1,'queue-pending.pdf','pending'),($1,'queue-processing.pdf','processing')",[owner.id]);
    await page.goto(config.frontendUrl+'/');
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(el=>el.textContent.trim()==='History'));
    await page.evaluate(()=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()==='History').click());
    await page.waitForFunction(()=>[...document.querySelectorAll('tr.hist-row')].some(row=>row.innerText.includes('queue-before.pdf')));
    const readRow = name => page.$$eval('tr.hist-row',(rows,name)=>{
      const row=rows.find(row=>row.innerText.includes(name));
      return {text:row.innerText,buttons:[...row.querySelectorAll('button')].map(b=>b.textContent.trim())};
    },name);
    const failedHistory = await readRow('queue-before.pdf');
    assert.match(failedHistory.text,/Processing Error/);
    assert.doesNotMatch(failedHistory.text,/Looks Good|Review Required|Needs Careful Review/);
    assert.ok(!failedHistory.buttons.includes('View') && !failedHistory.buttons.includes('Manage Access'));
    const terminalHistory = await readRow('synthetic-stale.pdf');
    assert.match(terminalHistory.text,/Processing Error/);
    assert.doesNotMatch(terminalHistory.text,/Looks Good|Review Required|Needs Careful Review/);
    assert.ok(!terminalHistory.buttons.includes('View') && !terminalHistory.buttons.includes('Manage Access'));
    for (const [name,label] of [['queue-pending.pdf','Pending'],['queue-processing.pdf','Processing']]) {
      const unfinished = await readRow(name);
      assert.ok(unfinished.text.includes(label));
      assert.doesNotMatch(unfinished.text,/Looks Good|Review Required|Needs Careful Review/);
      assert.ok(!unfinished.buttons.includes('View') && !unfinished.buttons.includes('Manage Access'));
    }
    for (const name of ['queue-after.pdf','queue-recovered.pdf','queue-completed.pdf']) {
      const recoveredHistory = await readRow(name);
      assert.match(recoveredHistory.text,/Not Scored/);
      assert.ok(recoveredHistory.buttons.includes('View'));
    }
    console.log('PASS: History renders unconfirmed queue rows as errors without report actions or fabricated scores');
  }
  assert.equal(providerCalls, 0);
  console.log('PDF queue validation passed');
} finally {
  if (browser) await browser.close();
  await closeBrowser();
  if (server) await new Promise(resolve => server.close(resolve));
  pool.query = originalQuery;
  pool.connect = originalConnect;
  await fs.rm(fixtureDir, { recursive: true, force: true });
  await db.close();
  await pool.end();
}
