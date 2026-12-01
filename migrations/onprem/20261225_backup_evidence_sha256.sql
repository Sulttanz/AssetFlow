ALTER TABLE backup_evidence_attachments
  ADD COLUMN IF NOT EXISTS sha256_digest text
  CONSTRAINT backup_evidence_attachments_sha256_check
  CHECK (sha256_digest IS NULL OR sha256_digest ~ '^[a-f0-9]{64}$');
