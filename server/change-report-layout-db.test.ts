// @vitest-environment node
import { randomUUID } from "node:crypto";
import express from "express";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { and, asc, eq } from "drizzle-orm";
import {
  changeReportLayouts,
  sharedChangeReportLayouts,
  users,
  type ChangeReportLayoutListItem,
} from "@shared/schema";
import { registerChangeReportLayoutRoutes, type ChangeReportLayoutRoutesServices } from "./change-report-layout-routes";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL;
const originalDatabaseUrl = process.env.DATABASE_URL;
const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl);

describe.skipIf(!databaseIntegrationEnabled)("change report layout name conflicts (PostgreSQL)", () => {
  const schema = `test_change_layout_conflicts_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const userIds = [randomUUID(), randomUUID()];
  let setupPool: Pool | undefined;
  let appPool: Pool | undefined;
  let schemaInitialized = false;
  let db: typeof import("./db").db;
  let server: Server | undefined;
  let baseUrl: string;

  beforeAll(async () => {
    if (!testDatabaseUrl || !originalDatabaseUrl) {
      throw new Error("A disposable PostgreSQL database is required for layout conflict tests");
    }
    const url = new URL(originalDatabaseUrl);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Refusing layout conflict tests outside the disposable full-suite database");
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

    await db.insert(users).values(userIds.map((id, index) => ({
      id,
      username: `layout-conflict-${index + 1}-${id}`,
      password: "test-only",
      firstName: "Layout",
      lastName: `User ${index + 1}`,
    })));

    const app = express();
    app.use(express.json());
    const requireAuth: express.RequestHandler = (req, res, next) => {
      const userId = req.header("x-user-id");
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      (req as any).user = { id: userId };
      next();
    };
    const passThrough: express.RequestHandler = (_req, _res, next) => next();
    const services: ChangeReportLayoutRoutesServices = {
      list: async userId => {
        const personal = await db.select({
          id: changeReportLayouts.id,
          name: changeReportLayouts.name,
          fieldKeys: changeReportLayouts.fieldKeys,
          createdAt: changeReportLayouts.createdAt,
          updatedAt: changeReportLayouts.updatedAt,
        }).from(changeReportLayouts)
          .where(eq(changeReportLayouts.userId, userId))
          .orderBy(asc(changeReportLayouts.name));
        const shared = await db.select({
          id: sharedChangeReportLayouts.id,
          name: sharedChangeReportLayouts.name,
          fieldKeys: sharedChangeReportLayouts.fieldKeys,
          createdAt: sharedChangeReportLayouts.createdAt,
          updatedAt: sharedChangeReportLayouts.updatedAt,
        }).from(sharedChangeReportLayouts);
        return [
          ...personal.map(layout => ({ ...layout, scope: "personal" as const })),
          ...shared.map(layout => ({ ...layout, scope: "shared" as const })),
        ];
      },
      create: async (userId, input) => {
        const [layout] = await db.insert(changeReportLayouts)
          .values({ userId, ...input })
          .returning({
            id: changeReportLayouts.id,
            name: changeReportLayouts.name,
            fieldKeys: changeReportLayouts.fieldKeys,
            createdAt: changeReportLayouts.createdAt,
            updatedAt: changeReportLayouts.updatedAt,
          });
        return { ...layout, scope: "personal" } as ChangeReportLayoutListItem;
      },
      update: async (userId, id, input) => {
        const [layout] = await db.update(changeReportLayouts)
          .set({ ...input, updatedAt: new Date() })
          .where(and(eq(changeReportLayouts.id, id), eq(changeReportLayouts.userId, userId)))
          .returning({
            id: changeReportLayouts.id,
            name: changeReportLayouts.name,
            fieldKeys: changeReportLayouts.fieldKeys,
            createdAt: changeReportLayouts.createdAt,
            updatedAt: changeReportLayouts.updatedAt,
          });
        return layout ? { ...layout, scope: "personal" } as ChangeReportLayoutListItem : null;
      },
      remove: async (userId, id) => {
        const removed = await db.delete(changeReportLayouts)
          .where(and(eq(changeReportLayouts.id, id), eq(changeReportLayouts.userId, userId)))
          .returning({ id: changeReportLayouts.id });
        return removed.length > 0;
      },
      createShared: async () => {
        throw new Error("Shared layouts are outside this test's scope");
      },
      updateShared: async () => null,
      retireShared: async () => false,
    };
    registerChangeReportLayoutRoutes(app, requireAuth, passThrough, passThrough, services);
    server = app.listen(0);
    await new Promise<void>(resolve => server!.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind to a TCP port");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  beforeEach(async () => {
    await db.delete(changeReportLayouts);
  });

  afterAll(async () => {
    try {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close(error => error ? reject(error) : resolve());
        });
      }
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

  function request(path: string, userId: string, method = "GET", body?: Record<string, unknown>) {
    return fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-user-id": userId,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  const layoutInput = (name: string) => ({
    name,
    fieldKeys: ["changeNumber", "title"],
  });

  it("allows one case-insensitive save per account, reports the race, and permits another account's name", async () => {
    const [ownerId, otherUserId] = userIds;
    const responses = await Promise.all([
      request("/api/reports/changes/layouts", ownerId, "POST", layoutInput("CAB Summary")),
      request("/api/reports/changes/layouts", ownerId, "POST", layoutInput(" cab summary ")),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);

    const conflict = responses.find(response => response.status === 409)!;
    expect(await conflict.json()).toEqual({ message: "A layout with that name already exists." });
    const ownerLayouts = await (await request("/api/reports/changes/layouts", ownerId)).json() as ChangeReportLayoutListItem[];
    expect(ownerLayouts).toHaveLength(1);

    const otherUserResponse = await request(
      "/api/reports/changes/layouts",
      otherUserId,
      "POST",
      layoutInput("CAB SUMMARY"),
    );
    expect(otherUserResponse.status).toBe(201);
    const otherUserLayouts = await (await request("/api/reports/changes/layouts", otherUserId)).json() as ChangeReportLayoutListItem[];
    expect(otherUserLayouts).toHaveLength(1);
    expect(otherUserLayouts[0].name).toBe("CAB SUMMARY");
  });

  it("keeps both source layouts when concurrent renames target the same normalized name", async () => {
    const ownerId = userIds[0];
    const created = await Promise.all([
      request("/api/reports/changes/layouts", ownerId, "POST", layoutInput("Draft Alpha")),
      request("/api/reports/changes/layouts", ownerId, "POST", layoutInput("Draft Beta")),
    ]);
    expect(created.map(response => response.status)).toEqual([201, 201]);
    const [alpha, beta] = await Promise.all(created.map(response => response.json() as Promise<ChangeReportLayoutListItem>));

    const renamed = await Promise.all([
      request(`/api/reports/changes/layouts/${alpha.id}`, ownerId, "PUT", layoutInput("Final Layout")),
      request(`/api/reports/changes/layouts/${beta.id}`, ownerId, "PUT", layoutInput(" final layout ")),
    ]);
    expect(renamed.map(response => response.status).sort()).toEqual([200, 409]);

    const conflict = renamed.find(response => response.status === 409)!;
    expect(await conflict.json()).toEqual({ message: "A layout with that name already exists." });
    const successfulRenameIndex = renamed.findIndex(response => response.status === 200);
    const successfulRename = await renamed[successfulRenameIndex].json() as ChangeReportLayoutListItem;
    const successfulRequestedName = ["Final Layout", "final layout"][successfulRenameIndex];
    const rows = await (await request("/api/reports/changes/layouts", ownerId)).json() as ChangeReportLayoutListItem[];
    expect(rows.filter(layout => layout.name.trim().toLowerCase() === "final layout")).toHaveLength(1);
    expect(rows.find(layout => layout.id === successfulRename.id)?.name).toBe(successfulRequestedName);
    expect(rows.some(layout => layout.id !== successfulRename.id && ["Draft Alpha", "Draft Beta"].includes(layout.name))).toBe(true);
  });
});
