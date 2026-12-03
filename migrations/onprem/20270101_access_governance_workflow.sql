ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS grant_type text NOT NULL DEFAULT 'permanent';
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS request_group_id varchar;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS requested_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS requested_at timestamp;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS ticket_reference text;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS approved_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS approved_at timestamp;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS approval_reason text;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS rejected_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS rejected_at timestamp;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS provisioned_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS provisioned_at timestamp;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS provisioning_evidence text;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS sod_override_reason text;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS next_review_at date;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS last_certified_at timestamp;
ALTER TABLE employee_access_rights ADD COLUMN IF NOT EXISTS last_certified_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS employee_access_governance_events (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  access_right_id varchar NOT NULL REFERENCES employee_access_rights(id) ON DELETE RESTRICT,
  employee_id varchar NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  event_type text NOT NULL CONSTRAINT employee_access_governance_event_type_check
    CHECK (event_type IN ('Requested', 'Approved', 'Rejected', 'Provisioned', 'Renewed', 'Revoked', 'Certified', 'Expired', 'Activated')),
  actor_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  actor_snapshot text NOT NULL,
  reason text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_access_governance_events_right_idx
  ON employee_access_governance_events (access_right_id, occurred_at);
CREATE INDEX IF NOT EXISTS employee_access_governance_events_employee_idx
  ON employee_access_governance_events (employee_id, occurred_at);

CREATE OR REPLACE FUNCTION employee_access_governance_events_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Access governance events are append-only';
END;
$$;

DO $access_events$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'employee_access_governance_events_immutable'
      AND tgrelid = 'employee_access_governance_events'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER employee_access_governance_events_immutable
      BEFORE UPDATE OR DELETE ON employee_access_governance_events
      FOR EACH ROW EXECUTE FUNCTION employee_access_governance_events_guard();
  END IF;
END;
$access_events$;

CREATE TABLE IF NOT EXISTS employee_access_sod_rules (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  tier_a text NOT NULL,
  tier_b text NOT NULL,
  description text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  updated_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT employee_access_sod_rule_tiers_check CHECK (tier_a < tier_b)
);
CREATE UNIQUE INDEX IF NOT EXISTS employee_access_sod_rule_pair_uidx
  ON employee_access_sod_rules (tier_a, tier_b);
CREATE INDEX IF NOT EXISTS employee_access_sod_rule_active_idx
  ON employee_access_sod_rules (is_active);
