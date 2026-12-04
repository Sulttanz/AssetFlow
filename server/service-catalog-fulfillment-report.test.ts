// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { eq, inArray } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import {
  catalogItems,
  serviceCatalogItems,
  serviceRequests,
  serviceRequestsApprovals,
  users,
} from "@shared/schema";

const state = vi.hoisted(() => ({
  select: vi.fn(),
  isFeatureEnabled: vi.fn(),
  getUserPermissions: vi.fn(),
  selectedQueries: [] as Array<{ projection: Record<string, unknown>; table?: unknown; whereSql?: string; params?: unknown[] }>,
  groupRows: [] as Record<string, unknown>[],
  catalogOptions: [] as Record<string, unknown>[],
}));

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

vi.mock("./db", () => ({ db: { select: state.select } }));
vi.mock("./auth", () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: "report-viewer" } as express.Request["user"];
    next();
  },
}));
vi.mock("./module-access", () => ({
  isFeatureEnabled: state.isFeatureEnabled,
  sendFeatureNotEnabled: (res: express.Response, moduleKey: string) => res.status(403).json({
    error: "Feature Not Enabled", code: "FEATURE_NOT_ENABLED", moduleKey,
  }),
}));
vi.mock("./storage", () => ({ storage: { getUserPermissions: state.getUserPermissions } }));

import { registerServiceCatalogFulfillmentReportRoute } from "./service-catalog-fulfillment-report";

describe("service catalog fulfillment report route", () => {
  let server: Server;
  let baseUrl: string;
  const dialect = new PgDialect();

  beforeAll(async () => {
    const app = express();
    registerServiceCatalogFulfillmentReportRoute(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()),
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    state.selectedQueries = [];
    state.groupRows = [{
      catalogItemId: "catalog-1",
      catalogItemName: "Laptop",
      status: "Completed",
      approvalOutcome: "Approved",
      requestCount: "3",
      completedCount: "2",
      averageFulfillmentHours: "18.5",
      eligibleSlaCount: "2",
      metSlaCount: "1",
      breachedSlaCount: "1",
    }];
    state.catalogOptions = [{ id: "catalog-1", name: "Laptop" }];
    state.isFeatureEnabled.mockResolvedValue(true);
    state.getUserPermissions.mockResolvedValue(["ticket_view_all"]);
    state.select.mockImplementation((projection: Record<string, unknown>) => {
      const query: typeof state.selectedQueries[number] = { projection };
      state.selectedQueries.push(query);
      const builder = {
        from(table: unknown) { query.table = table; return builder; },
        leftJoin() { return builder; },
        where(condition: Parameters<typeof dialect.sqlToQuery>[0] | undefined) {
          if (condition) {
            const compiled = dialect.sqlToQuery(condition);
            query.whereSql = compiled.sql;
            query.params = compiled.params;
          }
          return builder;
        },
        groupBy() { return builder; },
        orderBy() { return builder; },
        then(resolve: (rows: Record<string, unknown>[]) => unknown, reject?: (reason: unknown) => unknown) {
          const rows = Object.hasOwn(projection, "requestCount") ? state.groupRows : state.catalogOptions;
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return builder;
    });
  });

  it("returns request counts, fulfillment duration, and lifecycle-based SLA results with filters", async () => {
    const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment?from=2026-01-01&to=2026-01-31&catalogItemId=catalog-1&status=Completed&approvalOutcome=Approved`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.groups).toEqual([{
      catalogItemId: "catalog-1",
      catalogItemName: "Laptop",
      status: "Completed",
      approvalOutcome: "Approved",
      requestCount: 3,
      completedCount: 2,
      averageFulfillmentHours: 18.5,
      eligibleSlaCount: 2,
      metSlaCount: 1,
      breachedSlaCount: 1,
      slaComplianceRate: 50,
    }]);
    expect(body.catalogOptions).toContainEqual({ id: "catalog-1", name: "Laptop" });
    expect(body.filters).toEqual({
      from: "2026-01-01",
      to: "2026-01-31",
      catalogItemId: "catalog-1",
      status: "Completed",
      approvalOutcome: "Approved",
    });
    expect(state.selectedQueries).toHaveLength(2);
    expect(state.selectedQueries[0].table).toBe(serviceRequests);
    expect(state.selectedQueries[0].whereSql).toContain("created_at");
    expect(state.selectedQueries[0].whereSql).toContain("fulfillment_stage");
    expect(state.selectedQueries[0].whereSql).toContain("service_requests_approvals");
    const durationSql = dialect.sqlToQuery(
      state.selectedQueries[0].projection.averageFulfillmentHours as Parameters<typeof dialect.sqlToQuery>[0],
    ).sql;
    const slaSql = dialect.sqlToQuery(
      state.selectedQueries[0].projection.eligibleSlaCount as Parameters<typeof dialect.sqlToQuery>[0],
    ).sql;
    expect(durationSql).toContain("completed_at");
    expect(durationSql).toContain("created_at");
    expect(slaSql).toContain("fulfillment_due_at");
    expect(slaSql).toContain("completed_at");
  });

  it("prioritizes recorded approval decisions and distinguishes services with no approval requirement", async () => {
    await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment`);
    const approvalOutcomeSql = dialect.sqlToQuery(
      state.selectedQueries[0].projection.approvalOutcome as Parameters<typeof dialect.sqlToQuery>[0],
    ).sql;

    const recordedDecision = approvalOutcomeSql.indexOf("service_requests_approvals");
    const catalogRequirement = approvalOutcomeSql.indexOf("requires_approval");
    expect(recordedDecision).toBeGreaterThanOrEqual(0);
    expect(catalogRequirement).toBeGreaterThan(recordedDecision);
    expect(approvalOutcomeSql).toContain("'Not Required'");
    expect(approvalOutcomeSql).toContain("'Approved'");
    expect(approvalOutcomeSql).toContain("'Rejected'");
    expect(approvalOutcomeSql).toContain("'Pending'");
    expect(approvalOutcomeSql).toContain("approval_required");
  });

  it("returns an empty result and keeps catalog filter options available", async () => {
    state.groupRows = [];
    const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.groups).toEqual([]);
    expect(body.catalogOptions).toContainEqual({ id: "catalog-1", name: "Laptop" });
  });

  it("does not query ITSM data or permissions while the module is disabled", async () => {
    state.isFeatureEnabled.mockResolvedValue(false);
    const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FEATURE_NOT_ENABLED", moduleKey: "itsm" });
    expect(state.getUserPermissions).not.toHaveBeenCalled();
    expect(state.select).not.toHaveBeenCalled();
  });

  it("rejects report viewers without ticket-wide reporting permission", async () => {
    state.getUserPermissions.mockResolvedValue(["ticket_view_own"]);
    const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment`);
    expect(response.status).toBe(403);
    expect(state.select).not.toHaveBeenCalled();
  });

  it("rejects malformed and reversed date filters before querying report data", async () => {
    for (const query of ["from=2026-02-30", "from=2026-03-02&to=2026-03-01", "unexpected=true"]) {
      const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment?${query}`);
      expect(response.status).toBe(400);
    }
    expect(state.select).not.toHaveBeenCalled();
  });

  it.skipIf(!databaseIntegrationEnabled)("calculates SLA compliance from persisted request lifecycle dates", async () => {
    if (!testDatabaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for SLA report integration tests");
    const pool = new Pool({ connectionString: testDatabaseUrl });
    const database = drizzle(pool);
    const suffix = randomUUID();
    const requesterId = randomUUID();
    const catalogItemId = randomUUID();
    const requestNumbers = Array.from({ length: 7 }, (_, index) => `SLA-${suffix}-${index}`);
    const now = new Date();
    const minutesFromNow = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    const createdAt = minutesFromNow(-60 * 24);

    state.select.mockImplementation((projection: Record<string, unknown>) =>
      database.select(projection as any) as any,
    );

    try {
      await database.insert(users).values({
        id: requesterId,
        username: `sla-report-${suffix}`,
        password: "test-only",
        firstName: "SLA",
        lastName: "Report",
      });
      await database.insert(catalogItems).values({
        id: catalogItemId,
        name: `SLA report fixture ${suffix}`,
        category: "other",
      });
      await database.insert(serviceRequests).values([
        {
          requestNumber: requestNumbers[0],
          title: "On-time completion",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "Completed",
          fulfillmentStatus: "Completed",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-120),
          completedAt: minutesFromNow(-180),
        },
        {
          requestNumber: requestNumbers[1],
          title: "Late completion",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "Completed",
          fulfillmentStatus: "Completed",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-120),
          completedAt: minutesFromNow(-60),
        },
        {
          requestNumber: requestNumbers[2],
          title: "Overdue open request",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "In Progress",
          fulfillmentStatus: "Fulfilling",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-1),
        },
        {
          requestNumber: requestNumbers[3],
          title: "Not-yet-due open request",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "Submitted",
          fulfillmentStatus: "Submitted",
          createdAt,
          fulfillmentDueAt: minutesFromNow(60),
        },
        {
          requestNumber: requestNumbers[4],
          title: "Cancelled request",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "Cancelled",
          fulfillmentStatus: "Cancelled",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-60),
        },
        {
          requestNumber: requestNumbers[5],
          title: "Rejected request",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "Rejected",
          fulfillmentStatus: "Rejected",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-60),
        },
        {
          requestNumber: requestNumbers[6],
          title: "Approval-rejected request with an open fulfillment stage",
          description: "SLA report integration fixture",
          requesterId,
          catalogItemId,
          fulfillmentStage: "In Progress",
          fulfillmentStatus: "Fulfilling",
          approvalStatus: "rejected",
          createdAt,
          fulfillmentDueAt: minutesFromNow(-60),
        },
      ]);

      const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment?catalogItemId=${catalogItemId}`);
      expect(response.status).toBe(200);
      const body = await response.json();
      const rows = new Map(body.groups.map((row: Record<string, unknown>) => [row.status, row]));

      expect(rows.get("Completed")).toMatchObject({
        requestCount: 2,
        eligibleSlaCount: 2,
        metSlaCount: 1,
        breachedSlaCount: 1,
        slaComplianceRate: 50,
      });
      expect(rows.get("In Progress")).toMatchObject({
        requestCount: 2,
        eligibleSlaCount: 1,
        metSlaCount: 0,
        breachedSlaCount: 1,
        slaComplianceRate: 0,
      });
      expect(rows.get("Submitted")).toMatchObject({
        requestCount: 1,
        eligibleSlaCount: 0,
        metSlaCount: 0,
        breachedSlaCount: 0,
        slaComplianceRate: null,
      });
      for (const status of ["Cancelled", "Rejected"]) {
        expect(rows.get(status)).toMatchObject({
          requestCount: 1,
          eligibleSlaCount: 0,
          metSlaCount: 0,
          breachedSlaCount: 0,
          slaComplianceRate: null,
        });
      }
    } finally {
      await database.delete(serviceRequests).where(
        // Request numbers are unique to this test run and avoid touching unrelated rows.
        inArray(serviceRequests.requestNumber, requestNumbers),
      );
      await database.delete(catalogItems).where(eq(catalogItems.id, catalogItemId));
      await database.delete(users).where(eq(users.id, requesterId));
      await pool.end();
    }
  });

  it.skipIf(!databaseIntegrationEnabled)("reports legacy and structured approval outcomes from persisted policy and decisions", async () => {
    if (!testDatabaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for approval report integration tests");
    const pool = new Pool({ connectionString: testDatabaseUrl });
    const database = drizzle(pool);
    const suffix = randomUUID();
    const requesterId = randomUUID();
    const legacyNoApprovalId = randomUUID();
    const legacyApprovalId = randomUUID();
    const structuredId = randomUUID();
    const requestIds = Array.from({ length: 6 }, () => randomUUID());
    const requestNumbers = requestIds.map((_, index) => `APR-${suffix}-${index}`);

    state.select.mockImplementation((projection: Record<string, unknown>) =>
      database.select(projection as any) as any,
    );

    try {
      await database.insert(users).values({
        id: requesterId,
        username: `approval-report-${suffix}`,
        password: "test-only",
        firstName: "Approval",
        lastName: "Report",
      });
      await database.insert(catalogItems).values([
        {
          id: legacyNoApprovalId,
          name: `Legacy no approval ${suffix}`,
          category: "other",
          approvalRequired: false,
        },
        {
          id: legacyApprovalId,
          name: `Legacy approval ${suffix}`,
          category: "other",
          approvalRequired: true,
        },
        {
          id: structuredId,
          name: `Structured approval ${suffix}`,
          category: "other",
          approvalRequired: false,
        },
      ]);
      await database.insert(serviceCatalogItems).values({
        id: structuredId,
        title: `Structured approval ${suffix}`,
        category: "Other",
        requiresApproval: true,
        approverRole: "Manager",
      });
      await database.insert(serviceRequests).values([
        {
          id: requestIds[0],
          requestNumber: requestNumbers[0],
          title: "Legacy service that did not require approval",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: legacyNoApprovalId,
          approvalStatus: "pending",
        },
        {
          id: requestIds[1],
          requestNumber: requestNumbers[1],
          title: "Legacy service awaiting approval",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: legacyApprovalId,
          approvalStatus: "pending",
        },
        {
          id: requestIds[2],
          requestNumber: requestNumbers[2],
          title: "Structured service awaiting approval",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: structuredId,
          serviceCatalogItemId: structuredId,
          approvalStatus: "pending",
        },
        {
          id: requestIds[3],
          requestNumber: requestNumbers[3],
          title: "Structured service awaiting approval without an approval row",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: structuredId,
          serviceCatalogItemId: structuredId,
          approvalStatus: "pending",
        },
        {
          id: requestIds[4],
          requestNumber: requestNumbers[4],
          title: "Structured service with approved decision",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: structuredId,
          serviceCatalogItemId: structuredId,
          approvalStatus: "pending",
        },
        {
          id: requestIds[5],
          requestNumber: requestNumbers[5],
          title: "Structured service with rejected decision",
          description: "Approval report integration fixture",
          requesterId,
          catalogItemId: structuredId,
          serviceCatalogItemId: structuredId,
          approvalStatus: "pending",
        },
      ]);
      await database.insert(serviceRequestsApprovals).values([
        { ticketId: requestIds[2], approverRole: "Manager", status: "Pending" },
        {
          ticketId: requestIds[4],
          approverRole: "Manager",
          status: "Approved",
          comments: "Approved for the requested service.",
          decidedAt: new Date(),
        },
        {
          ticketId: requestIds[5],
          approverRole: "Manager",
          status: "Rejected",
          comments: "The requested service is not approved.",
          decidedAt: new Date(),
        },
      ]);

      const response = await fetch(`${baseUrl}/api/reports/service-catalog-fulfillment`);
      expect(response.status).toBe(200);
      const body = await response.json();
      const outcomes = new Map(
        body.groups.map((row: Record<string, unknown>) => [`${row.catalogItemId}:${row.approvalOutcome}`, row]),
      );

      expect(outcomes.has(`${legacyNoApprovalId}:Not Required`)).toBe(true);
      expect(outcomes.has(`${legacyApprovalId}:Pending`)).toBe(true);
      expect(outcomes.get(`${structuredId}:Pending`)).toMatchObject({ requestCount: 2 });
      expect(outcomes.has(`${structuredId}:Approved`)).toBe(true);
      expect(outcomes.has(`${structuredId}:Rejected`)).toBe(true);
    } finally {
      await database.delete(serviceRequestsApprovals).where(inArray(serviceRequestsApprovals.ticketId, requestIds));
      await database.delete(serviceRequests).where(inArray(serviceRequests.id, requestIds));
      await database.delete(serviceCatalogItems).where(eq(serviceCatalogItems.id, structuredId));
      await database.delete(catalogItems).where(inArray(catalogItems.id, [
        legacyNoApprovalId,
        legacyApprovalId,
        structuredId,
      ]));
      await database.delete(users).where(eq(users.id, requesterId));
      await pool.end();
    }
  });
});
