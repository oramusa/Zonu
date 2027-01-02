// Experimental, deliberately not called by live routes. All balance writers
// must honor reserved capacity before activation. No Stripe calls are made.
import {randomUUID,createHmac,timingSafeEqual} from 'node:crypto';
import {normalizePolicyContext} from './submissionPolicy.js';
import {classifyUploadResult} from './uploadResultUsability.js';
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

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export class UploadIntentConflictError extends Error {
  constructor(){super('This upload request ID is already bound to a different submission.');this.name='UploadIntentConflictError';}
}

// Server-only, versioned HMAC. No raw content or standalone file hash is
// persisted. Including user/account/request identity prevents linkability
// across different uploads. Only user-selected processing context belongs
// in the retry identity; server policy/profile changes must not turn an
// otherwise identical retry into a second submission.
function uploadIntent({accountId,userId,requestId,fileName,ingestionPath,policyContext={},bytes},key) {
  if(!Number.isSafeInteger(accountId)||accountId<=0||typeof userId!=='string'||!UUID.test(userId)||
      typeof requestId!=='string'||!REQUEST_UUID.test(requestId)||typeof fileName!=='string'||
      !fileName.trim()||fileName.length>512||!['legacy-pdf','uad36-zip'].includes(ingestionPath)||
      !Buffer.isBuffer(bytes)||!bytes.length||bytes.length>(ingestionPath==='legacy-pdf'?15:100)*1024**2||
      !Buffer.isBuffer(key)||key.length<32)throw new Error('Invalid upload intent.');
  const metadata={version:'upload-intent-v1',accountId,userId:userId.toLowerCase(),requestId:requestId.toLowerCase(),
    fileName,ingestionPath,policyContext:normalizePolicyContext(policyContext),length:bytes.length};
  return createHmac('sha256',key).update(JSON.stringify(metadata)).update(bytes).digest('hex');
}
function equalIntent(a,b){
  return typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
function visibleReservation(row,status,replayed){
  const {intent_digest: _private,...visible}=row;
  return {...visible,analysis_status:status,replayed};
}

// The caller supplies actual validated file bytes and a dedicated secret
// from server configuration, never a client-supplied digest/key. This
// interface is not wired to production routes. A stable key across
// process restarts is mandatory; rotation/retention needs a migration plan.
export async function reserveUploadDev(pool,input,{intentKey,individualOnly=false}={}) {
  const {accountId,userId,requestId,fileName,ingestionPath}=input;
  const digest=uploadIntent(input,intentKey);
  return transaction(pool,async db=>{
    // Lock order: account, reservation, analysis. Account lock serializes
    // availability and capture, including concurrent duplicate submissions.
    const {rows:[account]}=await db.query(
      'SELECT * FROM accounts WHERE id=$1 FOR UPDATE',[accountId]);
    if(!account) throw new Error('Upload account not found.');
    if(individualOnly&&account.plan!=='individual')throw new Error('Individual upload account required.');
    const {rows:[member]}=await db.query(
      'SELECT user_id FROM account_members WHERE account_id=$1 AND user_id=$2 FOR UPDATE',[accountId,userId]);
    if(!member) throw new Error('Upload account membership required.');
    const {rows:[existing]}=await db.query(
      'SELECT * FROM upload_reservations WHERE account_id=$1 AND user_id=$2 AND request_id=$3',[accountId,userId,requestId]);
    // Membership is checked before any replay. A mismatched intent never
    // returns the prior report identity or starts a second reservation.
    if(existing){
      if(!equalIntent(existing.intent_digest,digest))throw new UploadIntentConflictError();
      const {rows:[analysis]}=await db.query('SELECT status FROM analyses WHERE id=$1 AND user_id=$2',[existing.analysis_id,userId]);
      if(!analysis&&existing.state==='reserved')throw new Error('Reserved report missing; reconcile before retrying.');
      return visibleReservation(existing,analysis?.status??'deleted',true);
    }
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
      await db.query('UPDATE accounts SET monthly_uploads_used=0,billing_cycle_reset_at=$2,updated_at=now() WHERE id=$1',[accountId,next]);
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
      (analysis_id,account_id,user_id,request_id,source,amount_cents,cycle_reset_at,intent_digest,ingestion_path)
      VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $5='included' THEN (SELECT billing_cycle_reset_at FROM accounts WHERE id=$2) ELSE NULL END,$7,$8) RETURNING *`,
      [analysisId,accountId,userId,requestId,source,source==='credits'?OVERAGE_CREDIT_COST_CENTS:0,digest,ingestionPath]);
    return visibleReservation(reservation,'pending',false);
  });
}

// Read-only authenticated retry lookup. It checks the same server-keyed
// byte/context binding before any expensive parse and never creates a hold.
export async function lookupIndividualUploadDev(pool,input,{intentKey}={}){
  const digest=uploadIntent(input,intentKey);
  const {accountId,userId,requestId}=input;
  const db=await pool.connect();
  try{
    const {rows:[row]}=await db.query(`SELECT r.*,a.status AS analysis_status
      FROM accounts ac JOIN account_members m ON m.account_id=ac.id AND m.user_id=$2
      LEFT JOIN upload_reservations r ON r.account_id=ac.id AND r.user_id=m.user_id AND r.request_id=$3
      LEFT JOIN analyses a ON a.id=r.analysis_id AND a.user_id=m.user_id
      WHERE ac.id=$1 AND ac.plan='individual'`,[accountId,userId,requestId]);
    if(!row)throw new Error('Individual upload account membership required.');
    if(!row.analysis_id)return null;
    if(!equalIntent(row.intent_digest,digest))throw new UploadIntentConflictError();
    if(!row.analysis_status&&row.state==='reserved')throw new Error('Reserved report missing; reconcile before retrying.');
    return visibleReservation(row,row.analysis_status??'deleted',true);
  }finally{db.release();}
}

// Only trusted result writers may call this function. The caller cannot
// specify usable/unusable or the ingestion path: the locked reservation
// and server-owned parser result determine that inside the transaction.
// Only a confirmed terminal reconciler may call terminal_failure.
export async function settleUploadDev(pool,input) {
  return settleUpload(pool,input,null);
}

async function settleUpload(pool,{analysisId,accountId,userId,event,result=null,errorMessage=null,...unexpected},expectedPath) {
  if(Object.keys(unexpected).length||!['completed','terminal_failure'].includes(event)
      || (event==='completed'&&(!result?.resultJson||typeof result.resultJson!=='object'||Array.isArray(result.resultJson)))
      || (event==='terminal_failure'&&result!==null))throw new Error('Invalid upload settlement.');
  return transaction(pool,async db=>{
    // The path-bound worker adapter resolves the original account from the
    // reservation, not current membership, request fields or a queue payload.
    // Recheck all identity fields after acquiring the account lock.
    if(expectedPath!==null){
      const {rows:[binding]}=await db.query(
        'SELECT account_id FROM upload_reservations WHERE analysis_id=$1 AND user_id=$2 AND ingestion_path=$3',
        [analysisId,userId,expectedPath]);
      if(!binding)throw new Error('Upload reservation not found.');
      accountId=binding.account_id;
    }
    const {rows:[account]}=await db.query('SELECT * FROM accounts WHERE id=$1 FOR UPDATE',[accountId]);
    const {rows:[r]}=await db.query(`SELECT * FROM upload_reservations WHERE analysis_id=$1 AND account_id=$2 AND user_id=$3
      AND ($4::text IS NULL OR ingestion_path=$4) FOR UPDATE`,[analysisId,accountId,userId,expectedPath]);
    if(!account||!r)throw new Error('Upload reservation not found.');
    if(r.state!=='reserved')return {state:r.state,outcome:r.settlement_outcome,reason:r.settlement_reason,version:r.classifier_version,replayed:true};
    const {rows:[analysis]}=await db.query('SELECT status,result_json FROM analyses WHERE id=$1 AND user_id=$2 FOR UPDATE',[analysisId,userId]);
    if(!analysis||analysis.status==='done'||analysis.result_json!==null)throw new Error('Unexpected existing analysis state; reconcile manually.');
    const decision=event==='terminal_failure'?{outcome:'terminal_failure',reason:'confirmed_terminal_failure',version:null}:
      classifyUploadResult(result.resultJson,r.ingestion_path);
    const {outcome,reason,version}=decision;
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
    // Publish the locked ledger decision before the terminal report update.
    // The development guard rejects any legacy terminal writer without it.
    // Both writes and any debit still commit or roll back together.
    const state=capture?'captured':'released';
    await db.query(`UPDATE upload_reservations SET state=$2,settled_at=now(),settlement_outcome=$3,settlement_reason=$4,classifier_version=$5
      WHERE analysis_id=$1`,[analysisId,state,outcome,reason,version]);
    if(outcome==='terminal_failure'){
      await db.query(`UPDATE analyses SET status='error',error_message=$2,completed_at=now()
        WHERE id=$1`,[analysisId,errorMessage||'Analysis could not be completed.']);
    } else {
      await db.query(`UPDATE analyses SET status='done',result_json=$2,quality_score=$3,recommendation=$4,bias_risk_level=$5,
        error_message=NULL,completed_at=now() WHERE id=$1`,[analysisId,result.resultJson,result.qualityScore??null,result.recommendation??null,result.biasRiskLevel??'none']);
    }
    return {state,outcome,reason,version,replayed:false};
  });
}


// Development-only boundary for trusted parser/worker result writers. The
// factory binds the ingestion route; the caller supplies the analysis ID and
// owner from its authenticated submission or validated private source record.
// Never mount this as a client endpoint or accept request-body result JSON.
// No fallback to legacy saveResult/markError when a reservation is missing.
export function createReservedUploadWriterDev(pool,ingestionPath){
  if(!['legacy-pdf','uad36-zip'].includes(ingestionPath))throw new Error('Invalid reserved upload writer path.');
  const validateIdentity=(analysisId,userId)=>{
    if(typeof analysisId!=='string'||!UUID.test(analysisId)||typeof userId!=='string'||!UUID.test(userId))
      throw new Error('Invalid reserved upload identity.');
  };
  return Object.freeze({
    async complete({analysisId,userId,result,...unexpected}){
      validateIdentity(analysisId,userId);
      if(Object.keys(unexpected).length)throw new Error('Invalid reserved upload completion.');
      return settleUpload(pool,{analysisId,userId,event:'completed',result},ingestionPath);
    },
    // A lost queue acknowledgement, missing job, timeout or a retryable
    // failure is not proof that processing stopped. Read the durable state
    // without writing a terminal error or releasing the held capacity.
    // A separate terminal reconciler must establish irreversible failure
    // before using the trusted settlement function.
    async observe({analysisId,userId,...unexpected}){
      validateIdentity(analysisId,userId);
      if(Object.keys(unexpected).length)throw new Error('Invalid reserved upload observation.');
      const db=await pool.connect();
      try {
        const {rows:[r]}=await db.query(`SELECT r.state,r.settlement_outcome,r.settlement_reason,r.classifier_version,a.status
          FROM upload_reservations r LEFT JOIN analyses a ON a.id=r.analysis_id AND a.user_id=r.user_id
          WHERE r.analysis_id=$1 AND r.user_id=$2 AND r.ingestion_path=$3`,[analysisId,userId,ingestionPath]);
        if(!r)throw new Error('Upload reservation not found.');
        if(!r.status&&r.state==='reserved')throw new Error('Reserved report missing; reconcile before retrying.');
        return {state:r.state,status:r.status??'deleted',outcome:r.settlement_outcome,reason:r.settlement_reason,
          version:r.classifier_version};
      } finally {db.release();}
    }
  });
}

// Trusted PDF worker guard: bind the actual staged bytes and processing
// context to the original reservation, not merely to a source reference.
// No account/request identity or filename is accepted from a queue payload.
export async function verifyReservedPdfInputDev(pool,{analysisId,userId,bytes,policyContext},{intentKey}={}){
  if(!['test','development'].includes(process.env.NODE_ENV))throw new Error('Reserved PDF intake is development-only.');
  if(typeof analysisId!=='string'||!UUID.test(analysisId)||typeof userId!=='string'||!UUID.test(userId))
    throw new Error('Invalid reserved PDF identity.');
  const db=await pool.connect();
  try{
    const {rows:[r]}=await db.query(`SELECT r.account_id,r.request_id,r.intent_digest,a.file_name
      FROM upload_reservations r JOIN analyses a ON a.id=r.analysis_id AND a.user_id=r.user_id
      WHERE r.analysis_id=$1 AND r.user_id=$2 AND r.ingestion_path='legacy-pdf'`,[analysisId,userId]);
    if(!r)throw new Error('Reserved PDF input not found.');
    const digest=uploadIntent({accountId:Number(r.account_id),userId,requestId:r.request_id,fileName:r.file_name,
      bytes,policyContext,ingestionPath:'legacy-pdf'},intentKey);
    if(!equalIntent(r.intent_digest,digest))throw new UploadIntentConflictError();
  }finally{db.release();}
}
