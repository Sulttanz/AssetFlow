ALTER TABLE cmdb_applications
  ADD COLUMN IF NOT EXISTS additional_technical_owner_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS access_review_cadence text NOT NULL DEFAULT 'quarterly';

ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS additional_technical_owner_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS access_review_cadence text NOT NULL DEFAULT 'quarterly';

CREATE INDEX IF NOT EXISTS employee_access_rights_review_idx
  ON employee_access_rights (next_review_at, status);
