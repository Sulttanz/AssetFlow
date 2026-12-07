ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS offboarding_started_at timestamp,
  ADD COLUMN IF NOT EXISTS offboarding_completed_at timestamp,
  ADD COLUMN IF NOT EXISTS archived_at timestamp,
  ADD COLUMN IF NOT EXISTS archive_reason text,
  ADD COLUMN IF NOT EXISTS reactivated_at timestamp;

CREATE TABLE IF NOT EXISTS employee_offboarding_cases (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id varchar NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'force_archived')),
  started_at timestamp NOT NULL DEFAULT now(),
  started_by varchar REFERENCES users(id) ON DELETE SET NULL,
  completed_at timestamp,
  completed_by varchar REFERENCES users(id) ON DELETE SET NULL,
  reason text
);

CREATE INDEX IF NOT EXISTS employee_offboarding_case_employee_idx
  ON employee_offboarding_cases (employee_id, started_at);
CREATE UNIQUE INDEX IF NOT EXISTS employee_offboarding_case_active_uidx
  ON employee_offboarding_cases (employee_id)
  WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS employee_offboarding_checklist_items (
  id varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id varchar NOT NULL REFERENCES employee_offboarding_cases(id) ON DELETE RESTRICT,
  item_key text NOT NULL
    CHECK (item_key IN ('directory_account_disabled', 'email_data_backup_verified')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified')),
  note text,
  verified_by varchar REFERENCES users(id) ON DELETE SET NULL,
  verified_at timestamp,
  updated_at timestamp NOT NULL DEFAULT now(),
  UNIQUE (case_id, item_key)
);

CREATE INDEX IF NOT EXISTS employee_offboarding_checklist_case_idx
  ON employee_offboarding_checklist_items (case_id, status);
