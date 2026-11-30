// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { PgDialect } from "drizzle-orm/pg-core";
import { serviceRequests } from "@shared/schema";

const state = vi.hoisted(() => ({
  select: vi.fn(),
  isFeatureEnabled: vi.fn(),
  getUserPermissions: vi.fn(),
  selectedQueries: [] as Array<{ projection: Record<string, unknown>; table?: unknown; whereSql?: string; params?: unknown[] }>,
  groupRows: [] as Record<string, unknown>[],
  catalogOptions: [] as Record<string, unknown>[],
}));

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
});
