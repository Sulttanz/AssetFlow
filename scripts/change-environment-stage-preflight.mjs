export const DUPLICATE_CHANGE_ENVIRONMENT_STAGES =
  "DUPLICATE_CHANGE_ENVIRONMENT_STAGES";

/**
 * Hold stage writes while checking legacy history so no duplicate can appear
 * between the diagnostic query and the unique-index migration.
 */
export async function assertNoDuplicateChangeEnvironmentStages(client) {
  await client.query("LOCK TABLE change_environment_stages IN SHARE MODE");
  const { rows = [] } = await client.query(`
    SELECT stages.change_id::text AS change_id,
      to_jsonb(changes)->>'change_number' AS change_number,
      stages.environment::text AS environment,
      array_agg(stages.id::text ORDER BY stages.created_at, stages.id) AS stage_ids
    FROM change_environment_stages AS stages
    LEFT JOIN changes ON changes.id = stages.change_id
    GROUP BY stages.change_id, to_jsonb(changes)->>'change_number', stages.environment
    HAVING COUNT(*) > 1
    ORDER BY change_number NULLS LAST, stages.change_id, stages.environment
  `);

  if (!rows.length) return;

  const conflicts = rows.map((row) =>
    `- change number ${row.change_number ?? "<unknown>"} (change ID ${row.change_id}), ` +
    `environment ${row.environment}: stage IDs ${row.stage_ids.join(", ")}`,
  );
  const error = new Error(
    "Cannot apply migration 20261231_change_environment_stage_uniqueness.sql because " +
    "duplicate change/environment stages were found:\n" +
    `${conflicts.join("\n")}\n` +
    "No rows were changed. Preserve the history, explicitly reconcile each listed group, " +
    "then rerun the upgrade.",
  );
  Object.assign(error, { code: DUPLICATE_CHANGE_ENVIRONMENT_STAGES });
  throw error;
}
