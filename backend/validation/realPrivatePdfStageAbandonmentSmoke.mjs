// Isolated synthetic fixture using a dedicated, empty local PostgreSQL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, writeFile, lstat, chmod, rm, open, link, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { auditPrivatePdfFilesystem } from './privatePdfFilesystemAudit.mjs';
import { createPrivatePdfSourceStore } from '../src/privatePdfSourceStore.js';
assert.deepEqual(process.argv.slice(2),['--disposable-local-services']);
assert.equal(process.env.NODE_ENV,'test');
const url='postgresql://appraisal_smoke:appraisal_smoke@127.0.0.1:55432/appraisal_smoke';
process.env.DATABASE_URL=url;
const dir=await mkdtemp(join(tmpdir(),'reference-stage-smoke-'));
process.env.LOCAL_PDF_SOURCE_DIR=dir;
const db=new pg.Client({connectionString:url,connectionTimeoutMillis:3000});
let pool, locked, lateWriter;
const bytes=Buffer.from('%PDF-1.7\nSynthetic abandoned upload');
try {
  await db.connect();
  assert.equal((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public'")).rowCount,0);
  await db.query(await readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  await db.query(await readFile(new URL('../db/migrations/20270101_private_pdf_sources_dev.sql',import.meta.url),'utf8'));
  ({pool}=await import('../src/db.js'));
  const api=await import('../src/privatePdfQueueSource.js');
  const store=await createPrivatePdfSourceStore(dir);
  const ownerId=(await db.query("INSERT INTO users(email,password_hash) VALUES('stage@example.test','unused') RETURNING id")).rows[0].id;
  async function reserve(fresh=false) {
    const analysisId=randomUUID(), sourceRef=randomUUID();
    await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'synthetic.pdf')",[analysisId,ownerId]);
    await db.query(`INSERT INTO private_pdf_sources(analysis_id,owner_id,source_ref,created_at)
      VALUES($1,$2,$3,now()-CASE WHEN $4 THEN interval '0 hours' ELSE interval '25 hours' END)`,
      [analysisId,ownerId,sourceRef,fresh]);
    return {analysisId,ownerId,sourceRef};
  }
  const ledger=async r=>(await db.query('SELECT * FROM private_pdf_sources WHERE analysis_id=$1',[r.analysisId])).rows[0];
  const path=r=>join(dir,r.sourceRef+'.source');
  const partial=await reserve(), published=await reserve(), fresh=await reserve(true),
    live=await reserve(), refused=await reserve(), claimed=await reserve(), late=await reserve(),
    unknownReady=await reserve(), none=await reserve(), deleted=await reserve();
  await writeFile(path(partial)+'.part',bytes,{mode:0o600});
  await store.put(bytes,published,published.sourceRef);
  await store.put(bytes,live,live.sourceRef);
  await store.put(bytes,refused,refused.sourceRef);
  await chmod(path(refused),0o644);
  await db.query('UPDATE private_pdf_sources SET staging_abandoned_at=now() WHERE analysis_id=$1',[claimed.analysisId]);
  await writeFile(path(claimed)+'.part',bytes,{mode:0o600});
  await store.put(bytes,unknownReady,unknownReady.sourceRef);
  await db.query('UPDATE private_pdf_sources SET ready_at=now() WHERE analysis_id=$1',[unknownReady.analysisId]);
  await db.query('DELETE FROM analyses WHERE id=$1',[deleted.analysisId]);
  await writeFile(path(deleted)+'.part',bytes,{mode:0o600});
  lateWriter=await open(path(late)+'.part','wx',0o600);
  await lateWriter.writeFile(bytes);
  // Separate real transaction represents a live producer which has
  // published but not yet committed ready_at. Aged alone cannot claim it.
  locked=await pool.connect();await locked.query('BEGIN');
  await locked.query('SELECT analysis_id FROM private_pdf_sources WHERE analysis_id=$1 FOR UPDATE',[live.analysisId]);
  await api.sweepAbandonedPrivatePdfStages();
  for (const row of [partial,published,claimed,late,none,deleted]) {
    const state=await ledger(row);
    assert.ok(state.staging_abandoned_at && state.removed_at);
    assert.equal(state.ready_at,null);
    assert.equal((await lstat(path(row))).size,0);
    assert.equal((await lstat(path(row)+'.part')).size,0);
    await assert.rejects(api.resolvePrivatePdfSource({id:row.analysisId,name:'analyze-reference',data:{analysisId:row.analysisId,sourceRef:row.sourceRef}}),/association is unavailable/);
  }
  await lateWriter.writeFile(bytes);await lateWriter.sync();
  await assert.rejects(link(path(late)+'.part',path(late)),{code:'EEXIST'});
  assert.equal((await lstat(path(late))).size,0);
  await lateWriter.close();lateWriter=null;
  assert.ok((await ledger(refused)).staging_abandoned_at);
  assert.equal((await ledger(refused)).removed_at,null);
  assert.equal((await ledger(live)).staging_abandoned_at,null);
  assert.equal((await ledger(fresh)).staging_abandoned_at,null);
  assert.equal((await ledger(unknownReady)).staging_abandoned_at,null);
  assert.deepEqual(await store.read(unknownReady.sourceRef,unknownReady),bytes);
  await locked.query('UPDATE private_pdf_sources SET ready_at=now() WHERE analysis_id=$1',[live.analysisId]);
  await locked.query('COMMIT');locked.release();locked=null;
  await chmod(path(refused),0o600);
  await api.sweepAbandonedPrivatePdfStages();
  assert.ok((await ledger(refused)).removed_at);
  assert.deepEqual(await store.read(live.sourceRef,live),bytes);
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[partial.analysisId])).rows[0].status,'error');
  assert.equal((await db.query('SELECT status FROM analyses WHERE id=$1',[live.analysisId])).rows[0].status,'pending');
  // The actual producer still publishes normally after the row-lock change.
  const normalId=randomUUID();
  await db.query("INSERT INTO analyses(id,user_id,file_name) VALUES($1,$2,'normal.pdf')",[normalId,ownerId]);
  const normal=await api.stagePrivatePdfSource(normalId,ownerId,bytes);
  assert.equal(await api.readPrivatePdfSource(await api.resolvePrivatePdfSource({id:normalId,name:'analyze-reference',data:{analysisId:normalId,...normal}})),bytes.toString('base64'));
  // Real lifecycle residues are classified by stat and ledger state only.
  // Simulate one foreign source and one nonempty temporary residue.
  const orphan=join(dir,randomUUID()+'.source');
  const residue=path(partial)+'.fence-'+randomUUID();
  await writeFile(orphan,bytes,{mode:0o600});
  await writeFile(residue,bytes,{mode:0o600});
  const beforeNames=(await readdir(dir)).sort();
  const beforeLedger=(await db.query('SELECT * FROM private_pdf_sources ORDER BY analysis_id')).rows;
  const audit=await auditPrivatePdfFilesystem(db,dir);
  assert.equal(audit.sampled,19);
  assert.deepEqual(audit.association,{unassociated:1,readyRetained:3,notReady:0,abandonmentClaim:0,expiryClaim:0,removed:15});
  assert.equal(audit.abandonedEmptyBarrier,14);
  assert.equal(audit.removedNonempty,1);
  const cli=execFileSync(process.execPath,[fileURLToPath(new URL('./auditPrivatePdfLifecycle.mjs',import.meta.url)),'--disposable-local-services','--filesystem'],{encoding:'utf8',timeout:10000});
  assert.deepEqual(JSON.parse(cli),audit);
  assert.deepEqual((await readdir(dir)).sort(),beforeNames);
  assert.deepEqual((await db.query('SELECT * FROM private_pdf_sources ORDER BY analysis_id')).rows,beforeLedger);
  assert.deepEqual(await readFile(orphan),bytes);
  assert.deepEqual(await readFile(residue),bytes);
  console.log('PASS: real count-only filesystem lifecycle audit',JSON.stringify(audit));
  console.log('PASS: aged incomplete reservations fenced; live transaction, fresh reservation and ready uncertain source preserved; filesystem refusal recovered; late writer fenced; normal producer verified.');
} finally {
  await lateWriter?.close();
  if (locked) { await locked.query('ROLLBACK').catch(()=>{});locked.release(); }
  await pool?.end();await db.end();await rm(dir,{force:true,recursive:true});
}
