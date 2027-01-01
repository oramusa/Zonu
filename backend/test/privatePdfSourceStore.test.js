import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile, open, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivatePdfSourceStore, PRIVATE_PDF_MAX_BYTES } from '../src/privatePdfSourceStore.js';

process.env.NODE_ENV = 'test';

const bytes = Buffer.from('%PDF-1.7\nsynthetic source only');
const identity = () => ({ analysisId: randomUUID(), ownerId: randomUUID() });
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'private-pdf-fixture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, store: await createPrivatePdfSourceStore(directory) };
}

test('private store survives reopening, retains exact source and exposes only opaque token', async t => {
  const { directory, store } = await fixture(t);
  const binding = identity();
  const token = await store.put(bytes, binding);
  assert.match(token, /^[a-f0-9-]{36}$/);
  assert.deepEqual(await readdir(directory), [token + '.source']);
  assert.equal((await lstat(join(directory, token + '.source'))).mode & 0o777, 0o600);
  const reopened = await createPrivatePdfSourceStore(directory);
  assert.deepEqual(await reopened.read(token, binding), bytes);
  assert.equal(await reopened.remove(token, binding), true);
  assert.deepEqual(await readdir(directory), []);
  assert.equal(await reopened.remove(token, binding), false);
  await assert.rejects(reopened.read(token, binding), /missing or invalid/);
});

test('owner and analysis binding prevent cross-report reads and deletes', async t => {
  const { store } = await fixture(t);
  const binding = identity(), token = await store.put(bytes, binding);
  for (const wrong of [{ ...binding, ownerId: randomUUID() }, { ...binding, analysisId: randomUUID() }]) {
    await assert.rejects(store.read(token, wrong), /missing or invalid/);
    await assert.rejects(store.remove(token, wrong), /missing or invalid/);
  }
  assert.deepEqual(await store.read(token, binding), bytes);
});

test('reject invalid sources, oversized sources, traversal, and ambiguous identity', async t => {
  const { directory, store } = await fixture(t);
  const binding = identity();
  await assert.rejects(store.put(Buffer.from('not PDF'), binding), /missing or invalid/);
  const large = Buffer.alloc(PRIVATE_PDF_MAX_BYTES + 1);bytes.copy(large);
  await assert.rejects(store.put(large, binding), /missing or invalid/);
  await assert.rejects(store.put(bytes, { ...binding, ownerId: '../bad' }), /missing or invalid/);
  await assert.rejects(store.read('../outside', binding), /missing or invalid/);
  await assert.rejects(store.remove('../outside', binding), /missing or invalid/);
  assert.deepEqual(await readdir(directory), []);
});

test('reject corrupted bytes, widened permissions and symlinks without exposing source', async t => {
  const { directory, store } = await fixture(t);
  const binding = identity(), token = await store.put(bytes, binding);
  const path = join(directory, token + '.source');
  const contents = await readFile(path);
  await chmod(path, 0o644);
  await assert.rejects(store.read(token, binding), /missing or invalid/);
  await chmod(path, 0o600);
  contents[contents.length - 1] ^= 1;
  await writeFile(path, contents);
  await assert.rejects(store.read(token, binding), /missing or invalid/);
  const other = randomUUID();
  await symlink(path, join(directory, other + '.source'));
  await assert.rejects(store.read(other, binding), /missing or invalid/);
  await assert.rejects(store.remove(other, binding), /missing or invalid/);
});

test('reject non-private and symlink directories and production mode', async t => {
  const { directory } = await fixture(t);
  const publicDir = join(directory, 'public');
  await mkdir(publicDir, { mode: 0o755 });
  await assert.rejects(createPrivatePdfSourceStore(publicDir), /mode 0700/);
  const alias = join(directory, 'alias');
  await symlink(directory, alias);
  await assert.rejects(createPrivatePdfSourceStore(alias), /canonical path/);
  const original = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    await assert.rejects(createPrivatePdfSourceStore(directory), /development-only/);
  } finally { process.env.NODE_ENV = original; }
});

test('concurrent uploads have independent references and deletion scope', async t => {
  const { directory, store } = await fixture(t);
  const bindings = [identity(), identity()];
  const tokens = await Promise.all(bindings.map(binding => store.put(bytes, binding)));
  assert.notEqual(tokens[0], tokens[1]);
  assert.equal(await store.remove(tokens[0], bindings[0]), true);
  assert.deepEqual(await store.read(tokens[1], bindings[1]), bytes);
  assert.deepEqual(await readdir(directory), [tokens[1] + '.source']);
});

test('store refuses access after its directory permission boundary is widened', async t => {
  const { directory, store } = await fixture(t);
  const binding = identity(), token = await store.put(bytes, binding);
  await chmod(directory, 0o755);
  await assert.rejects(store.read(token, binding), /missing or invalid/);
  await assert.rejects(store.put(bytes, binding), /missing or invalid/);
  await assert.rejects(store.remove(token, binding), /missing or invalid/);
  await chmod(directory, 0o700);
  assert.deepEqual(await store.read(token, binding), bytes);
});

test('a reserved token cannot overwrite an existing source', async t => {
  const { directory, store } = await fixture(t);
  const binding=identity(), token=randomUUID();
  await store.put(bytes,binding,token);
  await assert.rejects(store.put(Buffer.from('%PDF-1.7\nother'),identity(),token),/missing or invalid/);
  assert.deepEqual(await store.read(token,binding),bytes);
  assert.deepEqual(await readdir(directory),[token+'.source']);
});


test('abandoned-stage barriers prevent a disconnected live writer from publishing bytes', async t => {
  const { directory, store } = await fixture(t);
  const binding=identity(), token=randomUUID();
  const path=join(directory,token+'.source');
  const handle=await open(path+'.part','wx',0o600);
  try {
    await handle.writeFile(bytes);
    await store.fenceAbandoned(token,binding);
    // The old inode may still be open, but it is no longer addressable.
    await handle.writeFile(bytes);
    await handle.sync();
    await assert.rejects(link(path+'.part',path),{code:'EEXIST'});
    assert.equal((await lstat(path)).size,0);
    assert.equal((await lstat(path+'.part')).size,0);
    await assert.rejects(store.put(bytes,binding,token),/missing or invalid/);
    await assert.rejects(store.read(token,binding),/missing or invalid/);
  } finally { await handle.close(); }
  await store.fenceAbandoned(token,binding);
  assert.equal((await lstat(path)).size,0);
});

test('abandonment fences a published source and refuses a mismatched binding or symlink', async t => {
  const { directory, store } = await fixture(t);
  const binding=identity(), token=await store.put(bytes,binding);
  const path=join(directory,token+'.source');
  await assert.rejects(store.fenceAbandoned(token,identity()),/missing or invalid/);
  assert.deepEqual(await store.read(token,binding),bytes);
  const other=randomUUID();
  await symlink(path,join(directory,other+'.source.part'));
  await assert.rejects(store.fenceAbandoned(other,binding),/missing or invalid/);
  assert.deepEqual(await store.read(token,binding),bytes);
  await store.fenceAbandoned(token,binding);
  assert.equal((await lstat(path)).size,0);
  assert.equal((await lstat(path+'.part')).size,0);
});
