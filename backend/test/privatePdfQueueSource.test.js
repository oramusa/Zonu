import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, lstat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pool } from '../src/db.js';

test('development reference ledger enforces ownership, preserves uncertain/failed sources and repairs committed cleanup', async t => {
  const dir=await mkdtemp(join(tmpdir(),'private-pdf-ledger-'));
  const db=new PGlite();
  const originalQuery=pool.query, originalConnect=pool.connect;
  const oldDir=process.env.LOCAL_PDF_SOURCE_DIR, oldMode=process.env.NODE_ENV;
  process.env.NODE_ENV='test';
  process.env.LOCAL_PDF_SOURCE_DIR=dir;
  t.after(async()=>{
    pool.query=originalQuery;pool.connect=originalConnect;
    if(oldDir===undefined) delete process.env.LOCAL_PDF_SOURCE_DIR;else process.env.LOCAL_PDF_SOURCE_DIR=oldDir;
    if(oldMode===undefined) delete process.env.NODE_ENV;else process.env.NODE_ENV=oldMode;
    await db.close();await rm(dir,{recursive:true,force:true});
  });
  await db.exec(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  pool.query=async(sql,params)=>{
    const result=await db.query(sql,params);
    return {...result,rowCount:result.rows.length || result.affectedRows || 0};
  };
  pool.connect=async()=>({query:pool.query,release:()=>{}});
  const api=await import('../src/privatePdfQueueSource.js');
  const owner=(await db.query("INSERT INTO users(email,password_hash) VALUES('owner@example.test','unused') RETURNING id")).rows[0].id;
  const other=(await db.query("INSERT INTO users(email,password_hash) VALUES('other@example.test','unused') RETURNING id")).rows[0].id;
  const analysis=async user=>(await db.query("INSERT INTO analyses(user_id,file_name) VALUES($1,'synthetic.pdf') RETURNING id",[user])).rows[0].id;
  const id=await analysis(owner), otherId=await analysis(other), legacyId=await analysis(owner);
  const pdf=Buffer.from('%PDF-1.7\nsynthetic only');
  assert.equal(api.privatePdfSourcesEnabled,true);
  await assert.rejects(api.stagePrivatePdfSource(id,other,pdf),/association is unavailable/);
  const {sourceRef}=await api.stagePrivatePdfSource(id,owner,pdf);
  const alternate=await api.stagePrivatePdfSource(otherId,other,pdf);
  const job={id,name:'analyze-reference',data:{analysisId:id,sourceRef}};
  const binding=await api.resolvePrivatePdfSource(job);
  assert.deepEqual(binding,{analysisId:id,ownerId:owner,sourceRef});
  assert.equal(await api.readPrivatePdfSource(binding),pdf.toString('base64'));
  assert.equal(await api.resolvePrivatePdfSource({name:'analyze',data:{analysisId:legacyId,base64Pdf:'legacy'}}),null);
  for(const wrong of [
    {...job,id:otherId},
    {...job,name:'analyze'},
    {...job,data:{analysisId:id,sourceRef:alternate.sourceRef}},
    {...job,data:{analysisId:id,sourceRef,base64Pdf:'inline'}},
    {...job,data:{analysisId:id,base64Pdf:'inline'}},
  ]) await assert.rejects(api.resolvePrivatePdfSource(wrong),/association is unavailable/);
  // A lost enqueue acknowledgement records error, not proof of terminal
  // completion. The source remains readable for a legitimate later retry.
  await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message='uncertain' WHERE id=$1",[id]);
  assert.equal(await api.cleanupCommittedPrivatePdfSource(binding),false);
  await api.sweepCommittedPrivatePdfSources();
  assert.equal(await api.readPrivatePdfSource(await api.resolvePrivatePdfSource(job)),pdf.toString('base64'));
  // Model a crash just after committing the report, before unlink.
  await db.query("UPDATE analyses SET status='done',result_json='{}',completed_at=now(),error_message=NULL WHERE id=$1",[id]);
  await api.sweepCommittedPrivatePdfSources();
  const removed=(await db.query('SELECT removed_at FROM private_pdf_sources WHERE analysis_id=$1',[id])).rows[0];
  assert.ok(removed.removed_at);
  assert.equal((await readdir(dir)).includes(sourceRef+'.source'),false);
  assert.deepEqual(await api.resolvePrivatePdfSource(job),binding);
  assert.equal(await api.cleanupCommittedPrivatePdfSource(binding),false);
  assert.equal((await readdir(dir)).includes(alternate.sourceRef+'.source'),true);
  // A deleted History row must not make a different owner eligible.
  await db.query('DELETE FROM analyses WHERE id=$1',[otherId]);
  await assert.rejects(api.resolvePrivatePdfSource({id:otherId,name:'analyze-reference',data:{analysisId:otherId,...alternate}}),/association is unavailable/);
  await api.sweepCommittedPrivatePdfSources();
  assert.equal((await readdir(dir)).includes(alternate.sourceRef+'.source'),true);
  // A stage failure stays reserved but not ready and cannot be consumed.
  const failed=await analysis(owner);
  await assert.rejects(api.stagePrivatePdfSource(failed,owner,Buffer.from('bad PDF')),/missing or invalid/);
  const staged=(await db.query('SELECT source_ref,ready_at FROM private_pdf_sources WHERE analysis_id=$1',[failed])).rows[0];
  assert.equal(staged.ready_at,null);
  await assert.rejects(api.resolvePrivatePdfSource({id:failed,name:'analyze-reference',data:{analysisId:failed,sourceRef:staged.source_ref}}),/association is unavailable/);
  assert.equal(await api.cleanupCommittedPrivatePdfSource({analysisId:randomUUID(),ownerId:owner,sourceRef:randomUUID()}),false);
  await api.sweepAbandonedPrivatePdfStages();
  assert.equal((await db.query('SELECT staging_abandoned_at FROM private_pdf_sources WHERE analysis_id=$1',[failed])).rows[0].staging_abandoned_at,null);
  await writeFile(join(dir,staged.source_ref+'.source.part'),pdf,{mode:0o600});
  await db.query("UPDATE private_pdf_sources SET created_at=now()-interval '25 hours' WHERE analysis_id=$1",[failed]);
  await api.sweepAbandonedPrivatePdfStages();
  const abandoned=(await db.query('SELECT staging_abandoned_at,removed_at,ready_at FROM private_pdf_sources WHERE analysis_id=$1',[failed])).rows[0];
  assert.ok(abandoned.staging_abandoned_at && abandoned.removed_at);
  assert.equal(abandoned.ready_at,null);
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[failed])).rows[0].status,'error');
  assert.equal((await lstat(join(dir,staged.source_ref+'.source.part'))).size,0);
  assert.equal((await lstat(join(dir,staged.source_ref+'.source'))).size,0);
  assert.equal((await readdir(dir)).includes(alternate.sourceRef+'.source'),true);
  const intentId=await analysis(owner);
  const intent=await api.stagePrivatePdfSource(intentId,owner,pdf,{policyContext:{gse:'fannieMae',currentSubmissionDate:'2026-10-10'},riskThresholds:{salePrice:{minor:7,major:12}}});
  const reference={analysisId:intentId,ownerId:owner,...intent};
  const pendingJob={id:intentId,name:'analyze-reference',data:{analysisId:intentId,...intent}};
  await assert.rejects(api.resolvePrivatePdfSource(pendingJob),/association is unavailable/);
  assert.equal(await api.claimPrivatePdfSubmission({...reference,ownerId:other}),null);
  await db.query("UPDATE private_pdf_sources SET ready_at=now()-interval '1 minute' WHERE analysis_id=$1",[intentId]);
  assert.equal((await api.listUnconfirmedPrivatePdfSubmissions(null,25)).find(r=>r.analysisId===intentId).started,false);
  const claim=await api.claimPrivatePdfSubmission(reference);
  assert.equal(claim.policyContext.gse,'fannieMae');
  assert.deepEqual(claim.riskThresholds.salePrice,{minor:7,major:12});
  assert.equal(await api.claimPrivatePdfSubmission(reference),null);
  assert.equal(await api.confirmPrivatePdfSubmission({...claim,submissionToken:randomUUID()}),false);
  await assert.rejects(api.resolvePrivatePdfSource({...pendingJob,data:{...pendingJob.data,submissionToken:randomUUID()}}),/association is unavailable/);
  const exactJob={...pendingJob,data:{...pendingJob.data,submissionToken:claim.submissionToken,submissionDigest:claim.submissionDigest,policyContext:claim.policyContext,riskThresholds:claim.riskThresholds}};
  await assert.rejects(api.resolvePrivatePdfSource({...exactJob,data:{...exactJob.data,policyContext:{gse:'freddieMac'}}}),/association is unavailable/);
  assert.deepEqual(await api.resolvePrivatePdfSource(exactJob),reference);
  const confirmed=(await db.query('SELECT submission_context,submission_confirmed_at FROM private_pdf_sources WHERE analysis_id=$1',[intentId])).rows[0];
  assert.ok(confirmed.submission_confirmed_at);
  assert.equal(confirmed.submission_context,null);
  assert.equal((await api.listUnconfirmedPrivatePdfSubmissions(null,25)).some(r=>r.analysisId===intentId),false);
  const expiryId=await analysis(owner);
  const expiry=await api.stagePrivatePdfSource(expiryId,owner,pdf);
  assert.equal(await api.expireClaimedPrivatePdfSource({analysisId:expiryId,...expiry}),false);
  assert.equal((await readdir(dir)).includes(expiry.sourceRef+'.source'),true);
  await db.query("UPDATE analyses SET status='error',completed_at=now(),error_message='Synthetic terminal failure' WHERE id=$1",[expiryId]);
  assert.deepEqual(await api.getFailedPrivatePdfSource(expiryId),expiry);
  assert.equal(await api.expireClaimedPrivatePdfSource({analysisId:expiryId,sourceRef:randomUUID()}),false);
  assert.equal(await api.expireClaimedPrivatePdfSource({analysisId:expiryId,...expiry}),true);
  const expired=(await db.query('SELECT expiry_claimed_at,removed_at FROM private_pdf_sources WHERE analysis_id=$1',[expiryId])).rows[0];
  assert.ok(expired.expiry_claimed_at && expired.removed_at);
  await assert.rejects(api.resolvePrivatePdfSource({id:expiryId,name:'analyze-reference',data:{analysisId:expiryId,...expiry}}),/association is unavailable/);
  assert.equal(await api.expireClaimedPrivatePdfSource({analysisId:expiryId,...expiry}),true);
  assert.equal((await api.getRemovedPrivatePdfSourceMetadata(expiryId,expiry.sourceRef)).status,'error');
  assert.equal(await api.getRemovedPrivatePdfSourceMetadata(expiryId,randomUUID()),null);
  assert.equal(await api.getRemovedPrivatePdfSourceMetadata(otherId,alternate.sourceRef),null);
  await db.query('UPDATE analyses SET user_id=$2 WHERE id=$1',[expiryId,other]);
  assert.equal(await api.getRemovedPrivatePdfSourceMetadata(expiryId,expiry.sourceRef),null);

});

test('reference expiry module remains inactive without explicit development configuration', async () => {
  // The main integration test restores environment state. A separate child
  // verifies default deployment cannot accidentally enable reference mode.
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const env={...process.env};delete env.LOCAL_PDF_SOURCE_DIR;
  const script="import('./src/privatePdfQueueSource.js').then(async m=>{if(m.privatePdfSourcesEnabled||await m.expireClaimedPrivatePdfSource({})||await m.getFailedPrivatePdfSource('x'))process.exit(1)})";
  await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{cwd:new URL('../',import.meta.url),env,timeout:10000});
});
