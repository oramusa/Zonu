import { pool } from './db.js';

export function hasVerifiedEmail(user) {
  return Boolean(user?.email_verified_at && user.verified_email === user.email);
}

// Serialize with email changes and token consumption on the user row. Only the
// latest requested link works; credentials are stored as SHA-256 hashes only.
export async function createEmailVerification(userId, tokenHash, expiresAt) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT email FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!rows.length) throw new Error('Account not found.');
    await client.query('UPDATE email_verifications SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await client.query('INSERT INTO email_verifications(token_hash,user_id,email,expires_at) VALUES ($1,$2,$3,$4)', [tokenHash, userId, rows[0].email, expiresAt]);
    await client.query('COMMIT');
    return rows[0].email;
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}

// Requires the authenticated account that requested the email. A link clicked
// by a different user cannot verify an attacker's pre-created account.
export async function consumeEmailVerification(userId, tokenHash) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: users } = await client.query('SELECT email FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!users.length) { await client.query('ROLLBACK'); return false; }
    const { rows } = await client.query(`UPDATE email_verifications SET used_at = now()
      WHERE token_hash = $1 AND user_id = $2 AND email = $3
        AND used_at IS NULL AND expires_at > now() RETURNING email`, [tokenHash, userId, users[0].email]);
    if (!rows.length) { await client.query('ROLLBACK'); return false; }
    await client.query('UPDATE users SET verified_email = email, email_verified_at = now() WHERE id = $1', [userId]);
    await client.query('UPDATE email_verifications SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [userId]);
    await client.query('COMMIT'); return true;
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}
