// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { assets, departments, locations } from "@shared/schema";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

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
  };
});

describe.runIf(integrationEnabled)("directory delete API", () => {
  const originalUrl = process.env.DATABASE_URL!;
  const schema = `test_directory_delete_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const actorId = randomUUID();
  const prefix = `directory-delete-${randomUUID().slice(0, 8)}`;
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let server: Server;
  let baseUrl: string;

  const request = async (path: string, permissions = "", method = "DELETE") => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-test-user": actorId,
        "x-test-permissions": permissions,
        "content-type": "application/json",
      },
    });
    const text = await response.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = text; }
    return { response, data };
  };

  beforeAll(async () => {
    const url = new URL(originalUrl);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Directory delete API integration tests require the disposable full-suite database.");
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
    const { storage } = await import("./storage");
    vi.spyOn(storage, "getModuleSetting").mockResolvedValue(undefined);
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

  it("preserves permission checks and explains asset dependencies without deleting records", async () => {
    const [location] = await db.insert(locations).values({ name: `${prefix} location` }).returning();
    const [department] = await db.insert(departments).values({
      name: `${prefix} department`,
      locationId: location.id,
    }).returning();
    const [asset] = await db.insert(assets).values({
      name: `${prefix} asset`,
      type: "laptop",
      locationId: location.id,
      departmentId: department.id,
    }).returning();

    const forbiddenLocation = await request(`/api/locations/${location.id}`);
    const forbiddenDepartment = await request(`/api/departments/${department.id}`);
    expect(forbiddenLocation.response.status).toBe(403);
    expect(forbiddenDepartment.response.status).toBe(403);

    const blockedLocation = await request(`/api/locations/${location.id}`, "location_delete");
    const blockedDepartment = await request(`/api/departments/${department.id}`, "department_delete");
    expect(blockedLocation.response.status, JSON.stringify(blockedLocation.data)).toBe(409);
    expect(blockedLocation.data).toMatchObject({
      code: "RELATED_RECORD_CONFLICT",
      message: expect.stringMatching(/location.*linked to assets.*reassign or remove/i),
    });
    expect(blockedDepartment.response.status, JSON.stringify(blockedDepartment.data)).toBe(409);
    expect(blockedDepartment.data).toMatchObject({
      code: "RELATED_RECORD_CONFLICT",
      message: expect.stringMatching(/department.*linked to assets.*reassign or remove/i),
    });
    expect(JSON.stringify([blockedLocation.data, blockedDepartment.data])).not.toMatch(/violates foreign key|constraint|SQLSTATE/i);

    expect((await db.select().from(locations).where(eq(locations.id, location.id))).length).toBe(1);
    expect((await db.select().from(departments).where(eq(departments.id, department.id))).length).toBe(1);
    expect((await db.select().from(assets).where(eq(assets.id, asset.id))).length).toBe(1);
  }, 20_000);
});
