// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { changeApprovals, incidents, projects } from "@shared/schema";

const state = vi.hoisted(() => ({
  disabled: new Set<string>(),
  reads: [] as Array<{ table: unknown; fields: string[]; sql?: string; params?: unknown[] }>,
  pendingApprovals: [] as Array<Record<string, unknown>>,
  employeeMetricRow: null as Record<string, unknown> | null,
  db: { select: vi.fn(), selectDistinct: vi.fn(), insert: vi.fn(), update: vi.fn(), delete: vi.fn() },
  pool: { query: vi.fn() },
  storage: {
    getPermissions: vi.fn(), getRolesWithDetails: vi.fn(),
    getUserRoles: vi.fn(), getUserPermissions: vi.fn(), getModuleSetting: vi.fn(), getSystemSetting: vi.fn(),
    getAssets: vi.fn(), getProblems: vi.fn(), getChangeReportSummary: vi.fn(),
  },
}));
vi.mock("./db", () => ({ db: state.db, pool: state.pool }));
vi.mock("./storage", () => ({ storage: state.storage }));
vi.mock("./auth", () => ({
  setupAuth: (app: express.Express) => app.use((req, _res, next) => {
    const id = req.get("x-test-user");
    if (id) req.user = { id } as Express.User;
    req.isAuthenticated = (() => Boolean(id)) as typeof req.isAuthenticated;
    next();
  }),
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.isAuthenticated() ? next() : res.sendStatus(401),
  requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAnyPermission: (...permissions: string[]) => async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const granted = await state.storage.getUserPermissions(req.user?.id);
    return permissions.some(permission => granted.includes(permission)) ? next() : res.sendStatus(403);
  },
  hashPassword: vi.fn(),
}));
import { registerRoutes } from "./routes";

describe("executive dashboard reporting controls", () => {
  const dialect = new PgDialect();
  let server: Server;
  let base: string;
  beforeAll(async () => {
    state.storage.getPermissions.mockResolvedValue([]);
    state.storage.getRolesWithDetails.mockResolvedValue([]);
    state.storage.getUserRoles.mockImplementation(async (id: string) => [{
      name: id === "admin" ? "system_admin" : id === "manager" ? "it_manager" : "end_user",
    }]);
    state.storage.getUserPermissions.mockImplementation(async (id: string) => id === "admin" ? ["system_admin"] : []);
    state.storage.getModuleSetting.mockImplementation(async (moduleKey: string) => ({ moduleKey, enabled: !state.disabled.has(moduleKey) }));
    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  beforeEach(() => {
    state.disabled.clear();
    state.reads = [];
    state.pendingApprovals = [];
    state.employeeMetricRow = null;
    state.storage.getSystemSetting.mockResolvedValue(undefined);
    state.pool.query.mockReset().mockImplementation(async (query: string) => ({
      rows: query.includes('FROM "sessions"') ? [{ activeUsersNow: 4 }]
        : query.includes("FROM incident_rows") ? [{ slaWithin: 2, slaBreached: 1, open: 6, overdue: 2, dueSoon: 1, priorityP1: 3, priorityP2: 2, priorityOther: 1 }]
        : query.includes("FROM classified") ? [{ open: 7, pending: 4, inProgress: 3, completedInPeriod: 5, slaWithin: 3, slaEligible: 4 }]
        : query.includes("FROM change_approvals") ? [{ total: 3 }]
        : query.includes("AS employee_total") && state.employeeMetricRow ? [state.employeeMetricRow]
        : [],
    }));
    state.storage.getAssets.mockReset().mockResolvedValue([
      { status: "assigned" }, { status: "Assigned" }, { status: "Available" },
      { status: "maintenance" }, { status: "retired" }, { status: "disposed" },
    ]);
    state.storage.getProblems.mockReset().mockResolvedValue([
      { status: "open", knownError: true, createdAt: new Date(Date.now() - 86400000) },
      { status: "investigating", createdAt: new Date(Date.now() - 86400000) },
      { status: "known_error", createdAt: new Date(Date.now() - 86400000) },
    ]);
    state.storage.getChangeReportSummary.mockReset().mockResolvedValue({
      total: 5, completed: 2, failed: 1, cancelled: 2, emergency: 1, pendingApprovals: 9, thisMonth: 3,
      draft: 0, submitted: 0, approved: 0, rejected: 0, requested: 0, inProgress: 0,
    });
    const select = (selection: Record<string, unknown>) => {
      const fields = Object.keys(selection);
      let rows: unknown[] = [];
      let read: typeof state.reads[number];
      const query: any = {
        from(table: unknown) {
          read = { table, fields };
          state.reads.push(read);
          rows = table === projects ? [{ total: 17 }] :
            table === incidents && fields.includes("withinSla") ? [{ withinSla: 2, breached: 1 }] :
            table === changeApprovals && fields.includes("changeNumber") ? state.pendingApprovals : [];
          return query;
        },
        where(condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          const compiled = dialect.sqlToQuery(condition);
          Object.assign(read, { sql: compiled.sql, params: compiled.params });
          return query;
        },
        innerJoin() { return query; },
        orderBy() { return query; },
        limit() { return query; },
        then(resolve: (value: unknown[]) => unknown, reject?: (error: unknown) => unknown) {
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return query;
    };
    state.db.select.mockImplementation(select);
    state.db.selectDistinct.mockImplementation(select);
  });
  const get = (query = "", actor = "admin") => fetch(`${base}/api/dashboard/executive${query}`, {
    headers: actor ? { "x-test-user": actor } : {},
  });

  it("requires sign-in and user-management permission before exposing active session records", async () => {
    expect((await get("/active-users", "")).status).toBe(401);
    expect((await get("/active-users", "employee")).status).toBe(403);
    expect(state.pool.query).not.toHaveBeenCalled();
    state.pool.query.mockResolvedValueOnce({
      rows: [{ id: "admin", name: "Test Admin", status: "Active", roles: ["System Administrator"], totalCount: 1 }],
    });
    const response = await get("/active-users?page=2&pageSize=200&search=amina");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      available: true, total: 1, page: 2, pageSize: 50,
      users: [{ id: "admin", status: "Active" }],
    });
    expect(state.pool.query.mock.calls[0][0]).toContain("DISTINCT ON (u.id)");
    expect(state.pool.query.mock.calls[0][1].slice(1)).toEqual(["amina", 50, 50]);
    expect(state.db.insert).not.toHaveBeenCalled();
  });

  it.each([7, 30, 90])("bounds SLA resolution dates to the selected %i-day period", async days => {
    const response = await get(`?days=${days}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.projects.totalProjects).toBe(17);
    expect(body.presence.activeUsersNow).toBe(4);
    const activeUsersQuery = state.pool.query.mock.calls.find(([query]) => String(query).includes('FROM "sessions"'));
    expect(activeUsersQuery).toBeTruthy();
    expect(activeUsersQuery![0]).toContain("COUNT(DISTINCT");
    expect(activeUsersQuery![0]).toContain('s."expire" > $1');
    expect(activeUsersQuery![1][0]).toBeInstanceOf(Date);
    expect(body.reportingWindow.days).toBe(days);
    expect(new Date(body.reportingWindow.through).getTime() - new Date(body.reportingWindow.from).getTime())
      .toBe(days * 86_400_000);
    const resolutions = state.pool.query.mock.calls.find(([query]) => String(query).includes("FROM incident_rows"))!;
    expect(resolutions[0]).toContain("resolved_at >= $3");
    expect(resolutions[0]).toContain("resolved_at <= $1");
    const dates = resolutions[1].map((value: unknown) => value instanceof Date ? value.toISOString() : value);
    expect(dates).toContain(body.reportingWindow.from);
    expect(dates).toContain(body.reportingWindow.through);
    expect(body.serviceDesk.openIncidentsByPriority).toEqual({ P1: 3, P2: 2, P3: 0, P4: 0, Other: 1 });
    expect(body.serviceDesk.slaDueSoonCount).toBe(1);
    expect(body.serviceDesk.slaBreachedCount).toBe(2);
    expect(body.serviceRequests).toMatchObject({ open: 7, pending: 4, inProgress: 3, completedInPeriod: 5, slaCompliance: 75 });
    const requests = state.pool.query.mock.calls.find(([query]) => String(query).includes("FROM classified"))!;
    expect(requests[1][1].toISOString()).toBe(body.reportingWindow.from);
  });
  it("retains the existing all-time API behavior when no period is supplied", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reportingWindow.days).toBeNull();
    expect(body.reportingWindow.from).toBeNull();
    expect(state.pool.query.mock.calls.find(([query]) => String(query).includes("FROM incident_rows"))?.[1][2]).toBeNull();
  });
  it("returns employee-record workforce totals and masks them without employee access", async () => {
    state.employeeMetricRow = {
      employee_total: 4,
      employee_active: 1,
      employee_offboarding: 1,
      employee_archived: 2,
      pending_offboarding: 2,
      completed_offboarding: 1,
      offboarding_eligible: 3,
    };

    const adminResponse = await get("?days=30");
    expect(adminResponse.status).toBe(200);
    expect((await adminResponse.json()).domainMetrics.employees).toMatchObject({
      total: 4,
      active: 1,
      offboarding: 1,
      archived: 2,
      pendingOffboarding: 2,
      completedOffboarding: 1,
      offboardingEligible: 3,
      offboardingCompletionRate: 33.3,
    });

    const managerResponse = await get("?days=30", "manager");
    expect(managerResponse.status).toBe(200);
    expect((await managerResponse.json()).domainMetrics.employees).toEqual({
      total: 0,
      active: 0,
      offboarding: 0,
      archived: 0,
      pendingOffboarding: 0,
      completedOffboarding: 0,
      offboardingEligible: 0,
      offboardingCompletionRate: null,
    });
  });
  it("rejects unauthenticated and non-leadership KPI requests before reading analytics", async () => {
    const anonymous = await fetch(`${base}/api/kpis`);
    expect(anonymous.status).toBe(401);
    const employee = await fetch(`${base}/api/kpis`, { headers: { "x-test-user": "employee" } });
    expect(employee.status).toBe(403);
    expect(state.pool.query).not.toHaveBeenCalled();
  });
  it("keeps KPI domains available without an ITSM license and omits disabled reads", async () => {
    state.disabled.add("itsm");
    const response = await fetch(`${base}/api/kpis?days=7`, { headers: { "x-test-user": "admin" } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.domains).toMatchObject({ itsm: false, employees: true, cmdb: true, projects: true, risk: true });
    expect(body.domainMetrics.projects.taskCompletionRate).toBeNull();
    expect(body.serviceRequests).toBeNull();
    expect(state.pool.query.mock.calls.some(([query]) => String(query).includes("FROM incident_rows"))).toBe(false);
  });
  it.each(["0", "-7", "8", "abc", "7&days=30"])("rejects invalid or ambiguous period %s before any data reads", async days => {
    expect((await get(`?days=${days}`)).status).toBe(400);
    expect(state.reads).toHaveLength(0);
  });
  it("returns zero projects and never queries that table when Project Management is disabled", async () => {
    state.disabled.add("project_management");
    const response = await get("?days=30");
    expect(response.status).toBe(200);
    expect((await response.json()).projects.totalProjects).toBe(0);
    expect(state.reads.some(read => read.table === projects)).toBe(false);
  });
  it("keeps the dashboard available with a zero active-user fallback if the session store read fails", async () => {
    const previous = state.pool.query.getMockImplementation()!;
    state.pool.query.mockImplementation((query: string, ...args: unknown[]) =>
      query.includes('FROM "sessions"') ? Promise.reject(new Error("session table unavailable")) : previous(query, ...args));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await get("?days=30");
    expect(response.status).toBe(200);
    expect((await response.json()).presence.activeUsersNow).toBe(0);
    expect(log).toHaveBeenCalledWith("Failed to calculate active dashboard user count:", expect.any(Error));
    log.mockRestore();
  });
  it("returns unique operational queue and activity IDs when source rows repeat", async () => {
    state.pool.query.mockImplementation(async (query: string) => {
      if (query.includes("'offline_server'")) return { rows: [
        { id: "same-record", type: "offline_server", title: "Offline 1", description: "Offline", href: "/servers", priority: "critical", createdAt: new Date() },
        { id: "same-record", type: "offline_server", title: "Offline 1 duplicate", description: "Offline", href: "/servers", priority: "critical", createdAt: new Date() },
      ] };
      if (query.includes("'overdue_maintenance'")) return { rows: [
        { id: "same-record", type: "overdue_maintenance", title: "Maintenance overdue", description: "Due", href: "/maintenance", priority: "high", createdAt: new Date() },
      ] };
      if (query.includes("FROM audit_logs a")) return { rows: [
        { id: "audit-1", action: "UPDATE", tableName: "assets", recordName: "Asset 1", actorName: "Admin", timestamp: new Date().toISOString() },
        { id: "audit-1", action: "UPDATE", tableName: "assets", recordName: "Asset 1", actorName: "Admin", timestamp: new Date().toISOString() },
      ] };
      return { rows: [] };
    });
    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    const attentionIds = body.attentionQueue.map((item: { id: string }) => item.id);
    expect(new Set(attentionIds).size).toBe(attentionIds.length);
    expect(body.attentionQueue.filter((item: { id: string }) => item.id.includes("same-record"))).toHaveLength(2);
    expect(body.recentActivity).toHaveLength(1);
    expect(new Set(body.recentActivity.map((item: { id: string }) => item.id)).size).toBe(1);
  });
  it("includes change references, requester, and assignee in pending CAB attention items", async () => {
    state.pendingApprovals = [{
      id: "change-approval-1",
      title: "Database failover test",
      changeNumber: "CHG-204",
      priority: "high",
      createdAt: new Date("2026-12-01T10:00:00.000Z"),
      requestedBy: "Maya Hassan",
      assignedTo: "Omar Ali",
    }];

    const response = await get();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.attentionQueue).toContainEqual(expect.objectContaining({
      id: "change_approval:change-approval-1",
      type: "change_approval",
      recordType: "Change",
      referenceNumber: "CHG-204",
      title: "Database failover test",
      requestedBy: "Maya Hassan",
      assignedTo: "Omar Ali",
    }));
  });
  it("counts a problem as repeat-linked only when it has multiple distinct tickets", async () => {
    state.storage.getProblems.mockResolvedValue([
      { status: "open", linkedTickets: [{ ticketId: "ticket-a" }, { ticketId: "ticket-a" }] },
      { status: "open", linkedTickets: [{ ticketId: "ticket-b" }, { ticketId: "ticket-c" }] },
    ] as any);
    const response = await fetch(`${base}/api/kpis`, { headers: { "x-test-user": "admin" } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.problems.repeatProblems).toBe(1);
  });
  it("skips both incident and request reads when ITSM is disabled", async () => {
    state.disabled.add("itsm");
    const response = await get("?days=30");
    expect(response.status).toBe(200);
    expect(state.pool.query.mock.calls.some(([query]) => /FROM (incident_rows|classified)/.test(query))).toBe(false);
  });
  it.each([7, 30, 90])("uses the same service request and session aggregates on KPI Dashboard for %i days", async days => {
    const response = await fetch(`${base}/api/kpis?days=${days}`, { headers: { "x-test-user": "admin" } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.reportingWindow.days).toBe(days);
    expect(body.presence).toEqual({ activeUsersNow: 4, available: true });
    expect(body.serviceRequests).toMatchObject({ open: 7, pending: 4, inProgress: 3, completedInPeriod: 5, slaCompliance: 75 });
    expect(body.incidents).toMatchObject({ open: 6, overdue: 2, dueSoon: 1, slaCompliance: null });
    expect(body.assets).toMatchObject({ total: 6, utilization: 50, utilizationDenominator: 4 });
    expect(body.problems).toMatchObject({ open: 1, investigating: 1, knownErrors: 2, unresolved: 3 });
    expect(body.changes).toMatchObject({ successRate: 67, pendingApprovals: 3 });
    expect(Object.values(body.changes.byStatus).reduce((sum: number, value) => sum + Number(value), 0)).toBe(body.changes.total);
    const requests = state.pool.query.mock.calls.find(([query]) => String(query).includes("FROM classified"))!;
    expect(requests[1][1].toISOString()).toBe(body.reportingWindow.from);
    const incidentQuery = state.pool.query.mock.calls.find(([query]) => String(query).includes("FROM incident_rows"))!;
    expect(incidentQuery[1][2].toISOString()).toBe(body.reportingWindow.from);
  });
  it("rejects invalid KPI windows before loading any records", async () => {
    const response = await fetch(`${base}/api/kpis?days=1`, { headers: { "x-test-user": "admin" } });
    expect(response.status).toBe(400);
    expect(state.pool.query).not.toHaveBeenCalled();
    expect(state.storage.getAssets).not.toHaveBeenCalled();
  });
  it("does not load asset data for the KPI Dashboard when its module is disabled", async () => {
    state.disabled.add("asset_management");
    const response = await fetch(`${base}/api/kpis?days=7`, { headers: { "x-test-user": "admin" } });
    expect(response.status).toBe(200);
    expect(state.storage.getAssets).not.toHaveBeenCalled();
    expect((await response.json()).assets.total).toBe(0);
  });
  it("continues enforcing sign-in and executive role boundaries", async () => {
    expect((await get("", "")).status).toBe(401);
    expect((await get("?days=30", "end-user")).status).toBe(403);
    expect(state.reads).toHaveLength(0);
  });
});
