import { pool } from "./db";
import type { ServiceRequestMetrics } from "@shared/dashboard-metrics";

// Both dashboards use the same status and event-date definitions. Never filter
// the open backlog by created_at: an old unfulfilled request still needs work.
export async function getServiceRequestMetrics(
  now: Date,
  from: Date | null,
  previousFrom: Date | null = null,
): Promise<ServiceRequestMetrics> {
  const result = await pool.query<Record<string, unknown>>(`
    WITH request_rows AS (
      SELECT *,
        CASE WHEN lower(btrim(fulfillment_status)) IN ('completed', 'cancelled', 'rejected', 'closed')
          THEN lower(btrim(fulfillment_status))
          WHEN completed_at IS NOT NULL THEN 'completed'
          ELSE lower(coalesce(nullif(btrim(fulfillment_stage), ''), fulfillment_status))
        END AS stage
      FROM service_requests
    ), classified AS (
      SELECT *,
        stage NOT IN ('completed', 'cancelled', 'rejected', 'closed') AS is_open,
        stage = 'completed' AND completed_at <= $1
          AND ($2::timestamp IS NULL OR completed_at >= $2) AS completed_in_period
      FROM request_rows
    )
    SELECT
      count(*) FILTER (WHERE is_open)::int AS "open",
      count(*) FILTER (WHERE is_open AND stage IN ('submitted', 'pending approval', 'approved'))::int AS "pending",
      count(*) FILTER (WHERE is_open AND stage IN ('in procurement', 'ready for delivery', 'fulfilling', 'in progress'))::int AS "inProgress",
      count(*) FILTER (WHERE is_open AND fulfillment_due_at <= $1)::int AS "overdue",
      count(*) FILTER (WHERE stage = 'completed')::int AS "completedTotal",
      count(*) FILTER (WHERE completed_in_period)::int AS "completedInPeriod",
      count(*) FILTER (WHERE completed_in_period AND fulfillment_due_at IS NOT NULL)::int AS "slaEligible",
      count(*) FILTER (WHERE completed_in_period AND fulfillment_due_at IS NOT NULL AND completed_at <= fulfillment_due_at)::int AS "slaWithin",
      count(*) FILTER (WHERE completed_in_period AND fulfillment_due_at IS NOT NULL AND completed_at > fulfillment_due_at)::int AS "slaBreached",
      count(*) FILTER (WHERE created_at <= $1 AND ($2::timestamp IS NULL OR created_at >= $2))::int AS "createdInPeriod",
      count(*) FILTER (WHERE created_at >= $3::timestamp AND created_at < $2)::int AS "createdPreviousPeriod",
      count(*) FILTER (WHERE stage = 'submitted')::int AS "submitted",
      count(*) FILTER (WHERE stage = 'pending approval')::int AS "pendingApproval",
      count(*) FILTER (WHERE is_open AND lower(btrim(coalesce(approval_status, ''))) = 'pending')::int AS "approvalPending",
      count(*) FILTER (WHERE stage = 'approved')::int AS "approved",
      count(*) FILTER (WHERE stage IN ('in procurement', 'fulfilling', 'in progress'))::int AS "inProcurement",
      count(*) FILTER (WHERE stage = 'ready for delivery')::int AS "readyForDelivery",
      count(*) FILTER (WHERE stage = 'completed')::int AS "completed",
      count(*) FILTER (WHERE stage = 'rejected')::int AS "rejected",
      count(*) FILTER (WHERE stage = 'cancelled')::int AS "cancelled",
      count(*) FILTER (WHERE stage NOT IN ('submitted', 'pending approval', 'approved', 'in procurement', 'fulfilling', 'in progress', 'ready for delivery', 'completed', 'rejected', 'cancelled'))::int AS "other"
    FROM classified
  `, [now, from, previousFrom]);
  const row = result.rows[0] ?? {};
  const number = (key: string) => Number.isFinite(Number(row[key])) ? Number(row[key]) : 0;
  return {
    open: number("open"), pending: number("pending"), inProgress: number("inProgress"),
    overdue: number("overdue"), completedTotal: number("completedTotal"),
    completedInPeriod: number("completedInPeriod"), createdInPeriod: number("createdInPeriod"),
    createdPreviousPeriod: number("createdPreviousPeriod"), slaEligible: number("slaEligible"),
    slaWithin: number("slaWithin"), slaBreached: number("slaBreached"),
    approvalPending: number("approvalPending"),
    slaCompliance: number("slaEligible") ? Math.round(number("slaWithin") / number("slaEligible") * 100) : null,
    byStatus: Object.fromEntries([
      "submitted", "pendingApproval", "approved", "inProcurement", "readyForDelivery",
      "completed", "rejected", "cancelled", "other",
    ].map(key => [key, number(key)])),
  };
}
