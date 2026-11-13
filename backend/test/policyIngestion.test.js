import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { extractZipBuffer } from '../src/zipExtract.js';
import { ingestUadZip } from '../src/uadIngestion.js';
import { parseUadXml, detectUadReportMetadata } from '../src/uadMapping.js';

const xml = fs.readFileSync(new URL('fixtures/uad36/SF1_Appraisal_v1.4.xml', import.meta.url), 'utf8');
function zip(entries) {
  return execFileSync('python', ['-c', 'import sys,json,zipfile,io; b=io.BytesIO(); z=zipfile.ZipFile(b,"w"); [z.writestr(k,v) for k,v in json.load(sys.stdin).items()]; z.close(); sys.stdout.buffer.write(b.getvalue())'], { input: JSON.stringify(entries), maxBuffer: 2 * 1024 * 1024 });
}
async function withDirectory(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-zip-'));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
test('unsafe paths rejected before any archive files are written', async () => {
  for (const name of ['../escape.txt', '..\\escape.txt', '/absolute.txt', 'C:/drive.txt']) {
    await withDirectory(async dir => {
      await assert.rejects(extractZipBuffer(zip({ 'safe.txt': 'safe', [name]: 'unsafe' }), dir), /Unsafe ZIP/);
      assert.deepEqual(fs.readdirSync(dir), []);
    });
  }
});
test('multiple XML files are never silently selected', async () => withDirectory(async dir => {
  const result = await ingestUadZip(zip({ 'one.xml': xml, 'two.xml': xml }), dir);
  assert.equal(result.normalized, null); assert.ok(result.packageFindings.some(f => f.code === 'XML_COUNT'));
}));
test('missing PDF is a separate package review finding; local mapping preserved', async () => withDirectory(async dir => {
  const result = await ingestUadZip(zip({ 'report.xml': xml }), dir);
  assert.ok(result.normalized); assert.ok(result.packageFindings.some(f => f.code === 'PDF_COUNT'));
  assert.ok(result.packageFindings.some(f => f.code === 'SCHEMA_NOT_VALIDATED'));
}));
test('supported image types discovered and case-sensitive Images folder checked', async () => withDirectory(async dir => {
  const result = await ingestUadZip(zip({ 'report.xml': xml, 'report.pdf': '%PDF-1.7', 'Images/photo.webp': 'image', 'images/photo.heic': 'image', 'Images/photo.tiff': 'image' }), dir);
  assert.equal(result.imagePaths.length, 3); assert.ok(result.packageFindings.some(f => f.code === 'IMAGE_FOLDER'));
}));
test('unrelated XML cannot be accepted as a supported UAD 3.6 report', async () => withDirectory(async dir => {
  const result = await ingestUadZip(zip({ 'report.xml': '<MESSAGE><UNRELATED>true</UNRELATED></MESSAGE>' }), dir);
  assert.equal(result.normalized, null); assert.ok(result.warnings.some(w => w.includes('not a supported UAD')));
}));
test('malformed XML and document/entity declarations rejected', () => {
  assert.throws(() => parseUadXml('<MESSAGE><a></MESSAGE>'), /Malformed XML/);
  assert.throws(() => parseUadXml('<!DOCTYPE MESSAGE [<!ENTITY x "test">]><MESSAGE/>'), /declarations/);
});
test('report detection records MISMO version without claiming schema validation', () => {
  const metadata = detectUadReportMetadata(parseUadXml(xml));
  assert.equal(metadata.reportFormat, '3.6'); assert.equal(metadata.schemaValidated, false);
  assert.equal(detectUadReportMetadata({}).reportFormat, null);
});

test('multiple PDFs produce a finding without selecting a source', async () => withDirectory(async dir => {
  const result = await ingestUadZip(zip({ 'report.xml': xml, 'one.pdf': '%PDF-1.7', 'two.pdf': '%PDF-1.7' }), dir);
  assert.equal(result.pdfPath, null);
  assert.ok(result.packageFindings.some(f => f.code === 'PDF_COUNT'));
}));

test('image references are checked against the package inventory', async () => withDirectory(async dir => {
  const sample = xml.replace(/<ImageFileLocationIdentifier>[^<]*<\/ImageFileLocationIdentifier>/g,
    '<ImageFileLocationIdentifier>Images/subject.png</ImageFileLocationIdentifier>');
  const matched = await ingestUadZip(zip({ 'report.xml': sample, 'Images/subject.png': 'fixture' }), dir);
  assert.ok(!matched.packageFindings.some(f => f.code.startsWith('IMAGE_REFERENCE_')));
  await withDirectory(async missingDir => {
    const missing = await ingestUadZip(zip({ 'report.xml': sample.replace('Images/subject.png', 'Images/../subject.png') }), missingDir);
    assert.ok(missing.packageFindings.some(f => f.code === 'IMAGE_REFERENCE_MISSING'));
    assert.ok(missing.packageFindings.some(f => f.code === 'IMAGE_REFERENCE_INVALID'));
  });
}));

test('official XSD accepts the sample and rejects an unexpected element before scoring', {
  skip: !process.env.TEST_UAD_SCHEMA_BUNDLE,
}, async () => {
  const options = { schemaBundle: process.env.TEST_UAD_SCHEMA_BUNDLE };
  await withDirectory(async dir => {
    const result = await ingestUadZip(zip({ 'report.xml': xml }), dir, options);
    assert.ok(result.normalized);
    assert.ok(result.packageFindings.some(f => f.code === 'SCHEMA_VALID'));
  });
  await withDirectory(async dir => {
    const bad = xml.replace('</MESSAGE>', '<NotARealUadField/></MESSAGE>');
    assert.notEqual(bad, xml);
    const result = await ingestUadZip(zip({ 'report.xml': bad }), dir, options);
    assert.equal(result.normalized, null);
    assert.ok(result.packageFindings.some(f => f.code === 'SCHEMA_INVALID'));
  });
});

test('an unrecognized schema bundle never yields a validated finding', async () => withDirectory(async dir => {
  const bundle = path.join(dir, 'bundle.zip');
  fs.writeFileSync(bundle, zip({ 'fake.xsd': 'not the official schema' }));
  const result = await withDirectory(out => ingestUadZip(zip({ 'report.xml': xml }), out, { schemaBundle: bundle }));
  assert.ok(result.normalized);
  assert.ok(result.packageFindings.some(f => f.code === 'SCHEMA_NOT_VALIDATED'));
}));
