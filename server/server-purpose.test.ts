// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cmdbApplications, dropdownOptions, insertServerSchema, servers, users } from "@shared/schema";
import { normalizeServerPurpose, STANDARD_SERVER_PURPOSES } from "@shared/server-purpose";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";
import { assertAdditiveMigration } from "./startup-migrations";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
const auth: RequestHandler = (req, res, next) => {
  const id = req.get("x-test-user");
  if (!id) return void res.status(401).json({ message: "Authentication required" });
  req.user = { id, permissions: (req.get("x-test-permissions") ?? "").split(",").filter(Boolean) } as any;
  req.isAuthenticated = (() => true) as any;
  next();
};

vi.mock("./auth", async importOriginal => {
  const actual = await importOriginal<typeof import("./auth")>();
  return {
    ...actual,
    setupAuth: (app: express.Express) => app.use(auth),
    requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
      req.isAuthenticated() ? next() : res.sendStatus(401),
    requirePermission: (permission: string) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const permissions = (req.user as any)?.permissions ?? [];
      return permissions.includes("system_admin") || permissions.includes(permission) ? next() : res.sendStatus(403);
    },
    requireAnyPermission: (...required: string[]) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const permissions = (req.user as any)?.permissions ?? [];
      return permissions.includes("system_admin") || required.some(permission => permissions.includes(permission))
        ? next() : res.sendStatus(403);
    },
  };
});

describe("CMDB server purpose", () => {
  it("validates an optional bounded purpose while accepting legacy null values", () => {
    const base = { hostname: "purpose-test", osPlatform: "linux", environment: "production", status: "online" };
    expect(insertServerSchema.safeParse({ ...base, purpose: null }).success).toBe(true);
    expect(insertServerSchema.safeParse({ ...base, purpose: "   " }).data?.purpose).toBeNull();
    expect(insertServerSchema.safeParse({ ...base, purpose: "database" }).success).toBe(true);
    expect(insertServerSchema.safeParse({ ...base, purpose: "x".repeat(121) }).success).toBe(false);
    expect(STANDARD_SERVER_PURPOSES.map(option => option.value)).toEqual([
      "database", "application", "file", "proxy", "monitoring", "backup", "other",
    ]);
    expect(normalizeServerPurpose("  Database  ")).toBe("database");
  });

  it("provides a nullable additive migration that leaves existing rows unchanged", async () => {
    const migration = await readFile("migrations/onprem/20261228_server_purpose.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "server-purpose")).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS purpose text/i);
    expect(migration).not.toMatch(/\b(UPDATE|DELETE|DROP)\b/i);
  });
});

describe.runIf(integrationEnabled)("server purpose API with disposable PostgreSQL", () => {
  const originalUrl = process.env.DATABASE_URL!;
  const schema = `test_server_purpose_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const actorId = randomUUID();
  const prefix = `purpose-${randomUUID().slice(0, 8)}`;
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;
  let server: Server;
  let baseUrl: string;

  const request = async (
    path: string,
    method = "GET",
    body?: unknown,
    permissions = "asset_create,asset_update,cmdb_view",
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "x-test-user": actorId, "x-test-permissions": permissions, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = text; }
    return { response, data };
  };

  beforeAll(async () => {
    const url = new URL(originalUrl);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Server purpose API integration tests require the disposable full-suite database.");
    }
    setupPool = new Pool({ connectionString: originalUrl });
    const setupClient = await setupPool.connect();
    try {
      await initializeTestSchema(setupClient, schema);
    } finally {
      setupClient.release();
    }
    process.env.DATABASE_URL = testDatabaseUrlForSchema(originalUrl, schema);
    ({ db, pool: appPool } = await import("./db"));
    ({ storage } = await import("./storage"));
    vi.spyOn(storage, "getModuleSetting").mockResolvedValue(undefined);
    await db.insert(users).values({
      id: actorId, username: prefix, email: `${prefix}@example.test`,
      password: "not-a-login-credential", firstName: "CMDB", lastName: "Tester",
    });
    await db.insert(dropdownOptions).values([
      { category: "os_platform", value: "linux", label: "Linux", isActive: true },
      { category: "server_purpose", value: "message-broker", label: "Message Broker", isActive: true },
    ]);
    const app = express();
    app.use(express.json());
    server = await (await import("./routes")).registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP test listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 60_000);

  afterAll(async () => {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    if (appPool) await appPool.end();
    process.env.DATABASE_URL = originalUrl;
    if (setupPool) {
      await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await setupPool.end();
    }
  });

  it("creates, updates, searches, and lists configured and standard purposes without changing legacy rows", async () => {
    const legacyHostname = `${prefix}-legacy`;
    const [legacy] = await db.insert(servers).values({
      hostname: legacyHostname, osPlatform: "linux", environment: "production",
    }).returning();
    const [application] = await db.insert(cmdbApplications).values({
      name: `${prefix} Billing`, category: "finance", hostingType: "on_prem",
    }).returning();
    await db.insert(dropdownOptions).values({
      category: "os_platform", value: "linux", label: "Linux", isActive: true,
    }).onConflictDoNothing();

    const created = await request("/api/servers", "POST", {
      hostname: `${prefix}-broker`, osPlatform: "linux", environment: "production", status: "online",
      purpose: "message-broker", applicationIds: [application.id],
    });
    expect(created.response.status, JSON.stringify(created.data)).toBe(201);
    expect(created.data.purpose).toBe("message-broker");

    const updated = await request(`/api/servers/${created.data.id}`, "PUT", { purpose: "database" });
    expect(updated.response.status, JSON.stringify(updated.data)).toBe(200);
    expect(updated.data.purpose).toBe("database");

    const filtered = await request(`/api/servers?search=${encodeURIComponent("database")}`);
    expect(filtered.response.status).toBe(200);
    expect(filtered.data.data.map((row: any) => row.id)).toContain(created.data.id);
    const serverRow = filtered.data.data.find((row: any) => row.id === created.data.id);
    expect(serverRow.hostedApplications).toEqual([{ id: application.id, name: application.name }]);

    const invalid = await request("/api/servers", "POST", {
      hostname: `${prefix}-invalid`, osPlatform: "linux", environment: "production", status: "online",
      purpose: "not-configured",
    });
    expect(invalid.response.status).toBe(400);

    const all = await request("/api/servers");
    expect(all.data.data.find((row: any) => row.id === legacy.id).purpose).toBeNull();
    expect((await db.select().from(servers).where(eq(servers.id, legacy.id)))[0].purpose).toBeNull();
  }, 20_000);

  it("keeps server creation restricted by the existing permission check", async () => {
    const forbidden = await request("/api/servers", "POST", {
      hostname: `${prefix}-forbidden`, osPlatform: "linux", environment: "production", status: "online", purpose: "database",
    }, "cmdb_view");
    expect(forbidden.response.status).toBe(403);
  });
});
