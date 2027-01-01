import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { extractZipBuffer } from '../src/zipExtract.js';
import { ingestUadZip, ingestUadZipFile } from '../src/uadIngestion.js';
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
  assert.equal(result.xmlPath,null);
  assert.ok(result.warnings.some(w=>w.includes('No XML source was selected')));
  assert.ok(result.warnings.every(w=>!w.includes(dir) && !w.includes('Using the first')));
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

test('malformed XML and duplicate PDF warning do not expose source paths or XML tokens', async () => withDirectory(async dir => {
  const result=await ingestUadZip(zip({'report.xml':'<MESSAGE><SYNTHETIC_PRIVATE_MARKER></MESSAGE>','one.pdf':'%PDF-1.7','two.pdf':'%PDF-1.7'}),dir);
  assert.equal(result.normalized,null);
  assert.ok(result.warnings.some(w=>w.includes('Could not map the XML')));
  assert.ok(result.warnings.every(w=>!w.includes(dir) && !w.includes('SYNTHETIC_PRIVATE_MARKER')));
}));

test('file-backed ingestion preserves buffer results, including ambiguous XML and case-sensitive image findings', async () => withDirectory(async dir => {
  for (const [index, entries] of [
    {'nested/report.xml':xml,'nested/report.pdf':'%PDF-1.7','nested/Images/photo.jpg':'image','nested/images/photo.webp':'image'},
    {'one.xml':xml,'nested/two.xml':xml,'Images/photo.jpg':'image'},
    {'report.xml':'<MESSAGE><PRIVATE_MARKER></MESSAGE>'}
  ].entries()) {
    const bytes=zip(entries);
    const source=path.join(dir,index+'.zip');
    fs.writeFileSync(source,bytes,{mode:0o600});
    const fromBuffer=await ingestUadZip(bytes,path.join(dir,'buffer-'+index));
    const fromFile=await ingestUadZipFile(source,path.join(dir,'file-'+index));
    const relative=result=>({
      ...result, extractDir:undefined,
      xmlPath:result.xmlPath && path.relative(result.extractDir,result.xmlPath),
      pdfPath:result.pdfPath && path.relative(result.extractDir,result.pdfPath),
      imagePaths:result.imagePaths.map(p=>path.relative(result.extractDir,p)).sort(),
    });
    assert.deepEqual(relative(fromFile),relative(fromBuffer));
  }
}));

test('file-backed ingestion retains unsafe-path rejection and refuses non-regular or oversized sources', async () => withDirectory(async dir => {
  const source=path.join(dir,'unsafe.zip');
  const dest=path.join(dir,'extracted');
  fs.writeFileSync(source,zip({'safe.txt':'safe','../escape.txt':'unsafe'}));
  await assert.rejects(ingestUadZipFile(source,dest),/Unsafe ZIP/);
  assert.deepEqual(fs.readdirSync(dest),[]);
  const link=path.join(dir,'link.zip');
  fs.symlinkSync(source,link);
  await assert.rejects(ingestUadZipFile(link,dest),/Invalid UAD ZIP source/);
  await assert.rejects(ingestUadZipFile(dir,dest),/Invalid UAD ZIP source/);
  const oversized=path.join(dir,'oversized.zip');
  fs.closeSync(fs.openSync(oversized,'wx',0o600));
  fs.truncateSync(oversized,100*1024**2+1);
  await assert.rejects(ingestUadZipFile(oversized,dest),{status:413,message:'UAD ZIP exceeds the local file size limit'});
  assert.deepEqual(fs.readdirSync(dest),[]);
}));
