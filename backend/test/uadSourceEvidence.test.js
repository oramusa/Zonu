import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ingestUadZip } from '../src/uadIngestion.js';
import { computeScore } from '../src/scoring.js';
const run = promisify(execFile);
const fixture = fileURLToPath(new URL('../validation/sourceEvidenceFixture.py', import.meta.url));
async function pair(options, fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'uad-evidence-'));
  try {
    await run('python3', [fixture, dir, JSON.stringify({ uadFixture: true, ...options })]);
    const zip = await run('python3', ['-c', 'import io,sys,zipfile,pathlib; b=io.BytesIO();z=zipfile.ZipFile(b,"w");[z.write(pathlib.Path(sys.argv[1])/n,n) for n in ["sample.pdf","sample.xml"]];z.close();sys.stdout.buffer.write(b.getvalue())', dir], { encoding: 'buffer', maxBuffer: 2 * 1024 * 1024 });
    await fn(dir, zip.stdout);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const ingest = async (zip, profile) => {
  const out = await mkdtemp(path.join(tmpdir(), 'uad-evidence-out-'));
  try { return await ingestUadZip(zip, out, { schemaBundle: null, sourceEvidenceProfile: profile }); }
  finally { await rm(out, { recursive: true, force: true }); }
};
test('opt-in ZIP path compares actual PDF regions and official SF1 XML source values', async () => pair({}, async (dir, zip) => {
  const result = await ingest(zip, path.join(dir, 'profile.json'));
  assert.ok(result.normalized);assert.equal(result.normalized.fieldReconciliation.reviewRequired, false);
  assert.deepEqual(result.reconciliationIssues, []);
  const baseline = await ingest(zip, null);
  assert.equal(baseline.normalized.fieldReconciliation, undefined);
  assert.equal(computeScore(result.normalized, { validationIssues: result.reconciliationIssues }).score, computeScore(baseline.normalized).score);
}));
test('opt-in ZIP mismatch cannot produce a risk score', async () => pair({ pdf: { grossLivingArea: '1850' } }, async (dir, zip) => {
  const result = await ingest(zip, path.join(dir, 'profile.json'));
  assert.equal(result.normalized.fieldReconciliation.fields[0].status, 'MISMATCH');
  const score = computeScore(result.normalized, { validationIssues: result.reconciliationIssues });
  assert.equal(score.score, null);assert.equal(score.recommendation, 'review');
}));
test('configured but missing profile fails closed to review; default behavior remains unchanged', async () => pair({}, async (dir, zip) => {
  const result = await ingest(zip, path.join(dir, 'missing-profile.json'));
  assert.ok(result.packageFindings.some(f => f.code === 'SOURCE_EVIDENCE_UNAVAILABLE'));
  assert.equal(computeScore(result.normalized, { validationIssues: result.reconciliationIssues }).score, null);
  const parsedProfile = JSON.parse(await readFile(path.join(dir, 'profile.json'), 'utf8'));
  assert.ok(parsedProfile.fields.grossLivingArea.xmlPath.startsWith('/m:MESSAGE/'));
}));
