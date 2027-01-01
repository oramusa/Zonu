// Experimental, deliberately not called by live routes. All balance writers
// must honor reserved capacity before activation. No Stripe calls are made.
import {randomUUID} from 'node:crypto';
import {InsufficientUploadCapacityError,OVERAGE_CREDIT_COST_CENTS} from './db.js';

async function transaction(pool, work) {
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const result=await work(client);
    await client.query('COMMIT');
    return result;
  } catch(error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function reserveUploadDev(pool,{accountId,userId,requestId,fileName}) {
  return transaction(pool,async db=>{
    // Lock order: account, reservation, analysis. Account lock serializes
    // availability and capture, including concurrent duplicate submissions.
    const {rows:[account]}=await db.query(
      'SELECT * FROM accounts WHERE id=$1 FOR UPDATE',[accountId]);
    if(!account) throw new Error('Upload account not found.');
    const {rows:[member]}=await db.query(
      'SELECT user_id FROM account_members WHERE account_id=$1 AND user_id=$2 FOR UPDATE',[accountId,userId]);
    if(!member) throw new Error('Upload account membership required.');
    const {rows:[existing]}=await db.query(
      'SELECT * FROM upload_reservations WHERE account_id=$1 AND user_id=$2 AND request_id=$3',[accountId,userId,requestId]);
    // The API must bind an opaque request ID to the original upload intent
    // before exposing this operation; reuse never starts a new analysis.
    if(existing)return {...existing,replayed:true};
    // Keep cycle equality inside PostgreSQL; JavaScript Date truncates
    // microseconds and would otherwise miss an active hold or capture.
    const cycle=account.billing_cycle_reset_at;
    let used=account.monthly_uploads_used;
    const now=new Date();
    if(!cycle||new Date(cycle)<=now){
      const next=cycle?new Date(cycle):new Date(now);
      const advance=()=>next.setUTCMonth(next.getUTCMonth()+1);
      while(next<=now)advance();
      used=0;
      await db.query('UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=$2,updated_at=now() WHERE id=$1',[accountId,cycle]);
    }
    const {rows:[held]}=await db.query(`SELECT
      count(*) FILTER (WHERE source='included' AND cycle_reset_at=(SELECT billing_cycle_reset_at FROM accounts WHERE id=$1))::int AS included,
      COALESCE(sum(amount_cents) FILTER (WHERE source='credits'),0)::bigint AS credits
      FROM upload_reservations WHERE account_id=$1 AND state='reserved'`,[accountId]);
    const source=used+held.included<account.monthly_uploads_included?'included':
      BigInt(account.credits_balance_cents)-BigInt(held.credits)>=BigInt(OVERAGE_CREDIT_COST_CENTS)?'credits':null;
    if(!source)throw new InsufficientUploadCapacityError('No unreserved upload capacity is available.');
    const analysisId=randomUUID();
    await db.query("INSERT INTO analyses(id,user_id,file_name,status) VALUES($1,$2,$3,'pending')",[analysisId,userId,fileName]);
    const {rows:[reservation]}=await db.query(`INSERT INTO upload_reservations
      (analysis_id,account_id,user_id,request_id,source,amount_cents,cycle_reset_at)
      VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $5='included' THEN (SELECT billing_cycle_reset_at FROM accounts WHERE id=$2) ELSE NULL END) RETURNING *`,
      [analysisId,accountId,userId,requestId,source,source==='credits'?OVERAGE_CREDIT_COST_CENTS:0]);
    return {...reservation,replayed:false};
  });
}

// Only the trusted result writer or confirmed-terminal failure reconciler may
// invoke settlement. Never use a lost acknowledgement or timeout as proof.
// Result usability is determined by the server, not a client parameter.
export async function settleUploadDev(pool,{analysisId,accountId,userId,outcome,result=null,errorMessage=null}) {
  if(!['usable','unusable','terminal_failure'].includes(outcome)
      || (outcome!=='terminal_failure'&&!result?.resultJson)
      || (outcome==='terminal_failure'&&result!==null))throw new Error('Invalid upload settlement.');
  return transaction(pool,async db=>{
    const {rows:[account]}=await db.query('SELECT * FROM accounts WHERE id=$1 FOR UPDATE',[accountId]);
    const {rows:[r]}=await db.query('SELECT * FROM upload_reservations WHERE analysis_id=$1 AND account_id=$2 AND user_id=$3 FOR UPDATE',[analysisId,accountId,userId]);
    if(!account||!r)throw new Error('Upload reservation not found.');
    if(r.state!=='reserved')return {state:r.state,replayed:true};
    const {rows:[analysis]}=await db.query('SELECT status,result_json FROM analyses WHERE id=$1 AND user_id=$2 FOR UPDATE',[analysisId,userId]);
    if(!analysis||analysis.status==='done'||analysis.result_json!==null)throw new Error('Unexpected existing analysis state; reconcile manually.');
    const capture=outcome==='usable';
    if(capture&&r.source==='included'){
      // A reservation belongs to its original billing cycle. Completion
      // after a renewal must never consume the next cycle's allowance.
      await db.query(`UPDATE accounts SET monthly_uploads_used=monthly_uploads_used+1,updated_at=now()
        WHERE id=$1 AND billing_cycle_reset_at=(SELECT cycle_reset_at FROM upload_reservations WHERE analysis_id=$2)`,[accountId,analysisId]);
    } else if(capture&&r.source==='credits'){
      const {rows:[balance]}=await db.query(`UPDATE accounts SET credits_balance_cents=credits_balance_cents-$2,updated_at=now()
        WHERE id=$1 AND credits_balance_cents >= $2 RETURNING credits_balance_cents`,[accountId,r.amount_cents]);
      if(!balance)throw new Error('Reserved credit balance unavailable; reconcile before charging.');
      await db.query(`INSERT INTO credit_transactions(account_id,amount_cents,reason,balance_after_cents)
        VALUES($1,-$2::bigint,'Completed appraisal analysis',$3)`,[accountId,r.amount_cents,balance.credits_balance_cents]);
    }
    if(outcome==='terminal_failure'){
      await db.query(`UPDATE analyses SET status='error',error_message=$2,completed_at=now()
        WHERE id=$1`,[analysisId,errorMessage||'Analysis could not be completed.']);
    } else {
      await db.query(`UPDATE analyses SET status='done',result_json=$2,quality_score=$3,recommendation=$4,bias_risk_level=$5,
        error_message=NULL,completed_at=now() WHERE id=$1`,[analysisId,result.resultJson,result.qualityScore??null,result.recommendation??null,result.biasRiskLevel??'none']);
    }
    const state=capture?'captured':'released';
    await db.query('UPDATE upload_reservations SET state=$2,settled_at=now() WHERE analysis_id=$1',[analysisId,state]);
    return {state,replayed:false};
  });
}
