// Regression diagnostic for the formerly duplicated credit fulfillment.
// Uses real local Stripe signature verification, HTTP and synthetic PGlite SQL.
// No Checkout session, payment or Stripe network request is made.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import express from 'express';
import Stripe from 'stripe';
import {PGlite} from '@electric-sql/pglite';
import {config} from '../src/config.js';
import {pool,createIndividualAccountForUser} from '../src/db.js';
import {billingWebhookRouter} from '../src/routes/billing.js';

const db=new PGlite();let server;
const savedConfig={...config},savedQuery=pool.query,savedConnect=pool.connect;
const actualFetch=globalThis.fetch;
let tail=Promise.resolve();
async function acquire(){const previous=tail;let release;tail=new Promise(resolve=>{release=resolve;});await previous;return release;}
pool.query=async(sql,params)=>{const release=await acquire();try{return await db.query(sql,params);}finally{release();}};
pool.connect=async()=>{const release=await acquire();return{query:(sql,params)=>db.query(sql,params),release};};
Object.assign(config,{stripeSecretKey:'synthetic-api-key-no-network',stripeWebhookSecret:'synthetic-signing-secret'});
try{
  await db.exec(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  const user=(await db.query("INSERT INTO users(email,password_hash) VALUES ('stripe-observation@example.test','unused') RETURNING *")).rows[0];
  const account=await createIndividualAccountForUser(user.id);
  const app=express();app.use('/api',billingWebhookRouter);
  server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const url='http://127.0.0.1:'+server.address().port+'/api/billing/webhook';
  globalThis.fetch=async(target,options)=>{assert.equal(target,url,'no external request is authorized');return actualFetch(target,options);};
  const created=Number((await db.query('SELECT created_boundary FROM stripe_billing_cutover')).rows[0].created_boundary)+1;
  const event={created,id:'evt_synthetic_repeated',type:'checkout.session.completed',data:{object:{id:'cs_synthetic_once',created,mode:'payment',payment_status:'paid',currency:'usd',payment_intent:'pi_synthetic_once',amount_total:1200,metadata:{accountId:String(account.id),kind:'credit_pack'}}}};
  const payload=JSON.stringify(event);
  const sdk=new Stripe('synthetic-api-key-no-network');
  const signature=sdk.webhooks.generateTestHeaderString({payload,secret:config.stripeWebhookSecret});
  const statuses=[];
  for(let i=0;i<2;i++)statuses.push((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':signature},body:payload})).status);
  const row=(await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[account.id])).rows[0];
  const ledger=(await db.query('SELECT count(*)::int AS n FROM credit_transactions WHERE account_id=$1',[account.id])).rows[0].n;
  assert.deepEqual(statuses,[200,200]);
  assert.equal(Number(row.credits_balance_cents),1200,'a duplicate delivery must not add a second credit');
  assert.equal(ledger,1);
  console.log(JSON.stringify({observation:'duplicate signed checkout delivery has one credit',statuses,singlePaymentCents:1200,balanceAfterTwoDeliveriesCents:Number(row.credits_balance_cents),ledgerEntries:ledger,paymentCodeModified:true,externalProviderCalls:0}));
}finally{
  globalThis.fetch=actualFetch;Object.assign(config,savedConfig);pool.query=savedQuery;pool.connect=savedConnect;
  if(server)await new Promise(resolve=>server.close(resolve));await db.close();await pool.end();
}
