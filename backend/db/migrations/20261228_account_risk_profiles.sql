BEGIN;
-- Account-owned internal Form 1004 thresholds. Missing row means Standard.
CREATE TABLE IF NOT EXISTS account_risk_profiles (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  thresholds JSONB NOT NULL CHECK (jsonb_typeof(thresholds) = 'object'),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
COMMIT;
