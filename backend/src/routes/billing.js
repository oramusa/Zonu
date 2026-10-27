/* ============================================================================
 * backend/src/routes/billing.js
 *
 * Existing Individual subscription and prepaid credits. No new price/free
 * allowance policy is introduced by webhook idempotency. See stripeBilling.js
 * for transactional fulfillment and the migration/cutover runbook.
 *
 * Two routers are exported deliberately:
 *   - billingRouter: normal authenticated routes (create a Checkout
 *     session), mounted like every other router in server.js.
 *   - billingWebhookRouter: Stripe calls this directly with no user
 *     session — NOT behind requireAuth, verified instead via Stripe's
 *     signature scheme (same "unauthenticated but verified via a different
 *     mechanism" pattern already used for routes/report.js's print-data
 *     route). MUST receive the raw request body for signature verification
 *     to work — mounted in server.js with express.raw() BEFORE the global
 *     express.json() middleware. See server.js's mount-order comment.
 * ============================================================================ */
import { Router, raw } from 'express';
import { processStripeEvent, BillingReviewRequired } from '../stripeBilling.js';
import Stripe from 'stripe';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { getAccountForUser, pool, OVERAGE_CREDIT_COST_CENTS } from '../db.js';

// Lazy, not `const stripe = new Stripe(...)` at module load — the real
// Stripe SDK throws synchronously if apiKey is missing/undefined, and this
// file is imported eagerly by server.js at startup. A `new Stripe()` at
// module scope crashed the ENTIRE backend on boot the moment
// STRIPE_SECRET_KEY wasn't set (confirmed live — every route went down,
// not just billing), which is exactly the case in this dev environment
// today. Same "construct lazily on first real use" pattern reportExport.js
// already uses for its own optional/expensive resource (getBrowser()).
// Pinned explicitly (2026-08-01), not left to the SDK's floating default —
// this is exactly how the current_period_end bug below happened: no
// apiVersion was pinned, so stripe-node v22.3.2 silently used whatever API
// version it currently defaults to (a "flexible" billing-mode version where
// current_period_end had already moved off the subscription object), and
// nothing in this codebase noticed until a real subscription was inspected
// directly. Pinning means a future SDK upgrade can't silently change which
// API version this app talks to again — confirmed live against Stripe's
// real API (a request with this exact version string returned 200) and
// against Stripe's own API reference as the current version at the time.
const STRIPE_API_VERSION = '2026-07-29.dahlia';

let stripeClient = null;
function getStripeClient() {
  if (!stripeClient) {
    if (!config.stripeSecretKey) throw new Error('STRIPE_SECRET_KEY is not configured.');
    stripeClient = new Stripe(config.stripeSecretKey, { apiVersion: STRIPE_API_VERSION });
  }
  return stripeClient;
}

export const billingRouter = Router();
export const billingWebhookRouter = createBillingWebhookRouter();

billingRouter.use(requireAuth);

// POST /api/billing/checkout/subscription — starts Stripe Checkout for the
// $19/mo Individual plan. Frontend redirects the user to the returned url
// (frontend wiring is out of scope for this pass).
billingRouter.post('/billing/checkout/subscription', asyncHandler(async (req, res) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(404).json({ error: 'No account found.' });

  const session = await getStripeClient().checkout.sessions.create({
    mode: 'subscription',
    line_items: [{ price: config.stripeIndividualPriceId, quantity: 1 }],
    customer_email: req.user.email,
    client_reference_id: String(account.id),
    metadata: { accountId: String(account.id), kind: 'subscription' },
    subscription_data: { metadata: { accountId: String(account.id) } },
    success_url: `${config.frontendUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.frontendUrl}/billing/canceled`,
  });
  res.json({ url: session.url });
}));

// POST /api/billing/checkout/credit-pack — flexible-amount one-time overage
// credit purchase (2026-07-24: replaced the fixed-Price flow). Uses
// checkout.sessions.create's line_items[].price_data to generate a Price
// inline instead of referencing a pre-created Stripe Price object — shape
// confirmed against Stripe's own API docs (`stripe docs api POST
// /v1/checkout/sessions`) before writing this, not guessed: price_data
// requires currency/product_data.name/unit_amount, with quantity as a
// sibling field on the line_item (not nested inside price_data).
//
// The webhook service (checkout.session.completed, mode: 'payment' branch)
// uses the paid session amount_total in cents, with both event and purchase
// identity deduplication inside the balance/ledger transaction.
//
// stripeCreditPackPriceId/STRIPE_CREDIT_PACK_PRICE_ID is now unused by this
// route — left in config.js/.env untouched in case a fixed-price fallback
// is wanted later, just not referenced here anymore.
// Minimum purchase = OVERAGE_CREDIT_COST_CENTS exactly (not an arbitrary
// round number, and not a separately-hardcoded value that could drift from
// it) — a minimum below the per-upload overage rate would let someone buy
// credits, return to the app, and immediately hit the same
// insufficient_upload_capacity block again (found 2026-08-06: the old
// hardcoded $5 minimum was less than the real $6/upload rate the modal's
// own error text quotes).
const CREDIT_PACK_MIN_CENTS = OVERAGE_CREDIT_COST_CENTS;
const CREDIT_PACK_MAX_CENTS = 50000; // $500 — above this, an Enterprise/invoiced conversation, not self-serve

billingRouter.post('/billing/checkout/credit-pack', asyncHandler(async (req, res) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(404).json({ error: 'No account found.' });

  // REVERTED (2026-08-05, policy decision): under the zero-free-tier
  // baseline, credit packs are exclusively an overage top-up for someone
  // who has already subscribed (or whose subscription lapsed to past_due) —
  // not a way to use the app at $6/upload without ever subscribing. Only
  // gated for Individual accounts: this is the only plan whose UI exposes
  // this route (Team/Enterprise are invoiced, their credit balances aren't
  // self-serve-purchased here — see AccountTab.jsx's isInvoiced branch).
  if (account.plan === 'individual' && account.subscription_status !== 'active' && account.subscription_status !== 'past_due') {
    return res.status(402).json({
      error: 'subscription_required',
      message: 'An active subscription is required before purchasing additional credits. Subscribe to get started.',
    });
  }

  const amountCents = req.body?.amountCents;
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return res.status(400).json({ error: 'amountCents must be a positive integer.' });
  }
  if (amountCents < CREDIT_PACK_MIN_CENTS) {
    return res.status(400).json({ error: `Minimum purchase is $${(CREDIT_PACK_MIN_CENTS / 100).toFixed(2)}.` });
  }
  if (amountCents > CREDIT_PACK_MAX_CENTS) {
    // Distinct code (not just a 400 message) so the frontend can branch on
    // this specific case and point to an Enterprise conversation instead of
    // showing a generic validation error.
    return res.status(400).json({
      error: 'amount_exceeds_self_serve_maximum',
      message: `Purchases above $${(CREDIT_PACK_MAX_CENTS / 100).toFixed(2)} are handled as an Enterprise/invoiced arrangement, not a self-serve purchase.`,
    });
  }

  const session = await getStripeClient().checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      price_data: {
        currency: 'usd',
        product_data: { name: 'CompCheck Credits' },
        unit_amount: amountCents,
      },
      quantity: 1,
    }],
    customer_email: req.user.email,
    client_reference_id: String(account.id),
    metadata: { accountId: String(account.id), kind: 'credit_pack' },
    success_url: `${config.frontendUrl}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${config.frontendUrl}/billing/canceled`,
  });
  res.json({ url: session.url });
}));

// POST /api/billing/portal — Stripe Billing Portal, for a customer who
// already has a subscription to manage it (update payment method, view
// invoices) rather than start a second one. Specifically fixes the
// past_due gap: AccountTab.jsx's "Subscribe" button in the past_due state
// used to call POST /billing/checkout/subscription again, which would
// create a SECOND Stripe subscription instead of letting the customer fix
// the failing one.
billingRouter.post('/billing/portal', asyncHandler(async (req, res) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(404).json({ error: 'No account found.' });

  // getAccountForUser deliberately does NOT select stripe_customer_id (see
  // its own comment — no legitimate reason for that internal id to reach
  // the frontend via GET /api/account). This route needs it server-side
  // only, so it's fetched directly here rather than adding it to that
  // shared, frontend-facing query.
  const { rows } = await pool.query(`SELECT stripe_customer_id FROM accounts WHERE id = $1`, [account.id]);
  const stripeCustomerId = rows[0]?.stripe_customer_id;
  // Only reachable for someone who has already been through checkout at
  // least once — stripe_customer_id is set by the checkout.session.completed
  // webhook handler below, not at account creation.
  if (!stripeCustomerId) {
    return res.status(400).json({ error: 'No billing account found — subscribe first.' });
  }

  const session = await getStripeClient().billingPortal.sessions.create({
    customer: stripeCustomerId,
    return_url: `${config.frontendUrl}/account`,
  });
  res.json({ url: session.url });
}));

// POST /api/billing/webhook
// raw() is applied HERE, scoped to this one route only — not as router-level
// or app-level middleware, which would swallow the raw body stream for
// unrelated requests too. See server.js's mount-order comment for why this
// route must also be registered before the global express.json() there.
export function createBillingWebhookRouter(clientProvider = getStripeClient) {
const router = Router();
router.post('/billing/webhook', raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    const signature = req.headers['stripe-signature'];
    event = clientProvider().webhooks.constructEvent(req.body, signature, config.stripeWebhookSecret);
  } catch (err) {
    console.error('Stripe webhook signature verification failed.');
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  try {
    const outcome = await processStripeEvent(event, {
      getSubscription: subId => clientProvider().subscriptions.retrieve(subId),
      getInvoice: invoiceId => {
        if (!invoiceId) throw new BillingReviewRequired('missing_subscription_invoice');
        return clientProvider().invoices.retrieve(invoiceId);
      },
    });
    res.json({ received: true, outcome });
  } catch (err) {
    // Never log the event payload, provider error body or account details.
    const code = err instanceof BillingReviewRequired ? err.code : 'webhook_transaction_failed';
    console.error('Stripe webhook processing deferred:', code);
    res.status(503).json({ error: code });
  }
});
return router;
}
