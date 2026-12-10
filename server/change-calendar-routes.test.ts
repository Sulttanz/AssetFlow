// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { PgDialect } from "drizzle-orm/pg-core";
import { changeBlackouts, changeCatalogItems, changes, systemNotifications } from "@shared/schema";

const state = vi.hoisted(() => ({
  permissions: new Map<string, string[]>(),
  plannedChanges: [] as Record<string, unknown>[],
  blackouts: [] as Record<string, any>[],
  managerRecipients: [] as string[],
  notifications: [] as Record<string, unknown>[],
  catalogItems: [] as Record<string, unknown>[],
  selectReads: [] as { table: unknown; sql?: string; params?: unknown[] }[],
  db: {
    select: vi.fn(),
    selectDistinct: vi.fn(),
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    transaction: vi.fn(),
  },
  storage: {
    getPermissions: vi.fn(),
    getRolesWithDetails: vi.fn(),
    getUserRoles: vi.fn(),
    getUserPermissions: vi.fn(),
    getModuleSetting: vi.fn(),
    getAssets: vi.fn(),
    getMaintenanceSchedules: vi.fn(),
    getBudgets: vi.fn(),
    getTickets: vi.fn(),
    getPendingCabAlertChanges: vi.fn(),
    getDisabledCabAlertChanges: vi.fn(),
    getChange: vi.fn(),
    createChange: vi.fn(),
    updateChangeWithCabStatusGuard: vi.fn(),
  },
}));

vi.mock("./db", () => ({ db: state.db, pool: { query: vi.fn().mockResolvedValue({ rows: [] }) } }));
vi.mock("./storage", () => ({ storage: state.storage }));
vi.mock("./auth", () => ({
  setupAuth: (app: express.Express) => app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
    const id = req.get("x-test-user");
    if (id) {
      req.user = { id } as express.Request["user"];
      req.isAuthenticated = () => true;
    } else {
      req.isAuthenticated = () => false;
    }
    next();
  }),
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.isAuthenticated() ? next() : res.sendStatus(401),
  requirePermission: (permission: string) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const id = (req.user as any)?.id;
    if (!(state.permissions.get(id) ?? []).includes(permission)) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }
    next();
  },
  requireAnyPermission: (...permissions: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const granted = state.permissions.get((req.user as any)?.id) ?? [];
    if (!permissions.some(permission => granted.includes(permission))) {
      return res.status(403).json({ error: "Insufficient permissions" });
    }
    next();
  },
  hashPassword: vi.fn(),
}));

import { registerRoutes } from "./routes";

describe("change calendar routes", () => {
  const dialect = new PgDialect();
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    state.storage.getPermissions.mockResolvedValue([]);
    state.storage.getRolesWithDetails.mockResolvedValue([]);
    state.storage.getUserRoles.mockResolvedValue([]);
    state.storage.getChange.mockResolvedValue(undefined);
    state.storage.createChange.mockResolvedValue({ id: "created-change" });
    state.storage.updateChangeWithCabStatusGuard.mockResolvedValue({ change: { id: "change-1" }, cabPending: false });
    state.storage.getModuleSetting.mockImplementation(async (moduleKey: string) => ({ moduleKey, enabled: true }));
    state.storage.getAssets.mockResolvedValue([]);
    state.storage.getMaintenanceSchedules.mockResolvedValue([]);
    state.storage.getBudgets.mockResolvedValue([]);
    state.storage.getTickets.mockResolvedValue([]);
    state.storage.getPendingCabAlertChanges.mockResolvedValue([]);
    state.storage.getDisabledCabAlertChanges.mockResolvedValue([]);
    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    state.permissions = new Map([["manager", ["change_manage"]], ["member", []]]);
    state.managerRecipients = ["manager"];
    state.notifications = [];
    state.catalogItems = [];
    state.storage.getUserPermissions.mockImplementation(async (id: string) => state.permissions.get(id) ?? []);
    state.storage.getUserRoles.mockResolvedValue([]);
    state.storage.getChange.mockResolvedValue(undefined);
    state.storage.createChange.mockResolvedValue({ id: "created-change" });
    state.storage.updateChangeWithCabStatusGuard.mockResolvedValue({ change: { id: "change-1" }, cabPending: false });
    state.storage.getModuleSetting.mockImplementation(async (moduleKey: string) => ({ moduleKey, enabled: true }));
    state.storage.getAssets.mockResolvedValue([]);
    state.storage.getMaintenanceSchedules.mockResolvedValue([]);
    state.storage.getBudgets.mockResolvedValue([]);
    state.storage.getTickets.mockResolvedValue([]);
    state.storage.getPendingCabAlertChanges.mockResolvedValue([]);
    state.storage.getDisabledCabAlertChanges.mockResolvedValue([]);
    state.plannedChanges = [{
      id: "change-1",
      changeNumber: "CHG-2026-001",
      title: "Database maintenance",
      status: "approved",
      type: "normal",
      scheduledStart: new Date("2026-11-12T09:00:00.000Z"),
      scheduledEnd: new Date("2026-11-12T10:00:00.000Z"),
      risk: "medium",
    }];
    state.blackouts = [{
      id: "blackout-1",
      title: "Quarter-end freeze",
      reason: "Financial close",
      startDate: "2026-11-12",
      endDate: "2026-11-14",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
    }];
    state.selectReads = [];
    state.db.transaction.mockImplementation((callback: (transaction: typeof state.db) => Promise<unknown>) => callback(state.db));

    state.db.select.mockImplementation(() => {
      let table: unknown;
      let rows: Record<string, unknown>[] = [];
      const query: any = {
        from(source: unknown) {
          table = source;
          rows = source === changes
            ? state.plannedChanges
            : source === changeBlackouts
              ? state.blackouts
              : source === systemNotifications
                ? state.notifications
              : source === changeCatalogItems
                ? state.catalogItems
                : [];
          return query;
        },
        where(condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          const compiled = dialect.sqlToQuery(condition);
          state.selectReads.push({ table, sql: compiled.sql, params: compiled.params });
          if (table === changeBlackouts && compiled.params.length === 1) {
            rows = rows.filter(row => String(row.id) === String(compiled.params[0]));
          }
          if (table === changes && compiled.params.includes("approved") && compiled.params.includes("in_progress") && !compiled.params.includes("submitted")) {
            rows = rows.filter(row => row.status === "approved" || row.status === "in_progress");
          }
          if (table === changeCatalogItems) {
            rows = rows.filter(row => row.isActive === true && compiled.params.includes(row.id));
          }
          if (table === systemNotifications) {
            const types = ["service_contract", "incident_sla", "account_security", "change_blackout"];
            const notificationType = compiled.params.find(value => typeof value === "string" && types.includes(value));
            const userId = compiled.params[0];
            rows = rows.filter(row =>
              row.userId === userId &&
              row.type === notificationType &&
              row.isRead === false,
            );
          }
          return query;
        },
        innerJoin() { return query; },
        orderBy() { return query; },
        limit() { return query; },
        then(resolve: (value: Record<string, unknown>[]) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return query;
    });
    state.db.selectDistinct.mockImplementation(() => {
      const query: any = {
        from() { return query; },
        innerJoin() { return query; },
        where() { return query; },
        then(resolve: (value: { userId: string }[]) => unknown, reject?: (reason: unknown) => unknown) {
          return Promise.resolve(state.managerRecipients.map(userId => ({ userId }))).then(resolve, reject);
        },
      };
      return query;
    });
    state.db.insert.mockImplementation((table: unknown) => {
      let values: Record<string, unknown> = {};
      const query: any = {
        values(input: Record<string, unknown> | Record<string, unknown>[]) { values = input as any; return query; },
        returning: async () => {
          if (values && Array.isArray(values)) {
            if (table === systemNotifications) state.notifications.push(...values);
            return values;
          }
          const row = { id: "blackout-created", createdAt: new Date(), updatedAt: new Date(), ...values };
          state.blackouts.push(row);
          return [row];
        },
        onConflictDoNothing: async () => {
          if (table === systemNotifications && Array.isArray(values)) state.notifications.push(...values);
        },
      };
      return query;
    });
    state.db.update.mockImplementation((source: unknown) => {
      const table = source;
      let values: Record<string, unknown> = {};
      let params: unknown[] = [];
      const query: any = {
        set(input: Record<string, unknown>) { values = input; return query; },
        where(condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          params = dialect.sqlToQuery(condition).params;
          return query;
        },
        returning: async () => {
          if (table === systemNotifications) {
            const [id, userId, type] = params.map(String);
            const index = state.notifications.findIndex(row =>
              row.id === id && row.userId === userId && row.type === type,
            );
            if (index < 0) return [];
            state.notifications[index] = { ...state.notifications[index], ...values };
            return [{ id: state.notifications[index].id }];
          }
          const id = String(params[0] ?? "");
          const index = state.blackouts.findIndex(row => row.id === id);
          if (index < 0) return [];
          state.blackouts[index] = { ...state.blackouts[index], ...values };
          return [state.blackouts[index]];
        },
      };
      // Drizzle supplies the table to update() before set().
      return query;
    });
    state.db.delete.mockImplementation(() => {
      let id = "";
      const query: any = {
        where(condition: Parameters<typeof dialect.sqlToQuery>[0]) {
          id = String(dialect.sqlToQuery(condition).params[0] ?? "");
          return query;
        },
        returning: async () => {
          const index = state.blackouts.findIndex(row => row.id === id);
          if (index < 0) return [];
          return [state.blackouts.splice(index, 1)[0]];
        },
      };
      return query;
    });
  });

  const request = (method: string, path: string, body?: Record<string, unknown>, user = "manager") =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { "x-test-user": user, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  it("returns planned changes and overlapping configured blackout periods for managers", async () => {
    const response = await request("GET", "/api/changes/calendar?from=2026-11-01&to=2026-11-30");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      changes: [{ id: "change-1", status: "approved", title: "Database maintenance" }],
      blackouts: [{ id: "blackout-1", title: "Quarter-end freeze", startDate: "2026-11-12" }],
    });
    expect(state.selectReads).toHaveLength(2);
    expect(state.selectReads[0].params).toEqual(expect.arrayContaining(["submitted", "approved", "in_progress"]));
    expect(state.selectReads[1].params).toEqual(expect.arrayContaining(["2026-11-01", "2026-11-30"]));
  });

  it("returns blackout conflicts for the selected schedule dates", async () => {
    const response = await request(
      "GET",
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-13&scheduledEnd=2026-11-16",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      blackoutConflicts: [{
        id: "blackout-1",
        title: "Quarter-end freeze",
        reason: "Financial close",
        startDate: "2026-11-12",
        endDate: "2026-11-14",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-14",
      }],
    });
    expect(state.selectReads).toHaveLength(1);
    expect(state.selectReads[0].params).toEqual(expect.arrayContaining(["2026-11-13", "2026-11-16"]));
  });

  it("returns no conflicts when the selected dates do not overlap a blackout", async () => {
    const response = await request(
      "GET",
      "/api/changes/blackout-conflicts?scheduledStart=2026-11-20&scheduledEnd=2026-11-22",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ blackoutConflicts: [] });
  });

  it("enforces locked catalog classifications when creating a change", async () => {
    state.catalogItems = [{
      id: "catalog-standard",
      isActive: true,
      changeType: "standard",
      priority: "high",
      risk: "medium",
      allowClassificationOverride: false,
    }];

    const response = await request("POST", "/api/changes", {
      title: "Catalog-governed maintenance",
      description: "Apply reviewed maintenance.",
      impact: "Brief service interruption.",
      implementationPlan: "Apply the update.",
      rollbackPlan: "Restore the previous release.",
      testPlan: "Verify service health.",
      type: "emergency",
      priority: "critical",
      risk: "critical",
      changeCatalogItemId: "catalog-standard",
    });

    expect(response.status).toBe(201);
    expect(state.storage.createChange).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "standard",
        priority: "high",
        risk: "medium",
        changeCatalogItemId: "catalog-standard",
      }),
      expect.any(Object),
    );
  });

  it("accepts manual classifications for catalog items with overrides enabled", async () => {
    state.catalogItems = [{
      id: "catalog-other",
      isActive: true,
      changeType: "normal",
      priority: "medium",
      risk: "medium",
      allowClassificationOverride: true,
    }];

    const response = await request("POST", "/api/changes", {
      title: "Unlisted change",
      description: "Describe the custom change.",
      impact: "Impact provided by requester.",
      implementationPlan: "Apply the custom change.",
      rollbackPlan: "Restore the prior configuration.",
      testPlan: "Validate the outcome.",
      type: "emergency",
      priority: "critical",
      risk: "high",
      changeCatalogItemId: "catalog-other",
    });

    expect(response.status).toBe(201);
    expect(state.storage.createChange).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "emergency",
        priority: "critical",
        risk: "high",
        changeCatalogItemId: "catalog-other",
      }),
      expect.any(Object),
    );
  });

  it("requires managers to acknowledge current blackout conflicts when creating a change", async () => {
    const response = await request("POST", "/api/changes", {
      title: "Quarter-end maintenance",
      scheduledStart: "2026-11-13",
      scheduledEnd: "2026-11-14",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
      blackoutConflicts: [{
        id: "blackout-1",
        title: "Quarter-end freeze",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-14",
      }],
    });
    expect(state.storage.createChange).not.toHaveBeenCalled();
  });

  it("requires managers to acknowledge current blackout conflicts when editing a change", async () => {
    state.storage.getChange.mockResolvedValue({
      id: "change-1",
      title: "Database maintenance",
      scheduledStart: new Date("2026-11-13T00:00:00.000Z"),
      scheduledEnd: new Date("2026-11-14T00:00:00.000Z"),
    });
    const response = await request("PUT", "/api/changes/change-1", {
      title: "Database maintenance",
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
      blackoutConflicts: [{
        id: "blackout-1",
        title: "Quarter-end freeze",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-14",
      }],
    });
    expect(state.storage.updateChangeWithCabStatusGuard).not.toHaveBeenCalled();
  });

  it.each([
    ["invalid start date", "?scheduledStart=2026-02-30&scheduledEnd=2026-03-01"],
    ["missing end date", "?scheduledStart=2026-11-13"],
    ["reversed range", "?scheduledStart=2026-11-16&scheduledEnd=2026-11-13"],
  ])("rejects an %s without querying blackout periods", async (_label, query) => {
    const response = await request("GET", `/api/changes/blackout-conflicts${query}`);

    expect(response.status).toBe(400);
    expect(state.db.select).not.toHaveBeenCalled();
  });

  it("includes UTC-adjacent scheduled windows for local calendar edges", async () => {
    state.plannedChanges = [{
      id: "change-boundary",
      changeNumber: "CHG-2027-001",
      title: "Year boundary maintenance",
      status: "approved",
      type: "normal",
      scheduledStart: new Date("2026-12-31T23:30:00.000Z"),
      scheduledEnd: new Date("2027-01-01T00:30:00.000Z"),
      risk: "medium",
    }];
    state.blackouts = [{
      id: "blackout-new-year",
      title: "New Year freeze",
      reason: null,
      startDate: "2027-01-01",
      endDate: "2027-01-01",
      createdAt: new Date("2026-12-01T00:00:00.000Z"),
    }];

    const response = await request("GET", "/api/changes/calendar?from=2027-01-01&to=2027-01-01");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      changes: [{
        id: "change-boundary",
        scheduledStart: "2026-12-31T23:30:00.000Z",
        scheduledEnd: "2027-01-01T00:30:00.000Z",
      }],
      blackouts: [{ id: "blackout-new-year", startDate: "2027-01-01", endDate: "2027-01-01" }],
    });
    expect(state.selectReads[0].params).toEqual(expect.arrayContaining([
      "2027-01-03T00:00:00.000Z",
      "2026-12-31T00:00:00.000Z",
    ]));
    expect(state.selectReads[1].params).toEqual(expect.arrayContaining(["2027-01-01"]));
  });

  it.each([
    ["invalid date", "/api/changes/calendar?from=2026-02-30&to=2026-03-01"],
    ["reversed range", "/api/changes/calendar?from=2026-11-30&to=2026-11-01"],
    ["oversized range", "/api/changes/calendar?from=2026-01-01&to=2026-03-31"],
  ])("rejects an %s without querying calendar records", async (_label, path) => {
    const response = await request("GET", path);

    expect(response.status).toBe(400);
    expect(state.db.select).not.toHaveBeenCalled();
  });

  it("notifies active change managers when a new blackout covers approved or in-progress work", async () => {
    state.managerRecipients = ["manager", "admin", "manager"];
    state.plannedChanges = [
      {
        id: "approved-change", changeNumber: "CHG-APPROVED", title: "Database release",
        status: "approved", risk: "high",
        scheduledStart: new Date("2026-12-20T08:00:00.000Z"),
        scheduledEnd: new Date("2026-12-20T09:00:00.000Z"),
      },
      {
        id: "active-change", changeNumber: "CHG-ACTIVE", title: "Network migration",
        status: "in_progress", risk: "medium",
        scheduledStart: new Date("2026-12-21T08:00:00.000Z"),
        scheduledEnd: new Date("2026-12-21T09:00:00.000Z"),
      },
      {
        id: "submitted-change", changeNumber: "CHG-SUBMITTED", title: "Proposed change",
        status: "submitted", risk: "high",
        scheduledStart: new Date("2026-12-20T08:00:00.000Z"),
        scheduledEnd: new Date("2026-12-20T09:00:00.000Z"),
      },
    ];

    const response = await request("POST", "/api/change-blackouts", {
      title: "Release freeze",
      reason: "Quarter-end close",
      startDate: "2026-12-20",
      endDate: "2026-12-22",
    });

    expect(response.status).toBe(201);
    expect(state.notifications).toHaveLength(4);
    expect(new Set(state.notifications.map(row => row.userId))).toEqual(new Set(["manager", "admin"]));
    expect(new Set(state.notifications.map(row => row.relatedId))).toEqual(new Set(["approved-change", "active-change"]));
    expect(state.notifications.every(row => row.type === "change_blackout")).toBe(true);
    expect(state.notifications.some(row => String(row.message).includes("20-12-2026–20-12-2026; blackout 20-12-2026–22-12-2026"))).toBe(true);
    expect(state.notifications.every(row => String(row.message).includes("; reason: Quarter-end close"))).toBe(true);
    expect(state.notifications.some(row => row.relatedId === "submitted-change")).toBe(false);
  });

  it("keeps blackout alerts concise when no reason is provided", async () => {
    state.managerRecipients = ["manager"];
    state.plannedChanges = [{
      id: "approved-change", changeNumber: "CHG-APPROVED", title: "Database release",
      status: "approved", risk: "high",
      scheduledStart: new Date("2026-12-20T08:00:00.000Z"),
      scheduledEnd: new Date("2026-12-20T09:00:00.000Z"),
    }];

    const response = await request("POST", "/api/change-blackouts", {
      title: "Release freeze",
      startDate: "2026-12-20",
      endDate: "2026-12-22",
    });

    expect(response.status).toBe(201);
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0].message).toBe(
      'CHG-APPROVED — Database release is affected by "Release freeze" (20-12-2026–20-12-2026; blackout 20-12-2026–22-12-2026).',
    );
  });

  it("alerts only newly covered changes when an existing blackout expands", async () => {
    state.blackouts = [{
      id: "blackout-1",
      title: "Existing freeze",
      reason: null,
      startDate: "2026-11-12",
      endDate: "2026-11-14",
    }];
    state.plannedChanges = [
      {
        id: "already-covered", changeNumber: "CHG-OLD", title: "Already protected",
        status: "approved", risk: "low",
        scheduledStart: new Date("2026-11-13T08:00:00.000Z"),
        scheduledEnd: new Date("2026-11-13T09:00:00.000Z"),
      },
      {
        id: "newly-covered", changeNumber: "CHG-NEW", title: "Newly affected",
        status: "in_progress", risk: "critical",
        scheduledStart: new Date("2026-11-15T08:00:00.000Z"),
        scheduledEnd: new Date("2026-11-15T09:00:00.000Z"),
      },
      {
        id: "submitted-change", changeNumber: "CHG-SUBMITTED", title: "Still proposed",
        status: "submitted", risk: "high",
        scheduledStart: new Date("2026-11-15T08:00:00.000Z"),
        scheduledEnd: new Date("2026-11-15T09:00:00.000Z"),
      },
    ];
    const expandedPeriod = {
      title: "Extended freeze",
      reason: "Release control",
      startDate: "2026-11-12",
      endDate: "2026-11-16",
    };

    const response = await request("PUT", "/api/change-blackouts/blackout-1", expandedPeriod);

    expect(response.status).toBe(200);
    expect(state.notifications).toHaveLength(1);
    expect(state.notifications[0]).toMatchObject({
      userId: "manager",
      type: "change_blackout",
      severity: "high",
      relatedId: "newly-covered",
    });
    expect(state.notifications[0].message).toContain("CHG-NEW — Newly affected");
    expect(state.notifications[0].message).toContain("Extended freeze");
    expect(state.notifications[0].message).toContain("; reason: Release control");

    await request("PUT", "/api/change-blackouts/blackout-1", expandedPeriod);
    expect(state.notifications).toHaveLength(1);
  });

  it("returns stored blackout notifications through the manager alerts feed", async () => {
    state.storage.getModuleSetting.mockImplementation(async (moduleKey: string) => ({
      moduleKey,
      enabled: moduleKey === "itsm",
    }));
    state.notifications = [{
      id: "notification-1",
      userId: "manager",
      type: "change_blackout",
      severity: "high",
      title: "Blackout affects CHG-2026-014",
      message: "CHG-2026-014 — Database release is affected by \"Quarter-end freeze\" (20-12-2026–20-12-2026).",
      link: "/changes?approval=change-14",
      relatedType: "change",
      relatedId: "change-14",
      dedupeKey: "change-blackout:blackout-14:2026-12-20:2026-12-22:change-14",
      isRead: false,
      createdAt: new Date("2026-12-10T00:00:00.000Z"),
    }];

    const response = await request("GET", "/api/alerts");

    expect(response.status).toBe(200);
    expect(await response.json()).toContainEqual(expect.objectContaining({
      type: "change_blackout",
      severity: "high",
      changeId: "change-14",
      message: expect.stringContaining("Quarter-end freeze"),
      link: "/changes?approval=change-14",
    }));
  });

  it("lets a manager mark their own blackout notification as read", async () => {
    state.notifications = [{
      id: "notification-1",
      userId: "manager",
      type: "change_blackout",
      isRead: false,
    }];

    const response = await request("PATCH", "/api/notifications/notification-1/read");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(state.notifications[0].isRead).toBe(true);
  });

  it.each([
    ["another user's notification", { id: "notification-1", userId: "another-manager", type: "change_blackout", isRead: false }],
    ["a different notification type", { id: "notification-1", userId: "manager", type: "account_security", isRead: false }],
  ])("does not mark %s as read", async (_label, notification) => {
    state.notifications = [notification];

    const response = await request("PATCH", "/api/notifications/notification-1/read");

    expect(response.status).toBe(404);
    expect(state.notifications[0].isRead).toBe(false);
  });

  it("requires change-management permission to mark blackout notifications as read", async () => {
    state.notifications = [{
      id: "notification-1",
      userId: "manager",
      type: "change_blackout",
      isRead: false,
    }];

    const response = await request("PATCH", "/api/notifications/notification-1/read", undefined, "member");

    expect(response.status).toBe(403);
    expect(state.notifications[0].isRead).toBe(false);
    expect(state.db.update).not.toHaveBeenCalled();
  });

  it("allows managers to create, edit, and remove blackout periods", async () => {
    const body = {
      title: "Release freeze",
      reason: "Quarter-end close",
      startDate: "2026-12-20",
      endDate: "2026-12-31",
    };
    const created = await request("POST", "/api/change-blackouts", body);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ id: "blackout-created", ...body, createdById: "manager" });

    const updated = await request("PUT", "/api/change-blackouts/blackout-created", {
      ...body,
      title: "Extended release freeze",
    });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ id: "blackout-created", title: "Extended release freeze" });

    const deleted = await request("DELETE", "/api/change-blackouts/blackout-created");
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ success: true });
    expect(state.blackouts.some(row => row.id === "blackout-created")).toBe(false);
  });

  it.each([
    ["reversed dates", { title: "Freeze", startDate: "2026-12-31", endDate: "2026-12-20" }],
    ["invalid calendar date", { title: "Freeze", startDate: "2026-02-30", endDate: "2026-03-01" }],
    ["empty title", { title: "  ", startDate: "2026-12-20", endDate: "2026-12-31" }],
  ])("rejects blackout creation with %s", async (_label, body) => {
    const response = await request("POST", "/api/change-blackouts", body);

    expect(response.status).toBe(400);
    expect(state.db.insert).not.toHaveBeenCalled();
  });

  it("keeps calendar and blackout management restricted to change managers", async () => {
    expect((await request("GET", "/api/changes/calendar?from=2026-11-01&to=2026-11-30", undefined, "member")).status).toBe(403);
    expect((await request("GET", "/api/changes/blackout-conflicts?scheduledStart=2026-11-13&scheduledEnd=2026-11-14", undefined, "member")).status).toBe(403);
    expect((await request("POST", "/api/change-blackouts", {
      title: "Unauthorized freeze", startDate: "2026-12-01", endDate: "2026-12-02",
    }, "member")).status).toBe(403);
    expect(state.db.select).not.toHaveBeenCalled();
    expect(state.db.insert).not.toHaveBeenCalled();
  });
});
