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
