 // backend/src/scripts/grantBulkProject.js
//
// Run this manually, by you, when an existing Team (or Individual) account
// wants to run a one-off large bulk project. Their daily plan/seats/pricing
// are completely untouched — this just adds invoiced billing + a prepaid
// credits balance on top, scoped to the bulk project.
//
// Usage:
//   node src/scripts/grantBulkProject.js owner@bank.com 25000 "100k-form bulk run, Q1 2026" "billing@bank.com" "net_60"
//
// Args: ownerEmail creditsDollars notes billingContactEmail paymentTerms

import { findUserByEmail, getAccountForUser, grantBulkProjectBilling, addCredits } from '../db.js';

async function run() {
  const [ownerEmail, creditsDollarsStr, notes, billingEmail, terms] = process.argv.slice(2);

  if (!ownerEmail || !creditsDollarsStr) {
    console.error('Usage: node src/scripts/grantBulkProject.js <ownerEmail> <creditsDollars> [notes] [billingContactEmail] [paymentTerms]');
    process.exit(1);
  }

  const owner = await findUserByEmail(ownerEmail);
  if (!owner) { console.error(`No user found with email ${ownerEmail}.`); process.exit(1); }

  const account = await getAccountForUser(owner.id);
  if (!account) { console.error(`No account found for ${ownerEmail}.`); process.exit(1); }

  console.log(`Current plan: ${account.plan} (unchanged by this script)`);

  await grantBulkProjectBilling(account.id, {
    billingContactEmail: billingEmail || ownerEmail,
    paymentTerms: terms || null,
    contractNotes: notes || null,
  });

  const creditsCents = Math.round(parseFloat(creditsDollarsStr) * 100);
  const newBalance = await addCredits(account.id, creditsCents, notes || 'Bulk project credits grant');

  console.log(`Granted bulk-project billing to account #${account.id} (${ownerEmail}).`);
  console.log(`Plan remains: ${account.plan}`);
  console.log(`New credits balance: $${(newBalance / 100).toFixed(2)}`);
  process.exit(0);
}

run().catch((err) => {
  console.error('Failed to grant bulk project:', err.message);
  process.exit(1);
});