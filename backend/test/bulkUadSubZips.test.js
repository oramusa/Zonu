/* ============================================================================
 * backend/test/bulkUadSubZips.test.js
 *
 * Regression tests for the "Bulk Upload accepts a ZIP of UAD 3.6 ZIPs"
 * feature (routes/bulk.js) — verified against a real fixture ZIP built from
 * four actual Fannie Mae Appendix D-1 sample XMLs (SF1/Condo1/Coop1/MH1),
 * not synthetic data. Covers the pure detection helpers directly; the full
 * route (DB rows, credit checks, concurrency, mixed-contents 400, over-cap
 * 400) was verified via real HTTP round-trips against the running dev
 * server during development — see this feature's session notes — since
 * routes/bulk.js's POST handler needs a live Postgres connection this test
 * file doesn't set up.
 * ============================================================================ */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import unzipper from 'unzipper';
import { fileURLToPath } from 'url';
import { findZipsRecursive, isValidZipPath, MAX_UAD_SUBZIPS } from '../src/routes/bulk.js';
import { ingestUadZip } from '../src/uadIngestion.js';
import { computeScore } from '../src/scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ZIP = path.join(__dirname, 'fixtures', 'uad36', 'bulk_uad_subzips.zip');

async function extractFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bulkuadtest_'));
  await fs.createReadStream(FIXTURE_ZIP).pipe(unzipper.Extract({ path: dir })).promise();
  return dir;
}

describe('findZipsRecursive / isValidZipPath — detection helpers', () => {
  test('finds all 4 real sub-ZIPs in the fixture, nested one level under the extraction dir', async () => {
    const dir = await extractFixture();
    try {
      const zipPaths = findZipsRecursive(dir);
      assert.equal(zipPaths.length, 4);
      const names = zipPaths.map((p) => path.basename(p)).sort();
      assert.deepEqual(names, ['Condo1.zip', 'Coop1.zip', 'MH1.zip', 'SF1.zip']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('every found sub-ZIP passes real magic-byte validation', async () => {
    const dir = await extractFixture();
    try {
      const zipPaths = findZipsRecursive(dir);
      for (const p of zipPaths) assert.ok(isValidZipPath(p), `${p} should validate as a real ZIP`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('MAX_UAD_SUBZIPS cap is 100 (locks in the agreed limit)', () => {
    assert.equal(MAX_UAD_SUBZIPS, 100);
  });
});

describe('end-to-end: each real sub-ZIP maps and scores independently', () => {
  test('SF1, Coop1, MH1 sub-zips each produce a real, non-empty score; Condo1 hits its known pre-existing bug', async () => {
    const dir = await extractFixture();
    try {
      const zipPaths = findZipsRecursive(dir);
      const byName = {};
      for (const p of zipPaths) byName[path.basename(p, '.zip')] = p;

      for (const name of ['SF1', 'Coop1', 'MH1']) {
        const subExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uad_'));
        try {
          const buffer = fs.readFileSync(byName[name]);
          const result = await ingestUadZip(buffer, subExtractDir);
          assert.ok(result.normalized, `${name} should map successfully`);
          const sd = computeScore(result.normalized);
          assert.ok(!sd.flags.some((f) => f.fieldKey === 'insufficientData'), `${name} should not hit the insufficientData guard`);
        } finally {
          fs.rmSync(subExtractDir, { recursive: true, force: true });
        }
      }

      // Condo1's real, separately-tracked bug (getService not handling a
      // multi-SERVICE array) — locked in here so a future fix to that bug
      // is a deliberate, visible change to this test, not a silent one.
      const condoExtractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'uad_'));
      try {
        const buffer = fs.readFileSync(byName.Condo1);
        const result = await ingestUadZip(buffer, condoExtractDir);
        assert.ok(result.normalized);
        assert.equal(result.normalized.salesComparison.comps.length, 0, 'Condo1 still hits the known getService/multi-SERVICE bug (0 comps)');
      } finally {
        fs.rmSync(condoExtractDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
