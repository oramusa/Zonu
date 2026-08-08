/* ============================================================================
 * backend/src/routes/billing.js
 *
 * Usage-based billing for Individual accounts. As of 2026-07-31, the 5
 * included uploads/month (no rollover) are a PERMANENT FREE ALLOWANCE
 * granted to every Individual account regardless of subscription status —
 * see createIndividualAccountForUser/checkAndConsumeUpload in db.js. The
 * $19/mo subscription checkout below does NOT grant additional uploads
 * beyond that same 5; what it actually buys is deliberately unrelated to
 * this file's scope. Purchasable overage credit packs (never expire —
 * credits_balance_cents is a running balance with no expiry concept) are
 * available to ANY Individual account once its 5 included uploads for the
 * cycle are used, subscribed or not. Stripe Checkout (hosted) for both
 * purchase types — no custom Elements/card-collection UI in this pass.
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
import Stripe from 'stripe';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { getAccountForUser, pool, addCredits, OVERAGE_CREDIT_COST_CENTS } from '../db.js';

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

// current_period_end lives at subscription.items.data[0].current_period_end
// as of the pinned API version above — NOT subscription.current_period_end,
// which is undefined under "flexible" billing mode (confirmed against a
// real subscription object and against Stripe's own API reference, not
// guessed). This app's subscriptions are always single-item (one Individual
// plan price, see /billing/checkout/subscription below), so items.data[0]
// is always the right — and only — item to read. Shared by both places that
// need this (checkout.session.completed and invoice.payment_succeeded)
// rather than duplicating the field path in two places.
function subscriptionPeriodEnd(subscription) {
  return subscription.items?.data?.[0]?.current_period_end ?? null;
}

let stripeClient = null;
function getStripeClient() {
  if (!stripeClient) {
    if (!config.stripeSecretKey) throw new Error('STRIPE_SECRET_KEY is not configured.');
    stripeClient = new Stripe(config.stripeSecretKey, { apiVersion: STRIPE_API_VERSION });
  }
  return stripeClient;
}

export const billingRouter = Router();
export const billingWebhookRouter = Router();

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
// The webhook below (checkout.session.completed, mode: 'payment' branch)
// needs NO changes for this — also confirmed against Stripe's docs, not
// assumed: session.amount_total/amount_subtotal are top-level Checkout
// Session fields Stripe computes from the resolved line items regardless
// of whether they came from a fixed Price or inline price_data, so
// addCredits(accountId, session.amount_total, ...) stays correct either way.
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
billingWebhookRouter.post('/billing/webhook', raw({ type: 'application/json' }), async (req, res) => {
  let event;
  try {
    const signature = req.headers['stripe-signature'];
    event = getStripeClient().webhooks.constructEvent(req.body, signature, config.stripeWebhookSecret);
  } catch (err) {
    console.error('Stripe webhook signature verification failed:', err.message);
    return res.status(400).json({ error: 'Invalid signature.' });
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const accountId = Number(session.metadata?.accountId || session.client_reference_id);
        if (!accountId) break;

        if (session.mode === 'subscription') {
          const subscription = await getStripeClient().subscriptions.retrieve(session.subscription);
          await pool.query(
            `UPDATE accounts SET
               stripe_customer_id = $1, stripe_subscription_id = $2, subscription_status = $3,
               monthly_uploads_included = 5, monthly_uploads_used = 0,
               billing_cycle_reset_at = to_timestamp($4), updated_at = now()
             WHERE id = $5`,
            [session.customer, session.subscription, subscription.status,
             subscriptionPeriodEnd(subscription), accountId]
          );
        } else if (session.mode === 'payment') {
          // Credit pack — credit exactly what was paid (amount_total is in
          // cents already, matching credits_balance_cents' unit).
          await addCredits(accountId, session.amount_total, `Credit pack purchase (Stripe session ${session.id})`);
        }
        break;
      }

      // Subscription renewal — reset the monthly included-upload pool. Does
      // NOT touch credits_balance_cents (credit packs never expire/reset).
      case 'invoice.payment_succeeded': {
        const invoice = event.data.object;
        if (!invoice.subscription) break; // e.g. a one-time credit-pack invoice, not a renewal
        const { rows } = await pool.query(`SELECT id FROM accounts WHERE stripe_subscription_id = $1`, [invoice.subscription]);
        if (rows.length === 0) break;
        const subscription = await getStripeClient().subscriptions.retrieve(invoice.subscription);
        await pool.query(
          `UPDATE accounts SET monthly_uploads_used = 0, billing_cycle_reset_at = to_timestamp($1),
             subscription_status = $2, updated_at = now() WHERE id = $3`,
          [subscriptionPeriodEnd(subscription), subscription.status, rows[0].id]
        );
        break;
      }

      // A failed renewal charge — mark past_due only. Deliberately does NOT
      // touch monthly_uploads_included: a lapsed payment shouldn't
      // retroactively strip uploads already granted this cycle (the account
      // keeps its 5 until either a successful retry or actual cancellation).
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        if (!invoice.subscription) break;
        await pool.query(
          `UPDATE accounts SET subscription_status = 'past_due', updated_at = now() WHERE stripe_subscription_id = $1`,
          [invoice.subscription]
        );
        break;
      }

      // REVERTED (2026-08-05): cancellation reverts to 0, not 5 — the
      // 2026-07-31 "permanent 5/month regardless of subscription" baseline
      // is reversed (see createIndividualAccountForUser's comment in
      // db.js). A canceled subscriber now needs to re-subscribe for any
      // further uploads, same as a never-subscribed account.
      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        await pool.query(
          `UPDATE accounts SET subscription_status = 'canceled', monthly_uploads_included = 0, updated_at = now()
           WHERE stripe_subscription_id = $1`,
          [subscription.id]
        );
        break;
      }

      default:
        // Stripe sends many more event types than this app currently acts
        // on — explicitly ignoring the rest (not erroring) is standard
        // webhook practice, not an oversight.
        break;
    }
    res.json({ received: true });
  } catch (err) {
    console.error(`Error processing Stripe webhook event (${event.type}):`, err);
    res.status(500).json({ error: 'Webhook handler failed.' });
  }
});
