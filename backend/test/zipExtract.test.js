/* ============================================================================
 * backend/test/zipExtract.test.js
 *
 * Regression test for a critical bug found 2026-07-13: unzipper's
 * `stream.pipe(unzipper.Extract({path})).promise()` convenience API
 * silently truncates extraction at exactly 16 entries for any ZIP with
 * more than 16 files — no error thrown, deterministic (not a timing race).
 * This was live in both routes/bulk.js (a bulk ZIP of >16 PDFs or >16 UAD
 * sub-ZIPs) and uadIngestion.js (a real UAD delivery ZIP's images folder
 * commonly has 20-40+ photos). zipExtract.js's extractZipFile/
 * extractZipBuffer replace the buggy call with per-entry manual
 * extraction via unzipper.Open.
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';
import { extractZipFile, extractZipBuffer } from '../src/zipExtract.js';

function buildZipWithNFiles(n) {
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipsrc_'));
  for (let i = 0; i < n; i++) {
    fs.writeFileSync(path.join(srcDir, `file_${i}.txt`), `contents of file ${i}`);
  }
  const zipPath = path.join(os.tmpdir(), `ziptest_${Date.now()}_${n}.zip`);
  execSync(`cd ${srcDir} && zip -q ${zipPath} *`);
  fs.rmSync(srcDir, { recursive: true, force: true });
  return zipPath;
}

describe('extractZipFile — the >16-entry truncation bug, fixed', () => {
  for (const n of [10, 16, 17, 30, 101]) {
    test(`extracts all ${n} files (not silently truncated)`, async () => {
      const zipPath = buildZipWithNFiles(n);
      const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extracttest_'));
      try {
        await extractZipFile(zipPath, extractDir);
        const files = fs.readdirSync(extractDir);
        assert.equal(files.length, n);
      } finally {
        fs.rmSync(zipPath, { force: true });
        fs.rmSync(extractDir, { recursive: true, force: true });
      }
    });
  }
});

describe('extractZipBuffer — same fix, buffer-based (uadIngestion.js path)', () => {
  test('extracts all 30 files from an in-memory buffer', async () => {
    const zipPath = buildZipWithNFiles(30);
    const buffer = fs.readFileSync(zipPath);
    const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extracttest_'));
    try {
      await extractZipBuffer(buffer, extractDir);
      const files = fs.readdirSync(extractDir);
      assert.equal(files.length, 30);
    } finally {
      fs.rmSync(zipPath, { force: true });
      fs.rmSync(extractDir, { recursive: true, force: true });
    }
  });
});

// Build adversarial ZIP paths without letting the system zip tool sanitize them.
function storedZip(entries) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, contents = 'payload', mode = 0] of entries) {
    const filename = Buffer.from(name), data = Buffer.from(contents);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50); index.writeUInt16LE(0x0314, 4); index.writeUInt16LE(20, 6);
    index.writeUInt32LE(crc, 16); index.writeUInt32LE(data.length, 20);
    index.writeUInt32LE(data.length, 24); index.writeUInt16LE(filename.length, 28);
    index.writeUInt32LE((mode * 65536) >>> 0, 38); index.writeUInt32LE(offset, 42);
    central.push(index, filename); offset += header.length + filename.length + data.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

describe('ZIP extraction security boundaries', () => {
  for (const name of ['../escaped.txt', 'nested/../../escaped.txt', '..\\escaped.txt', '/tmp/escaped.txt', 'C:\\escaped.txt']) {
    test(`rejects unsafe path ${name} before writing any files`, async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipguard_'));
      try {
        await assert.rejects(extractZipBuffer(storedZip([['valid.txt'], [name]]), dir), /Unsafe ZIP/);
        assert.deepEqual(fs.readdirSync(dir), []);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
  }
  test('rejects archive symlinks and duplicate destinations', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipguard_'));
    try {
      await assert.rejects(extractZipBuffer(storedZip([['link', '../outside', 0xa1ff]]), dir), /symbolic links/);
      await assert.rejects(extractZipBuffer(storedZip([['same.txt'], ['same.txt']]), dir), /duplicate/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('never follows a symlink already in the extraction tree or overwrites a file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipguard_'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'zipoutside_'));
    try {
      fs.symlinkSync(outside, path.join(dir, 'nested'));
      await assert.rejects(extractZipBuffer(storedZip([['nested/escape.txt']]), dir), /Unsafe ZIP/);
      assert.deepEqual(fs.readdirSync(outside), []);
      fs.writeFileSync(path.join(dir, 'existing.txt'), 'original');
      await assert.rejects(extractZipBuffer(storedZip([['existing.txt']]), dir), /EEXIST/);
      assert.equal(fs.readFileSync(path.join(dir, 'existing.txt'), 'utf8'), 'original');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
  });
  test('enforces entry, per-file and total expansion limits', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipguard_'));
    const archive = storedZip([['one.txt', '12345'], ['two.txt', '12345']]);
    try {
      await assert.rejects(extractZipBuffer(archive, dir, { maxEntries: 1 }), /too many/);
      await assert.rejects(extractZipBuffer(archive, dir, { maxFileBytes: 4 }), /size limit/);
      await assert.rejects(extractZipBuffer(archive, dir, { maxTotalBytes: 9 }), /size limit/);
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  test('counts actual bytes even when uncompressed-size metadata lies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zipguard_'));
    const archive = storedZip([['one.txt', '1234567890']]);
    const centralOffset = 30 + 'one.txt'.length + 10;
    archive.writeUInt32LE(1, 22); archive.writeUInt32LE(1, centralOffset + 24);
    try {
      await assert.rejects(extractZipBuffer(archive, dir, { maxFileBytes: 5 }), /size limit/);
      assert.deepEqual(fs.readdirSync(dir), []);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
