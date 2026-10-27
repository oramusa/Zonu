import {pool} from './db.js';
import {config} from './config.js';

const checkoutTypes=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const paidTypes=new Set(['invoice.payment_succeeded','invoice.paid']);
const id=value=>typeof value==='string'?value:value?.id;
const epoch=value=>Number.isSafeInteger(value)&&value>0;
const accountNumber=value=>/^\d+$/.test(String(value))&&Number.isSafeInteger(Number(value))&&Number(value)>0?Number(value):null;
export class BillingReviewRequired extends Error {
  constructor(code){super(code);this.code=code;}
}
const review=code=>{throw new BillingReviewRequired(code);};
const subscriptionId=invoice=>id(invoice.parent?.subscription_details?.subscription)||id(invoice.subscription);

// Period comes from this invoice's non-prorated subscription line, NEVER from
// a retrieved subscription's current period (which may already be newer).
export function invoicePeriod(invoice,subId,priceId) {
  if(!priceId||invoice.lines?.has_more)review('invoice_period_requires_review');
  const lines=(invoice.lines?.data||[]).filter(line=>{
    const details=line.parent?.subscription_item_details;
    const price=id(line.pricing?.price_details?.price)||id(line.price);
    return (details||line.type==='subscription')&&!(details?.proration??line.proration)&&
      (id(details?.subscription)||id(line.subscription))===subId&&price===priceId;
  });
  const periods=new Map(lines.filter(l=>epoch(l.period?.start)&&epoch(l.period?.end)&&l.period.start<l.period.end)
    .map(l=>[`${l.period.start}:${l.period.end}`,l.period]));
  if(periods.size!==1)review('invoice_period_requires_review');
  return [...periods.values()][0];
}

async function normalize(event,provider) {
  const object=event.data?.object;
  if(!object?.id)review('missing_stripe_object');
  if(checkoutTypes.has(event.type)&&object.mode==='payment') {
    if(object.metadata?.kind!=='credit_pack'||object.payment_status!=='paid'||object.currency!=='usd'||!Number.isSafeInteger(object.amount_total)||object.amount_total<=0)
      return {kind:'ignored'};
    const accountId=accountNumber(object.metadata?.accountId||object.client_reference_id);
    if(!accountId||!epoch(object.created))review('invalid_purchase_identity');
    return {kind:'credit',accountId,session:object.id,intent:id(object.payment_intent)||null,
      amount:object.amount_total,created:object.created};
  }
  if(checkoutTypes.has(event.type)&&object.mode!=='subscription')return {kind:'ignored'};
  if(event.type==='customer.subscription.deleted')return {kind:'cancel',subId:object.id};
  const checkout=checkoutTypes.has(event.type);
  const invoice=checkout?(typeof object.invoice==='object'?object.invoice:await provider.getInvoice(object.invoice)):object;
  if(!invoice?.id)review('missing_subscription_invoice');
  const subId=subscriptionId(invoice);
  if(!subId)return {kind:'ignored'};
  if(checkout&&id(object.subscription)!==subId)review('subscription_invoice_mismatch');
  const period=invoicePeriod(invoice,subId,config.stripeIndividualPriceId);
  if(event.type==='invoice.payment_failed')return {kind:'failed',subId,period};
  if(invoice.status!=='paid')return {kind:'ignored'};
  if(!epoch(invoice.created))review('missing_invoice_created');
  const sub=await provider.getSubscription(subId);
  if(sub?.id!==subId||!epoch(sub.created))review('invalid_subscription_identity');
  if(!['active','past_due','trialing'].includes(sub.status))return {kind:'ignored'};
  if(id(invoice.customer)!==id(sub.customer))review('subscription_customer_mismatch');
  const meta=checkout?object.metadata:invoice.parent?.subscription_details?.metadata||sub.metadata;
  return {kind:'period',subId,period,invoice:invoice.id,created:invoice.created,
    subCreated:sub.created,customer:id(sub.customer),status:sub.status,
    accountId:accountNumber(meta?.accountId||(checkout?object.client_reference_id:null))};
}

export async function processStripeEvent(event,provider) {
  if(!checkoutTypes.has(event.type)&&!paidTypes.has(event.type)&&!['invoice.payment_failed','customer.subscription.deleted'].includes(event.type))return 'ignored';
  if(!event.id||!epoch(event.created))review('invalid_event_identity');
  // A committed replay should still get 2xx when Stripe reads are unavailable.
  if((await pool.query('SELECT 1 FROM stripe_webhook_events WHERE event_id=$1',[event.id])).rows.length)return 'duplicate';
  const action=await normalize(event,provider);
  if(action.kind==='ignored')return 'ignored';
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted=await client.query(`INSERT INTO stripe_webhook_events(event_id,event_type,event_created)
      VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING event_id`,[event.id,event.type,event.created]);
    if(!inserted.rows.length){await client.query('COMMIT');return 'duplicate';}
    let accounts;
    if(action.accountId)accounts=await client.query('SELECT * FROM accounts WHERE id=$1 FOR UPDATE',[action.accountId]);
    else accounts=await client.query('SELECT * FROM accounts WHERE stripe_subscription_id=$1 FOR UPDATE',[action.subId]);
    if(accounts.rows.length!==1)review('billing_account_requires_review');
    const account=accounts.rows[0];
    const boundary=Number((await client.query('SELECT created_boundary FROM stripe_billing_cutover WHERE singleton=true')).rows[0]?.created_boundary);
    if(!boundary)review('billing_cutover_missing');
    if(action.kind==='credit') {
      const known=await client.query(`SELECT * FROM stripe_credit_purchases WHERE checkout_session_id=$1
        OR ($2::text IS NOT NULL AND payment_intent_id=$2)`,[action.session,action.intent]);
      if(known.rows.length){
        if(known.rows.some(r=>r.account_id!==account.id||Number(r.amount_cents)!==action.amount))review('purchase_identity_conflict');
        await client.query('COMMIT');return 'duplicate-purchase';
      }
      if(action.created<boundary)review('legacy_purchase_requires_reconciliation');
      const purchase=await client.query(`INSERT INTO stripe_credit_purchases
        (checkout_session_id,payment_intent_id,account_id,amount_cents,currency,event_id)
        VALUES($1,$2,$3,$4,'usd',$5) ON CONFLICT DO NOTHING RETURNING checkout_session_id`,
        [action.session,action.intent,account.id,action.amount,event.id]);
      if(!purchase.rows.length){await client.query('COMMIT');return 'duplicate-purchase';}
      const updated=await client.query(`UPDATE accounts SET credits_balance_cents=credits_balance_cents+$1,
        updated_at=now() WHERE id=$2 RETURNING credits_balance_cents`,[action.amount,account.id]);
      const ledger=await client.query(`INSERT INTO credit_transactions(account_id,amount_cents,reason,balance_after_cents)
        VALUES($1,$2,$3,$4) RETURNING id`,[account.id,action.amount,`Credit pack purchase (Stripe session ${action.session})`,updated.rows[0].credits_balance_cents]);
      await client.query('UPDATE stripe_credit_purchases SET ledger_transaction_id=$1 WHERE checkout_session_id=$2',[ledger.rows[0].id,action.session]);
    } else {
      let state=(await client.query('SELECT * FROM stripe_subscription_state WHERE account_id=$1',[account.id])).rows[0];
      if(!state&&account.stripe_subscription_id) {
        // Accounts provisioned between migration and backend activation still
        // have a local watermark. No financial history is inferred from it.
        state={subscription_id:account.stripe_subscription_id,subscription_created:0,
          period_end:account.billing_cycle_reset_at?Math.floor(new Date(account.billing_cycle_reset_at).getTime()/1000):null,
          last_event_created:0,terminal:account.subscription_status==='canceled'};
      }
      const same=state?.subscription_id===action.subId;
      if(state&&!same) {
        if(action.kind!=='period'||action.subCreated<=Number(state.subscription_created)||action.subCreated<boundary){await client.query('COMMIT');return 'superseded-subscription';}
      }
      if(!state||!same) {
        // Do not let an unbound legacy invoice reset an existing account.
        if(action.kind!=='period')review('subscription_binding_requires_review');
        state={subscription_id:action.subId,subscription_created:action.subCreated,period_end:null,last_event_created:0,terminal:false};
        if(account.stripe_subscription_id===action.subId)state.period_end=account.billing_cycle_reset_at?Math.floor(new Date(account.billing_cycle_reset_at).getTime()/1000):null;
      }
      if(event.created<Number(state.last_event_created)||state.terminal){await client.query('COMMIT');return 'stale-subscription-event';}
      if(action.kind==='cancel') {
        await client.query("UPDATE accounts SET subscription_status='canceled',monthly_uploads_included=0,updated_at=now() WHERE id=$1",[account.id]);
        state.terminal=true;
      } else if(action.kind==='failed') {
        if(action.period.end<=Number(state.period_end||0)){await client.query('COMMIT');return 'already-paid-period';}
        await client.query("UPDATE accounts SET subscription_status='past_due',updated_at=now() WHERE id=$1",[account.id]);
      } else {
        if(account.stripe_customer_id&&account.stripe_customer_id!==action.customer&&(same||action.accountId!==account.id))review('account_customer_mismatch');
        const currentEnd=same?Math.max(Number(state.period_end||0),account.billing_cycle_reset_at?Math.floor(new Date(account.billing_cycle_reset_at).getTime()/1000):0):Number(state.period_end||0);
        if(action.period.end<currentEnd){await client.query('COMMIT');return 'stale-period';}
        const reset=action.period.end>currentEnd;
        if(action.created<boundary) {
          if(!reset){await client.query('COMMIT');return 'legacy-period-no-effect';}
          review('legacy_invoice_requires_reconciliation');
        }
        const receipt=await client.query(`INSERT INTO stripe_subscription_invoices
          (invoice_id,subscription_id,period_start,period_end,account_id,event_id)
          VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING invoice_id`,
          [action.invoice,action.subId,action.period.start,action.period.end,account.id,event.id]);
        if(!receipt.rows.length) {
          const known=(await client.query('SELECT * FROM stripe_subscription_invoices WHERE invoice_id=$1',[action.invoice])).rows[0];
          if(known.account_id!==account.id||known.subscription_id!==action.subId||Number(known.period_start)!==action.period.start||Number(known.period_end)!==action.period.end)review('invoice_identity_conflict');
          await client.query('COMMIT');return 'duplicate-invoice';
        }
        const grant=await client.query(`INSERT INTO stripe_subscription_periods(subscription_id,period_start,period_end,invoice_id,account_id,event_id,reset_applied)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING invoice_id`,
          [action.subId,action.period.start,action.period.end,action.invoice,account.id,event.id,reset]);
        const applyReset=reset&&grant.rows.length>0;
        await client.query(`UPDATE accounts SET stripe_customer_id=$1,stripe_subscription_id=$2,subscription_status=$3,
          monthly_uploads_included=5,monthly_uploads_used=CASE WHEN $4 THEN 0 ELSE monthly_uploads_used END,
          billing_cycle_reset_at=CASE WHEN $4 THEN to_timestamp($5) ELSE billing_cycle_reset_at END,updated_at=now() WHERE id=$6`,
          [action.customer,action.subId,action.status,applyReset,action.period.end,account.id]);
        if(!grant.rows.length) {
          const existing=await client.query('SELECT * FROM stripe_subscription_periods WHERE invoice_id=$1 OR (subscription_id=$2 AND period_end=$3)',[action.invoice,action.subId,action.period.end]);
          if(existing.rows.some(r=>r.account_id!==account.id||r.subscription_id!==action.subId||Number(r.period_end)!==action.period.end))review('invoice_identity_conflict');
        }
        state.period_end=applyReset?action.period.end:Math.max(currentEnd,Number(state.period_end||0));
      }
      await client.query(`INSERT INTO stripe_subscription_state(account_id,subscription_id,subscription_created,period_end,last_event_created,terminal)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(account_id) DO UPDATE SET subscription_id=excluded.subscription_id,
        subscription_created=excluded.subscription_created,period_end=excluded.period_end,last_event_created=excluded.last_event_created,terminal=excluded.terminal`,
        [account.id,action.subId,action.subCreated||state.subscription_created,state.period_end,event.created,state.terminal]);
    }
    await client.query('COMMIT');return 'processed';
  } catch(err){await client.query('ROLLBACK');throw err;}
  finally{client.release();}
}
