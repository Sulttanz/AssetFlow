import { pool } from "./db";

export async function getIncidentMetrics(now: Date, from: Date | null, previousFrom: Date | null = null) {
  const result = await pool.query<Record<string, number | string | null>>(`
    WITH incident_rows AS (
      SELECT *,
        lower(status) NOT IN ('resolved', 'closed', 'cancelled') AS is_open,
        resolved_at <= $1 AND ($3::timestamp IS NULL OR resolved_at >= $3) AS resolved_in_period
      FROM incidents
    )
    SELECT
      count(*) FILTER (WHERE is_open)::int AS "open",
      count(*) FILTER (WHERE is_open AND resolve_due_at <= $1)::int AS "overdue",
      count(*) FILTER (WHERE is_open AND resolve_due_at > $1 AND resolve_due_at <= $2)::int AS "dueSoon",
      count(*) FILTER (WHERE resolved_in_period)::int AS "resolvedInPeriod",
      count(*) FILTER (WHERE created_at <= $1 AND ($3::timestamp IS NULL OR created_at >= $3))::int AS "createdInPeriod",
      count(*) FILTER (WHERE created_at >= $4::timestamp AND created_at < $3)::int AS "createdPreviousPeriod",
      avg(extract(epoch FROM (resolved_at - created_at)) / 3600.0)
        FILTER (WHERE resolved_in_period AND resolved_at >= created_at) AS "avgResolutionHours",
      count(*) FILTER (WHERE resolved_in_period AND resolve_due_at IS NOT NULL)::int AS "slaEligible",
      count(*) FILTER (WHERE resolved_in_period AND resolve_due_at IS NOT NULL AND resolved_at <= resolve_due_at)::int AS "slaWithin",
      count(*) FILTER (WHERE resolved_in_period AND resolve_due_at IS NOT NULL AND resolved_at > resolve_due_at)::int AS "slaBreached",
      count(*) FILTER (WHERE is_open AND upper(priority) IN ('P1', 'CRITICAL', 'URGENT'))::int AS "priorityP1",
      count(*) FILTER (WHERE is_open AND upper(priority) IN ('P2', 'HIGH'))::int AS "priorityP2",
      count(*) FILTER (WHERE is_open AND upper(priority) IN ('P3', 'MEDIUM'))::int AS "priorityP3",
      count(*) FILTER (WHERE is_open AND upper(priority) IN ('P4', 'LOW'))::int AS "priorityP4",
      count(*) FILTER (WHERE is_open AND upper(coalesce(priority, '')) NOT IN ('P1', 'P2', 'P3', 'P4', 'CRITICAL', 'URGENT', 'HIGH', 'MEDIUM', 'LOW'))::int AS "priorityOther"
    FROM incident_rows
  `, [now, new Date(now.getTime() + 4 * 60 * 60 * 1000), from, previousFrom]);
  return result.rows[0] ?? {};
}
