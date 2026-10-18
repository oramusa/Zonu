import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

test('PDF upload, queue processor, saved policy/provenance and authenticated retrieval', async () => {
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--experimental-test-module-mocks', new URL('../validation/pdfQueueHarness.mjs', import.meta.url).pathname],
    { timeout: 30000 });
  assert.ok(stdout.includes('PDF queue validation passed'));
});
