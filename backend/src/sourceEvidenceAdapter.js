import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const execute = promisify(execFile);
const script = fileURLToPath(new URL('../scripts/extract-source-evidence.py', import.meta.url));
// Offline/internal only: never populate a profile from model JSON or HTTP input.
export async function extractSourceEvidence({ pdfPath, xmlPath, profilePath }) {
  try {
    const { stdout } = await execute('python3', [script, pdfPath, xmlPath, profilePath], { timeout: 10000, maxBuffer: 65536 });
    return JSON.parse(stdout);
  } catch {
    throw new Error('Source evidence unavailable; local reviewed-profile inspection required.');
  }
}
