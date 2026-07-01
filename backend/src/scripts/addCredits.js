// backend/src/scripts/addCredits.js
//
// Run this manually, by you, after receiving a prepayment from an Enterprise
// customer (wire, check, whatever). No Stripe involved — this just records
// that they've prepaid and increases their usable balance for bulk jobs.
//
// Usage:
//   node src/scripts/addCredits.js owner@bank.com 30000 "Prepaid for Q1 2026 bulk batch, wire received 1/15"
//
// Args: ownerEmail amountDollars reason

import { findUserByEmail, getAccountForUser, addCredits } from '../db.js';

async function run() {
  const [ownerEmail, amountDollarsStr, reason] = process.argv.slice(2);

  if (!ownerEmail || !amountDollarsStr) {
    console.error('Usage: node src/scripts/addCredits.js <ownerEmail> <amountDollars> [reason]');
    process.exit(1);
  }

  const owner = await findUserByEmail(ownerEmail);
  if (!owner) {
    console.error(`No user found with email ${ownerEmail}.`);
    process.exit(1);
  }

  const account = await getAccountForUser(owner.id);
  if (!account) {
    console.error(`No account found for ${ownerEmail}.`);
    process.exit(1);
  }

  const amountCents = Math.round(parseFloat(amountDollarsStr) * 100);
  const newBalance = await addCredits(account.id, amountCents, reason || 'Manual credit top-up');

  console.log(`Added $${amountDollarsStr} to account #${account.id} (${ownerEmail}).`);
  console.log(`New balance: $${(newBalance / 100).toFixed(2)}`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Failed to add credits:', err.message);
  process.exit(1);
});