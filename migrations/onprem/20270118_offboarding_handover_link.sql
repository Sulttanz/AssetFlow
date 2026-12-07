ALTER TABLE asset_handovers
  ADD COLUMN IF NOT EXISTS offboarding_case_id varchar
    REFERENCES employee_offboarding_cases(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS asset_handovers_offboarding_case_idx
  ON asset_handovers (offboarding_case_id)
  WHERE offboarding_case_id IS NOT NULL;
