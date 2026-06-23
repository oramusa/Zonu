import pg from 'pg';
import { config } from './config.js';

export const pool = new pg.Pool({ connectionString: config.databaseUrl });

export async function createUser({ email, passwordHash, orgName }) {
  const { rows } = await pool.query(
    `INSERT INTO users (email, password_hash, org_name) VALUES ($1, $2, $3)
     RETURNING id, email, org_name, role, created_at`,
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
    `SELECT id, email, org_name, role, created_at FROM users WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

export async function createAnalysisRow({ userId, fileName }) {
  const { rows } = await pool.query(
    `INSERT INTO analyses (user_id, file_name, status) VALUES ($1, $2, 'pending') RETURNING id`,
    [userId, fileName]
  );
  return rows[0].id;
}

export async function markProcessing(id) {
  await pool.query(`UPDATE analyses SET status = 'processing' WHERE id = $1`, [id]);
}

export async function saveResult(id, { resultJson, qualityScore, recommendation, biasRiskLevel }) {
  await pool.query(
    `UPDATE analyses
     SET status = 'done', result_json = $2, quality_score = $3, recommendation = $4, bias_risk_level = $5, completed_at = now()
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

export async function listSharedHistory({ search } = {}) {
  if (search) {
    const { rows } = await pool.query(
      `SELECT * FROM analyses WHERE shared = true
       AND (file_name ILIKE $1 OR result_json::text ILIKE $1)
       ORDER BY created_at DESC LIMIT 200`,
      [`%${search}%`]
    );
    return rows;
  }
  const { rows } = await pool.query(
    `SELECT * FROM analyses WHERE shared = true ORDER BY created_at DESC LIMIT 200`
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
export async function listReceivedShares(recipientEmail) {
  const { rows } = await pool.query(
    `SELECT a.* FROM analyses a
     JOIN analysis_recipients r ON r.analysis_id = a.id
     WHERE r.recipient_email = $1
     ORDER BY a.created_at DESC LIMIT 200`,
    [recipientEmail.toLowerCase().trim()]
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


