import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPdfFailureSweep, PDF_TERMINAL_FAILURE, reconcileTerminalPdfJob } from '../src/pdfFailureReconciliation.js';

test('terminal-only failure event reconciles a report, not a retried or missing job', async () => {
  const updates = [];
  let state = 'delayed';
  const queue = { getJobState: async id => { assert.equal(id, 'legacy-job'); return state; } };
  const job = { id: 'legacy-job', name: 'analyze', data: { analysisId: 'report' } };
  const mark = async (...args) => { updates.push(args); return true; };
  for (const nonterminal of ['delayed','waiting','active','completed','unknown']) {
    state = nonterminal;
    assert.equal(await reconcileTerminalPdfJob(queue, job, mark), false);
  }
  assert.equal(await reconcileTerminalPdfJob(queue, undefined, mark), false);
  assert.equal(await reconcileTerminalPdfJob(queue, {...job,name:'other'}, mark), false);
  state = 'failed';
  assert.equal(await reconcileTerminalPdfJob(queue, job, mark), true);
  assert.deepEqual(updates, [['report',PDF_TERMINAL_FAILURE]]);
});

test('bounded sweep rotates through unresolved rows and updates only proven terminal states', async () => {
  const rows = [{id:'a'},{id:'b'},{id:'c'},{id:'d'},{id:'e'}];
  const states = {a:'unknown',b:'active',c:'failed',d:'completed',e:'failed'};
  const cursors=[], updated=[];
  const sweep = createPdfFailureSweep({
    batchSize:2,
    listCandidates:async (cursor,limit) => { cursors.push(cursor); return rows.filter(r=>cursor===null||r.id>cursor).slice(0,limit); },
    getState:async id=>states[id],
    markFailed:async (id,message)=>{ assert.equal(message,PDF_TERMINAL_FAILURE); updated.push(id); return id!=='e'; },
  });
  assert.deepEqual(await sweep(),{checked:2,updated:0,busy:false});
  assert.deepEqual(await sweep(),{checked:2,updated:1,busy:false});
  assert.deepEqual(await sweep(),{checked:1,updated:0,busy:false});
  await sweep();
  assert.deepEqual(cursors,[null,'b','d',null]);
  assert.deepEqual(updated,['c','e']);
});

test('a failed reconciliation is retried and overlapping sweeps are skipped', async () => {
  let unblock;
  const gate=new Promise(resolve=>{unblock=resolve;});
  let fail=true, attempts=0;
  const sweep=createPdfFailureSweep({
    listCandidates:async cursor=>{assert.equal(cursor,null); return [{id:'a'}];},
    getState:async ()=>{await gate; return 'failed';},
    markFailed:async ()=>{attempts++; if(fail)throw new Error('Synthetic database outage'); return true;},
  });
  const first=sweep();
  assert.deepEqual(await sweep(),{checked:0,updated:0,busy:true});
  unblock();
  await assert.rejects(first,/Synthetic database outage/);
  fail=false;
  assert.deepEqual(await sweep(),{checked:1,updated:1,busy:false});
  assert.equal(attempts,2);
});

test('reference job reconciliation requires its stable analysis ID', async () => {
  const ids=[];
  const queue={getJobState:async()=> 'failed'};
  const mark=async id=>{ids.push(id);return true;};
  const id='11111111-1111-1111-1111-111111111111';
  assert.equal(await reconcileTerminalPdfJob(queue,{id,name:'analyze-reference',data:{analysisId:'wrong'}},mark),false);
  assert.equal(await reconcileTerminalPdfJob(queue,{id,name:'analyze-reference',data:{analysisId:id}},mark),true);
  assert.deepEqual(ids,[id]);
});
