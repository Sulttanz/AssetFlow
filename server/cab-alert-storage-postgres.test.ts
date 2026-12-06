// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { changeApprovals, changes, users } from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

describe.skipIf(!databaseIntegrationEnabled)("CAB blocker storage on PostgreSQL", () => {
  const schema = `test_cab_alert_multi_${randomUUID().replace(/-/g, "")}`;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let setupPool: Pool | undefined;
  let appPool: Pool | undefined;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;

  beforeAll(async () => {
    if (!testDatabaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for the CAB alert test");
    setupPool = new Pool({ connectionString: testDatabaseUrl });
    const client = await setupPool.connect();
    try {
      await initializeTestSchema(client, schema);
    } finally {
      client.release();
    }

    process.env.DATABASE_URL = testDatabaseUrlForSchema(testDatabaseUrl, schema);
    ({ db, pool: appPool } = await import("./db"));
    ({ storage } = await import("./storage"));
  }, 60_000);

  afterAll(async () => {
    try {
      await appPool?.end();
    } finally {
      try {
        if (setupPool) {
          await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        }
      } finally {
        try {
          await setupPool?.end();
        } finally {
          if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = originalDatabaseUrl;
        }
      }
    }
  });

  it("returns both inactive pending approvers for the same submitted change", async () => {
    const changeId = randomUUID();
    const [firstApproverId, secondApproverId] = [randomUUID(), randomUUID()];
    await db.insert(users).values([
      {
        id: firstApproverId,
        username: `inactive-${firstApproverId}`,
        email: `${firstApproverId}@example.invalid`,
        password: "test-only",
        firstName: "Alex",
        lastName: "Reviewer",
        isActive: false,
      },
      {
        id: secondApproverId,
        username: `inactive-${secondApproverId}`,
        email: `${secondApproverId}@example.invalid`,
        password: "test-only",
        firstName: "Jordan",
        lastName: "Reviewer",
        isActive: false,
      },
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `CAB-${changeId}`,
      title: "Two inactive pending reviewers",
      type: "normal",
      status: "submitted",
    });
    await db.insert(changeApprovals).values([
      {
        changeId,
        approverId: firstApproverId,
        originalApproverId: firstApproverId,
        approverLabel: "Alex Reviewer",
        decision: "pending",
      },
      {
        changeId,
        approverId: secondApproverId,
        originalApproverId: secondApproverId,
        approverLabel: "Jordan Reviewer",
        decision: "pending",
      },
    ]);

    const blockers = (await storage.getDisabledCabAlertChanges())
      .filter(blocker => blocker.id === changeId)
      .sort((left, right) => left.approverLabel.localeCompare(right.approverLabel));

    expect(blockers).toEqual([
      {
        id: changeId,
        changeNumber: `CAB-${changeId}`,
        title: "Two inactive pending reviewers",
        type: "normal",
        approverLabel: "Alex Reviewer",
        approverAccountStatus: "disabled",
      },
      {
        id: changeId,
        changeNumber: `CAB-${changeId}`,
        title: "Two inactive pending reviewers",
        type: "normal",
        approverLabel: "Jordan Reviewer",
        approverAccountStatus: "disabled",
      },
    ]);
  });

  it("reflects account disable and re-enable transitions without changing the pending assignment", async () => {
    const changeId = randomUUID();
    const approverId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values({
      id: approverId,
      username: `status-transition-${approverId}`,
      email: `${approverId}@example.invalid`,
      password: "test-only",
      firstName: "Casey",
      lastName: "Reviewer",
      isActive: true,
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `CAB-${changeId}`,
      title: "Reviewer account status transition",
      type: "normal",
      status: "submitted",
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "Casey Reviewer",
      decision: "pending",
    });

    const expectAssignmentUnchanged = async () => {
      const [assignment] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(assignment).toMatchObject({
        id: approvalId,
        changeId,
        approverId,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedAt: null,
      });
    };
    const getBlockers = async () =>
      (await storage.getDisabledCabAlertChanges()).filter(blocker => blocker.id === changeId);

    expect(await getBlockers()).toEqual([]);
    await expectAssignmentUnchanged();

    await db.update(users).set({ isActive: false }).where(eq(users.id, approverId));
    expect(await getBlockers()).toEqual([{
      id: changeId,
      changeNumber: `CAB-${changeId}`,
      title: "Reviewer account status transition",
      type: "normal",
      approverLabel: "Casey Reviewer",
      approverAccountStatus: "disabled",
    }]);
    await expectAssignmentUnchanged();

    await db.update(users).set({ isActive: true }).where(eq(users.id, approverId));
    expect(await getBlockers()).toEqual([]);
    await expectAssignmentUnchanged();
  });
});
