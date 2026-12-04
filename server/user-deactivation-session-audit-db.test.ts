// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { auditLogs, users } from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

describe.skipIf(!databaseIntegrationEnabled)("blocked account deactivation audit (PostgreSQL)", () => {
  const schema = `test_deactivation_audit_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  let setupPool: Pool | undefined;
  let appPool: Pool | undefined;
  let schemaInitialized = false;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;

  beforeAll(async () => {
    if (!testDatabaseUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for deactivation audit tests");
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
  }, 120_000);

  afterAll(async () => {
    try {
      await appPool?.end();
    } finally {
      if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDatabaseUrl;
      try {
        if (setupPool && schemaInitialized) await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setupPool?.end();
      }
    }
  });

  it("persists and retrieves the safe record for a blocked session-revocation failure", async () => {
    const suffix = randomUUID();
    const actorId = randomUUID();
    const targetId = randomUUID();

    try {
      await db.insert(users).values([
        {
          id: actorId,
          username: `deactivation-auditor-${suffix}`,
          email: `deactivation-auditor-${suffix}@example.invalid`,
          password: "test-only",
          firstName: "Audit",
          lastName: "Actor",
        },
        {
          id: targetId,
          username: `deactivation-target-${suffix}`,
          email: `deactivation-target-${suffix}@example.invalid`,
          password: "test-only",
          firstName: "Blocked",
          lastName: "Target",
        },
      ]);

      await storage.createAuditLog({
        userId: actorId,
        action: "UPDATE",
        tableName: "users",
        recordId: targetId,
        recordName: `deactivation-target-${suffix}`,
        oldValues: null,
        newValues: JSON.stringify({
          operation: "deactivate_account",
          outcome: "blocked",
          reason: "session_revocation_failed",
        }),
      });

      const history = await storage.getAuditLogsByRecord("users", targetId);
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        userId: actorId,
        action: "UPDATE",
        tableName: "users",
        recordId: targetId,
        recordName: `deactivation-target-${suffix}`,
        oldValues: null,
      });
      expect(JSON.parse(history[0].newValues!)).toEqual({
        operation: "deactivate_account",
        outcome: "blocked",
        reason: "session_revocation_failed",
      });
      expect(JSON.stringify(history)).not.toContain("private-session-content");
      expect(JSON.stringify(history)).not.toContain("private-database-error-content");
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.recordId, targetId));
      await db.delete(users).where(eq(users.id, actorId));
      await db.delete(users).where(eq(users.id, targetId));
    }
  });
});
