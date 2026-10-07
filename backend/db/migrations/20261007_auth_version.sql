-- Apply before deploying the authentication changes. Existing accounts and
-- tokens start at version 0; a password reset increments the account version.
BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_version INTEGER NOT NULL DEFAULT 0;
COMMIT;
