// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const store = vi.hoisted(() => ({
  getPermissions: vi.fn(),
  getUserPermissions: vi.fn(),
  getUserRoles: vi.fn(),
  getRolesWithDetails: vi.fn(),
  getModuleSetting: vi.fn(),
  updateModuleSetting: vi.fn(),
  getChangeApprovals: vi.fn(),
  getChange: vi.fn(),
  updateChangeApproval: vi.fn(),
  updateChange: vi.fn(),
  createAuditLog: vi.fn(),
}));
const database = vi.hoisted(() => ({
  select: vi.fn(),
}));

vi.mock("./storage", () => ({ storage: store }));
const notificationQuery = vi.hoisted(() => vi.fn().mockResolvedValue({}));
vi.mock("./db", () => ({
  db: { transaction: async () => [], select: database.select },
  pool: { query: notificationQuery },
}));
vi.mock("./auth", () => ({
  setupAuth: (app: express.Express) => {
    app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
      const userId = req.header("x-test-user");
      if (userId) {
        req.user = { id: userId } as express.Request["user"];
        req.isAuthenticated = () => true;
      } else {
        req.isAuthenticated = () => false;
      }
      next();
    });
  },
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.isAuthenticated() ? next() : res.sendStatus(401),
  requirePermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  requireAnyPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  hashPassword: vi.fn(),
}));

import { registerRoutes } from "./routes";

type Vote = {
  id: string;
  changeId: string;
  approverId: string | null;
  originalApproverId: string;
  approverLabel: string;
  decision: string | null;
  comments: string | null;
  decidedAt: Date | null;
};

describe("CAB change routes", () => {
  let server: Server;
  let baseUrl: string;
  let votes: Vote[];
  const path = "/api/changes/change-1/approvals/vote-1";

  beforeAll(async () => {
    store.getPermissions.mockResolvedValue([
      { id: "ticket-view", name: "ticket_view_all" },
      { id: "ticket-manage", name: "ticket_manage" },
      { id: "risk-manage", name: "risk_manage" },
    ]);
    store.getRolesWithDetails.mockResolvedValue([]);
    store.getModuleSetting.mockResolvedValue(undefined);
    store.getUserPermissions.mockResolvedValue([]);
    store.getUserRoles.mockResolvedValue([]);
    store.updateModuleSetting.mockResolvedValue({ moduleKey: "itsm", enabled: true });
    const app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    store.getChange.mockResolvedValue({
      id: "change-1",
      scheduledStart: null,
      scheduledEnd: null,
    });
    database.select.mockImplementation(() => {
      const query: any = {
        from: () => query,
        innerJoin: () => query,
        where: () => query,
        orderBy: () => query,
        then: (resolve: (rows: unknown[]) => unknown, reject?: (reason: unknown) => unknown) =>
          Promise.resolve([]).then(resolve, reject),
      };
      return query;
    });
    store.getUserPermissions.mockResolvedValue([]);
    store.getUserRoles.mockResolvedValue([]);
    votes = [{
      id: "vote-1", changeId: "change-1", approverId: "alice",
      originalApproverId: "alice", approverLabel: "Alice Approver",
      decision: "pending", comments: null, decidedAt: null,
    }];
    store.createAuditLog.mockResolvedValue(undefined);
    store.getModuleSetting.mockResolvedValue(undefined);
    store.updateModuleSetting.mockResolvedValue({ moduleKey: "itsm", enabled: true });
    store.getChangeApprovals.mockImplementation(async (changeId: string) => votes.filter(v => v.changeId === changeId));
    store.updateChangeApproval.mockImplementation(async (changeId: string, id: string, decision: string, comments?: string) => {
      const vote = votes.find(v => v.changeId === changeId && v.id === id && v.approverId !== null && (v.decision === "pending" || v.decision === null));
      if (!vote) return undefined;
      Object.assign(vote, { decision, comments: comments ?? null, decidedAt: new Date() });
      return { ...vote };
    });
    store.updateChange.mockResolvedValue(undefined);
  });

  async function cast(
    decision: unknown,
    user = "alice",
    url = path,
    acknowledgedBlackoutConflicts: unknown[] = [],
  ) {
    const response = await fetch(baseUrl + url, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": user },
      body: JSON.stringify({ decision, comments: "Reviewed", acknowledgedBlackoutConflicts }),
    });
    return { status: response.status, body: await response.json() };
  }

  it("publishes an ITSM-enabled signal after a successful enable update", async () => {
    notificationQuery.mockClear();

    const response = await fetch(`${baseUrl}/api/module-settings/itsm`, {
      method: "PUT",
      headers: { "x-test-user": "alice", "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    expect(response.status).toBe(200);
    expect(store.updateModuleSetting).toHaveBeenCalledWith("itsm", true, "alice");
    expect(notificationQuery).toHaveBeenCalled();
  });

  it("does not publish an enabled signal when ITSM is disabled", async () => {
    store.updateModuleSetting.mockResolvedValue({ moduleKey: "itsm", enabled: false });
    const response = await fetch(`${baseUrl}/api/module-settings/itsm`, {
      method: "PUT",
      headers: { "x-test-user": "alice", "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });

    expect(response.status).toBe(200);
    expect(notificationQuery).not.toHaveBeenCalled();
  });

  it("returns CAB history and deployment-stage timestamps from GET /api/changes/:id", async () => {
    store.getUserPermissions.mockResolvedValue(["ticket_view_all"]);
    const details = {
      id: "change-1",
      requestedById: "alice",
      actualStart: "2026-06-02T10:30:00.000Z",
      stages: [
        {
          id: "completed-stage",
          changeId: "change-1",
          environment: "development",
          status: "completed",
          startedAt: "2026-06-02T10:00:00.000Z",
          completedAt: "2026-06-02T10:30:00.000Z",
          attempts: [{
            status: "failed",
            startedAt: "2026-06-02T09:00:00.000Z",
            completedAt: "2026-06-02T09:30:00.000Z",
          }],
        },
        {
          id: "failed-stage",
          changeId: "change-1",
          environment: "testing",
          status: "failed",
          startedAt: "2026-06-02T10:40:00.000Z",
          completedAt: "2026-06-02T10:50:00.000Z",
        },
      ],
      approvals: [
        {
          id: "active-vote",
          changeId: "change-1",
          approverId: "active-user",
          originalApproverId: "active-user",
          approverLabel: "Alex Active",
          decision: "approved",
          comments: null,
          decidedAt: "2026-06-02T10:30:00.000Z",
          createdAt: "2026-06-01T10:15:00.000Z",
          removedAt: null,
          approver: { id: "active-user", username: "active", firstName: "Alex", lastName: "Active" },
        },
        {
          id: "deleted-account-vote",
          changeId: "change-1",
          approverId: null,
          originalApproverId: "deleted-user",
          approverLabel: "Casey Deleted",
          decision: "approved",
          comments: "Approved before account deletion",
          createdAt: "2026-06-01T11:15:00.000Z",
          decidedAt: "2026-06-02T11:15:00.000Z",
          removedAt: null,
          approver: undefined,
        },
      ],
      removedApproverIds: ["removed-user"],
      removedApprovals: [
        {
          id: "removed-assignment",
          changeId: "change-1",
          approverId: null,
          originalApproverId: "removed-user",
          approverLabel: "Morgan Former",
          decision: "pending",
          comments: null,
          createdAt: "2026-06-01T12:15:00.000Z",
          removedAt: "2026-06-03T12:15:00.000Z",
          removedById: null,
          removedByLabel: "Taylor Manager",
          approver: undefined,
        },
      ],
    };
    store.getChange.mockResolvedValue(details);

    const response = await fetch(`${baseUrl}/api/changes/change-1`, {
      headers: { "x-test-user": "alice" },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(store.getChange).toHaveBeenCalledWith("change-1");
    expect(body.approvals).toMatchObject([
      { id: "active-vote", approverId: "active-user", originalApproverId: "active-user", approverLabel: "Alex Active", decision: "approved", recordedAfterStart: false },
      { id: "deleted-account-vote", approverId: null, originalApproverId: "deleted-user", approverLabel: "Casey Deleted", decision: "approved", recordedAfterStart: true },
    ]);
    expect(body.removedApproverIds).toEqual(["removed-user"]);
    expect(body.impactAnalysis).toMatchObject({
      selectedApplicationIds: [],
      selectedServerIds: [],
      applications: [],
      servers: [],
      affectedOwners: [],
    });
    expect(body.removedApprovals).toMatchObject([
      { id: "removed-assignment", approverId: null, originalApproverId: "removed-user", approverLabel: "Morgan Former", removedByLabel: "Taylor Manager" },
    ]);
    expect(body.stages).toMatchObject([
      {
        id: "completed-stage",
        environment: "development",
        status: "completed",
        startedAt: "2026-06-02T10:00:00.000Z",
        completedAt: "2026-06-02T10:30:00.000Z",
        attempts: [{
          status: "failed",
          startedAt: "2026-06-02T09:00:00.000Z",
          completedAt: "2026-06-02T09:30:00.000Z",
        }],
      },
      {
        id: "failed-stage",
        environment: "testing",
        status: "failed",
        startedAt: "2026-06-02T10:40:00.000Z",
        completedAt: "2026-06-02T10:50:00.000Z",
      },
    ]);
  });

  it("returns a neutral 404 when a CAB alert target is no longer available", async () => {
    store.getChange.mockResolvedValueOnce(undefined);

    const response = await fetch(`${baseUrl}/api/changes/missing-change`, {
      headers: { "x-test-user": "alice" },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ message: "Change not found or no longer available" });
    expect(store.getChange).toHaveBeenCalledWith("missing-change");
  });

  it("returns 403 rather than a mock error for an unrelated reader without staff access", async () => {
    store.getChange.mockResolvedValue({ id: "change-1", requestedById: "another-user" });
    const response = await fetch(`${baseUrl}/api/changes/change-1`, {
      headers: { "x-test-user": "alice" },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Insufficient permissions" });
  });

  it("rejects a different authenticated approver without altering the vote", async () => {
    const result = await cast("approved", "bob");
    expect(result.status).toBe(403);
    expect(votes[0].decision).toBe("pending");
    expect(votes[0].decidedAt).toBeNull();
    expect(store.updateChangeApproval).not.toHaveBeenCalled();
    expect(store.updateChange).not.toHaveBeenCalled();
  });

  it.each(["approved", "rejected"])("returns 409 when an existing %s vote is cast again", async decision => {
    votes[0].decision = decision;
    expect((await cast("approved")).status).toBe(409);
    expect(votes[0].decision).toBe(decision);
    expect(store.updateChangeApproval).not.toHaveBeenCalled();
  });

  it.each([["pending", "approved"], [null, "rejected"]] as const)(
    "lets the owner cast a %s vote once, then refuses to change it",
    async (initial, decision) => {
      votes[0].decision = initial;
      const first = await cast(decision);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ id: "vote-1", approverId: "alice", decision, comments: "Reviewed" });
      expect(votes[0].decidedAt).toBeInstanceOf(Date);
      expect((await cast(decision === "approved" ? "rejected" : "approved")).status).toBe(409);
      expect(votes[0].decision).toBe(decision);
      expect(store.updateChangeApproval).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["completed", "cancelled"] as const)(
    "confirms a vote recorded after the change is %s without reopening it",
    async status => {
      store.getChange.mockResolvedValue({ id: "change-1", status });

      const result = await cast("rejected");

      expect(result.status).toBe(200);
      expect(result.body).toMatchObject({
        id: "vote-1",
        decision: "rejected",
        lateVote: true,
        changeStatus: status,
        message: `Vote recorded. The change remains ${status}; your vote did not reopen it.`,
      });
      expect(votes[0].decision).toBe("rejected");
    },
  );

  it.each(["approved", "rejected"] as const)("audits a successful %s CAB vote", async decision => {
    const result = await cast(decision);

    expect(result.status).toBe(200);
    expect(store.createAuditLog).toHaveBeenCalledTimes(1);
    const audit = store.createAuditLog.mock.calls[0][0];
    expect(audit).toMatchObject({
      userId: "alice",
      action: "UPDATE",
      tableName: "change_approvals",
      recordId: "vote-1",
      recordName: "CAB approver Alice Approver on change change-1",
    });
    expect(JSON.parse(audit.oldValues)).toMatchObject({ decision: "pending" });
    expect(JSON.parse(audit.newValues)).toMatchObject({
      changeId: "change-1",
      approverId: "alice",
      approverLabel: "Alice Approver",
      decision,
      comments: "Reviewed",
      decidedAt: votes[0].decidedAt!.toISOString(),
    });
  });

  it("returns 400 for an invalid decision without saving anything", async () => {
    expect((await cast("abstain")).status).toBe(400);
    expect(votes[0].decision).toBe("pending");
    expect(store.updateChangeApproval).not.toHaveBeenCalled();
  });

  it("requires an acknowledgement matching the current blackout dates before approval", async () => {
    store.getChange.mockResolvedValue({
      id: "change-1",
      scheduledStart: new Date("2026-11-12T09:00:00.000Z"),
      scheduledEnd: new Date("2026-11-13T10:00:00.000Z"),
    });
    database.select.mockImplementation(() => {
      const query: any = {
        from: () => query,
        where: () => query,
        orderBy: () => query,
        then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve([{
          id: "freeze-1",
          title: "Quarter-end freeze",
          reason: "Financial close",
          startDate: "2026-11-13",
          endDate: "2026-11-14",
        }]).then(resolve),
      };
      return query;
    });

    const missingAck = await cast("approved");
    expect(missingAck.status).toBe(409);
    expect(missingAck.body).toMatchObject({
      code: "BLACKOUT_ACKNOWLEDGEMENT_REQUIRED",
      blackoutConflicts: [{
        id: "freeze-1",
        title: "Quarter-end freeze",
        overlapStartDate: "2026-11-13",
        overlapEndDate: "2026-11-13",
      }],
    });
    expect(store.updateChangeApproval).not.toHaveBeenCalled();

    const staleAck = await cast("approved", "alice", path, [{
      id: "freeze-1",
      overlapStartDate: "2026-11-12",
      overlapEndDate: "2026-11-13",
    }]);
    expect(staleAck.status).toBe(409);
    expect(store.updateChangeApproval).not.toHaveBeenCalled();

    const acknowledged = await cast("approved", "alice", path, [{
      id: "freeze-1",
      overlapStartDate: "2026-11-13",
      overlapEndDate: "2026-11-13",
    }]);
    expect(acknowledged.status).toBe(200);
    expect(store.updateChangeApproval).toHaveBeenCalledTimes(1);
  });

  it("keeps approval unchanged when a scheduled change has no blackout conflict", async () => {
    store.getChange.mockResolvedValue({
      id: "change-1",
      scheduledStart: new Date("2026-11-12T09:00:00.000Z"),
      scheduledEnd: new Date("2026-11-12T10:00:00.000Z"),
    });
    expect((await cast("approved")).status).toBe(200);
    expect(store.updateChangeApproval).toHaveBeenCalledTimes(1);
  });

  it("returns 404 when the approval belongs to another change", async () => {
    expect((await cast("approved", "alice", "/api/changes/change-2/approvals/vote-1")).status).toBe(404);
    expect(votes[0].decision).toBe("pending");
    expect(store.updateChangeApproval).not.toHaveBeenCalled();
  });

  it("returns 409 if another request records the decision between lookup and update", async () => {
    store.updateChangeApproval.mockImplementationOnce(async () => {
      votes[0].decision = "rejected";
      return undefined;
    });
    expect((await cast("approved")).status).toBe(409);
    expect(votes[0].decision).toBe("rejected");
    expect(store.updateChange).not.toHaveBeenCalled();
  });
});
