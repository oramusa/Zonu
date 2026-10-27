// Run with --experimental-test-module-mocks after building frontend.
// Real browser/HTTP/SQL/PDF rendering. Only AI, queue transport and email are
// synthetic; this does not test model accuracy or Redis scheduling.
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import express from 'express';
import puppeteer from 'puppeteer';
import { PGlite } from '@electric-sql/pglite';

let processor, badOutput = false, providerCalls = 0;
const source = { subject:{address:'SYNTHETIC MVP PROPERTY'},siteAndImprovements:{grossLivingArea:'1000',bedrooms:'0'},
  salesComparison:{appraisedValue:'200000',comps:[{compNumber:1,salePrice:'200000',grossLivingArea:'1000',pricePerSqft:'200',netAdjustment:'-54600',netAdjustmentPct:'-27.3%',grossAdjustmentPct:'27.3%',adjustedValue:'145400'}]},narrativeTexts:{neighborhoodDescription:'Synthetic source text.'} };
mock.module('ioredis',{defaultExport:class Redis{}});
mock.module('bullmq',{namedExports:{
  Queue:class{async add(name,data){await processor({id:'synthetic-job',data});}},
  Worker:class{constructor(name,fn){processor=fn;}on(){}},
}});
mock.module('@anthropic-ai/sdk',{defaultExport:class{
  messages={create:async request=>{
    providerCalls++;
    assert.equal(request.messages[0].content[0].source.media_type,'application/pdf');
    const data=structuredClone(source); if(badOutput) delete data.siteAndImprovements.grossLivingArea;
    return {id:'synthetic-model-response',model:'synthetic-model',stop_reason:'end_turn',content:[{type:'text',text:JSON.stringify(data)}]};
  }};
  beta={messages:{batches:{create:async()=>{providerCalls++;return{id:'synthetic-batch'};}}}};
}});
const {config}=await import('../src/config.js');
Object.assign(config,{jwtSecret:'synthetic-mvp-flow-secret',bcryptRounds:4,resendApiKey:'synthetic-mail-key',authEmailFrom:'auth@example.test'});
const {pool,createIndividualAccountForUser,addRecipient}=await import('../src/db.js');
const {hashPassword,signToken}=await import('../src/auth.js');
const {authRouter}=await import('../src/routes/auth.js');
const {reportRouter}=await import('../src/routes/report.js');
const {historyRouter}=await import('../src/routes/history.js');
const {analyzeRouter}=await import('../src/routes/analyze.js');
const {uadRouter}=await import('../src/routes/uad.js');
const {bulkRouter}=await import('../src/routes/bulk.js');
const {accountRouter}=await import('../src/routes/account.js');
const {teamsRouter}=await import('../src/routes/teams.js');
const {closeBrowser,__setBrowserForTesting}=await import('../src/reportExport.js');
const {requireTrustedOrigin}=await import('../src/sessionCookie.js');
const db=new PGlite();let server,browser,delivery;
const actualFetch=globalThis.fetch;
const output=await fs.mkdtemp(path.join(os.tmpdir(),'appraisaliq-mvp-flow-'));
let tail=Promise.resolve();
async function acquire(){const previous=tail;let release;tail=new Promise(resolve=>{release=resolve;});await previous;return release;}
pool.query=async(sql,params)=>{const release=await acquire();try{return await db.query(sql,params);}finally{release();}};
pool.connect=async()=>{const release=await acquire();return{query:(sql,params)=>db.query(sql,params),release};};
try{
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  const password='Synthetic!Independent274';
  const owner=(await db.query('INSERT INTO users(email,password_hash) VALUES ($1,$2) RETURNING *',['flow-owner@example.test',await hashPassword(password)])).rows[0];
  const recipient=(await db.query('INSERT INTO users(email,password_hash) VALUES ($1,$2) RETURNING *',['flow-recipient@example.test',await hashPassword(password)])).rows[0];
  await createIndividualAccountForUser(owner.id);await createIndividualAccountForUser(recipient.id);
  const accountId=(await db.query('SELECT id FROM accounts WHERE owner_id=$1',[owner.id])).rows[0].id;
  await db.query("UPDATE accounts SET monthly_uploads_included=10,billing_cycle_reset_at=now()+interval '1 month' WHERE id=$1",[accountId]);
  const app=express();app.use('/api',requireTrustedOrigin);app.use(express.json());
  app.use('/api',authRouter,reportRouter,analyzeRouter,historyRouter,bulkRouter,accountRouter,uadRouter,teamsRouter);
  app.use(express.static(new URL('../../frontend/dist/',import.meta.url).pathname));
  app.get('*',(req,res)=>res.sendFile(new URL('../../frontend/dist/index.html',import.meta.url).pathname));
  app.use((err,req,res,next)=>res.status(500).json({error:'Synthetic smoke request failed.'}));
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  config.frontendUrl='http://127.0.0.1:'+server.address().port;
  globalThis.fetch=async(url,options)=>{
    if(url==='https://api.resend.com/emails'){delivery=JSON.parse(options.body);return new Response('{}',{status:200});}
    assert.ok(String(url).startsWith(config.frontendUrl),'external network forbidden');return actualFetch(url,options);
  };
  // Full Chrome singleton sockets are blocked in this sandbox. Supply a real
  // headless-shell browser through the existing seam; rendering remains real.
  browser=await puppeteer.launch({headless:'shell',args:['--no-sandbox']});
  __setBrowserForTesting(browser);
  const context=await browser.createBrowserContext(),page=await context.newPage();
  const browserErrors=[];page.on('pageerror',err=>browserErrors.push(err.message));
  await page.setRequestInterception(true);page.on('request',req=>req.url().startsWith(config.frontendUrl)?req.continue():req.abort());
  async function clickText(text){await page.evaluate(text=>{const el=[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===text);if(!el)throw Error('Button not found: '+text);el.click();},text);}
  async function api(route,body,method='POST',user=owner){
    return fetch(config.frontendUrl+'/api'+route,{method,headers:{Authorization:'Bearer '+signToken(user),'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body||{})});
  }
  const pdfPage=await browser.newPage();await pdfPage.setContent('<h1>Synthetic 1004 source</h1><p>GLA 1000; appraised value 200000; comp price 200000; comp area 1000; rate 200; adjustment -54600</p>');
  const sourcePdf=path.join(output,'synthetic-source.pdf');await pdfPage.pdf({path:sourcePdf});await pdfPage.close();
  await page.goto(config.frontendUrl+'/?signin=true');await page.waitForSelector('input[type=email]');
  await page.type('input[type=email]',owner.email);await page.type('input[type=password]',password);await clickText('Sign In');
  await page.waitForSelector('#fileInput');
  const pdfResponse=page.waitForResponse(r=>r.url().endsWith('/api/analyze')&&r.request().method()==='POST');
  await(await page.$('#fileInput')).uploadFile(sourcePdf);
  const pdfId=(await(await pdfResponse).json()).id;
  await page.waitForFunction(()=>document.body.textContent.includes('SYNTHETIC MVP PROPERTY'));
  const pdfRow=await(await api('/analyze/'+pdfId,null,'GET')).json();
  assert.equal(pdfRow.status,'done');assert.equal(pdfRow.result_json.analysisAudit.extraction.model,'synthetic-model');
  assert.equal(pdfRow.result_json.salesComparison.comps[0].netAdjustment,'-54600');
  assert.equal(pdfRow.result_json.complianceReview.scoringImpact,'none');
  const ownerToken={Authorization:'Bearer '+signToken(owner)};
  const zip=execFileSync('python',['-c','import zipfile,io,sys,base64;z=zipfile.ZipFile(sys.argv[1],"w");z.writestr("report.xml",open(sys.argv[2]).read());z.write(sys.argv[3],"report.pdf");z.writestr("Images/synthetic.png",base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="));z.close()',path.join(output,'synthetic-uad.zip'),new URL('../test/fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url).pathname,sourcePdf]);
  assert.equal(zip.length,0);
  await page.goto(config.frontendUrl+'/');await page.waitForSelector('#uadFileInput');
  const uadResponse=page.waitForResponse(r=>r.url().endsWith('/api/uad')&&r.request().method()==='POST');
  await(await page.$('#uadFileInput')).uploadFile(path.join(output,'synthetic-uad.zip'));
  const uadId=(await(await uadResponse).json()).id;
  assert.ok(uadId);const uadRow=await(await api('/analyze/'+uadId,null,'GET')).json();
  assert.equal(uadRow.result_json.analysisAudit.extraction.method,'deterministic-xml');
  const shared=await api('/history/'+pdfId+'/recipients',{email:recipient.email});assert.equal(shared.status,200);
  assert.deepEqual(await(await api('/history/shared-with-me',null,'GET',recipient)).json(),[]);
  await api('/auth/request-email-verification',{},'POST',recipient);
  const token=new URLSearchParams(new URL(delivery.text.match(/https?:\/\/\S+/)[0]).hash.slice(1)).get('token');
  const recipientPage=await context.newPage();await recipientPage.goto(config.frontendUrl+'/?signin=true');
  await recipientPage.evaluate(async({email,password})=>{await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password})});},{email:recipient.email,password});
  await recipientPage.goto(config.frontendUrl+'/verify-email#token='+token);
  await recipientPage.waitForSelector('section[aria-label="Email verification"]');
  await recipientPage.waitForFunction(()=>!location.hash);
  await recipientPage.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='Confirm email ownership').click());
  await recipientPage.waitForFunction(()=>!document.querySelector('section[aria-label="Email verification"]'));
  assert.deepEqual((await(await api('/history/shared-with-me',null,'GET',recipient)).json()).map(r=>r.id),[pdfId]);
  assert.equal((await api('/history/'+pdfId+'/export',{},'POST',recipient)).status,403);
  await api('/history/'+pdfId+'/recipients/'+encodeURIComponent(recipient.email),{},'DELETE');
  assert.deepEqual(await(await api('/history/shared-with-me',null,'GET',recipient)).json(),[]);
  const exported=await api('/history/'+pdfId+'/export',{});assert.equal(exported.status,200);
  const pdfFile=path.join(output,'scored-report.pdf');await fs.writeFile(pdfFile,Buffer.from(await exported.arrayBuffer()));
  const scoredText=execFileSync('pdftotext',[pdfFile,'-'],{encoding:'utf8'});assert.match(scoredText,/SYNTHETIC MVP PROPERTY/);assert.match(scoredText,/-54600/);
  badOutput=true;
  const form=new FormData();form.append('file',new Blob([await fs.readFile(sourcePdf)],{type:'application/pdf'}),'synthetic-insufficient.pdf');
  const invalid=await fetch(config.frontendUrl+'/api/analyze',{method:'POST',headers:ownerToken,body:form});assert.equal(invalid.status,200);
  const invalidId=(await invalid.json()).id;const row=await(await api('/analyze/'+invalidId,null,'GET')).json();
  assert.equal(row.quality_score,null);assert.equal(row.recommendation,'review');assert.equal(row.result_json.assessment.status,'insufficient-data');
  const unscored=await api('/history/'+invalidId+'/export',{});assert.equal(unscored.status,200);
  const unscoredFile=path.join(output,'unscored-report.pdf');await fs.writeFile(unscoredFile,Buffer.from(await unscored.arrayBuffer()));
  const text=execFileSync('pdftotext',[unscoredFile,'-'],{encoding:'utf8'});assert.match(text,/Insufficient data/);assert.match(text,/Not\s+scored/);assert.doesNotMatch(text,/Lower Score Band/);
  // Legacy saved rows can have a null score but no saved _scoreDetail/assessment.
  // Exercise the actual print loader's fallback, not only its notice component.
  await db.query("UPDATE analyses SET result_json=result_json-'_scoreDetail'-'assessment' WHERE id=$1",[invalidId]);
  const legacyPdf=await api('/history/'+invalidId+'/export',{});assert.equal(legacyPdf.status,200);
  const legacyFile=path.join(output,'legacy-unscored-report.pdf');await fs.writeFile(legacyFile,Buffer.from(await legacyPdf.arrayBuffer()));
  const legacyText=execFileSync('pdftotext',[legacyFile,'-'],{encoding:'utf8'});
  assert.match(legacyText,/Insufficient data/);assert.match(legacyText,/Not\s+scored/);assert.doesNotMatch(legacyText,/Lower Score Band|No review flags were identified/);
  const csv=await(await api('/history/export-csv',null,'GET')).text();const line=csv.split('\r\n').find(line=>line.startsWith('synthetic-insufficient.pdf,'));assert.ok(line);assert.match(line,/,200000,,review,/);
  const history=await(await api('/history',null,'GET')).json();assert.ok(history.some(r=>r.id===invalidId&&r.quality_score===null));
  // Team selection and organizational Teams must not grant upload capacity.
  await api('/account/upgrade',{});await api('/teams',{name:'Synthetic organizational team'});
  await db.query("UPDATE accounts SET monthly_uploads_included=0,monthly_uploads_used=0,credits_balance_cents=0 WHERE id=$1",[accountId]);
  const callsBefore=providerCalls;
  for(const route of ['/analyze','/uad','/bulk']){
    const f=new FormData();const isPdf=route==='/analyze';f.append('file',new Blob([await fs.readFile(isPdf?sourcePdf:path.join(output,'synthetic-uad.zip'))],{type:isPdf?'application/pdf':'application/zip'}),isPdf?'synthetic.pdf':'synthetic.zip');
    assert.equal((await fetch(config.frontendUrl+'/api'+route,{method:'POST',headers:ownerToken,body:f})).status,402,route);
  }
  assert.equal(providerCalls,callsBefore);
  await db.query('UPDATE accounts SET monthly_uploads_included=1 WHERE id=$1',[accountId]);
  const batch=new FormData();for(let i=0;i<2;i++)batch.append('files',new Blob([await fs.readFile(sourcePdf)],{type:'application/pdf'}),'synthetic-'+i+'.pdf');
  assert.equal((await fetch(config.frontendUrl+'/api/bulk',{method:'POST',headers:ownerToken,body:batch})).status,402);
  assert.equal((await db.query('SELECT monthly_uploads_used FROM accounts WHERE id=$1',[accountId])).rows[0].monthly_uploads_used,0,'rejected batch must not consume partial quota');
  await db.query('UPDATE accounts SET monthly_uploads_included=5 WHERE id=$1',[accountId]);
  const subzips=new FormData();subzips.append('file',new Blob([await fs.readFile(new URL('../test/fixtures/uad36/bulk_uad_subzips.zip',import.meta.url))]),'synthetic-bulk.zip');
  const bulk=await fetch(config.frontendUrl+'/api/bulk',{method:'POST',headers:ownerToken,body:subzips});assert.equal(bulk.status,200);const batchResult=await bulk.json();assert.equal(batchResult.results.length,4);assert.ok(batchResult.results.every(r=>r.status==='done'));
  assert.equal((await db.query('SELECT monthly_uploads_used FROM accounts WHERE id=$1',[accountId])).rows[0].monthly_uploads_used,4);
  assert.deepEqual(browserErrors,[]);
  console.log('PASS: real browser PDF/ZIP upload, SQL history, verified sharing/revocation, real PDF and CSV exports');
  console.log('PASS: incomplete model output remains unscored in API/history/PDF/CSV; Team and Teams cannot bypass all upload gates');
  console.log('PASS: rejected bulk reservation rolls back; four UAD sub-ZIPs consume four entitlements');
  console.log('Synthetic artifacts: '+output);
}finally{
  globalThis.fetch=actualFetch;await closeBrowser();if(browser?.connected)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));await db.close();await pool.end();
}
