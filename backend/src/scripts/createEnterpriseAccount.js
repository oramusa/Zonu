// backend/src/scripts/createEnterpriseAccount.js
//
// Run this manually, by you, after closing an Enterprise deal. Never exposed
// in the app's UI. No Stripe involved — billing happens outside the app
// (invoice/contract you send separately).
//
// Usage:
//   node src/scripts/createEnterpriseAccount.js owner@bank.com 50 250000 "2026-01-01" "2026-12-31" "billing@bank.com" "net_30" "Annual contract, 50 seats, renews Jan 1"
//
// Args: ownerEmail seatLimit customPriceCents contractStart contractEnd billingContactEmail paymentTerms notes

import { findUserByEmail, createEnterpriseAccount } from '../db.js';

async function run() {
  const [ownerEmail, seatLimitStr, priceCentsStr, startDate, endDate, billingEmail, terms, notes] = process.argv.slice(2);

  if (!ownerEmail || !seatLimitStr) {
    console.error('Usage: node src/scripts/createEnterpriseAccount.js <ownerEmail> <seatLimit> [customPriceCents] [contractStart] [contractEnd] [billingContactEmail] [paymentTerms] [notes]');
    process.exit(1);
  }

  const owner = await findUserByEmail(ownerEmail);
  if (!owner) {
    console.error(`No user found with email ${ownerEmail}. They must sign up first.`);
    process.exit(1);
  }

  const account = await createEnterpriseAccount(owner.id, {
    seatLimit: parseInt(seatLimitStr, 10),
    customPriceCents: priceCentsStr ? parseInt(priceCentsStr, 10) : null,
    contractStartDate: startDate || null,
    contractEndDate: endDate || null,
    billingContactEmail: billingEmail || ownerEmail,
    paymentTerms: terms || null,
    contractNotes: notes || null,
  });

  console.log('Enterprise account created:');
  console.log(account);
  process.exit(0);
}

run().catch((err) => {
  console.error('Failed to create enterprise account:', err.message);
  process.exit(1);
});