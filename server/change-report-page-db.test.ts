// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { changeApprovals, changeReportLayouts, changes, sharedChangeReportLayouts, users } from "@shared/schema";
import { eq, isNull } from "drizzle-orm";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

describe.skipIf(!databaseIntegrationEnabled)("change report page order (PostgreSQL)", () => {
  const schema = `test_change_report_order_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  let setupPool: Pool | undefined;
  let appPool: Pool | undefined;
  let schemaInitialized = false;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;

  beforeAll(async () => {
    if (!testDatabaseUrl) {
      throw new Error("VITEST_TEST_DATABASE_URL is required for change report ordering tests");
    }
    if (!originalDatabaseUrl) {
      throw new Error("A disposable PostgreSQL database is required for change report ordering tests");
    }

    const url = new URL(originalDatabaseUrl);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Refusing change report ordering tests outside the disposable full-suite database");
    }

    setupPool = new Pool({ connectionString: testDatabaseUrl });
    const client = await setupPool.connect();
    try {
      await initializeTestSchema(client, schema);
      schemaInitialized = true;
    } finally {
      client.release();
    }

    process.env.DATABASE_URL = testDatabaseUrlForSchema(testDatabaseUrl, schema);
    const databaseModule = await import("./db");
    db = databaseModule.db;
    appPool = databaseModule.pool;
    storage = (await import("./storage")).storage;
  }, 60_000);

  afterAll(async () => {
    try {
      await appPool?.end();
    } finally {
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
      try {
        if (setupPool && schemaInitialized) {
          await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        }
      } finally {
        await setupPool?.end();
      }
    }
  });

  it("returns a requested ID batch in its supplied order, not change-number order", async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const requestedIds = [ids[2], ids[0], ids[1]];
    const rows = [
      { id: ids[0], changeNumber: "CHG-000001", title: "First change" },
      { id: ids[1], changeNumber: "CHG-000002", title: "Second change" },
      { id: ids[2], changeNumber: "CHG-000003", title: "Third change" },
    ];

    await db.insert(changes).values(rows);

    const result = await storage.getChangeReportPage({
      page: 1,
      pageSize: requestedIds.length,
      cursorPaging: true,
      changeIds: requestedIds,
    });

    expect(result.total).toBe(requestedIds.length);
    expect(result.changes.map(change => change.id)).toEqual(requestedIds);
    expect(result.changes.map(change => change.changeNumber)).toEqual([
      "CHG-000003",
      "CHG-000001",
      "CHG-000002",
    ]);
  });

  it("returns superseded CAB decisions with approver snapshots and leaves empty histories clean", async () => {
    const withHistoryId = randomUUID();
    const withoutHistoryId = randomUUID();
    await db.insert(changes).values([
      { id: withHistoryId, changeNumber: "CHG-CAB-HISTORY", title: "CAB history export" },
      { id: withoutHistoryId, changeNumber: "CHG-CAB-EMPTY", title: "No replaced decisions" },
    ]);
    await db.insert(changeApprovals).values([
      {
        changeId: withHistoryId,
        originalApproverId: "removed-user-1",
        approverLabel: "Former Approver",
        decision: "pending",
        reviewVersion: 3,
        removedAt: new Date("2026-10-03T00:00:00.000Z"),
        decisionHistory: [
          {
            decision: "approved",
            comments: "First review approval",
            decidedAt: "2026-10-01T12:15:00.000Z",
            supersededAt: "2026-10-02T09:00:00.000Z",
            reviewVersion: 1,
            reason: "Risk increased",
          },
          {
            decision: "rejected",
            comments: "Second review rejection",
            decidedAt: "2026-10-02T08:30:00.000Z",
            supersededAt: "2026-10-02T09:00:00.000Z",
            reviewVersion: 2,
            reason: "Risk increased again",
          },
        ],
      },
    ]);

    const result = await storage.getChangeReportPage({
      page: 1,
      pageSize: 2,
      cursorPaging: true,
      changeIds: [withHistoryId, withoutHistoryId],
    });
    const exportedChange = result.changes.find(change => change.id === withHistoryId);
    const cleanChange = result.changes.find(change => change.id === withoutHistoryId);

    expect(exportedChange?.supersededCabDecisions).toEqual([
      {
        approverLabel: "Former Approver",
        decision: "approved",
        decidedAt: "2026-10-01T12:15:00.000Z",
        reviewVersion: 1,
      },
      {
        approverLabel: "Former Approver",
        decision: "rejected",
        decidedAt: "2026-10-02T08:30:00.000Z",
        reviewVersion: 2,
      },
    ]);
    expect(cleanChange?.supersededCabDecisions).toEqual([]);
  });

  it("limits large report snapshots while preserving the exact filtered total and ordering", async () => {
    const matchingCount = 5_007;
    const matchingRows = Array.from({ length: matchingCount }, (_, index) => ({
      id: `snapshot-match-${String(index + 1).padStart(6, "0")}`,
      changeNumber: `CHG-SNAPSHOT-MATCH-${String(index + 1).padStart(6, "0")}`,
      title: `Snapshot-match target ${index + 1}`,
      type: "normal",
      status: "completed",
      risk: "low",
      scheduledStart: new Date("2026-10-05T12:00:00.000Z"),
    }));
    const filteredOutRows = [
      ...Array.from({ length: 7 }, (_, index) => ({
        id: `snapshot-wrong-status-${index + 1}`,
        changeNumber: `CHG-SNAPSHOT-MATCH-STATUS-${String(index + 1).padStart(3, "0")}`,
        title: `Snapshot-match wrong status ${index + 1}`,
        type: "normal",
        status: "draft",
        risk: "low",
        scheduledStart: new Date("2026-10-05T12:00:00.000Z"),
      })),
      ...Array.from({ length: 5 }, (_, index) => ({
        id: `snapshot-wrong-type-${index + 1}`,
        changeNumber: `CHG-SNAPSHOT-MATCH-TYPE-${String(index + 1).padStart(3, "0")}`,
        title: `Snapshot-match wrong type ${index + 1}`,
        type: "emergency",
        status: "completed",
        risk: "low",
        scheduledStart: new Date("2026-10-05T12:00:00.000Z"),
      })),
      ...Array.from({ length: 4 }, (_, index) => ({
        id: `snapshot-wrong-risk-${index + 1}`,
        changeNumber: `CHG-SNAPSHOT-MATCH-RISK-${String(index + 1).padStart(3, "0")}`,
        title: `Snapshot-match wrong risk ${index + 1}`,
        type: "normal",
        status: "completed",
        risk: "high",
        scheduledStart: new Date("2026-10-05T12:00:00.000Z"),
      })),
      ...Array.from({ length: 3 }, (_, index) => ({
        id: `snapshot-outside-date-${index + 1}`,
        changeNumber: `CHG-SNAPSHOT-MATCH-DATE-${String(index + 1).padStart(3, "0")}`,
        title: `Snapshot-match outside date ${index + 1}`,
        type: "normal",
        status: "completed",
        risk: "low",
        scheduledStart: new Date("2026-10-06T12:00:00.000Z"),
      })),
    ];
    const allRows = [...matchingRows, ...filteredOutRows];
    for (let offset = 0; offset < allRows.length; offset += 500) {
      await db.insert(changes).values(allRows.slice(offset, offset + 500));
    }

    const result = await storage.getChangeReportMatchingIds({
      search: "snapshot-match",
      searchType: true,
      type: "normal",
      status: "completed",
      risk: "low",
      scheduledStartFrom: new Date("2026-10-05T00:00:00.000Z"),
      scheduledStartToExclusive: new Date("2026-10-06T00:00:00.000Z"),
      limit: 5_000,
    });

    expect(result.total).toBe(matchingCount);
    expect(result.changeIds).toHaveLength(5_000);
    expect(result.changeIds[0]).toBe(matchingRows[matchingCount - 1].id);
    expect(result.changeIds.at(-1)).toBe(matchingRows[7].id);
    expect(new Set(result.changeIds).size).toBe(5_000);
    expect(result.changeIds.every(id => id.startsWith("snapshot-match-"))).toBe(true);
  }, 60_000);

  it("stores shared layouts separately and retires them without deleting personal layouts", async () => {
    const userId = randomUUID();
    await db.insert(users).values({
      id: userId,
      username: `layout-owner-${userId}`,
      password: "test-only",
      firstName: "Layout",
      lastName: "Owner",
    });
    const [personalLayout] = await db.insert(changeReportLayouts).values({
      userId,
      name: "Private layout",
      fieldKeys: ["changeNumber", "title"],
    }).returning();
    const [sharedLayout] = await db.insert(sharedChangeReportLayouts).values({
      name: "Team layout",
      fieldKeys: ["changeNumber", "status"],
      createdById: userId,
      updatedById: userId,
    }).returning();

    await db.update(sharedChangeReportLayouts).set({
      retiredAt: new Date(),
      retiredById: userId,
      updatedById: userId,
    }).where(eq(sharedChangeReportLayouts.id, sharedLayout.id));

    const retainedPersonalLayouts = await db.select().from(changeReportLayouts)
      .where(eq(changeReportLayouts.userId, userId));
    const retiredSharedLayouts = await db.select().from(sharedChangeReportLayouts)
      .where(eq(sharedChangeReportLayouts.id, sharedLayout.id));
    const selectableSharedLayouts = await db.select().from(sharedChangeReportLayouts)
      .where(isNull(sharedChangeReportLayouts.retiredAt));

    expect(retainedPersonalLayouts.map(layout => layout.id)).toEqual([personalLayout.id]);
    expect(retiredSharedLayouts).toHaveLength(1);
    expect(retiredSharedLayouts[0].retiredAt).toBeInstanceOf(Date);
    expect(selectableSharedLayouts.some(layout => layout.id === sharedLayout.id)).toBe(false);
  });
});
