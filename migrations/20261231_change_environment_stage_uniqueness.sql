-- One stage per environment; retries retain their history in the same row.
-- Deliberately do not delete or merge historical stages: their notes, evidence,
-- assignments and attempts may differ. Fail with every conflicting change and
-- stage ID so an operator can reconcile history explicitly without data loss.
DO $change_environment_stage_preflight$
DECLARE
  duplicate_details text;
BEGIN
  SELECT string_agg(
    format(
      '- change number %s (change ID %s), environment %s: stage IDs %s',
      COALESCE(duplicates.change_number, '<unknown>'),
      duplicates.change_id,
      duplicates.environment,
      array_to_string(duplicates.stage_ids, ', ')
    ),
    E'\n' ORDER BY duplicates.change_number NULLS LAST, duplicates.change_id, duplicates.environment
  )
  INTO duplicate_details
  FROM (
    SELECT stages.change_id::text AS change_id,
      to_jsonb(changes)->>'change_number' AS change_number,
      stages.environment::text AS environment,
      array_agg(stages.id::text ORDER BY stages.created_at, stages.id) AS stage_ids
    FROM change_environment_stages AS stages
    LEFT JOIN changes ON changes.id = stages.change_id
    GROUP BY stages.change_id, to_jsonb(changes)->>'change_number', stages.environment
    HAVING COUNT(*) > 1
  ) AS duplicates;

  IF duplicate_details IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot apply migration 20261231_change_environment_stage_uniqueness.sql because duplicate change/environment stages were found:%',
      E'\n' || duplicate_details
      USING HINT = 'No rows were changed. Preserve the history, explicitly reconcile each listed group, then rerun the upgrade.';
  END IF;
END;
$change_environment_stage_preflight$;

CREATE UNIQUE INDEX IF NOT EXISTS change_environment_stages_change_environment_unique
  ON change_environment_stages (change_id, environment);
