ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS acknowledgement_method text NOT NULL DEFAULT 'employee_self';

ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS verified_by_user_id varchar REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS verified_by_name text;

ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS on_behalf_of_employee_id varchar REFERENCES employees(id) ON DELETE RESTRICT;

ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS verification_note text;
