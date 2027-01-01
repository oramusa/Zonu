import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('source retention copy distinguishes logical queue removal from persistent copies',()=>{
  const landing=readFileSync(new URL('../public/landing.html',import.meta.url),'utf8');
  const policy=readFileSync(new URL('../src/PrivacyPolicy.jsx',import.meta.url),'utf8');
  assert.doesNotMatch(landing,/No source documents retained|processed and discarded upon successful analysis/i);
  assert.match(landing,/active processing queue/);
  assert.match(landing,/eligible for expiry after 24 hours/);
  assert.match(landing,/backups may retain copies/);
  assert.match(policy,/not secure erasure of all copies/);
  assert.match(policy,/DRAFT — Attorney Review Required Before Publication/);
});
