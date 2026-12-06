-- Preserve a readable actor label independently of the nullable user reference.
ALTER TABLE audit_logs
  ADD COLUMN IF NOT EXISTS actor_name text;

CREATE OR REPLACE FUNCTION audit_logs_snapshot_actor_name()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    UPDATE audit_logs
    SET actor_name = COALESCE(
      NULLIF(BTRIM(CONCAT_WS(' ', NULLIF(BTRIM(OLD.first_name), ''), NULLIF(BTRIM(OLD.last_name), ''))), ''),
      NULLIF(BTRIM(OLD.username), '')
    )
    WHERE user_id = OLD.id AND actor_name IS NULL;
    RETURN OLD;
  END IF;

  IF NEW.actor_name IS NULL AND NEW.user_id IS NOT NULL THEN
    SELECT COALESCE(
      NULLIF(BTRIM(CONCAT_WS(' ', NULLIF(BTRIM(first_name), ''), NULLIF(BTRIM(last_name), ''))), ''),
      NULLIF(BTRIM(username), '')
    )
    INTO NEW.actor_name
    FROM users
    WHERE id = NEW.user_id;
  END IF;
  RETURN NEW;
END;
$$;

DO $audit_log_actor_name_snapshot$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_logs_actor_name_snapshot'
      AND tgrelid = 'audit_logs'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER audit_logs_actor_name_snapshot
    BEFORE INSERT ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit_logs_snapshot_actor_name();
  END IF;
END;
$audit_log_actor_name_snapshot$;

DO $users_audit_actor_name_snapshot$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'users_audit_actor_name_snapshot'
      AND tgrelid = 'users'::regclass
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER users_audit_actor_name_snapshot
    BEFORE DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION audit_logs_snapshot_actor_name();
  END IF;
END;
$users_audit_actor_name_snapshot$;
