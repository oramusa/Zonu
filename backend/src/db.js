import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

// termsAccepted sets terms_accepted_at to now() — a compliance/proof-of-
// acceptance record, not just a signup-flow flag. The caller (routes/auth.js)
// is responsible for actually rejecting signup when terms weren't accepted;
// by the time this runs, termsAccepted should already be validated true.
export async function createUser({ email, passwordHash, orgName, termsAccepted }) {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, org_name, terms_accepted_at)
     VALUES ($1, $2, $3, ${termsAccepted ? 'now()' : 'NULL'})
     RETURNING id, email, org_name, role, created_at, terms_accepted_at, auth_version`,
    [email.toLowerCase().trim(), passwordHash, orgName || null]
  );
  return rows[0];
}

export async function findUserByEmail(email) {
  const { rows } = await pool.query(`SELECT * FROM users WHERE email = $1`, [email.toLowerCase().trim()]);
  return rows[0] || null;
}

export async function findUserById(id) {
  const { rows } = await pool.query(
    `SELECT id, email, org_name, role, created_at, auth_version FROM users WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

// ── Token revocation ─────────────────────────────────────────
export async function revokeToken(jti, userId, expiresAt) {
  await pool.query(
    `INSERT INTO revoked_tokens (jti, user_id, expires_at) VALUES ($1, $2, $3)
     ON CONFLICT (jti) DO NOTHING`,
    [jti, userId, expiresAt]
  );
}

export async function isTokenRevoked(jti) {
  const { rows } = await pool.query(`SELECT 1 FROM revoked_tokens WHERE jti = $1`, [jti]);
  return rows.length > 0;
}

// ── Password reset ──────────────────────────────────────────
export async function createPasswordReset(userId, tokenHash, expiresAt) {
  await pool.query(
    `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [userId, tokenHash, expiresAt]
  );
}

// Expiry/used checks happen directly in this query, not in the caller —
// so there's no separate code path that could forget to check either one.
export async function findValidPasswordReset(tokenHash) {
  const { rows } = await pool.query(
    `SELECT * FROM password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()`,
    [tokenHash]
  );
  return rows[0] || null;
}

export async function markPasswordResetUsed(id) {
  await pool.query(`UPDATE password_resets SET used_at = now() WHERE id = $1`, [id]);
}

// Invalidate any other outstanding reset tokens for this user — requesting a
// new reset link, or successfully resetting, should immediately kill any
// older unused links rather than leaving them valid until they expire.
export async function invalidateOtherPasswordResets(userId) {
  await pool.query(
    `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
    [userId]
  );
}

export async function updateUserPassword(userId, passwordHash) {
  await pool.query(`UPDATE users SET password_hash = $1, auth_version = auth_version + 1 WHERE id = $2`, [passwordHash, userId]);
}

// Lock the user first to serialize resets for the same account. Recheck the
// one-time token inside the transaction, then change the password, revoke all
// sessions and consume outstanding links together. No partial reset on failure.
export async function resetPasswordWithToken(tokenHash, passwordHash) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: users } = await client.query(
      `SELECT u.id FROM users u JOIN password_resets r ON r.user_id = u.id
       WHERE r.token_hash = $1 FOR UPDATE OF u`, [tokenHash]
    );
    if (!users.length) { await client.query('ROLLBACK'); return false; }
    const userId = users[0].id;
    const { rows: resets } = await client.query(
      `SELECT id FROM password_resets WHERE token_hash = $1
       AND used_at IS NULL AND expires_at > now() FOR UPDATE`, [tokenHash]
    );
    if (!resets.length) { await client.query('ROLLBACK'); return false; }
    await client.query(
      `UPDATE users SET password_hash = $1, auth_version = auth_version + 1 WHERE id = $2`,
      [passwordHash, userId]
    );
    await client.query(
      `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [userId]
    );
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function createAnalysisRow({ userId, fileName }) {
  const { rows } = await pool.query(
    `INSERT INTO analyses (user_id, file_name, status) VALUES ($1, $2, 'pending') RETURNING id`,
    [userId, fileName]
  );
  return rows[0].id;
}

export async function markProcessing(id) {
  await pool.query(`UPDATE analyses SET status = 'processing', error_message = NULL, completed_at = NULL WHERE id = $1`, [id]);
}

// PDF retries must not reset an already committed result if the worker died
// between the successful PostgreSQL write and the Redis acknowledgement.
export async function beginPdfProcessing(id) {
  const { rows } = await pool.query(
    `UPDATE analyses SET status = 'processing', error_message = NULL, completed_at = NULL
     WHERE id = $1 AND status IN ('pending','processing','error') AND result_json IS NULL
     RETURNING id`, [id]);
  return rows.length === 1;
}

// A terminal Redis failure is evidence, not permission to overwrite a done
// report (or an already recorded error). Conditional updates are idempotent.
export async function markPdfTerminalError(id, message) {
  const { rows } = await pool.query(
    `UPDATE analyses SET status = 'error', error_message = $2, completed_at = now(),
       quality_score = NULL, recommendation = NULL, bias_risk_level = NULL
     WHERE id = $1 AND status IN ('pending','processing') AND result_json IS NULL
     RETURNING id`, [id, message]);
  return rows.length === 1;
}

export async function listUnfinishedPdfCandidates(cursor, limit) {
  const { rows } = await pool.query(
    `SELECT id FROM analyses
     WHERE status IN ('pending','processing') AND result_json IS NULL
       AND created_at < now() - interval '30 seconds'
       AND ($1::uuid IS NULL OR id > $1::uuid)
     ORDER BY id LIMIT $2`, [cursor, limit]);
  return rows;
}

export async function saveResult(id, { resultJson, qualityScore, recommendation, biasRiskLevel }) {
  await pool.query(
    `UPDATE analyses
     SET status = 'done', result_json = $2, quality_score = $3, recommendation = $4, bias_risk_level = $5, error_message = NULL, completed_at = now()
     WHERE id = $1`,
    [id, resultJson, qualityScore, recommendation, biasRiskLevel || 'none']
  );
}

export async function markError(id, message) {
  await pool.query(
    `UPDATE analyses SET status = 'error', error_message = $2, completed_at = now() WHERE id = $1`,
    [id, message]
  );
}

// A rejected queue acknowledgement is ambiguous: a worker may already
// have started or completed the job. Never overwrite either state.
export async function markEnqueueUnconfirmed(id, message) {
  const { rowCount } = await pool.query(
    `UPDATE analyses SET status = 'error', error_message = $2, completed_at = now()
     WHERE id = $1 AND status = 'pending'`,
    [id, message]
  );
  return rowCount === 1;
}

export async function getAnalysis(id) {
  const { rows } = await pool.query(`SELECT * FROM analyses WHERE id = $1`, [id]);
  return rows[0] || null;
}

export async function listUserHistory(userId, { search } = {}) {
  if (search) {
    const { rows } = await pool.query(
      `SELECT * FROM analyses WHERE user_id = $1
       AND (file_name ILIKE $2 OR result_json::text ILIKE $2)
       ORDER BY created_at DESC LIMIT 200`,
      [userId, `%${search}%`]
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT * FROM analyses WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
    [userId]
  );
  return rows;
}

// Compliance/review query: find all analyses (optionally scoped to a user) with a
// given Fair Housing bias risk level. Uses the dedicated indexed column rather than
// scanning result_json, so this stays fast even at high volume.
export async function listByBiasRiskLevel(riskLevel, { userId, limit = 200 } = {}) {
  if (userId) {
    const { rows } = await pool.query(
      `SELECT * FROM analyses WHERE bias_risk_level = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT $3`,
      [riskLevel, userId, limit]
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT * FROM analyses WHERE bias_risk_level = $1 ORDER BY created_at DESC LIMIT $2`,
    [riskLevel, limit]
  );
  return rows;
}

export async function setShared(id, userId, shared) {
  await pool.query(
    `UPDATE analyses SET shared = $3 WHERE id = $1 AND user_id = $2`,
    [id, userId, shared]
  );
}

export async function setFavorite(id, userId, favorite) {
  await pool.query(
    `UPDATE analyses SET favorite = $3 WHERE id = $1 AND user_id = $2`,
    [id, userId, favorite]
  );
}

export async function deleteAnalysis(id, userId) {
  await pool.query(`DELETE FROM analyses WHERE id = $1 AND user_id = $2`, [id, userId]);
}

// --- Recipient-based sharing ---
// Add a recipient (by email) to a specific report. Only the report owner may do this.
export async function addRecipient(analysisId, ownerUserId, recipientEmail) {
  // Confirm the requester actually owns this analysis before granting access to anyone.
  const owned = await pool.query(`SELECT id FROM analyses WHERE id = $1 AND user_id = $2`, [analysisId, ownerUserId]);
  if (!owned.rows[0]) throw new Error('Not found or not yours to share');

  await pool.query(
    `INSERT INTO analysis_recipients (analysis_id, recipient_email, added_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (analysis_id, recipient_email) DO NOTHING`,
    [analysisId, recipientEmail.toLowerCase().trim(), ownerUserId]
  );
}

// Revoke a recipient's access. Only the report owner may do this.
export async function removeRecipient(analysisId, ownerUserId, recipientEmail) {
  const owned = await pool.query(`SELECT id FROM analyses WHERE id = $1 AND user_id = $2`, [analysisId, ownerUserId]);
  if (!owned.rows[0]) throw new Error('Not found or not yours to manage');

  await pool.query(
    `DELETE FROM analysis_recipients WHERE analysis_id = $1 AND recipient_email = $2`,
    [analysisId, recipientEmail.toLowerCase().trim()]
  );
}

// List everyone currently granted access to a report (for the owner's management UI).
export async function listRecipients(analysisId, ownerUserId) {
  const owned = await pool.query(`SELECT id FROM analyses WHERE id = $1 AND user_id = $2`, [analysisId, ownerUserId]);
  if (!owned.rows[0]) throw new Error('Not found or not yours to view');

  const { rows } = await pool.query(
    `SELECT recipient_email, created_at FROM analysis_recipients WHERE analysis_id = $1 ORDER BY created_at DESC`,
    [analysisId]
  );
  return rows;
}

// List every report that has been shared TO this user's email (their "Shared With Me" view).
export async function listReceivedShares(recipientEmail, { search = null } = {}) {
  const { rows } = await pool.query(
    `SELECT a.* FROM analyses a
     JOIN analysis_recipients r ON r.analysis_id = a.id
     WHERE r.recipient_email = $1
       AND ($2::text IS NULL OR a.file_name ILIKE $2 OR a.result_json::text ILIKE $2)
     ORDER BY a.created_at DESC LIMIT 200`,
    [recipientEmail.toLowerCase().trim(), search ? `%${search}%` : null]
  );
  return rows;
}

// Used by getAnalysis-style routes to confirm a user may view a report they don't own,
// because it was specifically shared with their email.
export async function isSharedWithUser(analysisId, userEmail) {
  const { rows } = await pool.query(
    `SELECT 1 FROM analysis_recipients WHERE analysis_id = $1 AND recipient_email = $2`,
    [analysisId, userEmail.toLowerCase().trim()]
  );
  return rows.length > 0;
}
// --- Connections (team + external contacts) ---

function orderedPair(idA, idB) {
  return idA < idB ? [idA, idB] : [idB, idA];
}

// "Team" is derived, not stored: anyone sharing the same org_name (and not null/blank).
export async function listTeammates(userId, orgName) {
  if (!orgName) return [];
  const { rows } = await pool.query(
    `SELECT id, email, org_name FROM users WHERE org_name = $1 AND id != $2 ORDER BY email`,
    [orgName, userId]
  );
  return rows;
}

export async function listAcceptedContacts(userId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.created_at,
            CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END AS contact_id,
            u.email AS contact_email, u.org_name AS contact_org
     FROM connections c
     JOIN users u ON u.id = CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END
     WHERE (c.user_a_id = $1 OR c.user_b_id = $1) AND c.status = 'accepted'
     ORDER BY u.email`,
    [userId]
  );
  return rows;
}

export async function listPendingIncoming(userId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.created_at, u.email AS requester_email, u.org_name AS requester_org
     FROM connections c
     JOIN users u ON u.id = c.initiated_by
     WHERE c.status = 'pending' AND c.initiated_by != $1 AND (c.user_a_id = $1 OR c.user_b_id = $1)
     ORDER BY c.created_at DESC`,
    [userId]
  );
  return rows;
}

export async function listPendingOutgoing(userId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.created_at,
            CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END AS contact_id,
            u.email AS contact_email, u.org_name AS contact_org
     FROM connections c
     JOIN users u ON u.id = CASE WHEN c.user_a_id = $1 THEN c.user_b_id ELSE c.user_a_id END
     WHERE c.status = 'pending' AND c.initiated_by = $1
     ORDER BY c.created_at DESC`,
    [userId]
  );
  return rows;
}

export async function createConnectionInvite(userId, targetEmail) {
  const target = await findUserByEmail(targetEmail);
  if (!target) throw new Error('No account found with that email.');
  if (target.id === userId) throw new Error("You can't connect with yourself.");

  const [userAId, userBId] = orderedPair(userId, target.id);

  const { rows: existing } = await pool.query(
    `SELECT id, status FROM connections WHERE user_a_id = $1 AND user_b_id = $2`,
    [userAId, userBId]
  );
  if (existing.length > 0) {
    if (existing[0].status === 'accepted') throw new Error('You are already connected.');
    if (existing[0].status === 'pending') throw new Error('A request is already pending.');
  }

  const { rows } = await pool.query(
    `INSERT INTO connections (user_a_id, user_b_id, status, initiated_by)
     VALUES ($1, $2, 'pending', $3) RETURNING id`,
    [userAId, userBId, userId]
  );
  return rows[0];
}

export async function acceptConnection(connectionId, userId) {
  const { rows } = await pool.query(
    `UPDATE connections SET status = 'accepted', updated_at = now()
     WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2) AND initiated_by != $2 AND status = 'pending'
     RETURNING id`,
    [connectionId, userId]
  );
  if (rows.length === 0) throw new Error('Request not found or already handled.');
  return rows[0];
}

export async function declineConnection(connectionId, userId) {
  const { rows } = await pool.query(
    `DELETE FROM connections WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2) AND status = 'pending' RETURNING id`,
    [connectionId, userId]
  );
  if (rows.length === 0) throw new Error('Request not found.');
  return rows[0];
}

export async function removeConnection(connectionId, userId) {
  const { rows } = await pool.query(
    `DELETE FROM connections WHERE id = $1 AND (user_a_id = $2 OR user_b_id = $2) AND status = 'accepted' RETURNING id`,
    [connectionId, userId]
  );
  if (rows.length === 0) throw new Error('Connection not found.');
  return rows[0];
}

export async function updateOrgName(userId, orgName) {
  const trimmed = (orgName || '').trim();
  const { rows } = await pool.query(
    `UPDATE users SET org_name = $1 WHERE id = $2 RETURNING id, email, org_name, role, created_at`,
    [trimmed || null, userId]
  );
  if (rows.length === 0) throw new Error('User not found.');
  return rows[0];
}



export async function createTeam(ownerId, name) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('Team name is required.');

  const account = await getAccountForUser(ownerId);
  if (account && account.plan === 'individual') {
    throw new Error('Individual accounts are limited to a single user. Upgrade to a Team or Enterprise plan to create teams and add members.');
  }

  const { rows } = await pool.query(
    `INSERT INTO teams (name, owner_id) VALUES ($1, $2) RETURNING id, name, owner_id, created_at`,
    [trimmed, ownerId]
  );
  await pool.query(
    `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [rows[0].id, ownerId]
  );
  return rows[0];
}

export async function renameTeam(teamId, ownerId, name) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('Team name is required.');
  const { rows } = await pool.query(
    `UPDATE teams SET name = $1 WHERE id = $2 AND owner_id = $3 RETURNING id, name, owner_id, created_at`,
    [trimmed, teamId, ownerId]
  );
  if (rows.length === 0) throw new Error('Team not found or you are not the owner.');
  return rows[0];
}

export async function deleteTeam(teamId, ownerId) {
  const { rows } = await pool.query(
    `DELETE FROM teams WHERE id = $1 AND owner_id = $2 RETURNING id`,
    [teamId, ownerId]
  );
  if (rows.length === 0) throw new Error('Team not found or you are not the owner.');
  return rows[0];
}

export async function listMyTeams(userId) {
  const { rows: teams } = await pool.query(
    `SELECT DISTINCT t.id, t.name, t.owner_id, t.created_at, (t.owner_id = $1) AS is_owner
     FROM teams t
     LEFT JOIN team_members tm ON tm.team_id = t.id
     WHERE t.owner_id = $1 OR tm.user_id = $1
     ORDER BY t.created_at ASC`,
    [userId]
  );

  for (const team of teams) {
    const { rows: members } = await pool.query(
      `SELECT u.id, u.email, u.org_name
       FROM team_members tm
       JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = $1
       ORDER BY u.email`,
      [team.id]
    );
    team.members = members;
  }
  return teams;
}

async function assertOwnsTeam(teamId, ownerId) {
  const { rows } = await pool.query(`SELECT id FROM teams WHERE id = $1 AND owner_id = $2`, [teamId, ownerId]);
  if (rows.length === 0) throw new Error('Team not found or you are not the owner.');
}

export async function addTeamMember(teamId, ownerId, email) {
  await assertOwnsTeam(teamId, ownerId);

  const account = await getAccountForUser(ownerId);
  if (account && account.plan === 'individual') {
    throw new Error('Individual accounts are limited to a single user. Upgrade to a Team or Enterprise plan to add members.');
  }

  const target = await findUserByEmail(email);
  if (!target) throw new Error('No account found with that email.');
  await pool.query(
    `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
    [teamId, target.id]
  );
  return { id: target.id, email: target.email, org_name: target.org_name };
}

export async function removeTeamMember(teamId, ownerId, memberUserId) {
  await assertOwnsTeam(teamId, ownerId);
  if (memberUserId === ownerId) throw new Error('The owner cannot be removed from their own team.');
  const { rows } = await pool.query(
    `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2 RETURNING user_id`,
    [teamId, memberUserId]
  );
  if (rows.length === 0) throw new Error('That person is not a member of this team.');
  return rows[0];
}

export async function moveTeamMember(fromTeamId, toTeamId, ownerId, memberUserId) {
  await assertOwnsTeam(fromTeamId, ownerId);
  await assertOwnsTeam(toTeamId, ownerId);
  if (memberUserId === ownerId) throw new Error('The owner cannot be moved out of their own team.');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const removed = await client.query(
      `DELETE FROM team_members WHERE team_id = $1 AND user_id = $2 RETURNING user_id`,
      [fromTeamId, memberUserId]
    );
    if (removed.rows.length === 0) {
      throw new Error('That person is not a member of the source team.');
    }
    await client.query(
      `INSERT INTO team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [toTeamId, memberUserId]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return { ok: true };
}

export async function createBulkJob(ownerId, totalFiles) {
  const { rows } = await pool.query(
    `INSERT INTO bulk_jobs (owner_id, status, total_files) VALUES ($1, 'processing', $2) RETURNING id`,
    [ownerId, totalFiles]
  );
  return rows[0].id;
}

export async function addBulkJobItem(bulkJobId, fileName, anthropicBatchId, anthropicCustomId, analysisId) {
  await pool.query(
    `INSERT INTO bulk_job_items (bulk_job_id, file_name, anthropic_batch_id, anthropic_custom_id, analysis_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [bulkJobId, fileName, anthropicBatchId, anthropicCustomId, analysisId]
  );
}

export async function listPendingBatchIds() {
  const { rows } = await pool.query(
    `SELECT DISTINCT anthropic_batch_id FROM bulk_job_items WHERE status = 'pending'`
  );
  return rows.map((r) => r.anthropic_batch_id);
}

export async function getBulkJobItemByCustomId(anthropicBatchId, anthropicCustomId) {
  const { rows } = await pool.query(
    `SELECT * FROM bulk_job_items WHERE anthropic_batch_id = $1 AND anthropic_custom_id = $2`,
    [anthropicBatchId, anthropicCustomId]
  );
  return rows[0] || null;
}

export async function markBulkItemDone(itemId) {
  await pool.query(`UPDATE bulk_job_items SET status = 'done' WHERE id = $1`, [itemId]);
}

export async function markBulkItemError(itemId, errorMessage) {
  await pool.query(`UPDATE bulk_job_items SET status = 'error', error_message = $1 WHERE id = $2`, [errorMessage, itemId]);
}

export async function refreshBulkJobStatus(bulkJobId) {
  const { rows } = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'done') AS completed,
       COUNT(*) FILTER (WHERE status = 'error') AS failed,
       COUNT(*) FILTER (WHERE status = 'pending') AS pending
     FROM bulk_job_items WHERE bulk_job_id = $1`,
    [bulkJobId]
  );
  const { completed, failed, pending } = rows[0];
  const isDone = Number(pending) === 0;
  await pool.query(
    `UPDATE bulk_jobs
     SET completed_files = $1, failed_files = $2,
         status = CASE WHEN $3 THEN 'completed' ELSE status END,
         completed_at = CASE WHEN $3 THEN now() ELSE completed_at END
     WHERE id = $4`,
    [completed, failed, isDone, bulkJobId]
  );
}

const PLAN_SEAT_DEFAULTS = { individual: 1, team: 5, enterprise: 0 };

// REVERTED (2026-08-05): the 2026-07-31 "permanent 5 free uploads/month for
// every Individual account" decision is reversed — real, unmitigated
// Anthropic API cost exposure combined with the known authLimiter gap
// (skipSuccessfulRequests: true on signup, see middleware/rateLimit.js) made
// free-tier abuse too easy to farm. A fresh Individual account now gets
// monthly_uploads_included = 0 / billing_cycle_reset_at = NULL again — the
// original, pre-2026-07-31 baseline. Every upload (PDF or UAD ZIP) now
// requires either an active $19/mo subscription (which sets
// monthly_uploads_included = 5 via the Stripe webhook, routes/billing.js) or
// a purchased credit-pack balance. See checkAndConsumeUpload's own comments
// for why its lazy billing_cycle_reset_at logic is left in place — it's
// inert for an account with monthly_uploads_included = 0.
export async function createIndividualAccountForUser(userId) {
  const { rows } = await pool.query(
    `INSERT INTO accounts (plan, owner_id, seat_limit)
     VALUES ('individual', $1, 1)
     RETURNING id, plan, owner_id, seat_limit, status`,
    [userId]
  );
  await pool.query(
    `INSERT INTO account_members (account_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [rows[0].id, userId]
  );
  return rows[0];
}

export async function getAccountForUser(userId) {
  // Real bug found 2026-07-16 verifying the AccountTab.jsx billing UI
  // live: credits_balance_cents/monthly_uploads_included/
  // monthly_uploads_used/billing_cycle_reset_at/subscription_status were
  // never added to this SELECT when those columns were added to accounts —
  // GET /api/account silently returned undefined for all of them regardless
  // of real DB state, so both the pre-existing "Prepaid Credits Balance"
  // card (invoiced accounts) and the new Individual-plan subscription/
  // credits cards would always render as if the balance were $0 and no
  // subscription existed. stripe_customer_id/stripe_subscription_id are
  // deliberately NOT selected — internal Stripe identifiers with no
  // legitimate reason to reach the frontend.
  const { rows } = await pool.query(
    `SELECT a.id, a.plan, a.owner_id, a.seat_limit, a.status, a.created_at, a.billing_type, a.custom_price_cents, a.contract_start_date, a.contract_end_date, a.billing_contact_email, a.payment_terms, a.contract_notes,
            a.credits_balance_cents, a.monthly_uploads_included, a.monthly_uploads_used, a.billing_cycle_reset_at, a.subscription_status,
            am.role AS my_role
     FROM account_members am
     JOIN accounts a ON a.id = am.account_id
     WHERE am.user_id = $1`,
    [userId]
  );
  return rows[0] || null;
}

export async function listAccountMembers(accountId) {
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.org_name, am.role, am.added_at
     FROM account_members am
     JOIN users u ON u.id = am.user_id
     WHERE am.account_id = $1
     ORDER BY am.role = 'owner' DESC, u.email`,
    [accountId]
  );
  return rows;
}

async function assertAccountOwner(accountId, userId) {
  const { rows } = await pool.query(
    `SELECT id FROM accounts WHERE id = $1 AND owner_id = $2`,
    [accountId, userId]
  );
  if (rows.length === 0) throw new Error('Account not found or you are not the owner.');
}

export async function upgradeToTeamPlan(userId, seatLimit = PLAN_SEAT_DEFAULTS.team) {
  const account = await getAccountForUser(userId);
  if (!account) throw new Error('No account found for this user.');
  if (account.owner_id !== userId) throw new Error('Only the account owner can change the plan.');

  const { rows } = await pool.query(
    `UPDATE accounts SET plan = 'team', seat_limit = $1, updated_at = now() WHERE id = $2 RETURNING id, plan, owner_id, seat_limit, status`,
    [seatLimit, account.id]
  );
  return rows[0];
}

// seat_limit enforcement (2026-08-10): this is the ONLY place seat_limit is
// actually enforced — deliberately NOT in addTeamMember. Investigated first:
// team_members has no relationship to account_members today (confirmed via
// real dev data — several existing teams already have members who belong to
// a completely different paying account than the team owner), and
// schema.sql's own comment on the teams table calls this out as intentional
// ("Teams: a lighter-weight grouping... independent of the accounts/seats
// system above", not billing). So "seat" is exactly and only
// account_members membership — a person can be in as many internal Teams as
// they like without ever consuming a second seat, since team membership
// doesn't touch this table at all.
export async function addAccountMember(accountId, ownerId, email, role = 'member') {
  await assertAccountOwner(accountId, ownerId);

  const { rows: planRows } = await pool.query(`SELECT plan, seat_limit FROM accounts WHERE id = $1`, [accountId]);
  if (planRows.length === 0) throw new Error('Account not found.');
  if (planRows[0].plan === 'individual') {
    throw new Error('Individual accounts are limited to a single user. Upgrade to a Team or Enterprise plan to add members.');
  }

  const { rows: countRows } = await pool.query(`SELECT count(*)::int AS n FROM account_members WHERE account_id = $1`, [accountId]);
  const seatLimit = planRows[0].seat_limit;
  if (countRows[0].n >= seatLimit) {
    // No self-serve "buy additional seats" checkout exists yet (checked
    // billing.js) — deliberately does NOT promise a purchase flow that isn't
    // there, unlike checkAndConsumeUpload's insufficient-capacity message,
    // which links to a real endpoint.
    throw new Error(`You've used all ${seatLimit} included seats on this account. Remove an existing member, or contact us to increase your plan's seat limit.`);
  }

  const target = await findUserByEmail(email);
  if (!target) throw new Error('No account found with that email.');

  const existing = await getAccountForUser(target.id);
  if (existing) throw new Error('That person already belongs to an account. They must leave it first.');

  await pool.query(
    `INSERT INTO account_members (account_id, user_id, role) VALUES ($1, $2, $3)`,
    [accountId, target.id, role]
  );
  return { id: target.id, email: target.email, role };
}

export async function removeAccountMember(accountId, ownerId, memberUserId) {
  await assertAccountOwner(accountId, ownerId);
  if (memberUserId === ownerId) throw new Error('The owner cannot be removed from their own account.');

  const { rows } = await pool.query(
    `DELETE FROM account_members WHERE account_id = $1 AND user_id = $2 RETURNING user_id`,
    [accountId, memberUserId]
  );
  if (rows.length === 0) throw new Error('That person is not a member of this account.');

  await createIndividualAccountForUser(memberUserId);
  return rows[0];
}

export async function createEnterpriseAccount(ownerId, opts) {
  const {
    seatLimit, customPriceCents, contractStartDate, contractEndDate,
    billingContactEmail, paymentTerms, contractNotes,
  } = opts;

  await pool.query(`DELETE FROM account_members WHERE user_id = $1`, [ownerId]);

  const { rows } = await pool.query(
    `INSERT INTO accounts
       (plan, owner_id, seat_limit, billing_type, custom_price_cents,
        contract_start_date, contract_end_date, billing_contact_email,
        payment_terms, contract_notes)
     VALUES ('enterprise', $1, $2, 'invoiced', $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [ownerId, seatLimit, customPriceCents || null, contractStartDate || null,
     contractEndDate || null, billingContactEmail || null, paymentTerms || null,
     contractNotes || null]
  );

  await pool.query(
    `INSERT INTO account_members (account_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [rows[0].id, ownerId]
  );

  return rows[0];
}

export async function updateEnterpriseContract(accountId, opts) {
  const {
    seatLimit, customPriceCents, contractStartDate, contractEndDate,
    billingContactEmail, paymentTerms, contractNotes,
  } = opts;

  const { rows } = await pool.query(
    `UPDATE accounts SET
       seat_limit = COALESCE($1, seat_limit),
       custom_price_cents = COALESCE($2, custom_price_cents),
       contract_start_date = COALESCE($3, contract_start_date),
       contract_end_date = COALESCE($4, contract_end_date),
       billing_contact_email = COALESCE($5, billing_contact_email),
       payment_terms = COALESCE($6, payment_terms),
       contract_notes = COALESCE($7, contract_notes),
       updated_at = now()
     WHERE id = $8 AND billing_type = 'invoiced'
     RETURNING *`,
    [seatLimit, customPriceCents, contractStartDate, contractEndDate,
     billingContactEmail, paymentTerms, contractNotes, accountId]
  );
  if (rows.length === 0) throw new Error('Invoiced account not found.');
  return rows[0];
}
// Append to the end of backend/src/db.js

// Estimate cost using the Batch API's discounted rate, since this is what
// bulk processing actually uses. Rounded up slightly as a safety buffer —
// better to ask for marginally more balance than to come up short mid-job.
export const ESTIMATED_CENTS_PER_FILE = 20; // ~$0.20/file estimate (Batch API rate + buffer)

export async function getCreditsBalance(accountId) {
  const { rows } = await pool.query(`SELECT credits_balance_cents FROM accounts WHERE id = $1`, [accountId]);
  if (rows.length === 0) throw new Error('Account not found.');
  return rows[0].credits_balance_cents;
}

// Adds credits to an account (a prepayment/top-up). Use this when a customer
// wires/checks/pays for a block of credits before a bulk job — admin-only,
// called via a script, not exposed to the customer-facing app.
export async function addCredits(accountId, amountCents, reason) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `UPDATE accounts SET credits_balance_cents = credits_balance_cents + $1, updated_at = now()
       WHERE id = $2 RETURNING credits_balance_cents`,
      [amountCents, accountId]
    );
    if (rows.length === 0) throw new Error('Account not found.');
    const newBalance = rows[0].credits_balance_cents;
    await client.query(
      `INSERT INTO credit_transactions (account_id, amount_cents, reason, balance_after_cents)
       VALUES ($1, $2, $3, $4)`,
      [accountId, amountCents, reason, newBalance]
    );
    await client.query('COMMIT');
    return newBalance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Debits credits for a bulk job's estimated cost. Throws if the balance is
// insufficient — the caller (bulk.js) should check this BEFORE submitting
// anything to Anthropic, so you never advance cost you haven't been paid for.
export async function debitCredits(accountId, amountCents, reason, bulkJobId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: current } = await client.query(
      `SELECT credits_balance_cents FROM accounts WHERE id = $1 FOR UPDATE`,
      [accountId]
    );
    if (current.length === 0) throw new Error('Account not found.');
    if (current[0].credits_balance_cents < amountCents) {
      throw new Error(
        `Insufficient credits. Balance: $${(current[0].credits_balance_cents / 100).toFixed(2)}, ` +
        `required: $${(amountCents / 100).toFixed(2)}. Top up credits before submitting this job.`
      );
    }
    const { rows } = await client.query(
      `UPDATE accounts SET credits_balance_cents = credits_balance_cents - $1, updated_at = now()
       WHERE id = $2 RETURNING credits_balance_cents`,
      [amountCents, accountId]
    );
    const newBalance = rows[0].credits_balance_cents;
    await client.query(
      `INSERT INTO credit_transactions (account_id, amount_cents, reason, bulk_job_id, balance_after_cents)
       VALUES ($1, $2, $3, $4, $5)`,
      [accountId, -amountCents, reason, bulkJobId, newBalance]
    );
    await client.query('COMMIT');
    return newBalance;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Thrown by checkAndConsumeUpload when an account has neither included
// monthly uploads left nor enough credit balance for an overage upload —
// typed specifically so route handlers can distinguish this from a generic
// failure (e.g. to return 402 Payment Required with a credit-pack purchase
// link) rather than string-matching an error message.
export class InsufficientUploadCapacityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InsufficientUploadCapacityError';
  }
}

// Per-upload price when an Individual account has exhausted its included
// monthly uploads and needs to draw from its purchased credit balance.
// Distinct from ESTIMATED_CENTS_PER_FILE above: that's this app's internal
// cost estimate for provisioning a Bulk Upload job against the Anthropic
// Batch API rate; this is the product's customer-facing overage price for
// the Individual $19/mo plan. No per-account discount rate exists yet.
export const OVERAGE_CREDIT_COST_CENTS = 600; // $6.00/credit

// The single spend-check gate for the single-PDF (analyze.js), bulk
// (bulk.js), and UAD 3.6 (routes/uad.js) upload paths on an Individual
// account: consumes one included monthly upload if any remain, otherwise
// falls through to debiting one credit-pack credit, otherwise refuses. All
// three ingestion paths share this ONE counter (monthly_uploads_used) —
// there is no separate PDF vs. UAD allowance. Both checks run under ONE row
// lock/transaction (not two sequential calls) specifically to avoid the
// race debitCredits already guards against on its own — two concurrent
// uploads racing to read monthly_uploads_used before either writes it back
// could otherwise both see "1 of 5 used" and both proceed, overcounting.
//
// MONTHLY RESET: a subscribed account's monthly_uploads_used is reset by the
// Stripe invoice.payment_succeeded webhook (routes/billing.js) on each real
// renewal. This function ALSO lazily notices a past-due billing_cycle_reset_at
// itself and resets in place, right here, under the same row lock already
// being taken for the capacity check — a harmless safety net if a renewal
// webhook is ever delayed or dropped, no new cron/scheduled-job process
// needed for it.
//
// REVERTED (2026-08-05): this lazy-reset block was originally written for
// the (now-reversed) "5 free uploads/month for every account, subscribed or
// not" policy, where it was load-bearing for non-subscribed accounts too.
// Left in place structurally since it's inert for the current zero-free-tier
// baseline: a never-subscribed account has monthly_uploads_included = 0, so
// even after this block resets monthly_uploads_used to 0 and sets a real
// billing_cycle_reset_at, the very next check (0 < 0) still falls through to
// the credits/insufficient-capacity path — confirmed, not assumed. The only
// side effect on a non-subscribed account is a stray billing_cycle_reset_at
// write on its first (blocked) upload attempt; harmless, no user-visible
// effect, not worth special-casing out.
export async function checkAndConsumeUpload(accountId, { reason, bulkJobId } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: current } = await client.query(
      `SELECT monthly_uploads_included, monthly_uploads_used, credits_balance_cents, billing_cycle_reset_at
       FROM accounts WHERE id = $1 FOR UPDATE`,
      [accountId]
    );
    if (current.length === 0) throw new Error('Account not found.');
    const { monthly_uploads_included, credits_balance_cents, billing_cycle_reset_at } = current[0];
    let monthly_uploads_used = current[0].monthly_uploads_used;

    const now = new Date();
    if (!billing_cycle_reset_at || new Date(billing_cycle_reset_at) <= now) {
      // Advance in real 1-month steps from the stored date (not just "+1
      // month from now") so an account that's sat unused for several
      // months lands on the correct ongoing cadence rather than resetting
      // to some arbitrary point relative to whenever it happened to be
      // checked. A never-set reset date (pre-existing accounts created
      // before this feature — see scripts/backfillFreeUploadAllowance.js)
      // just starts its cadence now.
      let nextReset = billing_cycle_reset_at ? new Date(billing_cycle_reset_at) : new Date(now);
      if (!billing_cycle_reset_at) nextReset.setMonth(nextReset.getMonth() + 1);
      while (nextReset <= now) nextReset.setMonth(nextReset.getMonth() + 1);

      await client.query(
        `UPDATE accounts SET monthly_uploads_used = 0, billing_cycle_reset_at = $1, updated_at = now() WHERE id = $2`,
        [nextReset, accountId]
      );
      monthly_uploads_used = 0;
    }

    if (monthly_uploads_used < monthly_uploads_included) {
      await client.query(
        `UPDATE accounts SET monthly_uploads_used = monthly_uploads_used + 1, updated_at = now()
         WHERE id = $1`,
        [accountId]
      );
      await client.query('COMMIT');
      return { source: 'included' };
    }

    if (credits_balance_cents >= OVERAGE_CREDIT_COST_CENTS) {
      const { rows } = await client.query(
        `UPDATE accounts SET credits_balance_cents = credits_balance_cents - $1, updated_at = now()
         WHERE id = $2 RETURNING credits_balance_cents`,
        [OVERAGE_CREDIT_COST_CENTS, accountId]
      );
      const newBalance = rows[0].credits_balance_cents;
      await client.query(
        `INSERT INTO credit_transactions (account_id, amount_cents, reason, bulk_job_id, balance_after_cents)
         VALUES ($1, $2, $3, $4, $5)`,
        [accountId, -OVERAGE_CREDIT_COST_CENTS, reason || 'Overage upload', bulkJobId || null, newBalance]
      );
      await client.query('COMMIT');
      return { source: 'credits', newBalance };
    }

    throw new InsufficientUploadCapacityError(
      `No included uploads remaining (${monthly_uploads_used}/${monthly_uploads_included} used) and ` +
      `insufficient credit balance ($${(credits_balance_cents / 100).toFixed(2)}, need $${(OVERAGE_CREDIT_COST_CENTS / 100).toFixed(2)}).`
    );
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function listCreditTransactions(accountId, limit = 50) {
  const { rows } = await pool.query(
    `SELECT id, amount_cents, reason, bulk_job_id, balance_after_cents, created_at
     FROM credit_transactions WHERE account_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [accountId, limit]
  );
  return rows;
}

// Append to the end of backend/src/db.js

export async function recordEnterpriseLead(userId, email) {
  await pool.query(
    `INSERT INTO enterprise_leads (user_id, email) VALUES ($1, $2)`,
    [userId, email]
  );
}

// Quick way to check for new leads — query directly via psql, or call this
// from a small script if you want it scripted later:
//   psql $DATABASE_URL -c "SELECT * FROM enterprise_leads WHERE contacted = false;"
export async function listUncontactedEnterpriseLeads() {
  const { rows } = await pool.query(
    `SELECT * FROM enterprise_leads WHERE contacted = false ORDER BY created_at ASC`
  );
  return rows;
}


export async function grantBulkProjectBilling(accountId, opts) {
  const { customPriceCents, contractStartDate, contractEndDate, billingContactEmail, paymentTerms, contractNotes } = opts || {};
 
  const { rows } = await pool.query(
    `UPDATE accounts SET
       billing_type = 'invoiced',
       custom_price_cents = COALESCE($1, custom_price_cents),
       contract_start_date = COALESCE($2, contract_start_date),
       contract_end_date = COALESCE($3, contract_end_date),
       billing_contact_email = COALESCE($4, billing_contact_email),
       payment_terms = COALESCE($5, payment_terms),
       contract_notes = COALESCE($6, contract_notes),
       updated_at = now()
     WHERE id = $7
     RETURNING *`,
    [customPriceCents || null, contractStartDate || null, contractEndDate || null,
     billingContactEmail || null, paymentTerms || null, contractNotes || null, accountId]
  );
  if (rows.length === 0) throw new Error('Account not found.');
  return rows[0];
}
 
// Reverts an account back to standard self-serve billing — e.g. once a bulk
// project wraps up and they go back to pure day-to-day usage. Plan and seats
// are untouched; only the invoiced-billing flag and contract fields clear.
export async function revokeBulkProjectBilling(accountId) {
  const { rows } = await pool.query(
    `UPDATE accounts SET
       billing_type = 'self_serve',
       custom_price_cents = NULL,
       contract_start_date = NULL,
       contract_end_date = NULL,
       payment_terms = NULL,
       contract_notes = NULL,
       updated_at = now()
     WHERE id = $1
     RETURNING *`,
    [accountId]
  );
  if (rows.length === 0) throw new Error('Account not found.');
  return rows[0];
}
 