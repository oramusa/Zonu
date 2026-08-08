// backend/src/scripts/backfillFreeUploadAllowance.js
//
// One-time script for the 2026-07-31 permanent-free-allowance product
// decision (see createIndividualAccountForUser/checkAndConsumeUpload in
// db.js): every Individual account now gets 5 included uploads/month
// regardless of subscription status, granted going forward at signup. This
// backfills any Individual account created BEFORE that change — those rows
// still have monthly_uploads_included = 0 and billing_cycle_reset_at = NULL
// unless they've since subscribed via Stripe (which sets both correctly
// already, so this script deliberately leaves those alone).
//
// checkAndConsumeUpload's own lazy-reset logic does NOT fix this on its
// own for pre-existing accounts: it only resets monthly_uploads_used and
// advances billing_cycle_reset_at — it never touches
// monthly_uploads_included, since under the normal (post-signup-grant)
// flow that field is never expected to need correction there. A
// pre-existing account with monthly_uploads_included = 0 would stay stuck
// at 0 forever without this backfill.
//
// Safe to run multiple times — only touches rows matching the exact
// pre-migration signature (monthly_uploads_included = 0 AND
// billing_cycle_reset_at IS NULL), so an account already backfilled (or
// that already has real Stripe-driven values) won't be touched again.
//
// Run with: node src/scripts/backfillFreeUploadAllowance.js
//   node src/scripts/backfillFreeUploadAllowance.js --dry-run

import { pool } from '../db.js';

async function run() {
  const dryRun = process.argv.includes('--dry-run');

  const { rows } = await pool.query(
    `SELECT a.id, u.email
     FROM accounts a
     JOIN account_members am ON am.account_id = a.id AND am.role = 'owner'
     JOIN users u ON u.id = am.user_id
     WHERE a.plan = 'individual'
       AND a.monthly_uploads_included = 0
       AND a.billing_cycle_reset_at IS NULL`
  );

  console.log(`Found ${rows.length} pre-existing Individual account(s) needing the free allowance backfilled.`);

  if (dryRun) {
    rows.forEach((r) => console.log(`  [dry-run] would grant account ${r.id} (${r.email}) 5 included uploads + a fresh 1-month reset cycle.`));
    console.log('\nDry run complete. Re-run without --dry-run to apply.');
    await pool.end();
    return;
  }

  for (const r of rows) {
    await pool.query(
      `UPDATE accounts SET monthly_uploads_included = 5, billing_cycle_reset_at = now() + interval '1 month', updated_at = now()
       WHERE id = $1`,
      [r.id]
    );
    console.log(`  Granted account ${r.id} (${r.email}) 5 included uploads, reset cycle starts now.`);
  }

  console.log('Backfill complete.');
  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
