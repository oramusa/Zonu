-- Requires the existing accounts/credit_transactions schema. Apply before the
-- matching backend. No balance, usage, subscription or historical ledger update.
BEGIN;
CREATE TABLE IF NOT EXISTS stripe_billing_cutover (
  singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK(singleton),
  -- Conservative second boundary: same-second legacy objects need review too.
  created_boundary BIGINT NOT NULL DEFAULT ceil(extract(epoch FROM clock_timestamp()))::bigint
);
INSERT INTO stripe_billing_cutover(singleton) VALUES(true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  event_created BIGINT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stripe_credit_purchases (
  checkout_session_id TEXT PRIMARY KEY,
  payment_intent_id TEXT UNIQUE,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  amount_cents BIGINT NOT NULL CHECK(amount_cents>0),
  currency TEXT NOT NULL CHECK(currency='usd'),
  event_id TEXT UNIQUE REFERENCES stripe_webhook_events(event_id),
  ledger_transaction_id UUID UNIQUE REFERENCES credit_transactions(id),
  provenance TEXT NOT NULL DEFAULT 'webhook' CHECK(provenance IN ('webhook','legacy-reviewed')),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stripe_subscription_state (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id),
  subscription_id TEXT UNIQUE NOT NULL,
  subscription_created BIGINT NOT NULL DEFAULT 0,
  period_end BIGINT,
  last_event_created BIGINT NOT NULL DEFAULT 0,
  terminal BOOLEAN NOT NULL DEFAULT false
);
-- A legacy cursor is an observed local watermark, not proof that Stripe
-- history was reconciled. It prevents resetting the same existing cycle.
INSERT INTO stripe_subscription_state(account_id,subscription_id,period_end,terminal)
  SELECT id,stripe_subscription_id,extract(epoch FROM billing_cycle_reset_at)::bigint,
    COALESCE(subscription_status='canceled',false)
  FROM accounts WHERE stripe_subscription_id IS NOT NULL
  ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS stripe_subscription_periods (
  subscription_id TEXT NOT NULL,
  period_end BIGINT NOT NULL,
  period_start BIGINT NOT NULL CHECK(period_start<period_end),
  invoice_id TEXT UNIQUE NOT NULL,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  event_id TEXT NOT NULL REFERENCES stripe_webhook_events(event_id),
  reset_applied BOOLEAN NOT NULL,
  PRIMARY KEY(subscription_id,period_end)
);
-- All acknowledged invoices have their own identity, even when another
-- invoice already consumed the same period entitlement.
CREATE TABLE IF NOT EXISTS stripe_subscription_invoices (
  invoice_id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL,
  period_start BIGINT NOT NULL,
  period_end BIGINT NOT NULL CHECK(period_start<period_end),
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  event_id TEXT NOT NULL REFERENCES stripe_webhook_events(event_id)
);
COMMIT;
