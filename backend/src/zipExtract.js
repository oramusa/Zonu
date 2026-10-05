/* ============================================================================
 * backend/src/zipExtract.js
 *
 * Reliable ZIP extraction, shared by routes/bulk.js and uadIngestion.js.
 *
 * CRITICAL BUG FOUND (2026-07-13): unzipper's convenience API —
 * `stream.pipe(unzipper.Extract({ path })).promise()` — silently truncates
 * extraction at exactly 16 entries for any ZIP with more than 16 files, on
 * this system/unzipper version (0.12.5). No error is thrown; the promise
 * just resolves early having written only the first 16 files. Confirmed
 * deterministic (not a timing race) via a direct repro: 5/10/15/16 entries
 * all extract fully, 17/20/30/50/101 all silently stop at 16.
 *
 * This was live in TWO places before this fix:
 *   - routes/bulk.js: a bulk ZIP of >16 PDFs (or, as of the "ZIP of UAD
 *     sub-ZIPs" feature, >16 sub-ZIPs) would silently process only the
 *     first 16 files, with no error and no indication anything was
 *     dropped — found while testing that feature's 100-sub-ZIP cap, which
 *     could never actually trigger as a result (the cap check ran against
 *     an already-truncated file list).
 *   - uadIngestion.js: a single real UAD 3.6 delivery ZIP's images folder
 *     commonly has 20-40+ photos — meaning some fraction of real UAD
 *     uploads may have silently lost images (or, if entry order put enough
 *     images before the XML/PDF, potentially the XML/PDF itself) since UAD
 *     ingestion first shipped. Not something the existing test suite would
 *     have caught (the SF1 fixture's real image count is under 16).
 *
 * Fix: use unzipper.Open (returns a full directory listing with per-entry
 * streams) and extract each entry manually, awaiting each write's 'finish'
 * event individually rather than relying on Extract's aggregate promise.
 * Verified reliable up to 101 entries (the highest tested); no known upper
 * bound.
 * ============================================================================ */
import fs from 'fs';
import path from 'path';
import unzipper from 'unzipper';
import { pipeline } from 'node:stream/promises';

async function extractDirectory(directory, extractDir) {
  const root = path.resolve(extractDir);
  // Validate every entry before writing any archive content.
  const destinations = new Set();
  for (const entry of directory.files) {
    const name = entry.path.replace(/\\/g, '/');
    const destination = path.resolve(root, name);
    if (!name || name.includes('\0') || /^[a-z]:/i.test(name) || name.startsWith('/') ||
        (destination !== root && !destination.startsWith(root + path.sep)) ||
        (entry.type === 'File' && destination === root)) throw new Error('Unsafe ZIP entry path.');
    if (entry.type === 'File') {
      if (destinations.has(destination)) throw new Error('Duplicate ZIP file path.');
      destinations.add(destination);
    }
  }
  for (const entry of directory.files) {
    if (entry.type !== 'File') continue;
    const destPath = path.resolve(root, entry.path.replace(/\\/g, '/'));
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    await pipeline(entry.stream(), fs.createWriteStream(destPath));
  }
}

// For ZIPs already on disk (routes/bulk.js's disk-storage multer uploads).
export async function extractZipFile(zipPath, extractDir) {
  const directory = await unzipper.Open.file(zipPath);
  await extractDirectory(directory, extractDir);
}

// For ZIPs already in memory (uadIngestion.js takes a Buffer — see that
// file's own note on why, and the memory-cost tradeoff that implies).
export async function extractZipBuffer(buffer, extractDir) {
  const directory = await unzipper.Open.buffer(buffer);
  await extractDirectory(directory, extractDir);
}
