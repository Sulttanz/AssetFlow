ALTER TABLE cmdb_applications
  ADD COLUMN IF NOT EXISTS rto text,
  ADD COLUMN IF NOT EXISTS rpo text;
