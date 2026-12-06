// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { auditLogs, changeApprovals, changes, users } from "@shared/schema";
import { cabApprovalsGranted } from "./cab-gate";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

describe.skipIf(!databaseIntegrationEnabled)("CAB approvals after an approver account is deleted (PostgreSQL)", () => {
  const schema = `test_cab_delete_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  let setupPool: Pool | undefined;
  let appPool: Pool | undefined;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;

  beforeAll(async () => {
    if (!testDatabaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for the CAB account deletion test");
    setupPool = new Pool({ connectionString: testDatabaseUrl });
    const client = await setupPool.connect();
    try {
      await initializeTestSchema(client, schema);
    } finally {
      client.release();
    }

    process.env.DATABASE_URL = testDatabaseUrlForSchema(testDatabaseUrl, schema);
    const databaseModule = await import("./db");
    db = databaseModule.db;
    appPool = databaseModule.pool;
    storage = (await import("./storage")).storage;
  }, 120_000);

  afterAll(async () => {
    try {
      await appPool?.end();
    } finally {
      delete process.env.DATABASE_URL;
      try {
        if (setupPool) await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setupPool?.end();
      }
    }
  });

  it("keeps pending and decided history, blocks the gate until the pending assignment is removed", async () => {
    const suffix = randomUUID();
    const approverId = randomUUID();

    const decidedApproverId = randomUUID();
    const removerId = randomUUID();
    const changeId = randomUUID();

    try {
      await db.insert(users).values([
        { id: approverId, username: `cab-approver-${suffix}`, email: `cab-approver-${suffix}@example.invalid`,
          password: "test-only", firstName: "Casey", lastName: "Reviewer" },
        { id: decidedApproverId, username: `cab-decided-approver-${suffix}`, email: `cab-decided-approver-${suffix}@example.invalid`,
          password: "test-only", firstName: "Jordan", lastName: "Reviewer" },
        { id: removerId, username: `cab-remover-${suffix}`, email: `cab-remover-${suffix}@example.invalid`,
          password: "test-only", firstName: "Test", lastName: "Manager" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `CAB-TEST-${suffix}`, title: "CAB account deletion regression",
        type: "normal", status: "submitted", cabRequired: true,
      });

      const pending = await storage.createChangeApproval({ changeId, approverId, decision: "pending" });

      // Keep the decided history on a separate approver so this fixture follows
      // the one-approver rule while preserving the account-deletion coverage.
      const decidedAt = new Date();
      const [decided] = await db.insert(changeApprovals).values({
        changeId,
        approverId: decidedApproverId,
        originalApproverId: decidedApproverId,
        approverLabel: "Jordan Reviewer",
        decision: "approved",
        comments: "Approved before account deletion",
        decidedAt,
      }).returning();
      expect(decided).toBeDefined();
      expect(pending.createdAt).toBeInstanceOf(Date);
      expect(decided!.createdAt).toBeInstanceOf(Date);
      expect(decided!.decidedAt).toBeInstanceOf(Date);

      expect(await storage.deleteUser(approverId)).toBe(true);
      expect(await storage.deleteUser(decidedApproverId)).toBe(true);
      expect(await db.select().from(users).where(eq(users.id, approverId))).toEqual([]);
      expect(await db.select().from(users).where(eq(users.id, decidedApproverId))).toEqual([]);

      expect(await storage.getDisabledCabAlertChanges()).toEqual([{
        id: changeId,
        changeNumber: `CAB-TEST-${suffix}`,
        title: "CAB account deletion regression",
        type: "normal",
        approverLabel: "Casey Reviewer",
        approverAccountStatus: "deleted",
      }]);

      const history = await storage.getAllChangeApprovalRecords(changeId);
      expect(history).toHaveLength(2);
      const byId = new Map(history.map(approval => [approval.id, approval]));
      expect(byId.get(pending.id)).toMatchObject({
        id: pending.id, changeId, approverId: null, originalApproverId: approverId,
        approverLabel: "Casey Reviewer", decision: "pending", comments: null,
        decidedAt: null, removedAt: null, createdAt: pending.createdAt,
      });
      expect(byId.get(decided!.id)).toMatchObject({
        id: decided!.id, changeId, approverId: null, originalApproverId: decidedApproverId,
        approverLabel: "Jordan Reviewer", decision: "approved",
        comments: "Approved before account deletion", decidedAt: decided!.decidedAt,
        removedAt: null, createdAt: decided!.createdAt,
      });

      const active = await storage.getChangeApprovals(changeId);
      expect(active).toHaveLength(2);
      expect(cabApprovalsGranted(active)).toBe(false);
      expect(await storage.updateChangeApproval(changeId, pending.id, "approved")).toBeUndefined();

      const removed = await storage.removeChangeApproval(pending.id, removerId);
      expect(removed?.removedAt).toBeInstanceOf(Date);
      expect(removed?.removedByLabel).toBe("Test Manager");
      const [removalAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, pending.id));
      expect(removalAudit).toMatchObject({
        userId: removerId,
        action: "DELETE",
        tableName: "change_approvals",
      });
      expect(JSON.parse(removalAudit.newValues!)).toMatchObject({ removedById: removerId });
      const remaining = await storage.getChangeApprovals(changeId);
      expect(remaining.map(approval => approval.id)).toEqual([decided!.id]);
      expect(cabApprovalsGranted(remaining)).toBe(true);
      expect(await storage.getDisabledCabAlertChanges()).toEqual([]);
      expect((await storage.getAllChangeApprovalRecords(changeId))).toHaveLength(2);
      const details = await storage.getChange(changeId);
      expect(details?.approvals?.map(a => a.id)).toEqual([decided!.id]);
      expect(details?.removedApproverIds).toEqual([approverId]);
      expect(details?.removedApprovals).toMatchObject([{
        id: pending.id, originalApproverId: approverId, approverLabel: "Casey Reviewer",
        removedById: removerId, removedByLabel: "Test Manager", removedAt: removed!.removedAt,
      }]);

      expect(await storage.deleteUser(removerId)).toBe(true);
      expect(await db.select().from(users).where(eq(users.id, removerId))).toEqual([]);

      const historyAfterRemoverDeletion = await storage.getAllChangeApprovalRecords(changeId);
      expect(historyAfterRemoverDeletion).toHaveLength(2);
      expect(historyAfterRemoverDeletion.find(approval => approval.id === pending.id)).toMatchObject({
        removedById: null,
        removedByLabel: "Test Manager",
        removedAt: removed!.removedAt,
      });

      const detailsAfterRemoverDeletion = await storage.getChange(changeId);
      expect(detailsAfterRemoverDeletion?.removedApprovals).toMatchObject([{
        id: pending.id,
        removedById: null,
        removedByLabel: "Test Manager",
        removedAt: removed!.removedAt,
      }]);
    } finally {
      // Only delete fixtures identified by their generated IDs; never touch existing changes or users.
      try {
        await db.delete(changes).where(eq(changes.id, changeId)); // cascades to fixture approvals
      } finally {
        try {
          await db.delete(auditLogs).where(eq(auditLogs.userId, removerId));
        } finally {
          try {
            await db.delete(users).where(eq(users.id, approverId));
          } finally {
            try {
              await db.delete(users).where(eq(users.id, decidedApproverId));
            } finally {
              await db.delete(users).where(eq(users.id, removerId));
            }
          }
        }
      }
    }
  });

  it.each(["deactivation", "deletion"] as const)(
    "preserves a started change and its CAB assignment after account %s",
    async cleanup => {
      const suffix = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      const startedAt = new Date("2026-12-02T10:15:00.000Z");
      const approvalCreatedAt = new Date("2026-12-01T09:00:00.000Z");

      try {
        await db.insert(users).values({
          id: approverId,
          username: `cab-started-approver-${suffix}`,
          email: `cab-started-approver-${suffix}@example.invalid`,
          password: "test-only",
          firstName: "Casey",
          lastName: "Reviewer",
        });
        await db.insert(changes).values({
          id: changeId,
          changeNumber: `CAB-TEST-${suffix}`,
          title: "Started change survives CAB account cleanup",
          type: "normal",
          status: "in_progress",
          cabRequired: true,
          approvedAt: new Date("2026-12-01T08:00:00.000Z"),
          actualStart: startedAt,
        });
        await db.insert(changeApprovals).values({
          id: approvalId,
          changeId,
          approverId,
          originalApproverId: approverId,
          approverLabel: "Casey Reviewer",
          decision: "pending",
          createdAt: approvalCreatedAt,
        });

        if (cleanup === "deactivation") {
          const deactivated = await storage.updateUser(approverId, { isActive: false });
          expect(deactivated?.isActive).toBe(false);
        } else {
          expect(await storage.deleteUser(approverId)).toBe(true);
        }

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          status: "in_progress",
          actualStart: startedAt,
          actualEnd: null,
        });
        expect(savedChange.approvedAt).toEqual(new Date("2026-12-01T08:00:00.000Z"));

        const [history] = await storage.getAllChangeApprovalRecords(changeId);
        expect(history).toMatchObject({
          id: approvalId,
          changeId,
          approverId: cleanup === "deletion" ? null : approverId,
          originalApproverId: approverId,
          approverLabel: "Casey Reviewer",
          decision: "pending",
          removedAt: null,
          createdAt: approvalCreatedAt,
        });
        expect(await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId)))
          .toHaveLength(1);
      } finally {
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, approverId));
      }
    },
  );

  it("keeps blocked CAB alert names tied to the assignment-time profile label", async () => {
    const suffix = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();

    try {
      await db.insert(users).values({
        id: approverId,
        username: `cab-rename-${suffix}`,
        email: `cab-rename-${suffix}@example.invalid`,
        password: "test-only",
        firstName: "Casey",
        lastName: "Reviewer",
      });
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `CAB-TEST-${suffix}`,
        title: "CAB profile rename alert regression",
        type: "normal",
        status: "submitted",
        cabRequired: true,
      });

      await storage.createChangeApproval({ changeId, approverId, decision: "pending" });
      await storage.updateUser(approverId, {
        firstName: "Updated",
        lastName: "Profile",
        isActive: false,
      });

      expect(await storage.getDisabledCabAlertChanges()).toContainEqual({
        id: changeId,
        changeNumber: `CAB-TEST-${suffix}`,
        title: "CAB profile rename alert regression",
        type: "normal",
        approverLabel: "Casey Reviewer",
        approverAccountStatus: "disabled",
      });
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
    }
  });

  it("keeps a manager username as the CAB removal label after account deletion", async () => {
    const suffix = randomUUID();
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const managerUsername = `cab-manager-${suffix}`;

    try {
      await db.insert(users).values([
        {
          id: managerId,
          username: managerUsername,
          email: `${managerUsername}@example.invalid`,
          password: "test-only",
          firstName: "",
          lastName: "",
        },
        {
          id: approverId,
          username: `cab-approver-${suffix}`,
          email: `cab-approver-${suffix}@example.invalid`,
          password: "test-only",
          firstName: "Casey",
          lastName: "Reviewer",
        },
      ]);
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `CAB-TEST-${suffix}`,
        title: "CAB removal username fallback",
        type: "normal",
        status: "submitted",
        cabRequired: true,
      });

      const approval = await storage.createChangeApproval({ changeId, approverId, decision: "pending" });
      const removed = await storage.removeChangeApproval(approval.id, managerId);
      expect(removed).toMatchObject({ removedById: managerId, removedByLabel: managerUsername });

      expect(await storage.deleteUser(managerId)).toBe(true);
      const [historyRecord] = await storage.getAllChangeApprovalRecords(changeId);
      expect(historyRecord).toMatchObject({
        id: approval.id,
        approverLabel: "Casey Reviewer",
        removedById: null,
        removedByLabel: managerUsername,
      });

      const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approval.id));
      expect(audit).toMatchObject({
        userId: null,
        actorName: managerUsername,
        action: "DELETE",
        tableName: "change_approvals",
        recordName: `CAB approver Casey Reviewer on change ${changeId}`,
      });
      expect(JSON.parse(audit.newValues!)).toMatchObject({
        approverLabel: "Casey Reviewer",
        removedById: managerId,
        removedByLabel: managerUsername,
      });
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
      await db.delete(users).where(eq(users.id, approverId));
    }
  });

  it("keeps one CAB removal and its manager label when account deletion queues behind it", async () => {
    const suffix = randomUUID();
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      {
        id: managerId,
        username: `cab-race-manager-${suffix}`,
        email: `cab-race-manager-${suffix}@example.invalid`,
        password: "test-only",
        firstName: "Taylor",
        lastName: "Manager",
      },
      {
        id: approverId,
        username: `cab-race-approver-${suffix}`,
        email: `cab-race-approver-${suffix}@example.invalid`,
        password: "test-only",
        firstName: "Casey",
        lastName: "Reviewer",
      },
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `CAB-TEST-${suffix}`,
      title: "Concurrent CAB removal and manager deletion",
      type: "normal",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "Casey Reviewer",
      decision: "pending",
    });

    const lockClient = await appPool.connect();
    let transactionOpen = false;
    let removal: ReturnType<typeof storage.removeChangeApproval> | undefined;
    let deletion: ReturnType<typeof storage.deleteUser> | undefined;
    const waitForLockingQuery = async (pattern: string) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const result = await appPool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE $1
          ) AS waiting
        `, [pattern]);
        if (result.rows[0]?.waiting) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return false;
    };

    try {
      await lockClient.query("BEGIN");
      transactionOpen = true;
      await lockClient.query('SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE', [managerId]);

      // Queue removal first on the manager row, then queue deletion behind it.
      // Releasing the fixture lock makes PostgreSQL serialize both operations.
      removal = storage.removeChangeApproval(approvalId, managerId);
      expect(await waitForLockingQuery('%from "users"%for key share%')).toBe(true);
      deletion = storage.deleteUser(managerId);
      expect(await waitForLockingQuery('%delete from "users"%')).toBe(true);

      await lockClient.query("COMMIT");
      transactionOpen = false;
      await expect(removal).resolves.toMatchObject({
        id: approvalId,
        removedById: managerId,
        removedByLabel: "Taylor Manager",
      });
      await expect(deletion).resolves.toBe(true);

      const [history] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(history).toMatchObject({
        id: approvalId,
        changeId,
        approverId,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedById: null,
        removedByLabel: "Taylor Manager",
      });
      expect(history.removedAt).toBeInstanceOf(Date);
      expect(await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId))).toHaveLength(1);
      expect(await storage.getChangeApprovals(changeId)).toEqual([]);
      expect(await storage.getAllChangeApprovalRecords(changeId)).toHaveLength(1);

      const removalAudits = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(removalAudits).toHaveLength(1);
      expect(removalAudits[0]).toMatchObject({
        userId: null,
        actorName: "Taylor Manager",
        action: "DELETE",
        tableName: "change_approvals",
        recordName: `CAB approver Casey Reviewer on change ${changeId}`,
      });
      expect(JSON.parse(removalAudits[0].newValues!)).toMatchObject({
        approverLabel: "Casey Reviewer",
        removedById: managerId,
        removedByLabel: "Taylor Manager",
      });
    } finally {
      if (transactionOpen) await lockClient.query("ROLLBACK");
      await Promise.allSettled([removal, deletion].filter((operation): operation is Promise<unknown> => !!operation));
      lockClient.release();
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);
});
