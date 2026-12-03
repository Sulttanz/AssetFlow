ALTER TABLE cmdb_applications
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS application_url text,
  ADD COLUMN IF NOT EXISTS authentication_method text,
  ADD COLUMN IF NOT EXISTS data_classification text,
  ADD COLUMN IF NOT EXISTS criticality_rationale text;
