import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../src/config.js';
import { pool } from '../src/db.js';
import { signToken } from '../src/auth.js';
import { accountRouter } from '../src/routes/account.js';
import { STANDARD_THRESHOLDS } from '../src/localRiskProfile.js';
import { requireTrustedOrigin } from '../src/sessionCookie.js';

test('account risk profile permissions, isolation, validation and reset', async () => {
  config.jwtSecret = 'synthetic-risk-profile-test-secret';
  const db = new PGlite();
  const original = pool.query;
  let server;
  try {
    await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
    const migration = await fs.readFile(new URL('../db/migrations/20261228_account_risk_profiles.sql',import.meta.url),'utf8');
    await db.exec(migration);
    await db.exec(migration);
    pool.query = (sql,params) => db.query(sql,params);
    async function user(email) {
      return (await db.query("INSERT INTO users(email,password_hash) VALUES ($1,'unused') RETURNING *",[email])).rows[0];
    }
    const owner = await user('risk-owner@example.test');
    const member = await user('risk-member@example.test');
    const other = await user('risk-other@example.test');
    const orphan = await user('risk-orphan@example.test');
    for (const [u,m] of [[owner,member],[other,null]]) {
      const a = (await db.query('INSERT INTO accounts(owner_id) VALUES ($1) RETURNING id',[u.id])).rows[0];
      await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'owner')",[a.id,u.id]);
      if(m) await db.query("INSERT INTO account_members(account_id,user_id,role) VALUES ($1,$2,'member')",[a.id,m.id]);
    }
    const app=express();
    app.use('/api',requireTrustedOrigin);
    app.use(express.json());
    app.use('/api',accountRouter);
    app.use((err,req,res,next)=>res.status(500).json({error:err.message}));
    server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
    const url='http://127.0.0.1:'+server.address().port+'/api/account/risk-profile';
    const call=(u,body)=>fetch(url,{method:body===undefined?'GET':'PUT',headers:{
      ...(u?{Authorization:'Bearer '+signToken(u)}:{}),
      Origin:new URL(config.frontendUrl).origin,'Content-Type':'application/json'
    },...(body===undefined?{}:{body:JSON.stringify(body)})});
    assert.equal((await call(null)).status,401);
    assert.equal((await call(orphan)).status,404);
    const initial=await (await call(owner)).json();
    assert.deepEqual(initial.thresholds,STANDARD_THRESHOLDS);
    assert.equal(initial.canEdit,true);
    const custom={thresholds:{grossLivingArea:{minor:5,major:8}}};
    assert.equal((await call(member,custom)).status,403);
    assert.equal((await call(owner,{...custom,account_id:999})).status,400);
    assert.equal((await call(owner,{thresholds:{grossLivingArea:{minor:8,major:5}}})).status,400);
    const saved=await call(owner,custom);
    assert.equal(saved.status,200);
    assert.deepEqual((await saved.json()).thresholds.grossLivingArea,custom.thresholds.grossLivingArea);
    const shared=await (await call(member)).json();
    assert.equal(shared.canEdit,false);
    assert.deepEqual(shared.thresholds.grossLivingArea,custom.thresholds.grossLivingArea);
    assert.deepEqual((await (await call(other)).json()).thresholds,STANDARD_THRESHOLDS);
    assert.equal((await call(owner,{thresholds:{}})).status,200);
    assert.deepEqual((await (await call(member)).json()).thresholds,STANDARD_THRESHOLDS);
  } finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    pool.query=original;
    await db.close();
    await pool.end();
  }
});
