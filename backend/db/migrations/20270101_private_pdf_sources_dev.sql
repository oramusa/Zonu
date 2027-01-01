-- Experimental source ledger: apply only to an isolated development database.
-- Separate from analyses so History deletion cannot silently erase a
-- source-location record. No source bytes or user-supplied file names.
CREATE TABLE IF NOT EXISTS private_pdf_sources (
  analysis_id UUID PRIMARY KEY,
  owner_id UUID NOT NULL,
  source_ref UUID NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ready_at TIMESTAMPTZ,
  removed_at TIMESTAMPTZ
);

-- Durable expiry authorization prevents reopening even if Redis replays
-- an older payload after the reference's terminal failure was claimed.
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS expiry_claimed_at TIMESTAMPTZ;

-- Incomplete reservations cannot be reopened after an abandonment claim.
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS staging_abandoned_at TIMESTAMPTZ;

-- A new reference upload records its original, validated submission
-- context before readiness. The token is never reused; old rows have
-- no intent and must not be guessed/replayed. Clear the context when
-- the exact queue job or a worker acknowledges it.
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS submission_token UUID;
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS submission_context JSONB;
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS submission_started_at TIMESTAMPTZ;
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS submission_confirmed_at TIMESTAMPTZ;
ALTER TABLE private_pdf_sources ADD COLUMN IF NOT EXISTS submission_context_digest TEXT;
