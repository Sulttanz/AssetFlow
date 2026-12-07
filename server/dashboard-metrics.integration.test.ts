// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const state = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./db", () => ({ pool: { query: (...args: unknown[]) => state.query(...args) } }));
import { getServiceRequestMetrics } from "./dashboard-service-requests";
import { getIncidentMetrics } from "./dashboard-incidents";
import { getSignedInPresence, getSignedInPresenceDetails } from "./dashboard-presence";
import { getDashboardDomainData } from "./dashboard-domain-metrics";

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
describe.runIf(enabled)("Dashboard metrics against isolated PostgreSQL records", () => {
  const name = `test_dashboard_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const now = new Date("2026-11-30T12:00:00.000Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  let setup: Pool;
  let pool: Pool;
  beforeAll(async () => {
    setup = new Pool({ connectionString: process.env.DATABASE_URL });
    const client = await setup.connect();
    try { await initializeTestSchema(client, name); } finally { client.release(); }
    pool = new Pool({ connectionString: testDatabaseUrlForSchema(process.env.DATABASE_URL!, name) });
    state.query.mockImplementation((...args: Parameters<Pool["query"]>) => pool.query(...args));
    const db = drizzle(pool);
    await db.insert(schema.users).values([
      { id: "active", username: "active", password: "test-only", firstName: "Active", lastName: "User", lastLogin: ago(1) },
      { id: "assigned", username: "assigned", password: "test-only", firstName: "Assigned", lastName: "Agent" },
      { id: "disabled", username: "disabled", password: "test-only", firstName: "Disabled", lastName: "User", isActive: false, lastLogin: ago(1) },
      { id: "expired", username: "expired", password: "test-only", firstName: "Expired", lastName: "User", lastLogin: ago(1) },
      { id: "revoked", username: "revoked", password: "test-only", firstName: "Revoked", lastName: "User", lastLogin: now },
    ]);
    for (const [sid, user, expires, stamp] of [
      ["current", "active", ago(-1), ago(1)], ["duplicate", "active", ago(-1), ago(1)],
      ["inactive", "disabled", ago(-1), ago(1)], ["expired", "expired", ago(1), ago(1)],
      ["revoked", "revoked", ago(-1), ago(1)],
    ] as const) {
      await pool.query("INSERT INTO sessions VALUES ($1, $2, $3)", [
        sid, JSON.stringify({ passport: { user }, loginStamp: stamp.toISOString() }), expires,
      ]);
    }
    await pool.query("INSERT INTO sessions VALUES ('anonymous', '{}', $1)", [ago(-1)]);
    await db.insert(schema.incidents).values([
      { incidentNumber: "I1", status: "New", priority: "P1", createdAt: ago(120), resolveDueAt: ago(1), requesterId: "active", assignedToId: "assigned" },
      { incidentNumber: "I2", status: "In Progress", priority: "high", createdAt: ago(60), resolveDueAt: ago(-2 / 24) },
      { incidentNumber: "I3", status: "Pending", priority: "custom", createdAt: ago(2) },
      { incidentNumber: "I4", status: "Resolved", priority: "P2", createdAt: ago(40), resolvedAt: ago(2), resolveDueAt: ago(1) },
      { incidentNumber: "I5", status: "Closed", priority: "P3", createdAt: ago(20), resolvedAt: ago(5), resolveDueAt: ago(6) },
      { incidentNumber: "I6", status: "Resolved", priority: "P4", createdAt: ago(100), resolvedAt: ago(60), resolveDueAt: ago(59) },
      { incidentNumber: "I7", status: "Cancelled", priority: "P1", resolveDueAt: ago(1) },
      { incidentNumber: "I8", status: "Resolved", priority: "P1", resolvedAt: ago(-1), resolveDueAt: ago(-2) },
      { incidentNumber: "I9", status: "Closed", priority: "P3", createdAt: ago(10), resolvedAt: ago(3) },
    ].map(row => ({ ...row, title: row.incidentNumber, description: "Isolated metric fixture" })));
    await db.insert(schema.serviceRequests).values([
      { requestNumber: "R1", fulfillmentStatus: "Submitted", createdAt: ago(120), fulfillmentDueAt: ago(1), assignedToId: "assigned" },
      { requestNumber: "R2", fulfillmentStage: "Approved", createdAt: ago(60) },
      { requestNumber: "R3", fulfillmentStage: "In Procurement", createdAt: ago(2), fulfillmentDueAt: ago(-1) },
      { requestNumber: "R4", fulfillmentStage: "Ready for Delivery", createdAt: ago(2) },
      { requestNumber: "R5", fulfillmentStage: "Completed", createdAt: ago(50), completedAt: ago(2), fulfillmentDueAt: ago(1) },
      { requestNumber: "R6", fulfillmentStatus: "Completed", createdAt: ago(40), completedAt: ago(5), fulfillmentDueAt: ago(6) },
      { requestNumber: "R7", fulfillmentStage: "Completed", createdAt: ago(100), completedAt: ago(60), fulfillmentDueAt: ago(59) },
      { requestNumber: "R8", fulfillmentStatus: "Cancelled", fulfillmentStage: "Approved", completedAt: ago(2), fulfillmentDueAt: ago(1) },
      { requestNumber: "R9", fulfillmentStage: "Rejected" },
      { requestNumber: "R10", fulfillmentStatus: "Completed", fulfillmentStage: "Submitted" },
    ].map(row => ({ ...row, title: row.requestNumber, description: "Isolated request fixture", requesterId: "active" })));

    const domainEmployees = await db.insert(schema.employees).values([
      { employeeId: "DASH-ACTIVE", firstName: "Active", lastName: "Employee", position: "Engineer", status: "active" },
      { employeeId: "DASH-PENDING", firstName: "Pending", lastName: "Clearance", position: "Engineer", status: "disabled", offboardedDate: "2026-11-01" },
      { employeeId: "DASH-COMPLETE", firstName: "Complete", lastName: "Clearance", position: "Engineer", status: "disabled", offboardedDate: "2026-11-01" },
      { employeeId: "DASH-NO-CHECKLIST", firstName: "No", lastName: "Checklist", position: "Engineer", status: "offboarding" },
      {
        employeeId: "DASH-RESTORED", firstName: "Restored", lastName: "Employee", position: "Engineer", status: "active",
        offboardedDate: "2026-10-01", offboardingCompletedAt: new Date("2026-10-01"), reactivatedAt: new Date("2026-11-01"),
      },
      {
        employeeId: "DASH-RESUMED", firstName: "Resumed", lastName: "Clearance", position: "Engineer", status: "offboarding",
        offboardedDate: "2026-10-01", offboardingCompletedAt: new Date("2026-10-01"), offboardingStartedAt: new Date("2026-11-01"),
      },
    ]).returning();
    const clearanceTypes = ["physical_asset_return", "credential_vpn_revocation", "license_reallocation"] as const;
    await db.insert(schema.employeeOffboardingClearances).values([
      { employeeId: domainEmployees[1].id, offboardingDate: "2026-11-01", clearanceType: clearanceTypes[0], status: "verified" },
      ...clearanceTypes.map(clearanceType => ({
        employeeId: domainEmployees[2].id, offboardingDate: "2026-11-01", clearanceType, status: "verified",
      })),
      { employeeId: domainEmployees[2].id, offboardingDate: "2026-11-01", clearanceType: clearanceTypes[0], status: "verified" },
    ]);

    const [domainVendor] = await db.insert(schema.vendors).values({
      name: `Dashboard vendor ${randomUUID()}`, status: "active", isActive: "true",
      nextReviewDate: "2026-12-10",
    }).returning();
    await db.insert(schema.vendorCertifications).values([
      { vendorId: domainVendor.id, certificationName: "Expired certificate", issueDate: "2025-01-01", expiryDate: "2026-01-01" },
      { vendorId: domainVendor.id, certificationName: "Current certificate", issueDate: "2026-01-01", expiryDate: "2027-01-01" },
    ]);
    await db.insert(schema.budgets).values({
      name: "Dashboard fixture budget", fiscalYear: 2026, budgetAmount: "100.00", spentAmount: "50.00", category: "hardware",
    });
    await db.insert(schema.purchaseOrders).values({
      poNumber: `DASH-PO-${randomUUID()}`, vendorId: domainVendor.id, orderDate: "2026-11-01", totalAmount: "1.00", status: "pending",
    });

    const [maintenanceAsset] = await db.insert(schema.assets).values({
      name: "Dashboard maintenance fixture", assetTag: `DASH-${randomUUID()}`, type: "laptop",
    }).returning();
    await db.insert(schema.maintenanceSchedules).values([
      { assetId: maintenanceAsset.id, maintenanceType: "inspection", frequency: "annual", nextDue: "2026-11-01", isActive: "true" },
      { assetId: maintenanceAsset.id, maintenanceType: "inspection", frequency: "annual", nextDue: "2026-12-10", isActive: "true" },
    ]);
    await db.insert(schema.maintenanceRecords).values([{
      assetId: maintenanceAsset.id, maintenanceDate: "2026-11-29", scheduledDate: "2026-11-30",
      maintenanceType: "inspection", performedBy: "Test technician",
    }, {
      assetId: maintenanceAsset.id, maintenanceDate: "2026-11-29",
      maintenanceType: "unscheduled repair", performedBy: "Test technician",
    }]);

    const [domainProject] = await db.insert(schema.projects).values({
      name: `Dashboard project ${randomUUID()}`, title: "Dashboard KPI fixture", status: "Active", isActive: true,
      budget: "1000.00", actualSpend: "500.00",
    }).returning();
    await db.insert(schema.projectTasks).values([
      { projectId: domainProject.id, title: "Finished task", status: "Done" },
      { projectId: domainProject.id, title: "Overdue task", status: "To Do", dueDate: ago(1) },
    ]);

    const [domainRisk] = await db.insert(schema.risks).values({
      title: "Dashboard risk fixture", likelihood: 4, impact: 4, riskScore: 16, status: "identified",
      nextReviewDate: "2026-11-01",
    }).returning();
    await db.insert(schema.riskMitigationActions).values([
      { riskId: domainRisk.id, title: "Completed action", status: "Completed" },
      { riskId: domainRisk.id, title: "Open action", status: "Open" },
    ]);
    await db.insert(schema.riskReviewHistory).values([
      { riskId: domainRisk.id, inherentScore: 16, status: "identified", createdAt: ago(5) },
      { riskId: domainRisk.id, inherentScore: 16, status: "identified", createdAt: ago(40) },
    ]);
    await db.insert(schema.servers).values([
      { hostname: "dashboard-online", osPlatform: "Linux", environment: "test", status: "online" },
      { hostname: "dashboard-offline", osPlatform: "Linux", environment: "test", status: "offline" },
    ]);
    await db.insert(schema.cmdbApplications).values([
      { name: "Dashboard P1 application", category: "business", hostingType: "on-prem", criticalityRating: "P1", status: "active" },
      { name: "Dashboard P3 application", category: "business", hostingType: "on-prem", criticalityRating: "P3", status: "active" },
    ]);
    await db.insert(schema.auditLogs).values({
      userId: "active", action: "CREATE", tableName: "assets", recordId: randomUUID(), recordName: "Dashboard fixture asset",
      timestamp: now,
    });
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    if (setup) {
      await setup.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
      await setup.end();
    }
  });

  it.each([7, 30, 90])("keeps backlog current while using resolution/completion dates for %i days", async days => {
    const incidents = await getIncidentMetrics(now, ago(days), ago(days * 2));
    expect(incidents).toMatchObject({
      open: 3, overdue: 1, dueSoon: 1, priorityP1: 1, priorityP2: 1, priorityOther: 1,
      resolvedInPeriod: days === 90 ? 4 : 3,
      slaEligible: days === 90 ? 3 : 2,
      slaWithin: days === 90 ? 2 : 1, slaBreached: 1,
    });
    const requests = await getServiceRequestMetrics(now, ago(days), ago(days * 2));
    expect(requests).toMatchObject({
      open: 4, pending: 2, inProgress: 2, overdue: 1, completedTotal: 4,
      completedInPeriod: days === 90 ? 3 : 2,
      slaEligible: days === 90 ? 3 : 2, slaWithin: days === 90 ? 2 : 1, slaBreached: 1,
      slaCompliance: days === 90 ? 67 : 50,
      byStatus: { completed: 4, rejected: 1, cancelled: 1 },
    });
    expect(Object.values(requests.byStatus).reduce((sum, count) => sum + count, 0)).toBe(10);
  });
  it("supports all-time reads while excluding future resolution dates", async () => {
    expect((await getIncidentMetrics(now, null)).resolvedInPeriod).toBe(4);
    expect((await getServiceRequestMetrics(now, null)).completedInPeriod).toBe(3);
  });
  it("counts unique valid logins, excluding expired, revoked, disabled and anonymous sessions", async () => {
    expect(await getSignedInPresence(now)).toEqual({ activeUsersNow: 1, available: true });
    expect(await getSignedInPresence(ago(-2))).toEqual({ activeUsersNow: 0, available: true });
  });
  it("returns one Active session-detail row per user with no revoked or duplicate sessions", async () => {
    const result = await getSignedInPresenceDetails(now);
    expect(result.available).toBe(true);
    expect(result.total).toBe(1);
    expect(result.users).toHaveLength(1);
    expect(result.users[0]).toMatchObject({ id: "active", name: "Active User", status: "Active" });
    expect(result.users[0].roles).toEqual([]);
    expect(new Date(result.users[0].lastLogin!).toISOString()).toBe(ago(1).toISOString());
  });
  it("pages and searches active-session details with matching totals", async () => {
    const pageUsers = Array.from({ length: 27 }, (_, index) => {
      const suffix = String(index).padStart(2, "0");
      return {
        id: `page-user-${suffix}`,
        username: `pageable-${suffix}`,
        password: "test-only",
        firstName: "Pageable",
        lastName: `User ${suffix}`,
        email: `pageable-${suffix}@example.test`,
        lastLogin: now,
      };
    });
    await drizzle(pool).insert(schema.users).values(pageUsers);
    for (const user of pageUsers) {
      await pool.query("INSERT INTO sessions VALUES ($1, $2, $3)", [
        `page-session-${user.id}`,
        JSON.stringify({ passport: { user: user.id }, loginStamp: now.toISOString() }),
        ago(-1),
      ]);
    }

    const firstPage = await getSignedInPresenceDetails(now, 1, 10, "Pageable");
    const thirdPage = await getSignedInPresenceDetails(now, 3, 10, "Pageable");
    expect(firstPage).toMatchObject({ total: 27, page: 1, pageSize: 10, available: true });
    expect(firstPage.users).toHaveLength(10);
    expect(thirdPage).toMatchObject({ total: 27, page: 3, pageSize: 10, available: true });
    expect(thirdPage.users).toHaveLength(7);
    expect(new Set([...firstPage.users, ...thirdPage.users].map(user => user.id)).size).toBe(17);

    const searchResult = await getSignedInPresenceDetails(now, 1, 10, "pageable-17");
    expect(searchResult.total).toBe(1);
    expect(searchResult.users.map(user => user.id)).toEqual(["page-user-17"]);
  });
  it("aggregates current operational signals and period-based KPIs across every enabled domain", async () => {
    const result = await getDashboardDomainData({
      assets: true, cmdb: true, itsm: true, projects: true, risk: true,
    }, now, ago(30), ago(60));
    expect(result.metrics.employees).toMatchObject({
      total: 6, active: 2, offboarding: 2, archived: 2, pendingOffboarding: 3, completedOffboarding: 1,
      offboardingEligible: 4, offboardingCompletionRate: 25,
    });
    expect(result.metrics.cmdb).toMatchObject({
      servers: 2, onlineServers: 1, offlineServers: 1, availabilityRate: 50,
      activeApplications: 2, criticalApplications: 1,
    });
    expect(result.metrics.vendors).toMatchObject({
      total: 1, active: 1, reviewsDue: 1, certifications: 2, currentCertifications: 1,
      certificationCurrencyRate: 50,
    });
    expect(result.metrics.financial).toMatchObject({
      budget: 100, spend: 50, budgetUtilizationRate: 50, overdueInvoices: 0, pendingPurchaseOrders: 1,
    });
    expect(result.metrics.operations).toMatchObject({
      scheduledMaintenance: 2, dueMaintenance: 2, overdueMaintenance: 1,
      completedInPeriod: 2, completedPreviousPeriod: 0, onTimeInPeriod: 1, onTimeRate: 100, scheduledCompletedInPeriod: 1,
    });
    expect(result.metrics.projects).toMatchObject({
      total: 1, active: 1, delayed: 0, tasks: 2, completedTasks: 1, overdueTasks: 1,
      taskCompletionRate: 50, budget: 1000, spend: 500, budgetUtilizationRate: 50,
    });
    expect(result.metrics.risk).toMatchObject({
      total: 1, open: 1, highExposure: 1, overdueReviews: 1, mitigationActions: 2,
      completedMitigations: 1, mitigationCompletionRate: 50, reviewsInPeriod: 1, reviewsPreviousPeriod: 1,
    });
    expect(result.activity[0]).toMatchObject({
      action: "CREATE", tableName: "assets", recordName: "Dashboard fixture asset", href: "/assets",
    });
    expect(result.actions.some(action => action.type === "overdue_risk_review")).toBe(true);
    expect(result.actions.some(action => action.type === "overdue_maintenance")).toBe(true);
    expect(result.actions.some(action => action.type === "overdue_incident" && action.title.includes("I1"))).toBe(true);
    expect(result.actions.some(action => action.type === "overdue_service_request" && action.title.includes("R1"))).toBe(true);
    expect(result.actions.find(action => action.type === "overdue_incident")).toMatchObject({
      recordType: "Incident", referenceNumber: "I1", requestedBy: "Active User", assignedTo: "Assigned Agent",
    });
    expect(result.actions.find(action => action.type === "overdue_service_request")).toMatchObject({
      recordType: "Service Request", referenceNumber: "R1", requestedBy: "Active User", assignedTo: "Assigned Agent",
    });
    expect(new Set(result.actions.map(action => `${action.type}:${action.id}`)).size).toBe(result.actions.length);
    expect(new Set(result.activity.map(activity => activity.id)).size).toBe(result.activity.length);
  });
  it("returns null for rate denominators with no records and avoids querying disabled domains", async () => {
    state.query.mockClear();
    const empty = await getDashboardDomainData({
      assets: false, cmdb: false, itsm: false, projects: false, risk: false,
    }, now, ago(7), ago(14), false);
    expect(empty.metrics.cmdb.availabilityRate).toBeNull();
    expect(empty.metrics.vendors.certificationCurrencyRate).toBeNull();
    expect(empty.metrics.financial.budgetUtilizationRate).toBeNull();
    expect(empty.metrics.projects.taskCompletionRate).toBeNull();
    expect(empty.metrics.risk.mitigationCompletionRate).toBeNull();
    expect(empty.actions).toEqual([]);
    expect(empty.activity).toEqual([]);
    expect(state.query).not.toHaveBeenCalled();
  });
  it("changes only event-based windows while leaving current domain snapshots unchanged", async () => {
    const scope = { assets: true, cmdb: true, itsm: true, projects: true, risk: true };
    const seven = await getDashboardDomainData(scope, now, ago(7), ago(14), false);
    const ninety = await getDashboardDomainData(scope, now, ago(90), ago(180), false);
    expect(seven.metrics.employees).toEqual(ninety.metrics.employees);
    expect(seven.metrics.financial).toEqual(ninety.metrics.financial);
    expect(seven.metrics.risk.reviewsInPeriod).toBe(1);
    expect(ninety.metrics.risk.reviewsInPeriod).toBe(2);
    expect(seven.activity).toEqual([]);
    expect(seven.actions).toEqual([]);
  });
});
