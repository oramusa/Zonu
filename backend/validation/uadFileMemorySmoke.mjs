// Disposable synthetic ZIP benchmark: compare the same archive and mapping
// in fresh processes. RSS depends on the host; no production SLA is implied.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ingestUadZip, ingestUadZipFile } from '../src/uadIngestion.js';

if (process.argv[2] === '--child') {
  const [mode, source, dest] = process.argv.slice(3);
  const start = performance.now();
  const result = mode === 'file'
    ? await ingestUadZipFile(source, dest)
    : await ingestUadZip(fs.readFileSync(source), dest);
  assert.ok(result.normalized);
  assert.equal(result.imagePaths.length, 4);
  assert.ok(result.packageFindings.some(f => f.code === 'UCDP_SIZE_REVIEW'));
  console.log(JSON.stringify({
    mode, maxRssKiB: process.resourceUsage().maxRSS,
    elapsedMs: Math.round(performance.now() - start),
    images:result.imagePaths.length,
    findings:result.packageFindings.map(f=>f.code),
  }));
} else {
  assert.equal(process.argv[2], '--synthetic-only', 'Run with --synthetic-only');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'uad-memory-smoke-'));
  try {
    const archive = path.join(root,'synthetic.zip');
    const xml = fileURLToPath(new URL('../test/fixtures/uad36/SF1_Appraisal_v1.4.xml',import.meta.url));
    // Each image is a synthetic payload, not an actual customer photograph.
    execFileSync('python3',['-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_STORED) as z:
    z.write(sys.argv[2], 'report.xml')
    z.writestr('report.pdf', '%PDF-1.7')
    payload=b'x'*(16*1024**2)
    for i in range(4):
        z.writestr(f'Images/photo{i}.jpg',payload)
`,archive,xml]);
    fs.chmodSync(archive,0o600);
    const results = [];
    for (const mode of ['buffer','file','file','buffer']) {
      const dest = fs.mkdtempSync(path.join(root,'extract-'));
      try {
        const raw=execFileSync(process.execPath,[fileURLToPath(import.meta.url),'--child',mode,archive,dest],{encoding:'utf8'});
        results.push(JSON.parse(raw.trim()));
      } finally {
        fs.rmSync(dest,{recursive:true,force:true});
      }
    }
    console.log(JSON.stringify({archiveBytes:fs.statSync(archive).size,results},null,2));
  } finally {
    fs.rmSync(root,{recursive:true,force:true});
  }
}
