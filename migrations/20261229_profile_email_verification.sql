ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email text,
  ADD COLUMN IF NOT EXISTS pending_email text,
  ADD COLUMN IF NOT EXISTS email_verification_token_hash text,
  ADD COLUMN IF NOT EXISTS email_verification_expires_at timestamp;

CREATE UNIQUE INDEX IF NOT EXISTS users_email_normalized_uidx
  ON users (lower(btrim(email)))
  WHERE email IS NOT NULL;
