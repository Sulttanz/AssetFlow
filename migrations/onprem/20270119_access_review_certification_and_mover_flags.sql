ALTER TABLE employee_access_rights
  ADD COLUMN IF NOT EXISTS review_due_reason text;

ALTER TABLE cmdb_applications
  ADD COLUMN IF NOT EXISTS backup_reviewer_employee_ids jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE servers
  ADD COLUMN IF NOT EXISTS backup_reviewer_employee_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
