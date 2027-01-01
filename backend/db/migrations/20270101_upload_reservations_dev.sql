-- Development-only prototype. Do not apply to a production database until
-- every capacity consumer and terminal result writer has been migrated.
-- The ledger deliberately survives report deletion; application integration
-- must prevent deleting pending reports and define private metadata retention.
CREATE TABLE IF NOT EXISTS upload_reservations (
  analysis_id UUID PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  user_id UUID NOT NULL,
  request_id UUID NOT NULL,
  ingestion_path TEXT NOT NULL CHECK (ingestion_path IN ('legacy-pdf','uad36-zip')),
  intent_digest TEXT NOT NULL CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
  source TEXT NOT NULL CHECK (source IN ('included','credits')),
  amount_cents BIGINT NOT NULL CHECK (amount_cents >= 0),
  cycle_reset_at TIMESTAMPTZ,
  state TEXT NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','captured','released')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ,
  settlement_outcome TEXT CHECK (settlement_outcome IN ('usable','unusable','terminal_failure')),
  settlement_reason TEXT,
  classifier_version TEXT,
  UNIQUE (account_id,user_id,request_id),
  CHECK ((source='included' AND amount_cents=0 AND cycle_reset_at IS NOT NULL)
      OR (source='credits' AND amount_cents>0 AND cycle_reset_at IS NULL)),
  CHECK ((state='reserved' AND settled_at IS NULL AND settlement_outcome IS NULL AND settlement_reason IS NULL AND classifier_version IS NULL)
      OR (state='captured' AND settled_at IS NOT NULL AND settlement_outcome IS NOT DISTINCT FROM 'usable' AND settlement_reason IS NOT NULL AND classifier_version IS NOT NULL)
      OR (state='released' AND settled_at IS NOT NULL AND settlement_reason IS NOT NULL AND
          ((settlement_outcome IS NOT DISTINCT FROM 'unusable' AND classifier_version IS NOT NULL)
           OR (settlement_outcome IS NOT DISTINCT FROM 'terminal_failure' AND classifier_version IS NULL))))
);
CREATE INDEX IF NOT EXISTS upload_reservations_account_pending
  ON upload_reservations(account_id) WHERE state='reserved';
