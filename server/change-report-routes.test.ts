// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import ExcelJS from "exceljs";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({
  getPermissions: vi.fn(),
  getRolesWithDetails: vi.fn(),
  getUserRoles: vi.fn(async () => [{ name: "system_admin" }]),
  getUserPermissions: vi.fn(async () => ["system_admin"]),
  getSystemSetting: vi.fn(),
  getModuleSetting: vi.fn(),
  getTickets: vi.fn(),
  getAssets: vi.fn(),
  getProblems: vi.fn(),
  getChangeReportPage: vi.fn(),
  getChangeReportMatchingIds: vi.fn(),
  getChangeReportSummary: vi.fn(),
}));

vi.mock("./storage", () => ({ storage: store }));
vi.mock("./db", () => ({ db: {}, pool: { query: async (query: string) => ({
  rows: query.includes("FROM change_approvals") ? [{ total: 4 }] : [],
}) } }));
vi.mock("./auth", () => ({
  setupAuth: (app: express.Express) => app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: "report-tester" } as express.Request["user"];
    req.isAuthenticated = () => true;
    next();
  }),
  requireAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAnyPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  hashPassword: vi.fn(),
}));

import { registerRoutes } from "./routes";
import { CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD } from "@shared/change-report";

type ReportChange = {
  id: string;
  changeNumber: string;
  title: string;
  type: string;
  status: string;
  risk: string;
  priority: string;
  createdAt: Date;
  scheduledStart?: Date | null;
  approvals: ReportApproval[];
};

describe("change report and KPI endpoints", () => {
  let server: Server;
  let baseUrl: string;
  let changes: ReportChange[];

  beforeAll(async () => {
    store.getPermissions.mockResolvedValue([]);
    store.getRolesWithDetails.mockResolvedValue([]);
    store.getSystemSetting.mockResolvedValue(undefined);
    store.getModuleSetting.mockImplementation(async (moduleKey: string) =>
      ["cmdb", "asset_management"].includes(moduleKey) ? { moduleKey, enabled: false } : undefined,
    );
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
    store.getPermissions.mockResolvedValue([]);
    store.getRolesWithDetails.mockResolvedValue([]);
    store.getSystemSetting.mockResolvedValue(undefined);
    store.getModuleSetting.mockImplementation(async (moduleKey: string) =>
      ["cmdb", "asset_management"].includes(moduleKey) ? { moduleKey, enabled: false } : undefined,
    );
    store.getTickets.mockResolvedValue([]);
    store.getAssets.mockResolvedValue([]);
    store.getProblems.mockResolvedValue([]);

    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const priorMonth = new Date(startOfMonth.getTime() - 86400000);
    const statusList = [
      "draft", "submitted", "approved", "rejected", "requested",
      "in_progress", "completed", "failed", "cancelled",
    ];
    changes = statusList.map((status, index) => ({
      id: `change-${index + 1}`,
      changeNumber: `CHG-${index + 1}`,
      title: `Report change ${index + 1}`,
      type: index === 0 || index === 8 ? "emergency" : "normal",
      status,
      risk: index === 0 ? "high" : "low",
      priority: "medium",
      createdAt: index < 4 ? new Date(startOfMonth.getTime() + index * 60000) : priorMonth,
      approvals: [],
    }));

    // Active null decisions display as pending in report rows but are not KPI pending votes.
    changes[0].approvals = [
      { id: "draft-approved", changeId: "change-1", decision: "approved", removedAt: null },
      { id: "draft-pending", changeId: "change-1", decision: "pending", removedAt: null },
      { id: "draft-null", changeId: "change-1", decision: null, removedAt: null },
      { id: "draft-removed-pending", changeId: "change-1", decision: "pending", removedAt: now },
    ];
    changes[1].approvals = [
      { id: "submitted-null", changeId: "change-2", decision: null, removedAt: null },
      { id: "submitted-removed-pending", changeId: "change-2", decision: "pending", removedAt: now },
    ];
    changes[2].approvals = [
      { id: "approved-pending", changeId: "change-3", decision: "pending", removedAt: null },
    ];

    store.getChangeReportSummary.mockImplementation(async (monthStart: Date) => {
      const count = (predicate: (change: ReportChange) => boolean) => changes.filter(predicate).length;
      return {
        total: changes.length,
        draft: count(change => change.status === "draft"),
        submitted: count(change => change.status === "submitted"),
        approved: count(change => change.status === "approved"),
        rejected: count(change => change.status === "rejected"),
        requested: count(change => change.status === "requested"),
        inProgress: count(change => change.status === "in_progress"),
        completed: count(change => change.status === "completed"),
        failed: count(change => change.status === "failed"),
        cancelled: count(change => change.status === "cancelled"),
        emergency: count(change => change.type === "emergency"),
        thisMonth: count(change => change.createdAt >= monthStart),
        pendingApprovals: changes.reduce((total, change) =>
          total + change.approvals.filter(approval =>
            !approval.removedAt && approval.decision === "pending",
          ).length, 0),
      };
    });
    store.getChangeReportPage.mockImplementation(async (options: {
      page: number;
      pageSize: number;
      search?: string;
      type?: string;
      status?: string;
      risk?: string;
      scheduledStartFrom?: Date;
      scheduledStartToExclusive?: Date;
      cursorPaging?: boolean;
      cursorChangeNumber?: string;
      changeIds?: string[];
    }) => {
      const term = options.search?.toLowerCase();
      const matching = options.changeIds
        ? options.changeIds.map(id => changes.find(change => change.id === id)).filter((change): change is ReportChange => !!change)
        : changes.filter(change =>
          (!term || `${change.changeNumber} ${change.title} ${change.type}`.toLowerCase().includes(term)) &&
          (!options.type || change.type === options.type) &&
          (!options.status || change.status === options.status) &&
          (!options.risk || change.risk === options.risk) &&
          (!options.scheduledStartFrom || (!!change.scheduledStart && change.scheduledStart >= options.scheduledStartFrom)) &&
          (!options.scheduledStartToExclusive || (!!change.scheduledStart && change.scheduledStart < options.scheduledStartToExclusive)));
      const offset = (options.page - 1) * options.pageSize;
      return {
        total: matching.length,
        changes: matching.slice(offset, offset + options.pageSize).map(change => {
          const activeApprovals = change.approvals.filter(approval => !approval.removedAt);
          return {
            id: change.id,
            changeNumber: change.changeNumber,
            title: change.title,
            type: change.type,
            status: change.status,
            risk: change.risk,
            priority: change.priority,
            scheduledStart: change.scheduledStart ?? null,
            scheduledEnd: null,
            createdAt: change.createdAt,
            requestedByLabel: null,
            assignedToLabel: null,
            activeApprovalCount: activeApprovals.length,
            approvedCount: activeApprovals.filter(approval => approval.decision === "approved").length,
            pendingCount: activeApprovals.filter(approval =>
              !approval.decision || approval.decision === "pending",
            ).length,
          };
        }),
      };
    });
    store.getChangeReportMatchingIds.mockImplementation(async (options: {
      search?: string;
      type?: string;
      status?: string;
      risk?: string;
      scheduledStartFrom?: Date;
      scheduledStartToExclusive?: Date;
    }) => {
      const term = options.search?.toLowerCase();
      const matching = changes.filter(change =>
        (!term || `${change.changeNumber} ${change.title} ${change.type}`.toLowerCase().includes(term)) &&
        (!options.type || change.type === options.type) &&
        (!options.status || change.status === options.status) &&
        (!options.risk || change.risk === options.risk) &&
        (!options.scheduledStartFrom || (!!change.scheduledStart && change.scheduledStart >= options.scheduledStartFrom)) &&
        (!options.scheduledStartToExclusive || (!!change.scheduledStart && change.scheduledStart < options.scheduledStartToExclusive)))
        .sort((left, right) => right.changeNumber.localeCompare(left.changeNumber))
        .map(change => change.id);
      return { changeIds: matching.slice(0, options.limit), total: matching.length };
    });
  });

  async function getJson(path: string) {
    const response = await fetch(`${baseUrl}${path}`);
    expect(response.status).toBe(200);
    return response.json();
  }

  it("returns complete KPI status counts, excludes cancellations from success rate, and counts actionable pending votes", async () => {
    const result = await getJson("/api/kpis");

    expect(result.changes).toEqual({
      total: 9,
      successRate: 50,
      emergencyPct: 22,
      pendingApprovals: 4,
      thisMonth: 4,
      failed: 1,
      byStatus: {
        draft: 1,
        submitted: 1,
        rejected: 1,
        requested: 1,
        approved: 1,
        in_progress: 1,
        completed: 1,
        failed: 1,
        cancelled: 1,
      },
    });
    expect(store.getChangeReportSummary).toHaveBeenCalledOnce();
  });

  it("keeps global report summary cards steady and returns report-only vote counts across filters and pages", async () => {
    const firstPage = await getJson("/api/reports/changes?page=1&pageSize=2");
    const filteredPage = await getJson("/api/reports/changes?page=1&pageSize=1&status=completed");
    const laterPage = await getJson("/api/reports/changes?page=2&pageSize=2&type=normal");
    const cursorPage = await getJson("/api/reports/changes?page=2&pageSize=2&cursorPaging=true&cursorChangeNumber=CHG-2");

    expect(firstPage.total).toBe(9);
    expect(filteredPage.total).toBe(1);
    expect(laterPage.total).toBe(7);
    expect(cursorPage.total).toBe(9);
    expect(filteredPage.summary).toEqual(firstPage.summary);
    expect(laterPage.summary).toEqual(firstPage.summary);
    expect(firstPage.summary).toMatchObject({
      total: 9,
      draft: 1,
      submitted: 1,
      approved: 1,
      rejected: 1,
      requested: 1,
      inProgress: 1,
      completed: 1,
      failed: 1,
      cancelled: 1,
      emergency: 2,
      thisMonth: 4,
      pendingApprovals: 2,
    });
    expect(firstPage.changes[0]).toMatchObject({
      activeApprovalCount: 3,
      approvedCount: 1,
      pendingCount: 2,
    });
    expect(firstPage.changes[0]).not.toHaveProperty("approvals");
    expect(firstPage.changes[1]).toMatchObject({
      activeApprovalCount: 1,
      approvedCount: 0,
      pendingCount: 1,
    });
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ page: 1, pageSize: 2 }));
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      page: 1, pageSize: 1, status: "completed",
    }));
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(3, expect.objectContaining({
      page: 2, pageSize: 2, type: "normal",
    }));
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(4, expect.objectContaining({
      page: 2, pageSize: 2, cursorPaging: true, cursorChangeNumber: "CHG-2",
    }));
  });

  it("captures matching change IDs once and loads export batches without live filters", async () => {
    const snapshot = await getJson(
      "/api/reports/changes?exportSnapshot=true&search=report&status=completed&type=normal&risk=low",
    );
    expect(snapshot.changeIds).toEqual(["change-7"]);
    expect(snapshot.total).toBe(1);
    expect(store.getChangeReportMatchingIds).toHaveBeenCalledWith(expect.objectContaining({
      search: "report",
      searchType: true,
      status: "completed",
      type: "normal",
      risk: "low",
      limit: CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD,
    }));

    const batch = await getJson(
      "/api/reports/changes?page=1&pageSize=100&cursorPaging=true&exportChangeIds=change-7",
    );
    expect(batch.total).toBe(1);
    expect(batch.changes.map((change: ReportChange) => change.id)).toEqual(["change-7"]);
    expect(store.getChangeReportPage).toHaveBeenCalledWith(expect.objectContaining({
      page: 1,
      pageSize: 1,
      cursorPaging: true,
      changeIds: ["change-7"],
    }));
    expect(store.getChangeReportPage).not.toHaveBeenCalledWith(expect.objectContaining({
      status: "completed",
      type: "normal",
      risk: "low",
    }));
  });

  it("streams more than 5,000 matching rows into a server-generated workbook", async () => {
    const largeChanges = Array.from({ length: CHANGE_REPORT_CLIENT_EXPORT_THRESHOLD + 1 }, (_, index) => ({
      id: `large-change-${index + 1}`,
      changeNumber: `CHG-${String(index + 1).padStart(6, "0")}`,
      title: `Large change ${index + 1}`,
      type: "normal",
      status: "completed",
      risk: "low",
      priority: "medium",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      scheduledStart: null,
      scheduledEnd: null,
      requestedByLabel: null,
      assignedToLabel: null,
      activeApprovalCount: 0,
      approvedCount: 0,
      pendingCount: 0,
      cabEscalationHistory: [],
      approvals: [],
      supersededCabDecisions: index === 0 ? [{
        approverLabel: "Historical CAB Approver",
        decision: "approved",
        decidedAt: "2026-10-01T12:15:00.000Z",
        reviewVersion: 1,
      }] : [],
    }));
    store.getChangeReportPage.mockImplementation(async (options: {
      pageSize: number;
      cursorChangeNumber?: string;
      includeTotal?: boolean;
    }) => {
      const matching = largeChanges
        .filter(change => !options.cursorChangeNumber || change.changeNumber < options.cursorChangeNumber)
        .sort((left, right) => right.changeNumber.localeCompare(left.changeNumber));
      return {
        changes: matching.slice(0, options.pageSize),
        total: options.includeTotal === false ? 0 : largeChanges.length,
      };
    });

    const response = await fetch(`${baseUrl}/api/reports/changes/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "Excel",
        timeZone: "UTC",
        fieldKeys: ["changeNumber", "supersededCabDecisions"],
        filters: {
          search: "",
          status: "all",
          type: "all",
          risk: "all",
          scheduledStartFrom: "",
          scheduledStartTo: "",
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("spreadsheetml.sheet");
    expect(response.headers.get("x-export-count")).toBe(String(largeChanges.length));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()));
    const sheet = workbook.getWorksheet("Report")!;
    expect(sheet.rowCount).toBe(largeChanges.length + 1);
    expect(sheet.getRow(1).values).toEqual([, "Change #", "Replaced CAB Decisions"]);
    expect(sheet.getRow(2).values).toEqual([, "CHG-005001", "None"]);
    expect(sheet.getRow(largeChanges.length + 1).values).toEqual([
      , "CHG-000001", "Review 1 · Historical CAB Approver: approved · 01-10-2026 12:15:00",
    ]);
    expect(store.getChangeReportPage).toHaveBeenCalledTimes(51);
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(1, expect.objectContaining({
      pageSize: 100,
      cursorPaging: true,
      includeTotal: true,
    }));
    expect(store.getChangeReportPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      includeTotal: false,
      cursorChangeNumber: "CHG-004902",
    }));
    expect(store.getChangeReportMatchingIds).not.toHaveBeenCalled();
  }, 30_000);

  it.each([
    ["PDF", "attachment"],
    ["Print", "inline"],
  ] as const)("generates a server-side PDF for %s with the expected disposition", async (action, disposition) => {
    const response = await fetch(`${baseUrl}/api/reports/changes/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action,
        timeZone: "UTC",
        fieldKeys: ["changeNumber"],
        filters: {
          search: "",
          status: "all",
          type: "all",
          risk: "all",
          scheduledStartFrom: "",
          scheduledStartTo: "",
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/pdf");
    expect(response.headers.get("content-disposition")).toContain(disposition);
    expect(Buffer.from(await response.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
  });

  it("includes both date boundaries and paginates only matching scheduled starts", async () => {
    changes = changes.slice(0, 4).map((change, index) => ({
      ...change,
      scheduledStart: [
        new Date("2026-10-01T23:59:59.999Z"),
        new Date("2026-10-02T00:00:00.000Z"),
        new Date("2026-10-03T23:59:59.999Z"),
        new Date("2026-10-04T00:00:00.000Z"),
      ][index],
    }));

    const result = await getJson("/api/reports/changes?page=2&pageSize=1&scheduledStartFrom=2026-10-02&scheduledStartTo=2026-10-03");

    expect(result.total).toBe(2);
    expect(result.changes).toHaveLength(1);
    expect(result.changes[0].scheduledStart).toEqual("2026-10-03T23:59:59.999Z");
    expect(store.getChangeReportPage).toHaveBeenCalledWith(expect.objectContaining({
      page: 2,
      pageSize: 1,
      scheduledStartFrom: new Date("2026-10-02T00:00:00.000Z"),
      scheduledStartToExclusive: new Date("2026-10-04T00:00:00.000Z"),
    }));

    const empty = await getJson("/api/reports/changes?scheduledStartFrom=2026-10-05");
    expect(empty.total).toBe(0);
    expect(empty.changes).toEqual([]);
  });

  it("rejects invalid or reversed scheduled start date ranges", async () => {
    const invalid = await fetch(`${baseUrl}/api/reports/changes?scheduledStartFrom=2026-02-30`);
    expect(invalid.status).toBe(400);
    const reversed = await fetch(`${baseUrl}/api/reports/changes?scheduledStartFrom=2026-10-04&scheduledStartTo=2026-10-02`);
    expect(reversed.status).toBe(400);
  });
});
