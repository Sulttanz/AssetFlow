-- One stage per environment; retries retain their history in the same row.
-- Deliberately do not delete or merge historical stages: their notes, evidence,
-- assignments and attempts may differ. PostgreSQL refuses this migration with
-- a unique violation (and the conflicting pair) if duplicates exist, leaving
-- all history untouched for explicit operator reconciliation before retrying.
-- Preflight:
-- SELECT change_id, environment, array_agg(id ORDER BY created_at, id) AS stage_ids
-- FROM change_environment_stages
-- GROUP BY change_id, environment HAVING count(*) > 1;
CREATE UNIQUE INDEX IF NOT EXISTS change_environment_stages_change_environment_unique
  ON change_environment_stages (change_id, environment);
