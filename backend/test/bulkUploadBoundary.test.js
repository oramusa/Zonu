import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('bulk HTTP boundary rejects hosted PDF batches and isolates local UAD bundles', {timeout:90000}, () => {
  execFileSync(process.execPath, ['--experimental-test-module-mocks', fileURLToPath(new URL('../validation/bulkUploadHarness.mjs',import.meta.url))], {stdio:'inherit',timeout:85000});
});
