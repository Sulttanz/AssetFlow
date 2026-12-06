// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import session from "express-session";
import type { Server } from "node:http";
import { publishCabChange } from "./cab-events";
import * as projectWorkspace from "./project-workspace";

const store = vi.hoisted(() => ({
  getPermissions: vi.fn(),
  createPermission: vi.fn(),
  getRolesWithDetails: vi.fn(),
  getModuleSetting: vi.fn(),
  getUserPermissions: vi.fn(),
  getUserRoles: vi.fn(),
  getUser: vi.fn(),
  updateUser: vi.fn(),
  getAuditLogs: vi.fn(),
  getChanges: vi.fn(),
  getChangesPage: vi.fn(),
  getPendingCabAlertChanges: vi.fn(),
  getDisabledCabAlertChanges: vi.fn(),
  getChange: vi.fn(),
  getChangeApprovals: vi.fn(),
  getAllChangeApprovalRecords: vi.fn(),
  createChangeApproval: vi.fn(),
  removeChangeApproval: vi.fn(),
  updateChangeApproval: vi.fn(),
  updateChange: vi.fn(),
  updateChangeWithCabStatusGuard: vi.fn(),
  createAuditLog: vi.fn(),
  getAssets: vi.fn(),
  getMaintenanceSchedules: vi.fn(),
  getBudgets: vi.fn(),
  getTickets: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());
const alertDb = vi.hoisted(() => ({ select: vi.fn() }));
const streamAccess = vi.hoisted(() => vi.fn().mockResolvedValue(true));
const cabLeases = vi.hoisted(() => [] as Array<{
  id: string;
  userId: string;
  sessionId: string;
  expiresAt: Date;
}>);
const leaseQuery = vi.hoisted(() => vi.fn());

vi.mock("./storage", () => ({ storage: store }));
vi.mock("./db", () => ({
  db: alertDb,
  pool: {
    query: notify,
    connect: async () => ({ query: leaseQuery, release: vi.fn() }),
  },
}));
vi.mock("./auth", () => ({
  setupAuth: (app: express.Express) => {
    app.use(session({ secret: "integration-test-only", resave: false, saveUninitialized: false }));
    app.post("/test/login", (req, res) => {
      if (!["manager", "alice", "bob"].includes(req.body.userId)) return res.sendStatus(400);
      (req.session as session.Session & { userId?: string }).userId = req.body.userId;
      res.sendStatus(204);
    });
    app.use((req, _res, next) => {
      const id = (req.session as session.Session & { userId?: string }).userId;
      req.isAuthenticated = () => !!id;
      if (id) req.user = { id } as express.Request["user"];
      next();
    });
  },
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.isAuthenticated() ? next() : res.sendStatus(401),
  requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAnyPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  hashPassword: vi.fn(),
  invalidateUserSessions: vi.fn().mockResolvedValue(undefined),
  withUserSessionLock: async (_userId: string, operation: () => Promise<unknown>) => operation(),
  cabStreamHasAccess: streamAccess,
}));

import { registerRoutes } from "./routes";

type Approval = {
  id: string;
  changeId: string;
  approverId: string | null;
  originalApproverId: string;
  decision: string | null;
  removedAt: Date | null;
  removedById: string | null;
  decidedAt: Date | null;
};

describe("CAB route notifications across signed-in sessions", () => {
  let server: Server;
  let baseUrl: string;
  let approvals: Approval[];
  let change: { id: string; changeNumber: string; title: string; type: string; status: string };
  const streams: Array<{ abort: () => void; closed: Promise<void> }> = [];

  beforeAll(async () => {
    store.getPermissions.mockResolvedValue([
      { id: "ticket-view", name: "ticket_view_all" },
      { id: "ticket-manage", name: "ticket_manage" },
    ]);
    store.createPermission.mockImplementation(async (permission: { name: string }) => ({
      ...permission,
      id: `permission-${permission.name}`,
    }));
    store.getRolesWithDetails.mockResolvedValue([]);
    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    streams.forEach(stream => stream.abort());
    await Promise.all(streams.map(stream => stream.closed));
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    store.updateChangeWithCabStatusGuard.mockReset();
    vi.spyOn(projectWorkspace, "getProjectRiskReviewAlerts").mockResolvedValue([]);
    vi.spyOn(projectWorkspace, "getUnownedProjectRiskReviewAlerts").mockResolvedValue([]);
    cabLeases.length = 0;
    alertDb.select.mockImplementation(() => {
      const query: any = {};
      query.from = vi.fn(() => query);
      query.where = vi.fn(() => query);
      query.orderBy = vi.fn(() => query);
      query.limit = vi.fn().mockResolvedValue([]);
      return query;
    });
    leaseQuery.mockImplementation(async (sql: string, parameters: any[] = []) => {
      const statement = sql.replace(/\s+/g, " ").trim();
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement) ||
          statement.startsWith("SELECT pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
      if (statement.startsWith("DELETE FROM cab_stream_leases WHERE user_id =")) {
        const [userId, now] = parameters as [string, Date];
        const before = cabLeases.length;
        cabLeases.splice(0, cabLeases.length, ...cabLeases.filter(lease =>
          lease.userId !== userId || lease.expiresAt > now));
        return { rows: [], rowCount: before - cabLeases.length };
      }
      if (statement.startsWith("SELECT COUNT(*)::int AS user_count")) {
        const [userId, sessionId, now] = parameters as [string, string, Date];
        const active = cabLeases.filter(lease => lease.userId === userId && lease.expiresAt > now);
        return {
          rows: [{
            user_count: active.length,
            session_count: active.filter(lease => lease.sessionId === sessionId).length,
          }],
          rowCount: 1,
        };
      }
      if (statement.startsWith("INSERT INTO cab_stream_leases")) {
        const [id, userId, sessionId, expiresAt] = parameters as [string, string, string, Date];
        cabLeases.push({ id, userId, sessionId, expiresAt });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected CAB lease query: ${statement}`);
    });
    approvals = [];
    change = { id: "change-1", changeNumber: "CHG-000001", title: "Upgrade network", type: "normal", status: "draft" };
    store.getModuleSetting.mockImplementation(async (moduleKey: string) =>
      ["cmdb", "asset_management"].includes(moduleKey) ? { moduleKey, enabled: false } : undefined,
    );
    store.getUserPermissions.mockImplementation(async (id: string) => id === "manager" ? ["change_manage", "ticket_view_all"] : ["ticket_view_all"]);
    store.getUserRoles.mockResolvedValue([]);
    store.getUser.mockResolvedValue(undefined);
    store.getAuditLogs.mockResolvedValue([]);
    store.createAuditLog.mockResolvedValue({});
    notify.mockImplementation(async (sql: string, parameters: any[] = []) => {
      const statement = sql.replace(/\s+/g, " ").trim();
      if (statement.startsWith("UPDATE cab_stream_leases SET expires_at")) {
        const [id, expiresAt, now] = parameters as [string, Date, Date];
        const lease = cabLeases.find(item => item.id === id && item.expiresAt > now);
        if (lease) lease.expiresAt = expiresAt;
        return { rows: lease ? [{ id }] : [], rowCount: lease ? 1 : 0 };
      }
      if (statement.startsWith("DELETE FROM cab_stream_leases WHERE id =")) {
        const [id] = parameters as [string];
        const before = cabLeases.length;
        cabLeases.splice(0, cabLeases.length, ...cabLeases.filter(lease => lease.id !== id));
        return { rows: [], rowCount: before - cabLeases.length };
      }
      return { rows: [], rowCount: 0 };
    });
    for (const method of ["getAssets", "getMaintenanceSchedules", "getBudgets", "getTickets"]) {
      store[method as "getAssets"].mockResolvedValue([]);
    }
    const active = () => approvals.filter(a => !a.removedAt);
    store.getChanges.mockImplementation(async () => [{ ...change, approvals: active().map(a => ({ ...a })) }]);
    store.getChangesPage.mockImplementation(async () => ({ changes: [{ ...change, approvals: active().map(a => ({ ...a })) }], total: 1 }));
    store.getPendingCabAlertChanges.mockImplementation(async (userId: string) =>
      approvals.some(a => a.approverId === userId && !a.removedAt && (a.decision === "pending" || a.decision === null))
        ? [{ id: change.id, changeNumber: change.changeNumber, title: change.title, type: change.type }]
        : []);
    store.getDisabledCabAlertChanges.mockResolvedValue([]);
    store.getChange.mockImplementation(async () => ({ ...change, approvals: active().map(a => ({ ...a })) }));
    store.getChangeApprovals.mockImplementation(async () => active().map(a => ({ ...a })));
    store.getAllChangeApprovalRecords.mockImplementation(async () => approvals.map(a => ({ ...a })));
    store.createChangeApproval.mockImplementation(async ({ changeId, approverId, decision }: { changeId: string; approverId: string; decision: string }) => {
      const history = approvals.filter(a =>
        a.changeId === changeId && (a.originalApproverId === approverId || a.approverId === approverId));
      if (history.some(a => a.removedAt)) {
        throw Object.assign(new Error("This CAB member was removed from the change and cannot be re-added"), {
          code: "CAB_APPROVER_REMOVED",
        });
      }
      if (history.length > 0) {
        throw Object.assign(new Error("This CAB member is already assigned to the change"), {
          code: "CAB_APPROVER_DUPLICATE",
        });
      }
      const record: Approval = {
        id: `approval-${approvals.length + 1}`, changeId, approverId, originalApproverId: approverId,
        decision, removedAt: null, removedById: null, decidedAt: null,
      };
      approvals.push(record);
      return { ...record };
    });
    store.removeChangeApproval.mockImplementation(async (id: string, removedById: string) => {
      const record = active().find(a => a.id === id && a.decision === "pending");
      if (!record) return undefined;
      record.removedAt = new Date();
      record.removedById = removedById;
      record.approverId = null;
      return { ...record };
    });
    store.updateChangeApproval.mockImplementation(async (_changeId: string, id: string, decision: string) => {
      const record = active().find(a => a.id === id && a.decision === "pending");
      if (!record) return undefined;
      record.decision = decision;
      record.decidedAt = new Date();
      if (active().every(a => a.decision === "approved")) change.status = "approved";
      return { ...record };
    });
    store.updateChange.mockImplementation(async (_id: string, patch: { status: string }) => {
      change.status = patch.status;
      return { ...change };
    });
  });

  async function login(userId: string) {
    const response = await fetch(`${baseUrl}/test/login`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ userId }),
    });
    expect(response.status).toBe(204);
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toBeTruthy();
    return cookie!.split(";")[0];
  }

  function request(path: string, cookie: string, method = "GET", body?: object) {
    return fetch(baseUrl + path, {
      method, headers: { cookie, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  it("includes project risk reminders for the signed-in owner outside the project workspace", async () => {
    const alice = await login("alice");
    const reminder = {
      type: "project_risk_review" as const, severity: "medium" as const,
      title: "Risk review due soon: Cutover", message: "Project — Cutover: review due soon",
      riskId: "risk-1", projectId: "project-1", link: "/projects/project-1?tab=risks",
    };
    vi.mocked(projectWorkspace.getProjectRiskReviewAlerts).mockResolvedValue([reminder]);
    const response = await request("/api/alerts", alice);
    expect(response.status).toBe(200);
    expect(await response.json()).toContainEqual(reminder);
    expect(projectWorkspace.getProjectRiskReviewAlerts).toHaveBeenCalledWith("alice", expect.any(Date));
  });

  it("includes manager-only risk review alerts in the project review group", async () => {
    const manager = await login("manager");
    const alert = {
      type: "project_risk_review_unassigned" as const,
      severity: "medium" as const,
      title: "Risk review needs an owner: Cutover",
      message: "Project — Cutover: review is due soon, and no active owner is assigned.",
      riskId: "risk-unassigned",
      projectId: "project-1",
      link: "/projects/project-1?tab=risks",
    };
    vi.mocked(projectWorkspace.getUnownedProjectRiskReviewAlerts).mockResolvedValue([alert]);

    const response = await request("/api/alerts", manager);
    expect(response.status).toBe(200);
    expect(await response.json()).toContainEqual(alert);
    expect(projectWorkspace.getUnownedProjectRiskReviewAlerts).toHaveBeenCalledWith("manager", expect.any(Date));
  });

  it("skips risk data entirely while project management is disabled", async () => {
    const alice = await login("alice");
    store.getModuleSetting.mockImplementation(async (key: string) =>
      ({ moduleKey: key, enabled: key !== "project_management" }));
    const response = await request("/api/alerts", alice);
    expect(response.status).toBe(200);
    expect((await response.json()).filter((alert: { type: string }) =>
      ["project_risk_review", "project_risk_review_unassigned"].includes(alert.type),
    )).toEqual([]);
    expect(projectWorkspace.getProjectRiskReviewAlerts).not.toHaveBeenCalled();
    expect(projectWorkspace.getUnownedProjectRiskReviewAlerts).not.toHaveBeenCalled();
  });

  it("builds CAB alerts from the signed-in user's pending-change projection, not the full change history", async () => {
      const alice = await login("alice");
    change.type = "emergency";
    store.getPendingCabAlertChanges.mockResolvedValueOnce([
      { id: change.id, changeNumber: change.changeNumber, title: change.title, type: change.type },
    ]);

    const response = await request("/api/alerts", alice);

    expect(response.status).toBe(200);
    expect((await response.json()).filter((alert: { type: string }) => alert.type === "cab")).toEqual([
      {
        type: "cab",
        severity: "high",
        title: "CAB Vote Pending: CHG-000001",
        message: "Upgrade network is waiting for your CAB decision",
        changeId: "change-1",
        link: "/changes?approval=change-1",
      },
    ]);
    expect(store.getPendingCabAlertChanges).toHaveBeenCalledWith("alice");
    expect(store.getChanges).not.toHaveBeenCalled();
  });

  it("shows blocked pending CAB assignments to change managers only", async () => {
    const manager = await login("manager");
    const disabledReviewer = {
      id: change.id,
      changeNumber: change.changeNumber,
      title: change.title,
      type: change.type,
      approverLabel: "Disabled Reviewer",
      approverAccountStatus: "disabled" as const,
    };
    store.getDisabledCabAlertChanges.mockResolvedValueOnce([
      disabledReviewer,
      { ...disabledReviewer },
      {
        ...disabledReviewer,
        approverLabel: "Another Disabled Reviewer",
      },
      {
        id: change.id,
        changeNumber: change.changeNumber,
        title: change.title,
        type: change.type,
        approverLabel: "Former Reviewer",
        approverAccountStatus: "deleted",
      },
    ]);

    const response = await request("/api/alerts", manager);

    expect(response.status).toBe(200);
    const managerBlockers = (await response.json()).filter((alert: { title: string }) =>
      alert.title.startsWith("Blocked CAB:"));
    expect(managerBlockers).toEqual([
      {
        type: "cab",
        severity: "high",
        title: "Blocked CAB: CHG-000001",
        message: "CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approvers Disabled Reviewer, Another Disabled Reviewer and deleted CAB approver Former Reviewer. Remove the assignment and add an active approver.",
        changeId: "change-1",
        link: "/changes?approval=change-1",
      },
    ]);
    expect(managerBlockers).toHaveLength(1);
    const listedDisabledReviewerNames = managerBlockers[0].message
      .match(/disabled CAB approvers (.+?) and deleted CAB approver/)?.[1];
    expect(listedDisabledReviewerNames?.split(", ")).toEqual([
      "Disabled Reviewer",
      "Another Disabled Reviewer",
    ]);
    expect(store.getDisabledCabAlertChanges).toHaveBeenCalledTimes(1);
    expect(store.getDisabledCabAlertChanges).toHaveBeenCalledWith();

    const ordinaryUser = await login("alice");
    await request("/api/alerts", ordinaryUser);
    expect(store.getDisabledCabAlertChanges).toHaveBeenCalledTimes(1);
  });

  it("uses the saved CAB assignment label in alerts after the current profile is renamed", async () => {
    const manager = await login("manager");
    const currentProfile = {
      id: "alice",
      username: "alice",
      firstName: "Casey",
      lastName: "Reviewer",
    };
    const assignmentTimeLabel = `${currentProfile.firstName} ${currentProfile.lastName}`;
    store.getUser.mockImplementation(async (id: string) => id === "alice" ? currentProfile : undefined);

    // The saved assignment label is a snapshot; the current profile changes later.
    currentProfile.firstName = "Updated";
    currentProfile.lastName = "Profile";
    expect(await store.getUser("alice")).toMatchObject({
      firstName: "Updated",
      lastName: "Profile",
    });
    store.getUser.mockClear();
    store.getDisabledCabAlertChanges.mockResolvedValueOnce([{
      id: change.id,
      changeNumber: change.changeNumber,
      title: change.title,
      type: change.type,
      approverLabel: assignmentTimeLabel,
      approverAccountStatus: "disabled",
    }]);

    const response = await request("/api/alerts", manager);
    const alerts = (await response.json()).filter((alert: { title: string }) =>
      alert.title.startsWith("Blocked CAB:"));

    expect(response.status).toBe(200);
    expect(alerts).toEqual([{
      type: "cab",
      severity: "high",
      title: "Blocked CAB: CHG-000001",
      message: "CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approver Casey Reviewer. Remove the assignment and add an active approver.",
      changeId: "change-1",
      link: "/changes?approval=change-1",
    }]);
    expect(JSON.stringify(alerts)).not.toContain("Updated Profile");
    expect(store.getUser).not.toHaveBeenCalled();
  });

  it("hides manager blockers after a change starts or closes without removing its pending approval history", async () => {
    const manager = await login("manager");
    const assignedApproval: Approval = {
      id: "approval-disabled-alice",
      changeId: change.id,
      approverId: null,
      originalApproverId: "alice",
      decision: "pending",
      removedAt: null,
      removedById: null,
      decidedAt: null,
    };
    approvals.push(assignedApproval);
    store.getDisabledCabAlertChanges.mockImplementation(async () =>
      change.status === "submitted" ? [{
        id: change.id,
        changeNumber: change.changeNumber,
        title: change.title,
        type: change.type,
        approverLabel: "Former Reviewer",
        approverAccountStatus: "deleted",
      }] : []);

    change.status = "submitted";
    const submittedResponse = await request("/api/alerts", manager);
    expect((await submittedResponse.json()).filter((alert: { title: string }) => alert.title.startsWith("Blocked CAB:")))
      .toHaveLength(1);

    for (const status of ["in_progress", "completed"]) {
      change.status = status;
      const response = await request("/api/alerts", manager);
      expect(response.status).toBe(200);
      expect((await response.json()).filter((alert: { title: string }) => alert.title.startsWith("Blocked CAB:")))
        .toEqual([]);

      const historyResponse = await request("/api/changes?page=1&pageSize=25", manager);
      expect(historyResponse.status).toBe(200);
      expect((await historyResponse.json()).changes[0].approvals).toMatchObject([{
        id: assignedApproval.id,
        decision: "pending",
        removedAt: null,
      }]);
    }
  });

  it("restores a manager blocker when a rejected change is resubmitted with a pending deleted approver", async () => {
    const manager = await login("manager");
    const assignedApproval: Approval = {
      id: "approval-deleted-reviewer",
      changeId: change.id,
      approverId: null,
      originalApproverId: "deleted-reviewer",
      decision: "pending",
      removedAt: null,
      removedById: null,
      decidedAt: null,
    };
    approvals.push(assignedApproval);
    change.status = "rejected";
    store.getDisabledCabAlertChanges.mockImplementation(async () =>
      change.status === "submitted" ? [{
        id: change.id,
        changeNumber: change.changeNumber,
        title: change.title,
        type: change.type,
        approverLabel: "Former Reviewer",
        approverAccountStatus: "deleted",
      }] : []);

    const rejectedAlertsResponse = await request("/api/alerts", manager);
    expect(rejectedAlertsResponse.status).toBe(200);
    expect((await rejectedAlertsResponse.json()).filter((alert: { title: string }) =>
      alert.title.startsWith("Blocked CAB:"))).toEqual([]);

    const rejectedHistoryResponse = await request("/api/changes?page=1&pageSize=25", manager);
    expect((await rejectedHistoryResponse.json()).changes[0].approvals).toMatchObject([{
      id: assignedApproval.id,
      decision: "pending",
      removedAt: null,
    }]);

    store.updateChangeWithCabStatusGuard.mockImplementationOnce(async (
      changeId: string,
      updates: Record<string, unknown>,
      options: { allowedCurrentStatuses: string[] },
    ) => {
      expect(changeId).toBe(change.id);
      expect(options.allowedCurrentStatuses).toEqual(["draft", "rejected"]);
      if (change.status !== "rejected") return { statusInvalid: true };
      change.status = String(updates.status);
      return { change: { ...change } };
    });
    const submitResponse = await request(`/api/changes/${change.id}/submit`, manager, "POST");
    expect(submitResponse.status).toBe(200);
    expect((await submitResponse.json()).status).toBe("submitted");

    const resubmittedAlertsResponse = await request("/api/alerts", manager);
    const blockers = (await resubmittedAlertsResponse.json()).filter((alert: { title: string }) =>
      alert.title.startsWith("Blocked CAB:"));
    expect(blockers).toMatchObject([{
      type: "cab",
      title: `Blocked CAB: ${change.changeNumber}`,
      changeId: change.id,
      link: `/changes?approval=${change.id}`,
    }]);

    const resubmittedHistoryResponse = await request("/api/changes?page=1&pageSize=25", manager);
    expect((await resubmittedHistoryResponse.json()).changes[0].approvals).toMatchObject([{
      id: assignedApproval.id,
      decision: "pending",
      removedAt: null,
    }]);
  });

  it("restores a manager blocker when a reactivated reviewer is disabled again", async () => {
    const manager = await login("manager");
    const inactiveApproverIds = new Set(["alice", "bob"]);
    const assignedApprovals: Approval[] = [
      {
        id: "approval-disabled-alice",
        changeId: change.id,
        approverId: "alice",
        originalApproverId: "alice",
        decision: "pending",
        removedAt: null,
        removedById: null,
        decidedAt: null,
      },
      {
        id: "approval-disabled-bob",
        changeId: change.id,
        approverId: "bob",
        originalApproverId: "bob",
        decision: "pending",
        removedAt: null,
        removedById: null,
        decidedAt: null,
      },
    ];
    const unrelatedCabAlert = {
      id: "change-2",
      changeNumber: "CHG-000002",
      title: "Other CAB review",
      type: "emergency",
    };
    approvals.push(...assignedApprovals);
    store.getPendingCabAlertChanges.mockImplementation(async (userId: string) =>
      userId === "manager" ? [unrelatedCabAlert] : []);
    store.getDisabledCabAlertChanges.mockImplementation(async () => [
      { approverId: "alice", approverLabel: "Disabled Reviewer" },
      { approverId: "bob", approverLabel: "Another Disabled Reviewer" },
    ]
      .filter(approver => inactiveApproverIds.has(approver.approverId))
      .map(approver => ({
        id: change.id,
        changeNumber: change.changeNumber,
        title: change.title,
        type: change.type,
        approverLabel: approver.approverLabel,
        approverAccountStatus: "disabled" as const,
      })));

    const blockedResponse = await request("/api/alerts", manager);
    expect(blockedResponse.status).toBe(200);
    expect((await blockedResponse.json()).filter((alert: { type: string }) => alert.type === "cab")).toMatchObject([
      {
        title: "CAB Vote Pending: CHG-000002",
        changeId: "change-2",
        link: "/changes?approval=change-2",
      },
      {
        title: "Blocked CAB: CHG-000001",
        message: "CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approvers Disabled Reviewer, Another Disabled Reviewer. Remove the assignment and add an active approver.",
        changeId: "change-1",
        link: "/changes?approval=change-1",
      },
    ]);

    inactiveApproverIds.delete("alice");
    const refreshedResponse = await request("/api/alerts", manager);
    expect(refreshedResponse.status).toBe(200);
    expect((await refreshedResponse.json()).filter((alert: { type: string }) => alert.type === "cab")).toMatchObject([
      {
        type: "cab",
        severity: "high",
        title: "CAB Vote Pending: CHG-000002",
        message: "Other CAB review is waiting for your CAB decision",
        changeId: "change-2",
        link: "/changes?approval=change-2",
      },
      {
        type: "cab",
        severity: "high",
        title: "Blocked CAB: CHG-000001",
        message: "CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approver Another Disabled Reviewer. Remove the assignment and add an active approver.",
        changeId: "change-1",
        link: "/changes?approval=change-1",
      },
    ]);

    inactiveApproverIds.delete("bob");
    const activeResponse = await request("/api/alerts", manager);
    expect(activeResponse.status).toBe(200);
    expect((await activeResponse.json()).filter((alert: { type: string }) => alert.type === "cab")).toEqual([
      {
        type: "cab",
        severity: "high",
        title: "CAB Vote Pending: CHG-000002",
        message: "Other CAB review is waiting for your CAB decision",
        changeId: "change-2",
        link: "/changes?approval=change-2",
      },
    ]);

    inactiveApproverIds.add("alice");
    const disabledAgainResponse = await request("/api/alerts", manager);
    expect(disabledAgainResponse.status).toBe(200);
    expect((await disabledAgainResponse.json()).filter((alert: { type: string }) => alert.type === "cab")).toMatchObject([
      {
        type: "cab",
        severity: "high",
        title: "CAB Vote Pending: CHG-000002",
        message: "Other CAB review is waiting for your CAB decision",
        changeId: "change-2",
        link: "/changes?approval=change-2",
      },
      {
        type: "cab",
        severity: "high",
        title: "Blocked CAB: CHG-000001",
        message: "CHG-000001 — Upgrade network is blocked by a pending assignment for disabled CAB approver Disabled Reviewer. Remove the assignment and add an active approver.",
        changeId: "change-1",
        link: "/changes?approval=change-1",
      },
    ]);
    expect(store.getDisabledCabAlertChanges).toHaveBeenCalledTimes(4);

    const changesResponse = await request("/api/changes?page=1&pageSize=25", manager);
    expect(changesResponse.status).toBe(200);
    expect((await changesResponse.json()).changes[0].approvals).toMatchObject([
      { id: "approval-disabled-alice", approverId: "alice", decision: "pending", removedAt: null },
      { id: "approval-disabled-bob", approverId: "bob", decision: "pending", removedAt: null },
    ]);
  });

  async function openStream(
    cookie: string,
    endpoint = "/api/changes/events",
    eventName = "cab-change",
  ) {
    const controller = new AbortController();
    const response = await fetch(`${baseUrl}${endpoint}`, {
      headers: { cookie }, signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let signals = 0;
    let consumed = 0;
    let wake: (() => void) | undefined;
    const closed = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
          let boundary: number;
          while ((boundary = pending.indexOf("\n\n")) !== -1) {
            const event = pending.slice(0, boundary);
            pending = pending.slice(boundary + 2);
            if (event.startsWith(`event: ${eventName}\n`)) {
              signals++;
              wake?.();
            }
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    })();
    const stream = {
      get count() { return signals; },
      async next() {
        const expected = consumed + 1;
        if (signals < expected) {
          await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => {
              wake = undefined;
              reject(new Error("CAB signal timed out"));
            }, 1000);
            wake = () => { clearTimeout(timeout); resolve(); };
            if (signals >= expected) wake();
          });
        }
        consumed = expected;
        wake = undefined;
      },
      abort: () => controller.abort(),
      closed,
    };
    streams.push(stream);
    return stream;
  }

  it("signals manager streams when a pending CAB approver is disabled or re-enabled", async () => {
    const manager = await login("manager");
    const approval: Approval = {
      id: "approval-account-status-change",
      changeId: change.id,
      approverId: "reviewer",
      originalApproverId: "reviewer",
      decision: "pending",
      removedAt: null,
      removedById: null,
      decidedAt: null,
    };
    approvals.push(approval);
    const assignmentBefore = { ...approval };
    let reviewerAccount = {
      id: "reviewer",
      username: "reviewer",
      email: "reviewer@example.invalid",
      firstName: "Casey",
      lastName: "Reviewer",
      isActive: true,
    };
    store.getUser.mockImplementation(async (id: string) =>
      id === reviewerAccount.id ? { ...reviewerAccount } : undefined,
    );
    store.updateUser.mockImplementation(async (_id: string, patch: Partial<typeof reviewerAccount>) => {
      reviewerAccount = { ...reviewerAccount, ...patch };
      return { ...reviewerAccount };
    });
    store.getDisabledCabAlertChanges.mockImplementation(async () => reviewerAccount.isActive ? [] : [{
      id: change.id,
      changeNumber: change.changeNumber,
      title: change.title,
      type: change.type,
      approverLabel: "Casey Reviewer",
      approverAccountStatus: "disabled",
    }]);

    const stream = await openStream(manager);
    try {
      const getBlockedAlerts = async () => {
        const response = await request("/api/alerts", manager);
        expect(response.status).toBe(200);
        return (await response.json()).filter((alert: { title: string }) =>
          alert.title.startsWith("Blocked CAB:"));
      };
      expect(await getBlockedAlerts()).toEqual([]);

      const disableResponse = await request("/api/users/reviewer", manager, "PUT", { isActive: false });
      expect(disableResponse.status).toBe(200);
      await stream.next();
      expect(await getBlockedAlerts()).toHaveLength(1);
      expect(reviewerAccount.isActive).toBe(false);

      const enableResponse = await request("/api/users/reviewer", manager, "PUT", { isActive: true });
      expect(enableResponse.status).toBe(200);
      await stream.next();
      expect(await getBlockedAlerts()).toEqual([]);
      expect(reviewerAccount.isActive).toBe(true);
      expect(approvals).toEqual([assignmentBefore]);
    } finally {
      stream.abort();
      await stream.closed;
    }
    await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
  });

  it("returns a retryable error when lease admission fails and admits a later request", async () => {
    const cookie = await login("alice");
    const normalLeaseQuery = leaseQuery.getMockImplementation()!;
    leaseQuery.mockImplementation(async (sql: string, parameters: any[] = []) => {
      const statement = sql.replace(/\s+/g, " ").trim();
      if (statement.startsWith("SELECT pg_advisory_xact_lock")) {
        throw new Error("Temporary CAB lease database failure");
      }
      return normalLeaseQuery(sql, parameters);
    });

    const failedResponse = await request("/api/changes/events", cookie);
    expect(failedResponse.status).toBe(503);
    expect(failedResponse.headers.get("content-type")).not.toContain("text/event-stream");
    expect(failedResponse.headers.get("cache-control")).toBeNull();
    expect(await failedResponse.json()).toMatchObject({
      message: "CAB alert connections are temporarily unavailable",
    });
    expect(cabLeases).toHaveLength(0);

    leaseQuery.mockImplementation(normalLeaseQuery);
    const recoveredStream = await openStream(cookie);
    try {
      expect(cabLeases).toHaveLength(1);
    } finally {
      recoveredStream.abort();
      await recoveredStream.closed;
    }
    await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
  });

  it("keeps an active CAB stream live when another tab's lease admission fails", async () => {
    const cookie = await login("alice");
    const activeStream = await openStream(cookie);
    const existingLeaseId = cabLeases[0]?.id;
    const normalLeaseQuery = leaseQuery.getMockImplementation()!;
    let activeStreamClosed = false;
    void activeStream.closed.then(() => { activeStreamClosed = true; });

    try {
      expect(existingLeaseId).toBeTruthy();
      expect(cabLeases).toHaveLength(1);
      leaseQuery.mockImplementation(async (sql: string, parameters: any[] = []) => {
        const statement = sql.replace(/\s+/g, " ").trim();
        if (statement.startsWith("SELECT pg_advisory_xact_lock")) {
          throw new Error("Temporary CAB lease database failure");
        }
        return normalLeaseQuery(sql, parameters);
      });

      const failedResponse = await request("/api/changes/events", cookie);
      expect(failedResponse.status).toBe(503);
      expect(failedResponse.headers.get("content-type")).not.toContain("text/event-stream");
      expect(failedResponse.headers.get("cache-control")).toBeNull();
      expect(await failedResponse.json()).toMatchObject({
        message: "CAB alert connections are temporarily unavailable",
      });
      expect(cabLeases).toHaveLength(1);
      expect(cabLeases[0]?.id).toBe(existingLeaseId);
      expect(activeStreamClosed).toBe(false);

      leaseQuery.mockImplementation(normalLeaseQuery);
      await publishCabChange();
      await activeStream.next();
      expect(activeStream.count).toBe(1);
      expect(activeStreamClosed).toBe(false);
    } finally {
      leaseQuery.mockImplementation(normalLeaseQuery);
      activeStream.abort();
      await activeStream.closed;
    }
    await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
  });

  it("returns a retryable error for module-settings events and admits a later request", async () => {
    const cookie = await login("alice");
    const normalLeaseQuery = leaseQuery.getMockImplementation()!;
    leaseQuery.mockImplementation(async (sql: string, parameters: any[] = []) => {
      const statement = sql.replace(/\s+/g, " ").trim();
      if (statement.startsWith("SELECT pg_advisory_xact_lock")) {
        throw new Error("Temporary CAB lease database failure");
      }
      return normalLeaseQuery(sql, parameters);
    });

    const failedResponse = await request("/api/module-settings/events", cookie);
    expect(failedResponse.status).toBe(503);
    expect(failedResponse.headers.get("content-type")).not.toContain("text/event-stream");
    expect(failedResponse.headers.get("cache-control")).toBeNull();
    expect(await failedResponse.json()).toMatchObject({
      message: "CAB alert connections are temporarily unavailable",
    });
    expect(cabLeases).toHaveLength(0);

    leaseQuery.mockImplementation(normalLeaseQuery);
    const recoveredStream = await openStream(
      cookie,
      "/api/module-settings/events",
      "itsm-enabled",
    );
    try {
      expect(cabLeases).toHaveLength(1);
    } finally {
      recoveredStream.abort();
      await recoveredStream.closed;
    }
    await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
  });

  async function view(cookie: string) {
    const [alerts, changes] = await Promise.all([
      request("/api/alerts", cookie), request("/api/changes?page=1&pageSize=25", cookie),
    ]);
    expect(alerts.status).toBe(200);
    expect(changes.status).toBe(200);
    return { alerts: (await alerts.json()) as Array<{ type: string; changeId: string; link: string }>,
      changes: ((await changes.json()) as { changes: Array<{ status: string; approvals: Approval[] }> }).changes };
  }

  it("returns captured actor names for deleted users and leaves unknown legacy actors unnamed", async () => {
    const manager = await login("manager");
    store.getAuditLogs.mockResolvedValue([
      {
        id: "deleted-actor-log",
        userId: null,
        actorName: "Former Audit Actor",
        action: "UPDATE",
        tableName: "users",
        recordId: "target-user",
        recordName: "target",
        oldValues: null,
        newValues: null,
        timestamp: new Date("2026-01-01T00:00:00Z"),
        ipAddress: null,
        userAgent: null,
      },
      {
        id: "unknown-legacy-actor-log",
        userId: null,
        actorName: null,
        action: "DELETE",
        tableName: "users",
        recordId: "older-user",
        recordName: "older",
        oldValues: null,
        newValues: null,
        timestamp: new Date("2025-01-01T00:00:00Z"),
        ipAddress: null,
        userAgent: null,
      },
    ] as never);

    const response = await request("/api/audit-logs", manager);
    expect(response.status).toBe(200);
    const logs = await response.json();
    expect(logs[0]).toMatchObject({
      userId: null,
      actorName: "Former Audit Actor",
      userFullName: "Former Audit Actor",
      username: null,
    });
    expect(logs[1]).toMatchObject({
      userId: null,
      actorName: null,
      userFullName: null,
      username: null,
    });
  });

  it("keeps removed CAB assignments as their own conflict without writing or publishing", async () => {
    const manager = await login("manager");
    const alice = await login("alice");
    const aliceStream = await openStream(alice);
    const removedApproval: Approval = {
      id: "approval-removed-alice",
      changeId: change.id,
      approverId: null,
      originalApproverId: "alice",
      decision: "pending",
      removedAt: new Date(),
      removedById: "manager",
      decidedAt: null,
    };
    approvals.push(removedApproval);

    try {
      const response = await request("/api/changes/change-1/approvals", manager, "POST", { approverId: "alice" });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: "This CAB member was removed from the change and cannot be re-added.",
        code: "CAB_APPROVER_REMOVED",
      });
      expect(approvals).toEqual([removedApproval]);
      expect(store.createAuditLog).not.toHaveBeenCalled();
      expect(aliceStream.count).toBe(0);
      expect(notify.mock.calls.some(([sql]) => String(sql).includes("pg_notify"))).toBe(false);
    } finally {
      aliceStream.abort();
      await aliceStream.closed;
      await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
    }
  });

  it("preserves the removed-member conflict when a uniqueness fallback finds removed history", async () => {
    const manager = await login("manager");
    const alice = await login("alice");
    const aliceStream = await openStream(alice);
    const removedApproval: Approval = {
      id: "approval-removed-alice-unique-conflict",
      changeId: change.id,
      approverId: null,
      originalApproverId: "alice",
      decision: "pending",
      removedAt: new Date(),
      removedById: "manager",
      decidedAt: null,
    };
    approvals.push(removedApproval);
    store.createChangeApproval.mockRejectedValueOnce(Object.assign(
      new Error("duplicate key value violates unique constraint"),
      { code: "23505" },
    ));

    try {
      const response = await request(
        "/api/changes/change-1/approvals",
        manager,
        "POST",
        { approverId: "alice" },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        message: "This CAB member was removed from the change and cannot be re-added.",
        code: "CAB_APPROVER_REMOVED",
      });
      expect(approvals).toEqual([removedApproval]);
      expect(store.createChangeApproval).toHaveBeenCalledTimes(1);
      expect(store.getAllChangeApprovalRecords).toHaveBeenCalledTimes(1);
      expect(store.createAuditLog).not.toHaveBeenCalled();
      expect(aliceStream.count).toBe(0);
      expect(notify.mock.calls.some(([sql]) => String(sql).includes("pg_notify"))).toBe(false);
    } finally {
      aliceStream.abort();
      await aliceStream.closed;
      await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
    }
  });

  it("returns a safe retry message and keeps the CAB assignment active when audit storage fails", async () => {
    const manager = await login("manager");
    const assignment: Approval = {
      id: "approval-audit-failure",
      changeId: change.id,
      approverId: "alice",
      originalApproverId: "alice",
      decision: "pending",
      removedAt: null,
      removedById: null,
      decidedAt: null,
    };
    approvals.push(assignment);
    store.removeChangeApproval.mockRejectedValueOnce(Object.assign(
      new Error("CAB removal audit record could not be saved"),
      { code: "CAB_AUDIT_UNAVAILABLE" },
    ));

    const response = await request(
      `/api/changes/${change.id}/approvals/${assignment.id}`,
      manager,
      "DELETE",
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      message: "CAB approver was not removed because the audit record could not be saved. Please try again later.",
      code: "CAB_AUDIT_UNAVAILABLE",
    });
    expect(approvals).toEqual([assignment]);
    expect(store.removeChangeApproval).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.some(([sql]) => String(sql).includes("pg_notify"))).toBe(false);
  });

  it("reports success when the CAB notification fails after removal commits", async () => {
    const manager = await login("manager");
    const assignment: Approval = {
      id: "approval-notification-failure",
      changeId: change.id,
      approverId: "alice",
      originalApproverId: "alice",
      decision: "pending",
      removedAt: null,
      removedById: null,
      decidedAt: null,
    };
    approvals.push(assignment);
    const publishSpy = vi.spyOn(await import("./cab-events"), "publishCabChange")
      .mockRejectedValueOnce(new Error("simulated CAB notification failure"));
    const notificationErrorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await request(
        `/api/changes/${change.id}/approvals/${assignment.id}`,
        manager,
        "DELETE",
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
      expect(assignment.removedAt).toBeInstanceOf(Date);
      expect(assignment.removedById).toBe("manager");
      expect(assignment.approverId).toBeNull();
      expect(publishSpy).toHaveBeenCalledTimes(1);
      expect(notificationErrorLog).toHaveBeenCalledWith(
        "CAB approver was removed, but its update notification failed:",
        expect.any(Error),
      );
    } finally {
      publishSpy.mockRestore();
      notificationErrorLog.mockRestore();
    }
  });

  it("keeps a saved assignment successful after audit failure and makes retries duplicate-safe", async () => {
    const manager = await login("manager");
    const alice = await login("alice");
    const aliceStream = await openStream(alice);
    const auditErrorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    notify.mockClear();
    store.createAuditLog.mockRejectedValueOnce(new Error("simulated CAB audit write failure"));

    try {
      const response = await request(
        `/api/changes/${change.id}/approvals`,
        manager,
        "POST",
        { approverId: "alice" },
      );

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        id: "approval-1",
        changeId: change.id,
        approverId: "alice",
        decision: "pending",
      });
      expect(approvals).toHaveLength(1);
      expect(store.createAuditLog).toHaveBeenCalledTimes(1);
      expect(auditErrorLog).toHaveBeenCalledWith(
        "Failed to create audit log:",
        expect.objectContaining({ message: "simulated CAB audit write failure" }),
      );

      await aliceStream.next();
      expect(aliceStream.count).toBe(1);
      const retryResponse = await request(
        `/api/changes/${change.id}/approvals`,
        manager,
        "POST",
        { approverId: "alice" },
      );
      expect(retryResponse.status).toBe(409);
      expect(await retryResponse.json()).toEqual({
        message: "This CAB member is already assigned to the change.",
        code: "CAB_APPROVER_DUPLICATE",
      });
      expect(approvals).toHaveLength(1);
      expect(store.createChangeApproval).toHaveBeenCalledTimes(2);
      expect(store.createAuditLog).toHaveBeenCalledTimes(1);
      expect(notify.mock.calls.filter(([sql]) => String(sql).includes("pg_notify"))).toHaveLength(1);
      expect(aliceStream.count).toBe(1);
    } finally {
      aliceStream.abort();
      await aliceStream.closed;
      await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
    }
  });

  it("returns one duplicate conflict when concurrent assignments hit the database uniqueness fallback", async () => {
    const manager = await login("manager");
    const secondManager = await login("bob");
    const alice = await login("alice");
    const aliceStream = await openStream(alice);
    const bobStream = await openStream(secondManager);
    const path = "/api/changes/change-1/approvals";
    store.getUserPermissions.mockImplementation(async (id: string) =>
      id === "manager" || id === "bob" ? ["change_manage"] : ["ticket_view_all"],
    );

    let arrivals = 0;
    let releaseBoth!: () => void;
    const bothArrived = new Promise<void>(resolve => { releaseBoth = resolve; });
    let markWinnerSaved!: () => void;
    const winnerSaved = new Promise<void>(resolve => { markWinnerSaved = resolve; });
    const saveApproval = store.createChangeApproval.getMockImplementation()!;
    store.createChangeApproval.mockImplementation(async (...args: Parameters<typeof saveApproval>) => {
      const attempt = ++arrivals;
      if (arrivals === 2) releaseBoth();
      await bothArrived;
      if (attempt === 1) {
        const approval = await saveApproval(...args);
        markWinnerSaved();
        return approval;
      }
      await winnerSaved;
      throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" });
    });

    try {
      const responses = await Promise.all([manager, secondManager].map(cookie =>
        request(path, cookie, "POST", { approverId: "alice" }),
      ));
      expect(arrivals).toBe(2);
      expect(responses.map(response => response.status).sort()).toEqual([201, 409]);

      const outcomes = await Promise.all(responses.map(response => response.json()));
      expect(outcomes.find(body => body.code === "CAB_APPROVER_DUPLICATE")).toMatchObject({
        message: "This CAB member is already assigned to the change.",
      });
      expect(approvals).toHaveLength(1);
      expect(approvals[0]).toMatchObject({ approverId: "alice", originalApproverId: "alice" });
      expect(store.getAllChangeApprovalRecords).toHaveBeenCalledTimes(1);

      await aliceStream.next();
      expect(aliceStream.count).toBe(1);
      expect(bobStream.count).toBe(1);
      expect(notify).toHaveBeenCalledTimes(1);
    } finally {
      aliceStream.abort();
      bobStream.abort();
      await Promise.all([aliceStream.closed, bobStream.closed]);
      await vi.waitFor(() => expect(cabLeases).toHaveLength(0));
    }
  });

  it("authenticates streams and refreshes authoritative alerts and changes after successful writes only", async () => {
    expect((await fetch(`${baseUrl}/api/changes/events`)).status).toBe(401);
    const manager = await login("manager");
      const alice = await login("alice");
    const bob = await login("bob");
    expect(new Set([manager, alice, bob]).size).toBe(3);
      const aliceStream = await openStream(alice);
    const bobStream = await openStream(bob);
    const path = "/api/changes/change-1/approvals";
    expect((await view(alice)).alerts.filter(a => a.type === "cab")).toEqual([]);

    // A forbidden write cannot notify either open session.
    expect((await request(path, bob, "POST", { approverId: "alice" })).status).toBe(403);
    expect(aliceStream.count).toBe(0);
    expect(bobStream.count).toBe(0);
    expect(notify).not.toHaveBeenCalled();

    let enteredWrite!: () => void;
    let finishWrite!: () => void;
    const writing = new Promise<void>(resolve => { enteredWrite = resolve; });
    const release = new Promise<void>(resolve => { finishWrite = resolve; });
    const saveApproval = store.createChangeApproval.getMockImplementation()!;
    store.createChangeApproval.mockImplementationOnce(async (...args: Parameters<typeof saveApproval>) => {
      enteredWrite();
      await release;
      return saveApproval(...args);
    });
    const addRequest = request(path, manager, "POST", { approverId: "alice" });
    await writing;
    expect(aliceStream.count).toBe(0);
    expect(bobStream.count).toBe(0);
    expect(notify).not.toHaveBeenCalled();
    finishWrite();
    const add = await addRequest;
    expect(add.status).toBe(201);
    const aliceApproval = (await add.json()) as Approval;
    await aliceStream.next();
    expect(bobStream.count).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    let current = await view(alice);
    expect(current.alerts.filter(a => a.type === "cab")).toMatchObject([
      { changeId: "change-1", link: "/changes?approval=change-1" },
    ]);
    expect(current.changes[0].approvals).toMatchObject([{ id: aliceApproval.id, approverId: "alice", decision: "pending" }]);
    expect((await view(bob)).alerts.filter(a => a.type === "cab")).toEqual([]);

    const duplicate = await request(path, manager, "POST", { approverId: "alice" });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: "CAB_APPROVER_DUPLICATE" });
    expect(aliceStream.count).toBe(1);
    expect(bobStream.count).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);

    const removePath = `${path}/${aliceApproval.id}`;
    expect((await request(removePath, bob, "DELETE")).status).toBe(403);
    expect(aliceStream.count).toBe(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect((await request(removePath, manager, "DELETE")).status).toBe(200);
    await aliceStream.next();
    expect(bobStream.count).toBe(2);
    expect(notify).toHaveBeenCalledTimes(2);
    current = await view(alice);
    expect(current.alerts.filter(a => a.type === "cab")).toEqual([]);
    expect(current.changes[0].approvals).toEqual([]);
    expect((await request(removePath, manager, "DELETE")).status).toBe(404);
    expect(aliceStream.count).toBe(2);
    expect(notify).toHaveBeenCalledTimes(2);

    const addBob = await request(path, manager, "POST", { approverId: "bob" });
    expect(addBob.status).toBe(201);
    const bobApproval = (await addBob.json()) as Approval;
    await bobStream.next();
    expect(aliceStream.count).toBe(3);
    expect((await view(bob)).alerts.filter(a => a.type === "cab")).toHaveLength(1);

    const votePath = `${path}/${bobApproval.id}`;
    expect((await request(votePath, alice, "PUT", { decision: "approved" })).status).toBe(403);
    expect(bobStream.count).toBe(3);
    expect(notify).toHaveBeenCalledTimes(3);
    expect((await request(votePath, bob, "PUT", { decision: "approved" })).status).toBe(200);
    await bobStream.next();
    expect(aliceStream.count).toBe(4);
    expect(notify).toHaveBeenCalledTimes(4);
    current = await view(bob);
    expect(current.alerts.filter(a => a.type === "cab")).toEqual([]);
    expect(current.changes[0]).toMatchObject({
      status: "approved", approvals: [{ id: bobApproval.id, decision: "approved" }],
    });
    expect((await request(votePath, bob, "PUT", { decision: "rejected" })).status).toBe(409);
    expect(bobStream.count).toBe(4);
    expect(notify).toHaveBeenCalledTimes(4);
  });

  it("closes a revoked stream at the next heartbeat and keeps an authorized one open", async () => {
    const realSetTimeout = setTimeout;
    const timeoutSpy = vi.spyOn(global, "setTimeout").mockImplementation(
      ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) =>
        realSetTimeout(callback, delay === 25_000 ? 10 : delay, ...args)) as typeof setTimeout,
    );
    try {
      const alice = await login("alice");
    const bob = await login("bob");
      const aliceStream = await openStream(alice);
    const bobStream = await openStream(bob);
      await vi.waitFor(() => expect(streamAccess.mock.calls.filter(call => call[1] === "alice").length).toBeGreaterThan(0));
      let bobClosed = false;
      void bobStream.closed.then(() => { bobClosed = true; });
      expect(bobClosed).toBe(false);
      streamAccess.mockImplementation(async (_req: express.Request, id: string) => id !== "alice");
      await Promise.race([
        aliceStream.closed,
        new Promise((_, reject) => realSetTimeout(() => reject(new Error("Revoked CAB stream stayed open")), 1000)),
      ]);
      expect(bobClosed).toBe(false);
    } finally {
      timeoutSpy.mockRestore();
      streamAccess.mockResolvedValue(true);
    }
  });

  it.each(["expired", "missing"] as const)(
    "closes only the stream whose shared lease is %s and keeps its sibling receiving CAB events",
    async leaseState => {
    const realSetTimeout = setTimeout;
    const timeoutSpy = vi.spyOn(global, "setTimeout").mockImplementation(
      ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) =>
        realSetTimeout(callback, delay === 25_000 ? 10 : delay, ...args)) as typeof setTimeout,
    );
    let siblingStream: Awaited<ReturnType<typeof openStream>> | undefined;
    try {
        const cookie = await login("alice");
        const stream = await openStream(cookie);
        siblingStream = await openStream(cookie);
        const [lease] = cabLeases.filter(item => item.userId === "alice");
        expect(lease).toBeDefined();
        expect(cabLeases.filter(item => item.userId === "alice")).toHaveLength(2);
        if (leaseState === "expired") {
          lease!.expiresAt = new Date(Date.now() - 1);
        } else {
          cabLeases.splice(cabLeases.indexOf(lease!), 1);
        }

        await Promise.race([
          stream.closed,
          new Promise((_, reject) => realSetTimeout(() => reject(new Error("CAB stream with an invalid lease stayed open")), 1000)),
        ]);
        let siblingClosed = false;
        void siblingStream.closed.then(() => { siblingClosed = true; });
        expect(siblingClosed).toBe(false);

        await publishCabChange();
        await siblingStream.next();
        expect(siblingStream.count).toBe(1);
        expect(siblingClosed).toBe(false);
        expect(leaseQuery).toHaveBeenCalled();
    } finally {
      siblingStream?.abort();
      if (siblingStream) await siblingStream.closed;
      timeoutSpy.mockRestore();
    }
  });

  it("closes a stream after lease renewal fails and still enforces the shared stream limit", async () => {
    const realSetTimeout = setTimeout;
    const timeoutSpy = vi.spyOn(global, "setTimeout").mockImplementation(
      ((callback: (...args: any[]) => void, delay?: number, ...args: any[]) =>
        realSetTimeout(callback, delay === 25_000 ? 1000 : delay, ...args)) as typeof setTimeout,
    );
    const activeStreams: Awaited<ReturnType<typeof openStream>>[] = [];
    try {
      const cookies = await Promise.all(Array.from({ length: 6 }, () => login("manager")));
      activeStreams.push(...await Promise.all(cookies.map(cookie => openStream(cookie))));
      expect(cabLeases).toHaveLength(6);

      const failedLease = cabLeases[0];
      const normalNotify = notify.getMockImplementation()!;
      notify.mockImplementation(async (sql: string, parameters: any[] = []) => {
        const statement = sql.replace(/\s+/g, " ").trim();
        if (statement.startsWith("UPDATE cab_stream_leases SET expires_at") && parameters[0] === failedLease.id) {
          throw new Error("Lease renewal database failure");
        }
        if (statement.startsWith("DELETE FROM cab_stream_leases WHERE id =") && parameters[0] === failedLease.id) {
          throw new Error("Lease release database failure");
        }
        return normalNotify(sql, parameters);
      });

      await Promise.race([
        activeStreams[0].closed,
        new Promise((_, reject) => realSetTimeout(() => reject(new Error("CAB stream stayed open after lease renewal failed")), 2000)),
      ]);

      const excessCookie = await login("manager");
      const excessResponse = await request("/api/changes/events", excessCookie);
      expect(excessResponse.status).toBe(429);
      expect(excessResponse.headers.get("retry-after")).toBe("5");
      await excessResponse.body?.cancel();
      expect(cabLeases).toHaveLength(6);
    } finally {
      activeStreams.forEach(stream => stream.abort());
      timeoutSpy.mockRestore();
    }
  });

  it("keeps two tabs on the same cookie live while refusing excess account connections", async () => {
    const cookies = await Promise.all(Array.from({ length: 6 }, () => login("manager")));
    const [firstTab, secondTab, ...others] = await Promise.all([
      openStream(cookies[0]), openStream(cookies[0]),
      ...cookies.slice(1, 5).map(cookie => openStream(cookie)),
    ]);
    const denied = await request("/api/changes/events", cookies[5]);
    expect(denied.status).toBe(429);
    expect(denied.headers.get("retry-after")).toBe("5");
    expect(denied.headers.get("content-type")).not.toContain("text/event-stream");
    await denied.body?.cancel();

    const bob = await login("bob");
    const bobStream = await openStream(bob);
    await publishCabChange();
    await Promise.all([firstTab.next(), secondTab.next(), ...others.map(stream => stream.next()), bobStream.next()]);
    firstTab.abort();
    secondTab.abort();
    others.forEach(stream => stream.abort());
    bobStream.abort();
  });
});
