import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { auditPdfRetention, createRetentionReaders, FAILED_PDF_RETENTION_SECONDS, RETENTION_AUDIT_BATCH_SIZE } from '../src/pdfRetentionAudit.js';

const now = Date.UTC(2027, 0, 1);
const age = FAILED_PDF_RETENTION_SECONDS * 1000;
const saved = { status: 'done', hasResult: true, hasCompletion: true, hasError: false };
const failed = { status: 'error', hasResult: false, hasCompletion: true, hasError: true, hasScoreOrRecommendation: false };

test('failed retention audit distinguishes fresh, expired, unresolved, legacy and inconsistent entries', async () => {
  const fresh = randomUUID(), old = randomUUID(), missing = randomUUID(), pending = randomUUID(), badScore = randomUUID();
  const rows = new Map([[old, failed], [pending, { status: 'processing' }], [badScore, { ...failed, hasScoreOrRecommendation: true }]]);
  const lookedUp = [];
  const entries = [
    { id: fresh, finishedAt: now-age+1 }, { id: old, finishedAt: now-age },
    { id: missing, finishedAt: now-age-1 }, { id: pending, finishedAt: now-age-1 },
    { id: '42', finishedAt: now-age-1 }, { id: badScore, finishedAt: now-age-1 },
    { id: randomUUID(), finishedAt: NaN }, { id: randomUUID(), finishedAt: now+1 },
  ];
  const result = await auditPdfRetention({ now,
    listTerminal: async (state, limit) => {
      assert.equal(limit, 25);
      return state === 'failed' ? { total: 80, entries } : { total: 0, entries: [] };
    },
    getReportMetadata: async id => { lookedUp.push(id); return rows.get(id); },
  });
  assert.deepEqual(result.failed, { total: 80, sampled: 8, withinRetention: 1, legacyOrUnknownId: 1,
    unresolvedReport: 3, inconsistentMetadata: 2, terminalCandidates: 1 });
  assert.deepEqual(lookedUp, [old, missing, pending, badScore]);
  for (const { id } of entries) assert.ok(!JSON.stringify(result).includes('"' + id + '"'));
});

test('only saved results qualify in completed state; a failed replay can qualify with saved result', async () => {
  const a = randomUUID(), b = randomUUID();
  const result = await auditPdfRetention({ now,
    listTerminal: async () => ({ total: 2, entries: [{id:a, finishedAt:now-age}, {id:b, finishedAt:now-age}] }),
    getReportMetadata: async id => id===a ? saved : failed,
  });
  assert.equal(result.completed.terminalCandidates, 1);
  assert.equal(result.completed.unresolvedReport, 1);
  assert.equal(result.failed.terminalCandidates, 2);
});

test('metadata access uses bounded terminal sorted sets and SQL projection only', async () => {
  const id = randomUUID();
  let key, range, query;
  const redis = { multi: () => ({
    zcard(k) { key = k; return this; },
    zrange(...args) { range = args; return this; },
    async exec() { return [[null, 100], [null, [id, String(now-age)]]]; },
  }) };
  const db = { async query(sql, params) { query = {sql, params}; return {rows:[saved]}; } };
  const readers = createRetentionReaders(redis, db);
  assert.deepEqual(await readers.listTerminal('failed', RETENTION_AUDIT_BATCH_SIZE),
    {total:100, entries:[{id, finishedAt:now-age}]});
  assert.equal(key,'bull:appraisal-analysis:failed');
  assert.deepEqual(range,[key,0,24,'WITHSCORES']);
  assert.deepEqual(await readers.getReportMetadata(id), saved);
  assert.match(query.sql,/result_json IS NOT NULL/);
  assert.deepEqual(query.params,[id]);
  await assert.rejects(readers.listTerminal('active', 25));
  await assert.rejects(readers.listTerminal('failed', 1000));
});

test('over-limit and unavailable audit metadata fail closed', async () => {
  await assert.rejects(auditPdfRetention({now,
    listTerminal:async()=>({total:26,entries:Array(26).fill({})}), getReportMetadata:async()=>null}), /exceeds limit/);
  const readers = createRetentionReaders({multi:()=>({zcard(){return this},zrange(){return this},exec:async()=>[[new Error('secret')]]})}, {});
  await assert.rejects(readers.listTerminal('failed',25), /metadata unavailable/);
});
