import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, chmod, symlink, mkdir, rm, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditPrivatePdfFilesystem } from '../validation/privatePdfFilesystemAudit.mjs';
process.env.NODE_ENV='test';
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'filesystem-audit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}
test('filesystem classification counts aliases, partials and residue without reading contents or identifiers',async t=>{
  const dir=await fixture(t), ready=randomUUID(), abandoned=randomUUID(), removed=randomUUID(), orphan=randomUUID(), partial=randomUUID(), expiry=randomUUID();
  const name=(ref,suffix='')=>join(dir,ref+'.source'+suffix);
  const write=(ref,suffix,contents)=>writeFile(name(ref,suffix),contents,{mode:0o600});
  await write(ready,'','synthetic');
  await write(abandoned,'','');await write(abandoned,'.part','');
  await write(removed,'','residue');
  await write(orphan,'','orphan');
  await write(partial,'.part','partial');
  await write(expiry,'','expiry');
  await write(abandoned,'.fence-'+randomUUID(),'');
  await writeFile(join(dir,'unknown-name'),'unknown',{mode:0o600});
  await symlink(name(ready),name(randomUUID()));
  const unsafe=randomUUID();await write(unsafe,'','unsafe');await chmod(name(unsafe),0o644);
  await mkdir(name(randomUUID()),{mode:0o700});
  const original=await readdir(dir);
  const rows=[{ref:ready,ready:true},{ref:abandoned,removed:true,abandoned:true},
    {ref:removed,ready:true,removed:true},{ref:partial},{ref:expiry,ready:true,expired:true}];
  const db={query:async(sql,[refs])=>{
    assert.match(sql,/source_ref=ANY/);assert.doesNotMatch(sql,/UPDATE|DELETE|INSERT|submission_context|SELECT \*/);
    assert.deepEqual(new Set(refs),new Set([ready,abandoned,removed,orphan,partial,expiry]));
    return {rows};
  }};
  const result=await auditPrivatePdfFilesystem(db,dir);
  assert.equal(result.sampled,12);assert.equal(result.unknownName,1);assert.equal(result.unsafeEntry,3);
  assert.equal(result.safeRecognized,8);
  assert.deepEqual(result.kind,{published:5,partial:2,fenceTemporary:1});
  assert.deepEqual(result.association,{unassociated:1,readyRetained:1,notReady:1,abandonmentClaim:0,expiryClaim:1,removed:4});
  assert.equal(result.abandonedEmptyBarrier,2);assert.equal(result.removedNonempty,1);assert.equal(result.emptyOther,1);
  assert.equal(result.sampledLogicalBytes,35);
  for(const ref of [ready,abandoned,removed,orphan,partial,expiry])assert.ok(!JSON.stringify(result).includes(ref));
  assert.deepEqual(await readdir(dir),original);
  assert.equal(await readFile(name(removed),'utf8'),'residue');
});
test('directory scan and SQL lookup are bounded, reject unsafe root and hide unavailable database details',async t=>{
  const dir=await fixture(t);
  for(let i=0;i<31;i++)await writeFile(join(dir,randomUUID()+'.source'),'x',{mode:0o600});
  const db={query:async(sql,[refs])=>{assert.equal(refs.length,25);return {rows:[]};}};
  const result=await auditPrivatePdfFilesystem(db,dir);
  assert.equal(result.sampled,25);assert.equal(result.moreDirectoryEntries,true);
  assert.equal(result.association.unassociated,25);
  await assert.rejects(auditPrivatePdfFilesystem({query:async()=>{throw Error('sensitive detail');}},dir),error=>error.message==='Private PDF directory metadata unavailable.');
  await chmod(dir,0o755);
  await assert.rejects(auditPrivatePdfFilesystem(db,dir),/metadata unavailable/);
  await chmod(dir,0o700);
  const prev=process.env.NODE_ENV;process.env.NODE_ENV='production';
  try{await assert.rejects(auditPrivatePdfFilesystem(db,dir),/metadata unavailable/);}
  finally{process.env.NODE_ENV=prev;}
});
