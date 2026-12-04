// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { changes } from "@shared/schema";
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
});
