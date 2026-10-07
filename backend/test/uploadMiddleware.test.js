import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';

let dir, server, base;
before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'upload-regression-'));
  const app = express();
  app.post('/memory', multer({ limits: { fileSize: 32 } }).single('file'), (req, res) => res.json({ contents: req.file.buffer.toString(), name: req.file.originalname }));
  app.post('/disk', multer({ dest: dir, limits: { fileSize: 32 } }).single('file'), async (req, res, next) => {
    try {
      const contents = await fs.readFile(req.file.path, 'utf8');
      await fs.rm(req.file.path);
      res.json({ contents, name: req.file.originalname });
    } catch (err) { next(err); }
  });
  app.use((err, req, res, next) => res.status(400).json({ error: err.code }));
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(dir, { recursive: true, force: true }); });
async function upload(route, contents, field = 'file') {
  const form = new FormData();
  form.append(field, new Blob([contents]), 'synthetic.pdf');
  const response = await fetch(base + route, { method: 'POST', body: form });
  return { status: response.status, data: await response.json() };
}
test('multipart uploads preserve bytes in memory and disk storage', async () => {
  for (const route of ['/memory', '/disk']) assert.deepEqual(await upload(route, '%PDF-synthetic'), { status: 200, data: { contents: '%PDF-synthetic', name: 'synthetic.pdf' } });
});
test('oversized disk uploads are rejected and cleaned up', async () => {
  assert.deepEqual(await upload('/disk', 'x'.repeat(33)), { status: 400, data: { error: 'LIMIT_FILE_SIZE' } });
  assert.deepEqual(await fs.readdir(dir), []);
});
test('unexpected multipart fields are rejected without crashing', async () => {
  assert.deepEqual(await upload('/memory', '%PDF-synthetic', 'unexpected'), { status: 400, data: { error: 'LIMIT_UNEXPECTED_FILE' } });
});
