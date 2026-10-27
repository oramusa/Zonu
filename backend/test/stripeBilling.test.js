import {before,after,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import express from 'express';
import Stripe from 'stripe';
import pg from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {pool,createIndividualAccountForUser,checkAndConsumeUpload} from '../src/db.js';
import {config} from '../src/config.js';
import {processStripeEvent} from '../src/stripeBilling.js';
import {createBillingWebhookRouter} from '../src/routes/billing.js';

// Default: isolated serialized PGlite. Optional real, multi-client PostgreSQL:
// BILLING_TEST_DATABASE_URL must point to the explicitly named local test DB.
let db,admin,server,url,account,t,sub,invoice,provider,tail=Promise.resolve();
const originals={query:pool.query,connect:pool.connect,config:{...config}};
const schema='billing_test_'+crypto.randomBytes(8).toString('hex');
const actualFetch=globalThis.fetch;
const signingSecret='synthetic-stripe-signing-secret';
const sdk=new Stripe('synthetic-key-no-network');
async function execute(sql){return db.exec?db.exec(sql):db.query(sql);}
async function acquire(){const prior=tail;let release;tail=new Promise(r=>{release=r;});await prior;return release;}
before(async()=>{
  if(process.env.BILLING_TEST_DATABASE_URL){
    const u=new URL(process.env.BILLING_TEST_DATABASE_URL);
    assert.ok(['127.0.0.1','localhost'].includes(u.hostname)&&u.port==='55432'&&/^\/appraisaliq_billing_test(?:_[a-z0-9]+)?$/.test(u.pathname),'Only explicit local billing test database is allowed');
    admin=new pg.Pool({connectionString:u.toString()});await admin.query(`CREATE SCHEMA ${schema}`);
    db=new pg.Pool({connectionString:u.toString(),max:8,options:`-c search_path=${schema},public`});
    pool.query=(sql,p)=>db.query(sql,p);pool.connect=()=>db.connect();
  }else{
    db=new PGlite();
    pool.query=async(sql,p)=>{const release=await acquire();try{return await db.query(sql,p);}finally{release();}};
    pool.connect=async()=>{const release=await acquire();return{query:(sql,p)=>db.query(sql,p),release};};
  }
  await execute(await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8'));
  const app=express();app.use('/api',createBillingWebhookRouter(()=>({webhooks:sdk.webhooks,
    subscriptions:{retrieve:id=>provider.getSubscription(id)},invoices:{retrieve:id=>provider.getInvoice(id)}})));
  server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});url='http://127.0.0.1:'+server.address().port+'/api/billing/webhook';
});
beforeEach(async()=>{
  Object.assign(config,{stripeWebhookSecret:signingSecret,stripeIndividualPriceId:'price_synthetic'});
  await execute('TRUNCATE stripe_webhook_events CASCADE; TRUNCATE users CASCADE');
  const user=(await db.query("INSERT INTO users(email,password_hash) VALUES ('billing@example.test','unused') RETURNING *")).rows[0];
  account=await createIndividualAccountForUser(user.id);
  t=Number((await db.query('SELECT created_boundary FROM stripe_billing_cutover')).rows[0].created_boundary)+10;
  sub={id:'sub_synthetic',created:t,customer:'cus_synthetic',status:'active',metadata:{accountId:String(account.id)}};
  invoice=makeInvoice();
  provider={getSubscription:async id=>{assert.equal(id,sub.id);return structuredClone(sub);},getInvoice:async id=>{assert.equal(id,invoice.id);return structuredClone(invoice);}};
});
after(async()=>{
  if(server)await new Promise(r=>server.close(r));pool.query=originals.query;pool.connect=originals.connect;Object.assign(config,originals.config);
  if(admin){await db.end();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}else await db.close();await pool.end();
});
function makeInvoice(n=0){return{id:'in_synthetic_'+n,created:t+1+n,customer:'cus_synthetic',status:'paid',billing_reason:n?'subscription_cycle':'subscription_create',
  parent:{subscription_details:{subscription:'sub_synthetic',metadata:{accountId:String(account.id)}}},
  lines:{has_more:false,data:[{parent:{type:'subscription_item_details',subscription_item_details:{subscription:'sub_synthetic',proration:false}},
    pricing:{price_details:{price:'price_synthetic'}},period:{start:t+n*2592000,end:t+(n+1)*2592000}}]}};}
function payment(overrides={}){return{id:'cs_synthetic',created:t,mode:'payment',payment_status:'paid',currency:'usd',amount_total:1200,payment_intent:'pi_synthetic',metadata:{accountId:String(account.id),kind:'credit_pack'},...overrides};}
function event(eid='evt_synthetic',object=payment(),type='checkout.session.completed',created=t+100){return{id:eid,type,created,data:{object}};}
function checkout(){return{...payment(),mode:'subscription',subscription:sub.id,invoice:invoice.id,customer:sub.customer};}
async function deliver(e,valid=true){const payload=JSON.stringify(e);const signature=valid?sdk.webhooks.generateTestHeaderString({payload,secret:signingSecret}):'bad-signature';
  const response=await actualFetch(url,{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':signature},body:payload});return{status:response.status,body:await response.json()};}
async function balance(){return Number((await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[account.id])).rows[0].credits_balance_cents);}
async function count(table){return(await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;}
async function usage(){return(await db.query('SELECT * FROM accounts WHERE id=$1',[account.id])).rows[0];}
const applyEvent=e=>processStripeEvent(e,provider);

test('same locally signed event sequentially returns 2xx with one credit/ledger',async()=>{
  assert.equal((await deliver(event())).status,200);assert.equal((await deliver(event())).status,200);
  assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);assert.equal(await count('stripe_webhook_events'),1);
});
test('parallel same event and distinct events for one session have one effect',async()=>{
  const results=await Promise.all(Array.from({length:8},()=>deliver(event())));assert.ok(results.every(r=>r.status===200));
  assert.equal(await balance(),1200);
  const distinct=await Promise.all(Array.from({length:8},(_,i)=>deliver(event('evt_other_'+i))));assert.ok(distinct.every(r=>r.status===200));
  assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);
});
test('different sessions representing one PaymentIntent cannot credit twice',async()=>{
  await applyEvent(event());await applyEvent(event('evt_second',payment({id:'cs_second'})));
  assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);
});
test('distinct real purchases credit separately',async()=>{
  await Promise.all([applyEvent(event()),applyEvent(event('evt_second',payment({id:'cs_second',payment_intent:'pi_second'})))]);
  assert.equal(await balance(),2400);assert.equal(await count('credit_transactions'),2);
});
test('failure between balance and ledger rolls back event/purchase/balance and permits retry',async()=>{
  const connect=pool.connect;let fail=true;
  pool.connect=async()=>{const c=await connect();return{query:(sql,p)=>{
    if(fail&&sql.includes('INSERT INTO credit_transactions')){fail=false;throw new Error('Synthetic ledger failure');}return c.query(sql,p);
  },release:()=>c.release()};};
  try{assert.equal((await deliver(event())).status,503);assert.equal(await balance(),0);assert.equal(await count('stripe_webhook_events'),0);assert.equal(await count('stripe_credit_purchases'),0);
    assert.equal((await deliver(event())).status,200);assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);
  }finally{pool.connect=connect;}
});
test('invalid signature and unpaid/zero/negative/noninteger/non-USD payments have no effect',async()=>{
  assert.equal((await deliver(event(),false)).status,400);
  const bad=[{payment_status:'unpaid'},{payment_status:'no_payment_required'},{amount_total:0},{amount_total:-1},{amount_total:1.5},{currency:'eur'}];
  for(let i=0;i<bad.length;i++)assert.equal((await deliver(event('evt_bad_'+i,payment(bad[i])))).status,200);
  assert.equal(await balance(),0);assert.equal(await count('credit_transactions'),0);
});
test('unpaid completed then paid async event credits once',async()=>{
  await applyEvent(event('evt_unpaid',payment({payment_status:'unpaid'})));
  await applyEvent(event('evt_paid',payment(),'checkout.session.async_payment_succeeded'));
  await applyEvent(event('evt_completed',payment()));assert.equal(await balance(),1200);
});
test('legacy untracked purchases are held without markers; reviewed legacy identity acknowledges without recredit',async()=>{
  const old=payment({created:t-1000});const e=event('evt_legacy',old);
  assert.equal((await deliver(e)).status,503);assert.equal(await balance(),0);assert.equal(await count('stripe_webhook_events'),0);
  await db.query(`INSERT INTO stripe_credit_purchases(checkout_session_id,payment_intent_id,account_id,amount_cents,currency,provenance)
    VALUES($1,$2,$3,1200,'usd','legacy-reviewed')`,[old.id,old.payment_intent,account.id]);
  assert.equal((await deliver(e)).status,200);assert.equal(await balance(),0);assert.equal(await count('credit_transactions'),0);
});
test('checkout and invoice event types share one period in either delivery order',async()=>{
  await applyEvent(event('evt_checkout',checkout()));await db.query('UPDATE accounts SET monthly_uploads_used=3 WHERE id=$1',[account.id]);
  await applyEvent(event('evt_invoice',invoice,'invoice.payment_succeeded'));await applyEvent(event('evt_invoice_other',invoice,'invoice.paid'));
  assert.equal((await usage()).monthly_uploads_used,3);assert.equal(await count('stripe_subscription_periods'),1);
});
test('invoice arriving before checkout binds metadata and checkout does not reset usage again',async()=>{
  await applyEvent(event('evt_invoice',invoice,'invoice.payment_succeeded'));await db.query('UPDATE accounts SET monthly_uploads_used=2 WHERE id=$1',[account.id]);
  await applyEvent(event('evt_checkout',checkout()));assert.equal((await usage()).monthly_uploads_used,2);
});
test('parallel checkout/invoice grants one period',async()=>{
  await Promise.all([applyEvent(event('evt_checkout',checkout())),applyEvent(event('evt_invoice',invoice,'invoice.paid'))]);
  assert.equal(await count('stripe_subscription_periods'),1);assert.equal((await usage()).monthly_uploads_included,5);
});
test('new paid cycle resets once; old delayed invoice cannot roll period or usage back',async()=>{
  const old=structuredClone(invoice);await applyEvent(event('evt_initial',invoice,'invoice.paid',t+100));
  invoice=makeInvoice(1);await applyEvent(event('evt_renew',invoice,'invoice.payment_succeeded',t+200));
  await db.query('UPDATE accounts SET monthly_uploads_used=4 WHERE id=$1',[account.id]);
  await applyEvent(event('evt_renew_replay',invoice,'invoice.paid',t+201));
  await applyEvent(event('evt_old_late',old,'invoice.payment_succeeded',t+300));
  assert.equal((await usage()).monthly_uploads_used,4);assert.equal(Math.floor(new Date((await usage()).billing_cycle_reset_at).getTime()/1000),invoice.lines.data[0].period.end);
});
test('already advanced local monthly cycle is not reset by a matching paid invoice',async()=>{
  await applyEvent(event('evt_initial',invoice,'invoice.paid'));invoice=makeInvoice(1);
  await db.query('UPDATE accounts SET monthly_uploads_used=2,billing_cycle_reset_at=to_timestamp($1) WHERE id=$2',[invoice.lines.data[0].period.end,account.id]);
  await applyEvent(event('evt_renew',invoice,'invoice.paid',t+200));assert.equal((await usage()).monthly_uploads_used,2);
});
test('paid-period failure event and older events cannot downgrade; cancellation cannot be undone by old invoice',async()=>{
  await applyEvent(event('evt_initial',invoice,'invoice.paid',t+100));
  await applyEvent(event('evt_failure',invoice,'invoice.payment_failed',t+101));assert.equal((await usage()).subscription_status,'active');
  await applyEvent(event('evt_cancel',{id:sub.id},'customer.subscription.deleted',t+200));
  await applyEvent(event('evt_old_paid',invoice,'invoice.paid',t+300));assert.equal((await usage()).subscription_status,'canceled');assert.equal((await usage()).monthly_uploads_included,0);
});
test('failed next renewal preserves granted quota and credits; valid successful retry grants next cycle once',async()=>{
  await applyEvent(event('evt_initial',invoice,'invoice.paid',t+100));await db.query('UPDATE accounts SET monthly_uploads_used=3,credits_balance_cents=600 WHERE id=$1',[account.id]);
  invoice=makeInvoice(1);await applyEvent(event('evt_failure',invoice,'invoice.payment_failed',t+200));
  assert.equal((await usage()).subscription_status,'past_due');assert.equal((await usage()).monthly_uploads_used,3);assert.equal(await balance(),600);
  await applyEvent(event('evt_retry',invoice,'invoice.paid',t+300));assert.equal((await usage()).monthly_uploads_used,0);assert.equal(await balance(),600);
});
test('proration/missing period/wrong price cannot grant a guessed period',async()=>{
  for(const change of [i=>i.lines.data[0].parent.subscription_item_details.proration=true,i=>delete i.lines.data[0].period,i=>i.lines.data[0].pricing.price_details.price='price_other']){
    const i=makeInvoice();change(i);await assert.rejects(applyEvent(event('evt_bad',i,'invoice.paid')),/invoice_period_requires_review/);
  }assert.equal(await count('stripe_subscription_periods'),0);
});
test('migration repeats without moving cutover or changing balances and usage',async()=>{
  await applyEvent(event());const prior=await usage();const ledgerBefore=(await db.query('SELECT * FROM credit_transactions ORDER BY id')).rows;const boundary=(await db.query('SELECT * FROM stripe_billing_cutover')).rows;
  const sql=await fs.readFile(new URL('../db/migrations/20261027_stripe_idempotency.sql',import.meta.url),'utf8');await execute(sql);await execute(sql);
  assert.deepEqual(await usage(),prior);assert.deepEqual((await db.query('SELECT * FROM credit_transactions ORDER BY id')).rows,ledgerBefore);assert.deepEqual((await db.query('SELECT * FROM stripe_billing_cutover')).rows,boundary);
});
test('out-of-order renewal uses invoice period, not provider current-period fields',async()=>{
  sub.items={data:[{current_period_start:t+2592000,current_period_end:t+5184000}]};
  await applyEvent(event('evt_original',invoice,'invoice.paid'));assert.equal(Math.floor(new Date((await usage()).billing_cycle_reset_at).getTime()/1000),t+2592000);
});

test('distinct invoice IDs for one subscription period never reset twice',async()=>{
  await applyEvent(event('evt_first',invoice,'invoice.paid'));
  await db.query('UPDATE accounts SET monthly_uploads_used=4 WHERE id=$1',[account.id]);
  const samePeriod={...invoice,id:'in_alternate'};
  await applyEvent(event('evt_alternate',samePeriod,'invoice.payment_succeeded',t+101));
  assert.equal((await usage()).monthly_uploads_used,4);assert.equal(await count('stripe_subscription_periods'),1);
});
test('subscription quota failure rolls back period/event/account and retry works',async()=>{
  const connect=pool.connect;let fail=true;
  pool.connect=async()=>{const c=await connect();return{query:(sql,p)=>{
    if(fail&&sql.includes('INSERT INTO stripe_subscription_state')){fail=false;throw new Error('Synthetic cursor failure');}return c.query(sql,p);
  },release:()=>c.release()};};
  try{await assert.rejects(applyEvent(event('evt_initial',invoice,'invoice.paid')),/Synthetic cursor failure/);
    assert.equal((await usage()).monthly_uploads_included,0);assert.equal(await count('stripe_webhook_events'),0);assert.equal(await count('stripe_subscription_periods'),0);
    await applyEvent(event('evt_initial',invoice,'invoice.paid'));assert.equal((await usage()).monthly_uploads_included,5);
  }finally{pool.connect=connect;}
});
test('new subscription cannot be overwritten by delayed old checkout or cancellation',async()=>{
  const oldSub=structuredClone(sub),oldInvoice=structuredClone(invoice),oldCheckout=checkout();
  await applyEvent(event('evt_initial',invoice,'invoice.paid',t+100));
  sub={...sub,id:'sub_new',created:t+1000};invoice=makeInvoice(1);
  invoice.parent.subscription_details.subscription=sub.id;invoice.lines.data[0].parent.subscription_item_details.subscription=sub.id;
  await applyEvent(event('evt_new',checkout(),'checkout.session.completed',t+1100));
  await db.query('UPDATE accounts SET monthly_uploads_used=3 WHERE id=$1',[account.id]);
  sub=oldSub;invoice=oldInvoice;
  await applyEvent(event('evt_old_checkout',oldCheckout,'checkout.session.completed',t+1200));
  await applyEvent(event('evt_old_cancel',{id:oldSub.id},'customer.subscription.deleted',t+1300)).catch(err=>{assert.match(err.message,/billing_account_requires_review/);});
  assert.equal((await usage()).stripe_subscription_id,'sub_new');assert.equal((await usage()).monthly_uploads_used,3);assert.equal((await usage()).subscription_status,'active');
});
test('legacy cycle watermark is preserved, and migration-window cancellation is still honored',async()=>{
  await db.query("UPDATE accounts SET stripe_subscription_id=$1,monthly_uploads_included=5,monthly_uploads_used=3,billing_cycle_reset_at=to_timestamp($2) WHERE id=$3",[sub.id,invoice.lines.data[0].period.end,account.id]);
  await applyEvent(event('evt_legacy_current',invoice,'invoice.paid'));assert.equal((await usage()).monthly_uploads_used,3);
  await db.query('DELETE FROM stripe_subscription_state WHERE account_id=$1',[account.id]);
  await applyEvent(event('evt_cancel',{id:sub.id},'customer.subscription.deleted',t+200));assert.equal((await usage()).monthly_uploads_included,0);
});
test('historical invoice requiring a new grant is held; no free allowance is invented',async()=>{
  const old={...invoice,created:t-1000};
  await assert.rejects(applyEvent(event('evt_legacy_invoice',old,'invoice.paid')),/legacy_invoice_requires_reconciliation/);
  assert.equal((await usage()).monthly_uploads_included,0);assert.equal(await count('stripe_webhook_events'),0);
});
test('successful duplicate event does not depend on available Stripe reads',async()=>{
  await applyEvent(event('evt_period',invoice,'invoice.paid'));
  provider.getSubscription=async()=>{throw new Error('Provider unavailable');};
  assert.equal(await applyEvent(event('evt_period',invoice,'invoice.paid')),'duplicate');
});
test('old invoice API shape and normal included/credit consumption stay supported',async()=>{
  const legacy=structuredClone(invoice);delete legacy.parent;legacy.subscription=sub.id;
  legacy.lines.data=[{type:'subscription',subscription:sub.id,proration:false,price:{id:'price_synthetic'},period:{start:t,end:t+2592000}}];
  await applyEvent(event('evt_legacy_shape',legacy,'invoice.payment_succeeded'));
  await checkAndConsumeUpload(account.id);assert.equal((await usage()).monthly_uploads_used,1);
});

test('legitimate new subscription after cancellation may bind its new Stripe customer',async()=>{
  await applyEvent(event('evt_initial',invoice,'invoice.paid',t+100));
  await applyEvent(event('evt_cancel',{id:sub.id},'customer.subscription.deleted',t+200));
  sub={...sub,id:'sub_resubscribed',created:t+1000,customer:'cus_new'};invoice=makeInvoice(1);
  invoice.customer=sub.customer;invoice.parent.subscription_details.subscription=sub.id;invoice.lines.data[0].parent.subscription_item_details.subscription=sub.id;
  await applyEvent(event('evt_resubscribe',checkout(),'checkout.session.completed',t+1100));
  assert.equal((await usage()).stripe_subscription_id,sub.id);assert.equal((await usage()).stripe_customer_id,sub.customer);
  assert.equal((await usage()).monthly_uploads_included,5);assert.equal((await usage()).subscription_status,'active');
});
test('same subscription with conflicting customer cannot mutate account or consume event',async()=>{
  await applyEvent(event('evt_initial',invoice,'invoice.paid'));sub.customer='cus_other';invoice.customer='cus_other';
  await assert.rejects(applyEvent(event('evt_conflict',invoice,'invoice.paid',t+200)),/account_customer_mismatch/);
  assert.equal((await usage()).stripe_customer_id,'cus_synthetic');assert.equal(await count('stripe_webhook_events'),1);
});
test('legacy invoice for an already observed cycle does not alter even the granted allowance',async()=>{
  await db.query('UPDATE accounts SET stripe_subscription_id=$1,monthly_uploads_included=0,monthly_uploads_used=3,billing_cycle_reset_at=to_timestamp($2) WHERE id=$3',[sub.id,invoice.lines.data[0].period.end,account.id]);
  invoice.created=t-1000;
  assert.equal(await applyEvent(event('evt_old',invoice,'invoice.paid')),'legacy-period-no-effect');
  assert.equal((await usage()).monthly_uploads_included,0);assert.equal((await usage()).monthly_uploads_used,3);
});
test('purchase identity conflict never transfers a paid fulfillment between accounts',async()=>{
  await applyEvent(event());const user=(await db.query("INSERT INTO users(email,password_hash) VALUES ('other-billing@example.test','unused') RETURNING *")).rows[0];
  const other=await createIndividualAccountForUser(user.id);
  await assert.rejects(applyEvent(event('evt_wrong',payment({metadata:{accountId:String(other.id),kind:'credit_pack'}}))),/purchase_identity_conflict/);
  assert.equal(await balance(),1200);assert.equal(Number((await db.query('SELECT credits_balance_cents FROM accounts WHERE id=$1',[other.id])).rows[0].credits_balance_cents),0);
});

test('a second invoice for one period is remembered and cannot later claim a different period',async()=>{
  await applyEvent(event('evt_first',invoice,'invoice.paid'));
  const alias={...invoice,id:'in_alias'};await applyEvent(event('evt_alias',alias,'invoice.paid',t+101));
  await db.query('UPDATE accounts SET monthly_uploads_used=4 WHERE id=$1',[account.id]);
  const conflicting=makeInvoice(1);conflicting.id=alias.id;
  await assert.rejects(applyEvent(event('evt_alias_changed',conflicting,'invoice.paid',t+200)),/invoice_identity_conflict/);
  assert.equal((await usage()).monthly_uploads_used,4);assert.equal(await count('stripe_subscription_invoices'),2);
});

test('unpaid subscription invoice and inactive subscription do not invent entitlements',async()=>{
  invoice.status='open';assert.equal(await applyEvent(event('evt_open',invoice,'invoice.paid')),'ignored');
  invoice.status='paid';sub.status='canceled';assert.equal(await applyEvent(event('evt_inactive',invoice,'invoice.paid')),'ignored');
  assert.equal((await usage()).monthly_uploads_included,0);assert.equal(await count('stripe_subscription_periods'),0);
});

test('fresh parallel distinct event IDs for one purchase commit one credit',async()=>{
  const results=await Promise.all(Array.from({length:8},(_,i)=>deliver(event('evt_fresh_'+i))));
  assert.ok(results.every(r=>r.status===200));assert.equal(await balance(),1200);
  assert.equal(await count('stripe_credit_purchases'),1);assert.equal(await count('credit_transactions'),1);
});
test('fresh parallel different sessions for one PaymentIntent commit one credit',async()=>{
  await Promise.all(Array.from({length:8},(_,i)=>applyEvent(event('evt_pi_'+i,payment({id:'cs_pi_'+i})))));
  assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);
});
test('parallel renewal aliases and delayed old period preserve consumed usage',async()=>{
  const old=structuredClone(invoice);await applyEvent(event('evt_start',invoice,'invoice.paid',t+100));
  invoice=makeInvoice(1);await Promise.all(Array.from({length:8},(_,i)=>applyEvent(event('evt_renew_parallel_'+i,{...invoice,id:'in_parallel_'+i},i%2?'invoice.paid':'invoice.payment_succeeded',t+200))));
  await db.query('UPDATE accounts SET monthly_uploads_used=4 WHERE id=$1',[account.id]);
  await Promise.all([applyEvent(event('evt_repeat',invoice,'invoice.paid',t+300)),applyEvent(event('evt_delayed',old,'invoice.paid',t+400))]);
  assert.equal((await usage()).monthly_uploads_used,4);assert.equal(await count('stripe_subscription_periods'),2);
});
test('real PostgreSQL holds distinct backend connections concurrently on the account lock',
  {skip:!process.env.BILLING_TEST_DATABASE_URL},async()=>{
  const holder=await admin.connect(),connect=pool.connect,pids=new Set();
  let work;
  try{
    await holder.query('BEGIN');await holder.query(`SELECT id FROM ${schema}.accounts WHERE id=$1 FOR UPDATE`,[account.id]);
    pool.connect=async()=>{const c=await connect();return{query:async(sql,p)=>{
      const result=await c.query(sql,p);
      if(sql==='BEGIN')pids.add((await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      return result;
    },release:()=>c.release()};};
    work=Promise.all(Array.from({length:4},(_,i)=>deliver(event('evt_lock_'+i))));
    const deadline=Date.now()+5000;
    while(pids.size<4&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));
    assert.equal(pids.size,4,'four real server connections must overlap before releasing the account lock');
    let waiting=0;
    while(waiting<2&&Date.now()<deadline){
      // Clear transaction-local statistics snapshots while the holder waits.
      await holder.query('SELECT pg_stat_clear_snapshot()');
      waiting=(await holder.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid=ANY($1::int[]) AND wait_event_type='Lock'",[[...pids]])).rows[0].n;
      if(waiting<2)await new Promise(r=>setTimeout(r,10));
    }
    assert.ok(waiting>=2,'multiple PostgreSQL backends must contend on locks');
    await holder.query('COMMIT');assert.ok((await work).every(r=>r.status===200));
    assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);
  }finally{
    await holder.query('ROLLBACK');holder.release();if(work)await work;pool.connect=connect;
  }
});

test('parallel signed retries survive one failed transaction without duplicate credit',async()=>{
  const connect=pool.connect;let fail=true;
  pool.connect=async()=>{const c=await connect();return{query:(sql,p)=>{
    if(fail&&sql.includes('INSERT INTO credit_transactions')){fail=false;throw new Error('Synthetic concurrent failure');}
    return c.query(sql,p);
  },release:()=>c.release()};};
  try{
    const results=await Promise.all(Array.from({length:4},()=>deliver(event('evt_parallel_retry'))));
    assert.equal(results.filter(r=>r.status===503).length,1);assert.equal(results.filter(r=>r.status===200).length,3);
    assert.equal((await deliver(event('evt_parallel_retry'))).status,200);
    assert.equal(await balance(),1200);assert.equal(await count('credit_transactions'),1);assert.equal(await count('stripe_webhook_events'),1);
  }finally{pool.connect=connect;}
});
