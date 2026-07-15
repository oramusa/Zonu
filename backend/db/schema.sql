-- Run this once against your Postgres instance to set up tables.
-- Example: psql $DATABASE_URL -f db/schema.sql

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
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
  completed_at    TIMESTAMPTZ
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