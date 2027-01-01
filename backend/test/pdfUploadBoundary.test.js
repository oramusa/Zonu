import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

test('PDF HTTP upload validates account membership and bounded multipart before consumption', async () => {
  const { stdout } = await promisify(execFile)(process.execPath,
    ['--experimental-test-module-mocks',new URL('../validation/pdfUploadBoundaryHarness.mjs',import.meta.url).pathname],
    {timeout:60000});
  assert.match(stdout,/PDF upload boundary validation passed/);
});
