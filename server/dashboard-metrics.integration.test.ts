// @vitest-environment node
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const state = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("./db", () => ({ pool: { query: (...args: unknown[]) => state.query(...args) } }));
import { getServiceRequestMetrics } from "./dashboard-service-requests";
import { getIncidentMetrics } from "./dashboard-incidents";
import { getSignedInPresence } from "./dashboard-presence";

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
describe.runIf(enabled)("Dashboard metrics against isolated PostgreSQL records", () => {
  const name = `test_dashboard_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const now = new Date("2026-11-30T12:00:00.000Z");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  let setup: Pool;
  let pool: Pool;
  beforeAll(async () => {
    setup = new Pool({ connectionString: process.env.DATABASE_URL });
    const client = await setup.connect();
    try { await initializeTestSchema(client, name); } finally { client.release(); }
    pool = new Pool({ connectionString: testDatabaseUrlForSchema(process.env.DATABASE_URL!, name) });
    state.query.mockImplementation((...args: Parameters<Pool["query"]>) => pool.query(...args));
    const db = drizzle(pool);
    await db.insert(schema.users).values([
      { id: "active", username: "active", password: "test-only", firstName: "Active", lastName: "User", lastLogin: ago(1) },
      { id: "disabled", username: "disabled", password: "test-only", firstName: "Disabled", lastName: "User", isActive: false, lastLogin: ago(1) },
      { id: "expired", username: "expired", password: "test-only", firstName: "Expired", lastName: "User", lastLogin: ago(1) },
      { id: "revoked", username: "revoked", password: "test-only", firstName: "Revoked", lastName: "User", lastLogin: now },
    ]);
    for (const [sid, user, expires, stamp] of [
      ["current", "active", ago(-1), ago(1)], ["duplicate", "active", ago(-1), ago(1)],
      ["inactive", "disabled", ago(-1), ago(1)], ["expired", "expired", ago(1), ago(1)],
      ["revoked", "revoked", ago(-1), ago(1)],
    ] as const) {
      await pool.query("INSERT INTO sessions VALUES ($1, $2, $3)", [
        sid, JSON.stringify({ passport: { user }, loginStamp: stamp.toISOString() }), expires,
      ]);
    }
    await pool.query("INSERT INTO sessions VALUES ('anonymous', '{}', $1)", [ago(-1)]);
    await db.insert(schema.incidents).values([
      { incidentNumber: "I1", status: "New", priority: "P1", createdAt: ago(120), resolveDueAt: ago(1) },
      { incidentNumber: "I2", status: "In Progress", priority: "high", createdAt: ago(60), resolveDueAt: ago(-2 / 24) },
      { incidentNumber: "I3", status: "Pending", priority: "custom", createdAt: ago(2) },
      { incidentNumber: "I4", status: "Resolved", priority: "P2", createdAt: ago(40), resolvedAt: ago(2), resolveDueAt: ago(1) },
      { incidentNumber: "I5", status: "Closed", priority: "P3", createdAt: ago(20), resolvedAt: ago(5), resolveDueAt: ago(6) },
      { incidentNumber: "I6", status: "Resolved", priority: "P4", createdAt: ago(100), resolvedAt: ago(60), resolveDueAt: ago(59) },
      { incidentNumber: "I7", status: "Cancelled", priority: "P1", resolveDueAt: ago(1) },
      { incidentNumber: "I8", status: "Resolved", priority: "P1", resolvedAt: ago(-1), resolveDueAt: ago(-2) },
      { incidentNumber: "I9", status: "Closed", priority: "P3", createdAt: ago(10), resolvedAt: ago(3) },
    ].map(row => ({ ...row, title: row.incidentNumber, description: "Isolated metric fixture" })));
    await db.insert(schema.serviceRequests).values([
      { requestNumber: "R1", fulfillmentStatus: "Submitted", createdAt: ago(120), fulfillmentDueAt: ago(1) },
      { requestNumber: "R2", fulfillmentStage: "Approved", createdAt: ago(60) },
      { requestNumber: "R3", fulfillmentStage: "In Procurement", createdAt: ago(2), fulfillmentDueAt: ago(-1) },
      { requestNumber: "R4", fulfillmentStage: "Ready for Delivery", createdAt: ago(2) },
      { requestNumber: "R5", fulfillmentStage: "Completed", createdAt: ago(50), completedAt: ago(2), fulfillmentDueAt: ago(1) },
      { requestNumber: "R6", fulfillmentStatus: "Completed", createdAt: ago(40), completedAt: ago(5), fulfillmentDueAt: ago(6) },
      { requestNumber: "R7", fulfillmentStage: "Completed", createdAt: ago(100), completedAt: ago(60), fulfillmentDueAt: ago(59) },
      { requestNumber: "R8", fulfillmentStatus: "Cancelled", fulfillmentStage: "Approved", completedAt: ago(2), fulfillmentDueAt: ago(1) },
      { requestNumber: "R9", fulfillmentStage: "Rejected" },
      { requestNumber: "R10", fulfillmentStatus: "Completed", fulfillmentStage: "Submitted" },
    ].map(row => ({ ...row, title: row.requestNumber, description: "Isolated request fixture", requesterId: "active" })));
  }, 60_000);
  afterAll(async () => {
    await pool?.end();
    if (setup) {
      await setup.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
      await setup.end();
    }
  });

  it.each([7, 30, 90])("keeps backlog current while using resolution/completion dates for %i days", async days => {
    const incidents = await getIncidentMetrics(now, ago(days), ago(days * 2));
    expect(incidents).toMatchObject({
      open: 3, overdue: 1, dueSoon: 1, priorityP1: 1, priorityP2: 1, priorityOther: 1,
      resolvedInPeriod: days === 90 ? 4 : 3,
      slaEligible: days === 90 ? 3 : 2,
      slaWithin: days === 90 ? 2 : 1, slaBreached: 1,
    });
    const requests = await getServiceRequestMetrics(now, ago(days), ago(days * 2));
    expect(requests).toMatchObject({
      open: 4, pending: 2, inProgress: 2, overdue: 1, completedTotal: 4,
      completedInPeriod: days === 90 ? 3 : 2,
      slaEligible: days === 90 ? 3 : 2, slaWithin: days === 90 ? 2 : 1, slaBreached: 1,
      slaCompliance: days === 90 ? 67 : 50,
      byStatus: { completed: 4, rejected: 1, cancelled: 1 },
    });
    expect(Object.values(requests.byStatus).reduce((sum, count) => sum + count, 0)).toBe(10);
  });
  it("supports all-time reads while excluding future resolution dates", async () => {
    expect((await getIncidentMetrics(now, null)).resolvedInPeriod).toBe(4);
    expect((await getServiceRequestMetrics(now, null)).completedInPeriod).toBe(3);
  });
  it("counts unique valid logins, excluding expired, revoked, disabled and anonymous sessions", async () => {
    expect(await getSignedInPresence(now)).toEqual({ activeUsersNow: 1, available: true });
    expect(await getSignedInPresence(ago(-2))).toEqual({ activeUsersNow: 0, available: true });
  });
});
