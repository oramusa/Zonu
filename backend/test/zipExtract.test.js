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
