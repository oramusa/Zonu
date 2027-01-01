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
 * Verified reliable up to 101 entries in regression tests. Extraction now
 * enforces path containment and explicit entry/expanded-byte limits.
 * ============================================================================ */
import fs from 'fs';
import path from 'path';
import unzipper from 'unzipper';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Bound both directory metadata and actual streamed bytes: ZIP headers are untrusted.
export const ZIP_LIMITS = Object.freeze({ maxEntries: 10000, maxFileBytes: 2 * 1024 ** 3, maxTotalBytes: 4 * 1024 ** 3 });

function resourceLimit(message) {
  return Object.assign(new Error(message), { status: 413 });
}

function safeDestination(root, name) {
  const normalized = name.replaceAll('\\', '/');
  if (!normalized || normalized.includes('\0') || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.split('/').includes('..')) {
    throw new Error('Unsafe ZIP entry path');
  }
  const dest = path.resolve(root, normalized);
  if (dest === root || !dest.startsWith(root + path.sep)) throw new Error('Unsafe ZIP entry path');
  return dest;
}

async function extractDirectory(directory, extractDir, options = {}) {
  const limits = { ...ZIP_LIMITS, ...options };
  const root = path.resolve(extractDir);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(root).isSymbolicLink()) throw new Error('ZIP destination must not be a symbolic link');
  if (directory.files.length > limits.maxEntries) throw resourceLimit('ZIP has too many entries');
  const targets = new Set();
  let declaredTotal = 0;
  const files = [];
  // Validate every entry before writing anything.
  for (const entry of directory.files) {
    const dest = safeDestination(root, entry.path);
    const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
    if (mode === 0xa000) throw new Error('ZIP symbolic links are not supported');
    if (entry.type !== 'File') continue;
    if (targets.has(dest)) throw new Error('ZIP contains duplicate file paths');
    targets.add(dest);
    declaredTotal += entry.uncompressedSize;
    if (entry.uncompressedSize > limits.maxFileBytes || declaredTotal > limits.maxTotalBytes) throw resourceLimit('ZIP exceeds extraction size limit');
    files.push({ entry, dest });
  }
  let totalBytes = 0;
  for (const { entry, dest } of files) {
    // Never follow an existing symlink in the destination tree.
    let current = root;
    for (const part of path.relative(root, path.dirname(dest)).split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
      if (fs.lstatSync(current).isSymbolicLink() || !fs.lstatSync(current).isDirectory()) throw new Error('Unsafe ZIP destination directory');
    }
    let fileBytes = 0;
    const counter = new Transform({ transform(chunk, encoding, callback) {
      fileBytes += chunk.length;
      totalBytes += chunk.length;
      if (fileBytes > limits.maxFileBytes || totalBytes > limits.maxTotalBytes) callback(resourceLimit('ZIP exceeds extraction size limit'));
      else callback(null, chunk);
    } });
    // Exclusive create also rejects existing files and symlinks.
    const handle = await fs.promises.open(dest, 'wx', 0o600);
    try {
      await pipeline(entry.stream(), counter, handle.createWriteStream());
    } catch (err) {
      await handle.close().catch(() => {});
      fs.rmSync(dest, { force: true });
      throw err;
    }
  }
}

// For ZIPs already on disk (routes/bulk.js's disk-storage multer uploads).
export async function extractZipFile(zipPath, extractDir, options) {
  const directory = await unzipper.Open.file(zipPath);
  await extractDirectory(directory, extractDir, options);
}

// For ZIPs already in memory (uadIngestion.js takes a Buffer — see that
// file's own note on why, and the memory-cost tradeoff that implies).
export async function extractZipBuffer(buffer, extractDir, options) {
  const directory = await unzipper.Open.buffer(buffer);
  await extractDirectory(directory, extractDir, options);
}
