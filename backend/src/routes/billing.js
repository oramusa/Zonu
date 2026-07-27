/* ============================================================================
 * backend/src/routes/billing.js
 *
 * Usage-based billing for Individual accounts: $19/mo subscription with 5
 * included uploads/month (no rollover), plus purchasable overage credit
 * packs (never expire — credits_balance_cents is a running balance with no
 * expiry concept). Stripe Checkout (hosted) for both purchase types — no
 * custom Elements/card-collection UI in this pass.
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
import { getAccountForUser, pool, addCredits } from '../db.js';

// Lazy, not `const stripe = new Stripe(...)` at module load — the real
// Stripe SDK throws synchronously if apiKey is missing/undefined, and this
// file is imported eagerly by server.js at startup. A `new Stripe()` at
// module scope crashed the ENTIRE backend on boot the moment
// STRIPE_SECRET_KEY wasn't set (confirmed live — every route went down,
// not just billing), which is exactly the case in this dev environment
// today. Same "construct lazily on first real use" pattern reportExport.js
// already uses for its own optional/expensive resource (getBrowser()).
let stripeClient = null;
function getStripeClient() {
  if (!stripeClient) {
    if (!config.stripeSecretKey) throw new Error('STRIPE_SECRET_KEY is not configured.');
    stripeClient = new Stripe(config.stripeSecretKey);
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
const CREDIT_PACK_MIN_CENTS = 500;   // $5.00 minimum purchase
const CREDIT_PACK_MAX_CENTS = 50000; // $500 — above this, an Enterprise/invoiced conversation, not self-serve

billingRouter.post('/billing/checkout/credit-pack', asyncHandler(async (req, res) => {
  const account = await getAccountForUser(req.user.id);
  if (!account) return res.status(404).json({ error: 'No account found.' });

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
        product_data: { name: 'AppraisalIQ Credits' },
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
             subscription.current_period_end, accountId]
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
          [subscription.current_period_end, subscription.status, rows[0].id]
        );
        break;
      }

      // A failed renewal charge — mark past_due only. Deliberately does NOT
      // reset monthly_uploads_included to 0: a lapsed payment shouldn't
      // retroactively strip uploads already granted this cycle.
      // checkAndConsumeUpload naturally requires credits once the (unreset)
      // included count is exhausted — only an explicit cancellation
      // (customer.subscription.deleted below) zeroes it out.
      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        if (!invoice.subscription) break;
        await pool.query(
          `UPDATE accounts SET subscription_status = 'past_due', updated_at = now() WHERE stripe_subscription_id = $1`,
          [invoice.subscription]
        );
        break;
      }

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
