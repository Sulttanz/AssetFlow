-- Preserve audit entries while allowing the referenced account to be deleted.
ALTER TABLE IF EXISTS audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_user_id_users_id_fk;

ALTER TABLE IF EXISTS audit_logs
  ADD CONSTRAINT audit_logs_user_id_users_id_fk
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
