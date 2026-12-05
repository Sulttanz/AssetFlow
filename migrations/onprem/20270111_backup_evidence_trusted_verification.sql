ALTER TABLE backup_evidence_attachments
  ADD COLUMN IF NOT EXISTS integrity_verified_at timestamp;

ALTER TABLE backup_evidence_attachments
  ADD COLUMN IF NOT EXISTS integrity_verified_by varchar REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE backup_evidence_attachments
  ADD COLUMN IF NOT EXISTS integrity_verification_source text;

ALTER TABLE backup_evidence_attachments
  ADD COLUMN IF NOT EXISTS integrity_verification_method text
  CONSTRAINT backup_evidence_attachments_integrity_verification_method_check
  CHECK (
    integrity_verification_method IS NULL OR (
      integrity_verification_method = 'trusted_original' AND
      sha256_digest IS NOT NULL AND
      integrity_verified_at IS NOT NULL AND
      integrity_verification_source IS NOT NULL AND
      length(trim(integrity_verification_source)) >= 3
    )
  );
