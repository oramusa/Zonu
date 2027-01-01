import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { submitQueueJob } from '../src/queueSubmission.js';

const ready = { status: 'ready' };

test('queue submission does not add jobs while producer is offline', async () => {
  let submitted = 0;
  const queue = { add() { submitted++; } };
  for (const status of ['connecting', 'reconnecting', 'close', 'end']) {
    await assert.rejects(submitQueueJob(queue, {status}, 'analyze', {}, {}), /not ready/);
  }
  assert.equal(submitted, 0);
});

test('successful queue acknowledgement preserves payload and options', async () => {
  const data = { analysisId: 'synthetic-id' }, options = { attempts: 3 };
  const queue = { async add(...args) { assert.deepEqual(args, ['analyze', data, options]); return {id: 'test'}; } };
  assert.deepEqual(await submitQueueJob(queue, ready, 'analyze', data, options, 100), {id:'test'});
});

test('a stalled acknowledgement has a bounded deadline but may still succeed later', async () => {
  let settle, submitted = 0;
  const queue = { add() { submitted++; return new Promise(resolve => { settle = resolve; }); } };
  await assert.rejects(submitQueueJob(queue, ready, 'analyze', {}, {}, 20), /timed out/);
  assert.equal(submitted, 1);
  settle({id:'late'});
  await sleep(1);
});

test('late rejection is handled even after the acknowledgement deadline', async () => {
  let settle;
  const queue = { add() { return new Promise((_, reject) => { settle = reject; }); } };
  await assert.rejects(submitQueueJob(queue, ready, 'analyze', {}, {}, 20), /timed out/);
  settle(new Error('late transport rejection'));
  await sleep(1);
});

test('a direct enqueue exception is returned to the caller', async () => {
  const queue = { add() { throw new Error('transport rejected'); } };
  await assert.rejects(submitQueueJob(queue, ready, 'analyze', {}, {}, 100), /transport rejected/);
});
