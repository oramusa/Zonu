// backend/src/scripts/backfillBillingCycleResetAt.js
//
// One-time script for the 2026-08-01 Stripe API-version-drift bug (see
// billing.js's STRIPE_API_VERSION/subscriptionPeriodEnd comments): with no
// apiVersion pinned, the Stripe SDK silently defaulted to a "flexible"
// billing-mode API version where current_period_end moved from the
// subscription object to subscription.items.data[0].current_period_end.
// checkout.session.completed and invoice.payment_succeeded were both
// reading the old top-level field (undefined under that API version),
// silently writing billing_cycle_reset_at = NULL for every real subscriber
// instead of throwing or logging anything.
//
// This backfills any account with a real Stripe subscription
// (stripe_subscription_id set) whose billing_cycle_reset_at is currently
// NULL — pulling the correct current_period_end from Stripe directly per
// account (not computed/guessed locally), the same way the live webhook
// handlers now do post-fix.
//
// Safe to run multiple times — only touches rows matching the exact bug
// signature (stripe_subscription_id IS NOT NULL AND billing_cycle_reset_at
// IS NULL), so an already-backfilled or never-affected account is left
// alone.
//
// Run with: node src/scripts/backfillBillingCycleResetAt.js
//   node src/scripts/backfillBillingCycleResetAt.js --dry-run

import Stripe from 'stripe';
import { config } from '../config.js';
import { pool } from '../db.js';

const STRIPE_API_VERSION = '2026-07-29.dahlia'; // same pin as billing.js — see its comment for why

function subscriptionPeriodEnd(subscription) {
  return subscription.items?.data?.[0]?.current_period_end ?? null;
}

async function run() {
  const dryRun = process.argv.includes('--dry-run');

  if (!config.stripeSecretKey) {
    console.error('STRIPE_SECRET_KEY is not configured — cannot look up real subscriptions.');
    process.exit(1);
  }
  const stripe = new Stripe(config.stripeSecretKey, { apiVersion: STRIPE_API_VERSION });

  const { rows } = await pool.query(
    `SELECT a.id, a.stripe_subscription_id, u.email
     FROM accounts a
     JOIN account_members am ON am.account_id = a.id AND am.role = 'owner'
     JOIN users u ON u.id = am.user_id
     WHERE a.stripe_subscription_id IS NOT NULL
       AND a.billing_cycle_reset_at IS NULL`
  );

  console.log(`Found ${rows.length} real-subscriber account(s) with a NULL billing_cycle_reset_at.`);

  for (const r of rows) {
    let subscription;
    try {
      subscription = await stripe.subscriptions.retrieve(r.stripe_subscription_id);
    } catch (err) {
      console.error(`  Account ${r.id} (${r.email}): could not retrieve subscription ${r.stripe_subscription_id} — ${err.message}`);
      continue;
    }

    const periodEnd = subscriptionPeriodEnd(subscription);
    if (!periodEnd) {
      console.error(`  Account ${r.id} (${r.email}): subscription ${r.stripe_subscription_id} has no items[0].current_period_end either — skipping, needs manual look.`);
      continue;
    }
    const resetDate = new Date(periodEnd * 1000);

    if (dryRun) {
      console.log(`  [dry-run] would set account ${r.id} (${r.email}) billing_cycle_reset_at = ${resetDate.toISOString()} (from subscription ${r.stripe_subscription_id})`);
      continue;
    }

    await pool.query(
      `UPDATE accounts SET billing_cycle_reset_at = to_timestamp($1), updated_at = now() WHERE id = $2`,
      [periodEnd, r.id]
    );
    console.log(`  Fixed account ${r.id} (${r.email}): billing_cycle_reset_at = ${resetDate.toISOString()}`);
  }

  console.log(dryRun ? '\nDry run complete. Re-run without --dry-run to apply.' : '\nBackfill complete.');
  await pool.end();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
