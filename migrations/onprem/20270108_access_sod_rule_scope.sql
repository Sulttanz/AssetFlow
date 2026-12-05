-- Additive: optional SoD rule scope. Existing rules keep their current global behavior.
ALTER TABLE employee_access_sod_rules
  ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'global';
