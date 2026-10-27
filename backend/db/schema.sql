-- Run this once against your Postgres instance to set up tables.
-- Example: psql $DATABASE_URL -f db/schema.sql

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  auth_version  INTEGER NOT NULL DEFAULT 0,
  org_name      TEXT,                 -- e.g. the bank/lender name
  role          TEXT NOT NULL DEFAULT 'member', -- 'member' | 'admin' (admin can see org-wide usage later)
  created_at    TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- Password reset tokens. We store a hash of the token, never the raw value —
-- same principle as password storage: if this table were ever dumped, the
-- raw tokens (which are bearer credentials, equivalent to a temporary
-- password) shouldn't be recoverable. The raw token only ever exists in the
-- email link and briefly in memory when generated/checked.
CREATE TABLE IF NOT EXISTS password_resets (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT UNIQUE NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  used_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_password_resets_token_hash ON password_resets(token_hash);
CREATE INDEX IF NOT EXISTS idx_password_resets_user_id ON password_resets(user_id);

CREATE TABLE IF NOT EXISTS analyses (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID REFERENCES users(id),
  file_name       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | processing | done | error
  result_json     JSONB,                            -- full parsed analysis (same shape as frontend expects)
  quality_score   INT,                              -- RISK score: 0 = lowest risk, 100 = highest risk (see scoring.js)
  recommendation  TEXT,                              -- 'approve' | 'review' | 'reject' (displayed as "Looks Good" / "Worth a Closer Look" / "Needs Careful Review")
  bias_risk_level TEXT,                              -- 'none' | 'low' | 'medium' | 'high' (Fair Housing language review, informational only, does NOT affect quality_score/recommendation)
  error_message   TEXT,
  shared          BOOLEAN DEFAULT false,
  created_at      TIMESTAMPTZ DEFAULT now(),
  completed_at    TIMESTAMPTZ,
  favorite        BOOLEAN DEFAULT false  -- History tab's star/favorite toggle
);

CREATE INDEX IF NOT EXISTS idx_analyses_user   ON analyses(user_id);
CREATE INDEX IF NOT EXISTS idx_analyses_shared ON analyses(shared) WHERE shared = true;
CREATE INDEX IF NOT EXISTS idx_analyses_status ON analyses(status);
CREATE INDEX IF NOT EXISTS idx_analyses_bias_risk ON analyses(bias_risk_level) WHERE bias_risk_level IS NOT NULL AND bias_risk_level != 'none';

-- Simple full-text-ish search support (name / address / city / borrower)
CREATE INDEX IF NOT EXISTS idx_analyses_search ON analyses
  USING gin ((result_json -> 'subject') jsonb_path_ops);

-- Recipient-based sharing: the report owner adds specific people (by email) who
-- should be able to view ONE report. Recipients can belong to any organization
-- (a bank, the homeowner, etc.) — there is no shared "org" between them and the
-- report owner. Access is view-only and revocable by the owner at any time.
CREATE TABLE IF NOT EXISTS analysis_recipients (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  analysis_id   UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
  recipient_email TEXT NOT NULL,         -- normalized lowercase email of the person being granted access
  added_by      UUID REFERENCES users(id), -- the report owner who granted access
  created_at    TIMESTAMPTZ DEFAULT now(),
  UNIQUE (analysis_id, recipient_email)
);

CREATE INDEX IF NOT EXISTS idx_recipients_analysis ON analysis_recipients(analysis_id);
CREATE INDEX IF NOT EXISTS idx_recipients_email    ON analysis_recipients(recipient_email);

-- Bulk Upload (routes/bulk.js, bulkPoller.js): one bulk_jobs row per
-- POST /bulk submission (a ZIP of PDFs or a set of raw PDFs sent to the
-- Anthropic Batch API), with one bulk_job_items row per file so per-file
-- status/errors are trackable independently of the parent job's aggregate
-- counts. NOT used by the "ZIP of UAD 3.6 sub-ZIPs" path (routes/bulk.js's
-- submitUadSubZips) — that path is synchronous (no Batch API, no polling)
-- and returns its results directly in the HTTP response instead of
-- persisting a job row; each sub-ZIP still gets a normal `analyses` row.
CREATE TABLE IF NOT EXISTS bulk_jobs (
  id              SERIAL PRIMARY KEY,
  owner_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status          VARCHAR(20) NOT NULL DEFAULT 'submitted', -- processing | completed
  total_files     INT NOT NULL DEFAULT 0,
  completed_files INT NOT NULL DEFAULT 0,
  failed_files    INT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_bulk_jobs_owner ON bulk_jobs(owner_id);

CREATE TABLE IF NOT EXISTS bulk_job_items (
  id                  SERIAL PRIMARY KEY,
  bulk_job_id         INT NOT NULL REFERENCES bulk_jobs(id) ON DELETE CASCADE,
  file_name           VARCHAR(500) NOT NULL,
  anthropic_batch_id  VARCHAR(200) NOT NULL,          -- Anthropic Batch API batch id (many items can share one)
  anthropic_custom_id VARCHAR(200) NOT NULL,          -- per-item custom_id, used by bulkPoller.js to match results back
  analysis_id         UUID REFERENCES analyses(id) ON DELETE SET NULL, -- the real analyses row this item's result was saved to
  status              VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | done | error
  error_message       TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bulk_job_items_job    ON bulk_job_items(bulk_job_id);
CREATE INDEX IF NOT EXISTS idx_bulk_job_items_batch  ON bulk_job_items(anthropic_batch_id);
CREATE INDEX IF NOT EXISTS idx_bulk_job_items_status ON bulk_job_items(status);

-- Billing/seats. One account per individual/team/enterprise subscription;
-- account_members.user_id is UNIQUE (not just the composite PK) because a
-- user can belong to at most one account at a time. billing_type
-- distinguishes self-serve (Stripe) accounts from invoiced Enterprise
-- accounts, which draw down prepaid credits for Bulk Upload instead
-- (see debitCredits/ESTIMATED_CENTS_PER_FILE in db.js).
CREATE TABLE IF NOT EXISTS accounts (
  id                        SERIAL PRIMARY KEY,
  plan                      VARCHAR(20) NOT NULL DEFAULT 'individual', -- individual | team | enterprise
  owner_id                  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seat_limit                INT NOT NULL DEFAULT 1,
  status                    VARCHAR(20) NOT NULL DEFAULT 'active',
  stripe_customer_id        VARCHAR(200),
  stripe_subscription_id    VARCHAR(200),
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  billing_type              VARCHAR(20) NOT NULL DEFAULT 'self_serve', -- self_serve | invoiced
  stripe_payment_method_id  VARCHAR(200),
  per_seat_overage_cents    INT,
  custom_price_cents        INT,             -- invoiced accounts only: negotiated flat/custom pricing
  contract_start_date       DATE,
  contract_end_date         DATE,
  billing_contact_email     VARCHAR(200),
  payment_terms             VARCHAR(20),      -- e.g. 'net_30', 'net_60' — invoiced accounts only
  contract_notes            TEXT
);

CREATE INDEX IF NOT EXISTS idx_accounts_owner ON accounts(owner_id);

CREATE TABLE IF NOT EXISTS account_members (
  account_id INT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       VARCHAR(20) NOT NULL DEFAULT 'member', -- member | owner
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, user_id)
);

-- A user can belong to at most one account — enforced here, not just
-- implied by the app.
CREATE UNIQUE INDEX IF NOT EXISTS idx_account_members_one_account_per_user ON account_members(user_id);

-- Teams: a lighter-weight grouping than accounts (org chart / report
-- visibility, not billing). Independent of the accounts/seats system above.
CREATE TABLE IF NOT EXISTS teams (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(120) NOT NULL,
  owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_teams_owner ON teams(owner_id);

CREATE TABLE IF NOT EXISTS team_members (
  team_id  INT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);

-- Peer-to-peer connections (Network tab) — separate from teams/accounts.
-- user_a_id/user_b_id are kept in a canonical order (user_a_id < user_b_id,
-- enforced below) so a pair can only ever have one row regardless of who
-- initiated, and the UNIQUE constraint actually catches duplicates.
CREATE TABLE IF NOT EXISTS connections (
  id           SERIAL PRIMARY KEY,
  user_a_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | accepted
  initiated_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT user_order CHECK (user_a_id < user_b_id),
  CONSTRAINT unique_pair UNIQUE (user_a_id, user_b_id)
);

CREATE INDEX IF NOT EXISTS idx_connections_status  ON connections(status);
CREATE INDEX IF NOT EXISTS idx_connections_user_a  ON connections(user_a_id);
CREATE INDEX IF NOT EXISTS idx_connections_user_b  ON connections(user_b_id);

-- "Talk to Sales" / Enterprise plan inquiries submitted from the app.
CREATE TABLE IF NOT EXISTS enterprise_leads (
  id         SERIAL PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      VARCHAR(200) NOT NULL,
  contacted  BOOLEAN NOT NULL DEFAULT false,
  notes      TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Revoked JWTs, keyed by jti (JWT ID claim). signToken in auth.js issues a
-- jti per token; requireAuth rejects any token whose jti is found here
-- before its natural expiry (e.g. logout, compromised-token response).
-- Tokens issued before this change have no jti and are not checked against
-- this table — they remain valid until their own expiry either way.
-- expires_at is the cleanup boundary: rows past their token's own expiry
-- are safe to prune, since expiry alone would already reject that token.
CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti        TEXT PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- Prepaid credits balance backing debitCredits/addCredits/getCreditsBalance
-- (db.js) — the spend gate bulk.js's POST /bulk checks before submitting a
-- PDF batch to Anthropic ("never advance cost you haven't been paid for").
-- Found missing entirely (2026-07-16) — neither this column nor
-- credit_transactions below existed in schema.sql OR the live dev DB, so
-- the very first real bulk-PDF submission would have thrown a raw SQL error
-- inside debitCredits before ever reaching the (separately known)
-- Anthropic-credit-exhaustion blocker.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS credits_balance_cents BIGINT NOT NULL DEFAULT 0;

-- account_id/bulk_job_id are INTEGER, not UUID — accounts.id and bulk_jobs.id
-- are both SERIAL (see their CREATE TABLE statements above), unlike users.id.
-- bulk_job_id is nullable: addCredits' INSERT (a manual top-up, no bulk job
-- involved) omits it entirely; only debitCredits' INSERT sets it.
CREATE TABLE IF NOT EXISTS credit_transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          INTEGER NOT NULL REFERENCES accounts(id),
  amount_cents        BIGINT NOT NULL,
  reason              TEXT NOT NULL,
  bulk_job_id         INTEGER REFERENCES bulk_jobs(id),
  balance_after_cents BIGINT NOT NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_account_id ON credit_transactions(account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens(expires_at);

-- Usage-based billing for Individual accounts ($19/mo, 5 included uploads/mo,
-- no rollover, overage billed via the existing credits_balance_cents/
-- credit_transactions above). stripe_customer_id/stripe_subscription_id
-- already exist on accounts (added earlier as VARCHAR(200) scaffolding for
-- Team/Enterprise) — reused as-is here, not re-added.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS monthly_uploads_included INT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS monthly_uploads_used INT NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS billing_cycle_reset_at TIMESTAMPTZ;
-- Mirrors Stripe's own subscription status values verbatim (active,
-- past_due, canceled, etc.) — don't invent a separate enum.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS subscription_status TEXT;

-- Terms of Service acceptance record (2026-07-27). A compliance/proof-of-
-- acceptance timestamp, not just a UI gate — POST /auth/signup rejects
-- signup with a 400 unless termsAccepted:true is present in the request
-- body (checked server-side, not just via the frontend checkbox, since
-- someone could call the API directly), then sets this to now(). NULL for
-- any account created before this column existed.
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;
-- Apply before the matching backend/frontend release. No existing user is
-- automatically verified. Does not modify plans, balances or subscriptions.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS verified_email TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS email_verifications (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id);

-- Protect future email-change paths, including direct administrative SQL.
-- Verification and sessions belong to the address at the time of verification.
CREATE OR REPLACE FUNCTION invalidate_email_ownership() RETURNS trigger AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    NEW.verified_email := NULL;
    NEW.email_verified_at := NULL;
    NEW.auth_version := OLD.auth_version + 1;
    UPDATE email_verifications SET used_at = now()
      WHERE user_id = OLD.id AND used_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS users_email_ownership_changed ON users;
CREATE TRIGGER users_email_ownership_changed BEFORE UPDATE OF email ON users
  FOR EACH ROW EXECUTE FUNCTION invalidate_email_ownership();
COMMIT;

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
