import { pool } from "./db";
import type { DashboardAction, DashboardActivity, DashboardDomainMetrics } from "@shared/dashboard-metrics";

export interface DashboardModuleScope {
  assets: boolean;
  cmdb: boolean;
  itsm: boolean;
  projects: boolean;
  risk: boolean;
}

type DbRow = Record<string, unknown>;

function number(row: DbRow | undefined, key: string): number {
  const value = Number(row?.[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

function uniqueBy<T>(items: T[], keyOf: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const emptyMetrics: DashboardDomainMetrics = {
  assets: { total: 0, inService: 0, assigned: 0, available: 0, inMaintenance: 0, utilizationRate: null },
  employees: { total: 0, active: 0, offboarding: 0, archived: 0, pendingOffboarding: 0, completedOffboarding: 0, offboardingEligible: 0, offboardingCompletionRate: null },
  cmdb: { servers: 0, onlineServers: 0, offlineServers: 0, availabilityRate: null, activeApplications: 0, criticalApplications: 0 },
  vendors: { total: 0, active: 0, reviewsDue: 0, certifications: 0, currentCertifications: 0, certificationCurrencyRate: null },
  financial: { budget: 0, spend: 0, budgetUtilizationRate: null, currencyCode: "SAR", overdueInvoices: 0, pendingPurchaseOrders: 0 },
  operations: { scheduledMaintenance: 0, dueMaintenance: 0, overdueMaintenance: 0, completedInPeriod: 0, completedPreviousPeriod: 0, onTimeInPeriod: 0, onTimeRate: null, scheduledCompletedInPeriod: 0 },
  projects: { total: 0, active: 0, delayed: 0, tasks: 0, completedTasks: 0, overdueTasks: 0, taskCompletionRate: null, budget: 0, spend: 0, budgetUtilizationRate: null },
  risk: { total: 0, open: 0, highExposure: 0, overdueReviews: 0, mitigationActions: 0, completedMitigations: 0, mitigationCompletionRate: null, reviewsInPeriod: 0, reviewsPreviousPeriod: 0 },
};

const activityRoutes: Record<string, string> = {
  assets: "/assets", assignments: "/assignments", employees: "/employees",
  employee_offboarding_clearances: "/employees", vendors: "/vendors",
  vendor_certifications: "/vendors", purchase_orders: "/finance/purchase-orders",
  purchase_invoices: "/finance/purchase-invoices", budgets: "/finance/budgets",
  maintenance_records: "/maintenance", maintenance_schedules: "/maintenance",
  servers: "/servers", cmdb_applications: "/applications", configuration_documents: "/servers",
  incidents: "/incidents/tracker", service_requests: "/service-requests/tracker",
  changes: "/changes", change_approvals: "/changes", problems: "/problems",
  projects: "/projects", project_tasks: "/projects",
  risk_register: "/risks", risk_mitigation_actions: "/risks", risk_review_history: "/risks",
};

type ActivityRow = Omit<DashboardActivity, "href" | "groupCount">;

export function groupDashboardActivityRows(
  rows: ActivityRow[],
  windowMs = 5 * 60_000,
  limit = 12,
): DashboardActivity[] {
  const grouped: Array<DashboardActivity & { groupOldestAt?: number }> = [];
  const newestGroupByRecord = new Map<string, DashboardActivity & { groupOldestAt?: number }>();
  for (const row of uniqueBy(rows, item => item.id)) {
    const activityRow: DashboardActivity = {
      ...row,
      recordName: String(row.recordName ?? "").trim() || String(row.recordId ?? "").trim() || row.tableName,
      href: activityRoutes[row.tableName] ?? "/dashboard",
      groupCount: 1,
    };
    const key = row.recordId ? `${row.tableName}:${row.recordId}` : "";
    const previous = key ? newestGroupByRecord.get(key) : undefined;
    const timestamp = new Date(row.timestamp).getTime();
    const oldest = previous ? new Date(previous.timestamp).getTime() : Number.NaN;
    if (row.action.toUpperCase() === "UPDATE" && previous &&
        previous.action.toUpperCase() === "UPDATE" && Number.isFinite(timestamp) &&
        Number.isFinite(oldest) && oldest - timestamp <= windowMs) {
      previous.groupCount = (previous.groupCount ?? 1) + 1;
      previous.groupOldestAt = timestamp;
      continue;
    }
    const groupedRow = Object.assign(activityRow, { groupOldestAt: timestamp });
    grouped.push(groupedRow);
    if (key) newestGroupByRecord.set(key, groupedRow);
  }
  return grouped.slice(0, limit).map(({ groupOldestAt: _ignored, ...row }) => row);
}

const recentActivityTables: Record<keyof DashboardModuleScope, string[]> = {
  assets: ["assets", "assignments", "employees", "employee_offboarding_clearances", "vendors", "vendor_certifications", "purchase_orders", "purchase_invoices", "budgets", "maintenance_records", "maintenance_schedules"],
  cmdb: ["servers", "cmdb_applications", "configuration_documents"],
  itsm: ["incidents", "service_requests", "changes", "change_approvals", "problems"],
  projects: ["projects", "project_tasks"],
  risk: ["risk_register", "risk_mitigation_actions", "risk_review_history"],
};

async function queryOne(sql: string, values: unknown[] = []): Promise<DbRow> {
  const result = await pool.query<DbRow>(sql, values);
  return result.rows[0] ?? {};
}

export async function getDashboardDomainData(
  scope: DashboardModuleScope,
  now: Date,
  reportingFrom: Date | null,
  previousFrom: Date | null,
  includeOperationalData = true,
): Promise<{ metrics: DashboardDomainMetrics; actions: DashboardAction[]; activity: DashboardActivity[] }> {
  const metrics: DashboardDomainMetrics = structuredClone(emptyMetrics);
  const [assetRow, cmdbRow, projectRow, riskRow] = await Promise.all([
    scope.assets ? queryOne(`
      SELECT
        (SELECT count(*)::int FROM assets) AS asset_total,
        (SELECT count(*)::int FROM assets WHERE lower(btrim(status)) NOT IN ('retired', 'disposed', 'lost', 'lost / missing', 'inactive')) AS assets_in_service,
        (SELECT count(*)::int FROM assets WHERE lower(btrim(status)) NOT IN ('retired', 'disposed', 'lost', 'lost / missing', 'inactive') AND lower(btrim(status)) = 'assigned') AS assets_assigned,
        (SELECT count(*)::int FROM assets WHERE lower(btrim(status)) IN ('available', 'in store')) AS assets_available,
        (SELECT count(*)::int FROM assets WHERE lower(btrim(status)) IN ('maintenance', 'in maintenance')) AS assets_in_maintenance,
        (SELECT count(*)::int FROM employees) AS employee_total,
        (SELECT count(*)::int FROM employees WHERE lower(btrim(status)) = 'active'
          AND (offboarded_date IS NULL OR reactivated_at IS NOT NULL)) AS employee_active,
        (SELECT count(*)::int FROM employees WHERE lower(btrim(status)) = 'offboarding') AS employee_offboarding,
        (SELECT count(*)::int FROM employees WHERE lower(btrim(status)) IN ('archived', 'disabled', 'offboarded', 'inactive', 'deleted', 'terminated')) AS employee_archived,
        (SELECT count(*)::int FROM employees e WHERE lower(btrim(e.status)) = 'offboarding'
          OR (lower(btrim(e.status)) IN ('archived', 'disabled', 'offboarded', 'inactive', 'deleted', 'terminated')
          AND ((SELECT count(DISTINCT c.clearance_type) FROM employee_offboarding_clearances c
            WHERE c.employee_id = e.id AND c.offboarding_date = e.offboarded_date
              AND c.status IN ('verified', 'waived')
              AND c.clearance_type IN ('physical_asset_return', 'credential_vpn_revocation', 'license_reallocation')) < 3
            OR EXISTS (SELECT 1 FROM employee_offboarding_cases oc
              WHERE oc.employee_id = e.id AND oc.status = 'force_archived'
                AND NOT EXISTS (SELECT 1 FROM employee_offboarding_cases completed
                  WHERE completed.employee_id = e.id AND completed.status = 'completed'
                    AND completed.completed_at > oc.completed_at))))) AS pending_offboarding,
        (SELECT count(*)::int FROM employees e WHERE lower(btrim(e.status)) IN ('offboarding', 'archived', 'disabled', 'offboarded', 'inactive', 'deleted', 'terminated')) AS offboarding_eligible,
        (SELECT count(*)::int FROM employees e
          WHERE lower(btrim(e.status)) IN ('archived', 'disabled', 'offboarded', 'inactive', 'deleted', 'terminated')
          AND (e.offboarding_completed_at IS NOT NULL
          OR (e.offboarded_date IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM employee_offboarding_cases oc
            WHERE oc.employee_id = e.id AND oc.status = 'force_archived'
              AND NOT EXISTS (SELECT 1 FROM employee_offboarding_cases completed
                WHERE completed.employee_id = e.id AND completed.status = 'completed'
                  AND completed.completed_at > oc.completed_at))
          AND (SELECT count(DISTINCT c.clearance_type) FROM employee_offboarding_clearances c
            WHERE c.employee_id = e.id AND c.offboarding_date = e.offboarded_date
              AND c.status IN ('verified', 'waived')
              AND c.clearance_type IN ('physical_asset_return', 'credential_vpn_revocation', 'license_reallocation')) >= 3))) AS completed_offboarding,
        (SELECT count(*)::int FROM vendors) AS vendor_total,
        (SELECT count(*)::int FROM vendors WHERE lower(coalesce(status, 'active')) = 'active' AND lower(coalesce(is_active, 'true')) <> 'false') AS vendor_active,
        (SELECT count(*)::int FROM vendors WHERE next_review_date <= $1::date + 30 AND next_review_date IS NOT NULL
          AND lower(coalesce(status, 'active')) = 'active' AND lower(coalesce(is_active, 'true')) <> 'false') AS vendor_reviews_due,
        (SELECT count(*)::int FROM vendor_certifications) AS certifications,
        (SELECT count(*)::int FROM vendor_certifications WHERE expiry_date >= $1::date) AS current_certifications,
        (SELECT coalesce(sum(budget_amount), 0)::float8 FROM budgets WHERE fiscal_year = extract(year FROM $1::date)::int) AS current_budget,
        (SELECT coalesce(sum(coalesce(spent_amount, 0)), 0)::float8 FROM budgets WHERE fiscal_year = extract(year FROM $1::date)::int) AS current_spend,
        (SELECT currency_code FROM finance_tax_settings ORDER BY id LIMIT 1) AS currency_code,
        (SELECT count(*)::int FROM purchase_invoices WHERE due_date < $1::date
          AND lower(payment_status) <> 'paid' AND lower(status) NOT IN ('void', 'rejected')) AS overdue_invoices,
        (SELECT count(*)::int FROM purchase_orders WHERE lower(status) = 'pending') AS pending_purchase_orders,
        (SELECT count(*)::int FROM maintenance_schedules WHERE lower(coalesce(is_active, 'true')) = 'true') AS scheduled_maintenance,
        (SELECT count(*)::int FROM maintenance_schedules WHERE lower(coalesce(is_active, 'true')) = 'true'
          AND next_due <= $1::date + 30) AS due_maintenance,
        (SELECT count(*)::int FROM maintenance_schedules WHERE lower(coalesce(is_active, 'true')) = 'true'
          AND next_due < $1::date) AS overdue_maintenance,
        (SELECT count(*)::int FROM maintenance_records WHERE maintenance_date <= $1::date
          AND ($2::date IS NULL OR maintenance_date >= $2::date)) AS maintenance_completed_period,
        (SELECT count(*)::int FROM maintenance_records WHERE $2::date IS NOT NULL AND $3::date IS NOT NULL
          AND maintenance_date >= $3::date AND maintenance_date < $2::date) AS maintenance_completed_previous,
        (SELECT count(*)::int FROM maintenance_records WHERE scheduled_date IS NOT NULL
          AND maintenance_date <= $1::date AND ($2::date IS NULL OR maintenance_date >= $2::date)) AS maintenance_scheduled_completed,
        (SELECT count(*)::int FROM maintenance_records WHERE scheduled_date IS NOT NULL
          AND maintenance_date <= $1::date AND ($2::date IS NULL OR maintenance_date >= $2::date)
          AND maintenance_date <= scheduled_date) AS maintenance_on_time
    `, [now, reportingFrom, previousFrom]) : Promise.resolve(undefined),
    scope.cmdb ? queryOne(`
      SELECT
        (SELECT count(*)::int FROM servers) AS servers,
        (SELECT count(*)::int FROM servers WHERE lower(status) = 'online') AS online_servers,
        (SELECT count(*)::int FROM servers WHERE lower(status) = 'offline') AS offline_servers,
        (SELECT count(*)::int FROM cmdb_applications WHERE lower(status) = 'active') AS active_applications,
        (SELECT count(*)::int FROM cmdb_applications WHERE lower(status) = 'active'
          AND upper(coalesce(criticality_rating, '')) IN ('P1', 'P2')) AS critical_applications
    `) : Promise.resolve(undefined),
    scope.projects ? queryOne(`
      SELECT
        (SELECT count(*)::int FROM projects) AS total_projects,
        (SELECT count(*)::int FROM projects WHERE is_active = true AND lower(status) = 'active') AS active_projects,
        (SELECT count(*)::int FROM projects WHERE is_active = true AND (lower(health_status) = 'delayed'
          OR (target_end_date < $1 AND lower(status) NOT IN ('completed', 'cancelled')))) AS delayed_projects,
        (SELECT count(*)::int FROM project_tasks t INNER JOIN projects p ON p.id = t.project_id
          WHERE p.is_active = true) AS tasks,
        (SELECT count(*)::int FROM project_tasks t INNER JOIN projects p ON p.id = t.project_id
          WHERE p.is_active = true AND lower(t.status) = 'done') AS completed_tasks,
        (SELECT count(*)::int FROM project_tasks t INNER JOIN projects p ON p.id = t.project_id
          WHERE p.is_active = true AND t.due_date < $1 AND lower(t.status) <> 'done') AS overdue_tasks,
        (SELECT coalesce(sum(budget), 0)::float8 FROM projects WHERE is_active = true) AS project_budget,
        (SELECT coalesce(sum(actual_spend), 0)::float8 FROM projects WHERE is_active = true) AS project_spend
    `, [now]) : Promise.resolve(undefined),
    scope.risk ? queryOne(`
      SELECT
        (SELECT count(*)::int FROM risk_register) AS total_risks,
        (SELECT count(*)::int FROM risk_register WHERE lower(status) NOT IN ('closed', 'retired', 'resolved')) AS open_risks,
        (SELECT count(*)::int FROM risk_register WHERE lower(status) NOT IN ('closed', 'retired', 'resolved')
          AND risk_score >= 15) AS high_exposure,
        (SELECT count(*)::int FROM risk_register WHERE next_review_date < ($1::timestamp)::date
          AND lower(status) NOT IN ('closed', 'retired', 'resolved')) AS overdue_reviews,
        (SELECT count(*)::int FROM risk_mitigation_actions) AS mitigation_actions,
        (SELECT count(*)::int FROM risk_mitigation_actions WHERE lower(status) = 'completed') AS completed_mitigations,
        (SELECT count(*)::int FROM risk_review_history WHERE ($2::timestamp IS NULL OR created_at >= $2::timestamp) AND created_at <= $1::timestamp) AS reviews_period,
        (SELECT count(*)::int FROM risk_review_history WHERE created_at >= $3 AND created_at < $2) AS reviews_previous
    `, [now, reportingFrom, previousFrom]) : Promise.resolve(undefined),
  ]);

  if (assetRow) {
    const assetsInService = number(assetRow, "assets_in_service");
    metrics.assets = {
      total: number(assetRow, "asset_total"), inService: assetsInService,
      assigned: number(assetRow, "assets_assigned"), available: number(assetRow, "assets_available"),
      inMaintenance: number(assetRow, "assets_in_maintenance"),
      utilizationRate: rate(number(assetRow, "assets_assigned"), assetsInService),
    };
    const offboardingEligible = number(assetRow, "offboarding_eligible");
    const certifications = number(assetRow, "certifications");
    const maintenanceCompleted = number(assetRow, "maintenance_completed_period");
    metrics.employees = {
      total: number(assetRow, "employee_total"), active: number(assetRow, "employee_active"),
      offboarding: number(assetRow, "employee_offboarding"), archived: number(assetRow, "employee_archived"),
      pendingOffboarding: number(assetRow, "pending_offboarding"), completedOffboarding: number(assetRow, "completed_offboarding"),
      offboardingEligible, offboardingCompletionRate: rate(number(assetRow, "completed_offboarding"), offboardingEligible),
    };
    metrics.vendors = {
      total: number(assetRow, "vendor_total"), active: number(assetRow, "vendor_active"),
      reviewsDue: number(assetRow, "vendor_reviews_due"), certifications,
      currentCertifications: number(assetRow, "current_certifications"),
      certificationCurrencyRate: rate(number(assetRow, "current_certifications"), certifications),
    };
    const budget = number(assetRow, "current_budget");
    const spend = number(assetRow, "current_spend");
    metrics.financial = {
      budget, spend, budgetUtilizationRate: rate(spend, budget),
      currencyCode: String(assetRow.currency_code ?? "SAR").toUpperCase(),
      overdueInvoices: number(assetRow, "overdue_invoices"), pendingPurchaseOrders: number(assetRow, "pending_purchase_orders"),
    };
    metrics.operations = {
      scheduledMaintenance: number(assetRow, "scheduled_maintenance"),
      dueMaintenance: number(assetRow, "due_maintenance"), overdueMaintenance: number(assetRow, "overdue_maintenance"),
      completedInPeriod: maintenanceCompleted, completedPreviousPeriod: number(assetRow, "maintenance_completed_previous"),
      onTimeInPeriod: number(assetRow, "maintenance_on_time"),
      scheduledCompletedInPeriod: number(assetRow, "maintenance_scheduled_completed"),
      onTimeRate: rate(number(assetRow, "maintenance_on_time"), number(assetRow, "maintenance_scheduled_completed")),
    };
  }
  if (cmdbRow) {
    const servers = number(cmdbRow, "servers");
    metrics.cmdb = {
      servers, onlineServers: number(cmdbRow, "online_servers"), offlineServers: number(cmdbRow, "offline_servers"),
      availabilityRate: rate(number(cmdbRow, "online_servers"), servers),
      activeApplications: number(cmdbRow, "active_applications"), criticalApplications: number(cmdbRow, "critical_applications"),
    };
  }
  if (projectRow) {
    const tasks = number(projectRow, "tasks");
    const budget = number(projectRow, "project_budget");
    const spend = number(projectRow, "project_spend");
    metrics.projects = {
      total: number(projectRow, "total_projects"), active: number(projectRow, "active_projects"),
      delayed: number(projectRow, "delayed_projects"), tasks, completedTasks: number(projectRow, "completed_tasks"),
      overdueTasks: number(projectRow, "overdue_tasks"), taskCompletionRate: rate(number(projectRow, "completed_tasks"), tasks),
      budget, spend, budgetUtilizationRate: rate(spend, budget),
    };
  }
  if (riskRow) {
    const actions = number(riskRow, "mitigation_actions");
    metrics.risk = {
      total: number(riskRow, "total_risks"), open: number(riskRow, "open_risks"),
      highExposure: number(riskRow, "high_exposure"), overdueReviews: number(riskRow, "overdue_reviews"),
      mitigationActions: actions, completedMitigations: number(riskRow, "completed_mitigations"),
      mitigationCompletionRate: rate(number(riskRow, "completed_mitigations"), actions),
      reviewsInPeriod: number(riskRow, "reviews_period"), reviewsPreviousPeriod: number(riskRow, "reviews_previous"),
    };
  }

  const actionQueries: Array<{ enabled: boolean; sql: string }> = [
    { enabled: scope.cmdb, sql: `SELECT id, 'offline_server' AS type, 'Server' AS "recordType", hostname AS "referenceNumber", hostname AS title, coalesce(status, 'Offline') AS description, '/servers' AS href, 'critical' AS priority, updated_at AS "createdAt" FROM servers WHERE lower(status) = 'offline' ORDER BY updated_at DESC NULLS LAST LIMIT 5` },
    { enabled: scope.itsm, sql: `SELECT i.id, 'overdue_incident' AS type, 'Incident' AS "recordType",
        coalesce(nullif(i.incident_number, ''), i.id) AS "referenceNumber", i.title,
        'Open · due ' || i.resolve_due_at::text AS description, '/incidents/tracker' AS href,
        CASE WHEN upper(coalesce(i.priority, '')) IN ('P1', 'CRITICAL', 'URGENT') THEN 'critical' ELSE 'high' END AS priority,
        i.resolve_due_at AS "createdAt",
        nullif(concat_ws(' ', nullif(btrim(requester.first_name), ''), nullif(btrim(requester.last_name), '')), '') AS "requestedBy",
        nullif(concat_ws(' ', nullif(btrim(assignee.first_name), ''), nullif(btrim(assignee.last_name), '')), '') AS "assignedTo"
      FROM incidents i
      LEFT JOIN users requester ON requester.id = i.requester_id
      LEFT JOIN users assignee ON assignee.id = coalesce(i.assigned_to_id, i.assignee_id)
      WHERE lower(i.status) NOT IN ('resolved', 'closed', 'cancelled') AND i.resolve_due_at <= $1
      ORDER BY i.resolve_due_at LIMIT 8` },
    { enabled: scope.itsm, sql: `WITH classified AS (
        SELECT sr.id, sr.request_number, sr.title, sr.fulfillment_due_at,
          sr.requester_id, coalesce(sr.assigned_to_id, sr.assignee_id) AS assigned_user_id,
          CASE WHEN lower(btrim(fulfillment_status)) IN ('completed', 'cancelled', 'rejected', 'closed') THEN lower(btrim(fulfillment_status))
            WHEN completed_at IS NOT NULL THEN 'completed'
            ELSE lower(coalesce(nullif(btrim(fulfillment_stage), ''), fulfillment_status)) END AS stage
        FROM service_requests sr
      )
      SELECT c.id, 'overdue_service_request' AS type, 'Service Request' AS "recordType",
        coalesce(nullif(c.request_number, ''), c.id) AS "referenceNumber", c.title,
        'Open · due ' || c.fulfillment_due_at::text AS description, '/service-requests/tracker' AS href,
        'high' AS priority, c.fulfillment_due_at AS "createdAt",
        nullif(concat_ws(' ', nullif(btrim(requester.first_name), ''), nullif(btrim(requester.last_name), '')), '') AS "requestedBy",
        nullif(concat_ws(' ', nullif(btrim(assignee.first_name), ''), nullif(btrim(assignee.last_name), '')), '') AS "assignedTo"
      FROM classified c
      LEFT JOIN users requester ON requester.id = c.requester_id
      LEFT JOIN users assignee ON assignee.id = c.assigned_user_id
      WHERE c.stage NOT IN ('completed', 'cancelled', 'rejected', 'closed') AND c.fulfillment_due_at <= $1
      ORDER BY c.fulfillment_due_at LIMIT 8` },
    { enabled: scope.assets, sql: `SELECT c.id, 'vendor_certification' AS type, 'Vendor certification' AS "recordType", c.certification_name AS "referenceNumber", 'Certification renewal: ' || c.certification_name AS title, v.name AS description, '/vendors' AS href, CASE WHEN c.expiry_date < CURRENT_DATE THEN 'critical' ELSE 'high' END AS priority, c.expiry_date AS "createdAt" FROM vendor_certifications c INNER JOIN vendors v ON v.id = c.vendor_id WHERE c.expiry_date <= CURRENT_DATE + 30 ORDER BY c.expiry_date LIMIT 5` },
    { enabled: scope.assets, sql: `SELECT id, 'overdue_invoice' AS type, 'Invoice' AS "recordType", invoice_number AS "referenceNumber", 'Overdue invoice: ' || invoice_number AS title, 'Due ' || due_date::text AS description, '/finance/purchase-invoices' AS href, 'high' AS priority, due_date AS "createdAt" FROM purchase_invoices WHERE due_date < CURRENT_DATE AND lower(payment_status) <> 'paid' AND lower(status) NOT IN ('void', 'rejected') ORDER BY due_date LIMIT 5` },
    { enabled: scope.assets, sql: `SELECT id, 'overdue_maintenance' AS type, 'Maintenance' AS "recordType", coalesce(maintenance_type, id) AS "referenceNumber", 'Overdue maintenance' AS title, coalesce(description, maintenance_type) AS description, '/maintenance' AS href, 'high' AS priority, next_due AS "createdAt" FROM maintenance_schedules WHERE lower(coalesce(is_active, 'true')) = 'true' AND next_due < CURRENT_DATE ORDER BY next_due LIMIT 5` },
    { enabled: scope.projects, sql: `SELECT t.id, 'overdue_project_task' AS type, 'Project task' AS "recordType", t.title AS "referenceNumber", t.title, p.title AS description, '/projects' AS href, CASE WHEN lower(t.priority) = 'critical' THEN 'critical' ELSE 'high' END AS priority, t.due_date AS "createdAt" FROM project_tasks t INNER JOIN projects p ON p.id = t.project_id WHERE p.is_active = true AND t.due_date < $1 AND lower(t.status) <> 'done' ORDER BY t.due_date LIMIT 5` },
    { enabled: scope.risk, sql: `SELECT id, 'overdue_risk_review' AS type, 'Risk review' AS "recordType", risk_number AS "referenceNumber", 'Risk review overdue: ' || risk_number AS title, title AS description, '/risks' AS href, CASE WHEN risk_score >= 15 THEN 'critical' ELSE 'high' END AS priority, next_review_date AS "createdAt" FROM risk_register WHERE next_review_date < CURRENT_DATE AND lower(status) NOT IN ('closed', 'retired', 'resolved') ORDER BY next_review_date LIMIT 5` },
  ];
  const actions = includeOperationalData ? uniqueBy((await Promise.all(actionQueries.filter(item => item.enabled).map(async item => {
    const result = await pool.query<DashboardAction>(item.sql, item.sql.includes("$1") ? [now] : []);
    return result.rows;
  }))).flat(), item => `${item.type}:${item.id}`) : [];

  const tables = (Object.keys(scope) as Array<keyof DashboardModuleScope>)
    .filter(key => scope[key])
    .flatMap(key => recentActivityTables[key]);
  const uniqueTables = Array.from(new Set(tables)).filter(table => activityRoutes[table]);
  let activity: DashboardActivity[] = [];
  if (includeOperationalData && uniqueTables.length) {
    const result = await pool.query<Omit<DashboardActivity, "href">>(`
      SELECT a.id, a.record_id AS "recordId", a.action, a.table_name AS "tableName",
        coalesce(nullif(btrim(a.record_name), ''), nullif(btrim(a.record_id), ''), a.table_name) AS "recordName",
        nullif(concat_ws(' ', u.first_name, u.last_name), '') AS "actorName", a.timestamp
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.table_name = ANY($1::text[])
      ORDER BY a.timestamp DESC
      LIMIT 200
    `, [uniqueTables]);
    activity = groupDashboardActivityRows(result.rows);
  }
  return { metrics, actions, activity };
}
