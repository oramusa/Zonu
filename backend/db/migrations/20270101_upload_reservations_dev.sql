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

-- All legacy result writers (including raw SQL recovery paths) must fail
-- closed for a reserved report. An uncertain queue acknowledgement is not
-- a terminal error: leave the reservation pending until it is reconciled.
-- This trigger is deliberately installed only with the development ledger.
CREATE OR REPLACE FUNCTION guard_reserved_analysis_dev() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  reservation upload_reservations%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM upload_reservations WHERE analysis_id=NEW.id) THEN
      RAISE EXCEPTION 'Reserved analysis identity cannot be reused';
    END IF;
    RETURN NEW;
  END IF;

  SELECT * INTO reservation FROM upload_reservations WHERE analysis_id=OLD.id;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    IF NEW.id IS DISTINCT FROM OLD.id AND EXISTS
       (SELECT 1 FROM upload_reservations WHERE analysis_id=NEW.id) THEN
      RAISE EXCEPTION 'Reserved analysis identity cannot be reused';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF reservation.state='reserved' THEN
      RAISE EXCEPTION 'Pending upload reservation must be reconciled before deletion';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.user_id IS DISTINCT FROM reservation.user_id
     OR NEW.file_name IS DISTINCT FROM OLD.file_name
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Reserved analysis identity is immutable';
  END IF;

  IF reservation.state='reserved' THEN
    IF NEW.status NOT IN ('pending','processing') OR NEW.status IS NULL
       OR NEW.result_json IS NOT NULL OR NEW.quality_score IS NOT NULL
       OR NEW.recommendation IS NOT NULL OR NEW.bias_risk_level IS NOT NULL
       OR NEW.completed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Reserved upload requires atomic settlement before finalization';
    END IF;
    RETURN NEW;
  END IF;

  -- The trusted settlement transaction locks the analysis first, updates
  -- the ledger, then writes this matching terminal result. Once terminal,
  -- only unrelated presentation preferences may change.
  IF OLD.status IN ('done','error') THEN
    IF NEW.status IS DISTINCT FROM OLD.status
       OR NEW.result_json IS DISTINCT FROM OLD.result_json
       OR NEW.quality_score IS DISTINCT FROM OLD.quality_score
       OR NEW.recommendation IS DISTINCT FROM OLD.recommendation
       OR NEW.bias_risk_level IS DISTINCT FROM OLD.bias_risk_level
       OR NEW.error_message IS DISTINCT FROM OLD.error_message
       OR NEW.completed_at IS DISTINCT FROM OLD.completed_at THEN
      RAISE EXCEPTION 'Settled upload result is immutable';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.completed_at IS NULL OR
     (CASE WHEN reservation.settlement_outcome='terminal_failure' THEN
       NEW.status IS DISTINCT FROM 'error' OR NEW.result_json IS NOT NULL
       OR NEW.quality_score IS NOT NULL OR NEW.recommendation IS NOT NULL
       OR NEW.bias_risk_level IS NOT NULL OR NEW.error_message IS NULL
     ELSE
       NEW.status IS DISTINCT FROM 'done' OR NEW.result_json IS NULL
       OR NEW.error_message IS NOT NULL
     END) THEN
    RAISE EXCEPTION 'Analysis finalization does not match upload settlement';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_reserved_analysis_dev ON analyses;
CREATE TRIGGER guard_reserved_analysis_dev BEFORE INSERT OR UPDATE OR DELETE ON analyses
FOR EACH ROW EXECUTE FUNCTION guard_reserved_analysis_dev();
