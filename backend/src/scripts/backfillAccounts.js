// backend/src/scripts/backfillAccounts.js
//
// One-time script: creates an Individual account for any existing user who
// doesn't already have one (i.e. everyone who signed up before the accounts
// feature existed). Safe to run multiple times — skips users who already
// have an account.
//
// Run with: node src/scripts/backfillAccounts.js

import { pool, createIndividualAccountForUser } from '../db.js';

async function backfill() {
  const { rows: users } = await pool.query(
    `SELECT u.id, u.email
     FROM users u
     LEFT JOIN account_members am ON am.user_id = u.id
     WHERE am.user_id IS NULL`
  );

  console.log(`Found ${users.length} user(s) without an account.`);

  for (const user of users) {
    try {
      await createIndividualAccountForUser(user.id);
      console.log(`  Created account for ${user.email}`);
    } catch (err) {
      console.error(`  Failed for ${user.email}:`, err.message);
    }
  }

  console.log('Backfill complete.');
  process.exit(0);
}

backfill();