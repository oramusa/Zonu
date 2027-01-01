// Experimental single-node source store. Not wired into the live upload path.
// A trusted, private directory on a durable volume is required; never use a
// shared temp directory or an untrusted parent. No secure-erasure guarantee.
import { constants } from 'node:fs';
import { open, realpath, lstat, link, unlink, rename } from 'node:fs/promises';
import { isAbsolute, resolve, join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isValidPdfBuffer } from './pdfValidation.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const HEADER_LIMIT = 1024;
export const PRIVATE_PDF_MAX_BYTES = 15 * 1024 ** 2;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const invalid = () => new Error('Private PDF source is missing or invalid.');
function bindingValid(binding) {
  return typeof binding?.analysisId === 'string' && UUID.test(binding.analysisId) &&
    typeof binding?.ownerId === 'string' && UUID.test(binding.ownerId);
}
function privateFile(stat) {
  return stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o600;
}

export async function createPrivatePdfSourceStore(directory) {
  if (!['test', 'development'].includes(process.env.NODE_ENV)) {
    throw new Error('Experimental PDF source storage is development-only.');
  }
  if (typeof directory !== 'string' || !isAbsolute(directory) || resolve(directory) !== directory ||
      await realpath(directory) !== directory) throw new Error('Private PDF directory must be an absolute canonical path.');
  const root = await lstat(directory);
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o777) !== 0o700) {
    throw new Error('Private PDF directory must be owned by the service with mode 0700.');
  }

  const pathFor = token => {
    if (typeof token !== 'string' || !UUID.test(token)) throw invalid();
    return join(directory, token + '.source');
  };
  async function assertPrivateDirectory() {
    const stat = await lstat(directory);
    if (!stat.isDirectory() || stat.dev !== root.dev || stat.ino !== root.ino ||
        (stat.mode & 0o777) !== 0o700 || stat.uid !== root.uid) throw invalid();
  }
  async function syncDirectory() {
    const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (stat.dev !== root.dev || stat.ino !== root.ino || (stat.mode & 0o777) !== 0o700 || stat.uid !== root.uid) throw invalid();
      await handle.sync();
    } finally { await handle.close(); }
  }

  async function read(token, binding) {
    if (!bindingValid(binding)) throw invalid();
    const path = pathFor(token);
    let handle;
    try {
      await assertPrivateDirectory();
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!privateFile(stat) || stat.size <= 0 || stat.size > PRIVATE_PDF_MAX_BYTES + HEADER_LIMIT) throw invalid();
      const headerBytes = Buffer.alloc(Math.min(HEADER_LIMIT, stat.size));
      const { bytesRead } = await handle.read(headerBytes, 0, headerBytes.length, 0);
      const end = headerBytes.subarray(0, bytesRead).indexOf(10);
      if (end < 0) throw invalid();
      const meta = JSON.parse(headerBytes.subarray(0, end).toString('utf8'));
      if (meta.version !== 1 || meta.token !== token || meta.analysisId !== binding.analysisId ||
          meta.ownerId !== binding.ownerId || !Number.isSafeInteger(meta.size) || meta.size < 5 ||
          meta.size > PRIVATE_PDF_MAX_BYTES || !HASH.test(meta.sha256 ?? '') ||
          stat.size !== end + 1 + meta.size) throw invalid();
      const bytes = Buffer.alloc(meta.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, end + 1 + offset);
        if (!read.bytesRead) throw invalid();
        offset += read.bytesRead;
      }
      if (!isValidPdfBuffer(bytes) || digest(bytes) !== meta.sha256) throw invalid();
      return bytes;
    } catch {
      // Do not put source bytes, metadata, paths or owner identifiers in queue errors.
      throw invalid();
    } finally { await handle?.close(); }
  }

  async function put(bytes, binding, token = randomUUID()) {
    if (!Buffer.isBuffer(bytes) || bytes.length > PRIVATE_PDF_MAX_BYTES ||
        !isValidPdfBuffer(bytes) || !bindingValid(binding)) throw invalid();
    const path = pathFor(token);
    const staging = path + '.part';
    const header = Buffer.from(JSON.stringify({
      version: 1, token, ...{ analysisId: binding.analysisId, ownerId: binding.ownerId },
      size: bytes.length, sha256: digest(bytes),
    }) + '\n');
    let handle;
    let staged = false, published = false;
    try {
      await assertPrivateDirectory();
      handle = await open(staging, 'wx', 0o600);
      staged = true;
      await handle.writeFile(Buffer.concat([header, bytes]));
      await handle.sync();
      await handle.close();handle = undefined;
      // An exclusive hard link publishes a fully written object without
      // ever replacing another source. Sync parent before returning token.
      await link(staging, path);
      published = true;
      await unlink(staging);
      staged = false;
      await syncDirectory();
      return token;
    } catch {
      await handle?.close().catch(() => {});
      if (staged) await unlink(staging).catch(() => {});
      if (published) await unlink(path).catch(() => {});
      throw invalid();
    }
  }

  // Caller MUST independently prove terminal state and coordinate retries.
  // This is deliberately not a time-based janitor: a pending or active
  // job can legitimately outlive a retention interval.
  async function remove(token, binding) {
    const path = pathFor(token);
    if (!bindingValid(binding)) throw invalid();
    await assertPrivateDirectory();
    try { await lstat(path); }
    catch (err) { if (err.code === 'ENOENT') { await syncDirectory(); return false; } throw invalid(); }
    await read(token, binding);
    try { await unlink(path); } catch (err) { if (err.code !== 'ENOENT') throw invalid(); }
    await syncDirectory();
    return true;
  }

  // Only the durable incomplete-stage claim may authorize this operation.
  // Replace both names with empty private barriers rather than merely
  // unlinking: a producer whose SQL connection died might still hold an
  // open file descriptor or be about to publish. Its bytes cannot reappear
  // at either name after fencing. No future writer may reuse this token.
  async function fenceAbandoned(token, binding) {
    const path = pathFor(token);
    if (!bindingValid(binding)) throw invalid();
    await assertPrivateDirectory();
    async function inspect(name, published) {
      let stat;
      try { stat = await lstat(name); }
      catch (err) { if (err.code === 'ENOENT') return; throw invalid(); }
      if (!privateFile(stat)) throw invalid();
      if (published && stat.size !== 0) await read(token, binding);
    }
    await inspect(path, true);
    await inspect(path + '.part', false);
    async function fence(name) {
      const temp = path + '.fence-' + randomUUID();
      let handle, created = false;
      try {
        handle = await open(temp, 'wx', 0o600);
        created = true;
        await handle.sync();
        await handle.close(); handle = undefined;
        await rename(temp, name);
      } finally {
        await handle?.close().catch(() => {});
        if (created) await unlink(temp).catch(() => {});
      }
    }
    // A writer can link only from the part name and never overwrite the
    // final name. Freeze the part first, then the publication name.
    await fence(path + '.part');
    await fence(path);
    await syncDirectory();
  }

  return Object.freeze({ put, read, remove, fenceAbandoned });
}
