// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { applicationServerLinks, dropdownOptions, serverStatusHistory, servers, userRoles, users } from "@shared/schema";
import { getStandardRoleKey } from "@shared/role-catalog";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
const testAuth: RequestHandler = async (req, res, next) => {
  const id = req.get("x-test-user");
  if (!id) return void res.status(401).json({ message: "Authentication required" });
  const storedPermissions = await (await import("./storage")).storage.getUserPermissions(id);
  const allowed = (req.get("x-test-permissions") ?? "").split(",").filter(Boolean);
  req.user = { id, username: id, permissions: ["system_admin", ...storedPermissions.filter(permission => allowed.includes(permission))] } as any;
  req.isAuthenticated = (() => true) as any;
  next();
};

vi.mock("./auth", async importOriginal => {
  const actual = await importOriginal<typeof import("./auth")>();
  return {
    ...actual,
    setupAuth: (app: express.Express) => app.use(testAuth),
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

describe.runIf(integrationEnabled)("Applications Catalog API metadata", () => {
  const originalUrl = process.env.DATABASE_URL!;
  const schema = `test_app_catalog_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const actorId = randomUUID();
  const prefix = `catalog-${randomUUID().slice(0, 8)}`;
  const permissions = "asset_create,asset_update,cmdb_view,system_admin";
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;
  let server: Server;
  let baseUrl: string;
  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-test-user": actorId,
        "x-test-permissions": permissions,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = text; }
    return { response, data };
  };

  beforeAll(async () => {
    const original = new URL(originalUrl);
    if (!["localhost", "127.0.0.1"].includes(original.hostname) || !original.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Application catalog integration tests require the disposable full-suite database.");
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
      id: actorId,
      username: `${prefix}-admin`,
      email: `${prefix}-admin@example.test`,
      password: "not-a-login-credential",
      firstName: "Catalog",
      lastName: "Admin",
    });
    await db.insert(dropdownOptions).values({
      category: "application_category",
      value: `${prefix}-finance`,
      label: "Finance",
      isActive: true,
    });

    const app = express();
    app.use(express.json());
    server = await (await import("./routes")).registerRoutes(app);
    const seededRoles = await storage.getRolesWithDetails();
    const adminRole = seededRoles.find(role => getStandardRoleKey(role.name) === "system_admin");
    if (!adminRole) throw new Error("Missing standard system_admin role");
    await db.insert(userRoles).values({ userId: actorId, roleId: adminRole.id });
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

  it("creates, edits, returns, searches, and filters application audit metadata", async () => {
    const create = await request("/api/applications", "POST", {
      name: `${prefix} payroll`,
      description: "Payroll operations and month-end close",
      category: `${prefix}-finance`,
      hostingType: "saas",
      applicationUrl: "https://payroll.example.test",
      authenticationMethod: "entra_saml_sso",
      dataClassification: "confidential",
      criticalityRating: "P1",
      criticalityRationale: "Runs salary payment and regulatory close.",
      rto: "4 hours",
      rpo: "30 minutes",
      status: "active",
    });
    expect(create.response.status, JSON.stringify(create.data)).toBe(201);
    expect(create.data).toMatchObject({
      description: "Payroll operations and month-end close",
      applicationUrl: "https://payroll.example.test",
      authenticationMethod: "entra_saml_sso",
      dataClassification: "confidential",
      criticalityRationale: "Runs salary payment and regulatory close.",
      rto: "4 hours",
      rpo: "30 minutes",
    });
    const detail = await request(`/api/applications/${create.data.id}`);
    expect(detail.response.status, JSON.stringify(detail.data)).toBe(200);
    expect(detail.data).toMatchObject({ rto: "4 hours", rpo: "30 minutes" });
    const [host] = await db.insert(servers).values({
      hostname: `${prefix}-offline-host`,
      osPlatform: "Linux",
      environment: "production",
      status: "offline",
      criticalityRating: "critical",
      criticalityRationale: "Hosts payroll transactions.",
      rto: "2 hours",
      rpo: "15 minutes",
    }).returning();
    await db.insert(applicationServerLinks).values({ applicationId: create.data.id, serverId: host.id });
    await db.insert(serverStatusHistory).values({
      serverId: host.id,
      previousStatus: "online",
      newStatus: "offline",
      reasonCategory: "incident",
      reasonNotes: "Storage controller outage",
      actorUserId: actorId,
      actorSnapshot: `${prefix}-admin`,
    });
    const hostedInfrastructure = await request(`/api/applications/${create.data.id}/servers`);
    expect(hostedInfrastructure.response.status, JSON.stringify(hostedInfrastructure.data)).toBe(200);
    expect(hostedInfrastructure.data[0]).toMatchObject({
      id: host.id,
      status: "offline",
      criticalityRating: "critical",
      criticalityRationale: "Hosts payroll transactions.",
      rto: "2 hours",
      rpo: "15 minutes",
      statusHistory: [expect.objectContaining({ newStatus: "offline", reasonNotes: "Storage controller outage" })],
    });

    const legacy = await request("/api/applications", "POST", {
      name: `${prefix} legacy`,
      category: `${prefix}-finance`,
      hostingType: "on_prem",
      criticalityRating: "P3",
      status: "active",
    });
    expect(legacy.response.status, JSON.stringify(legacy.data)).toBe(201);
    expect(legacy.data).toMatchObject({
      description: null,
      applicationUrl: null,
      authenticationMethod: null,
      dataClassification: null,
      criticalityRationale: null,
      rto: null,
      rpo: null,
    });

    const search = await request(`/api/applications?search=${encodeURIComponent("month-end close")}`);
    expect(search.response.status, JSON.stringify(search.data)).toBe(200);
    expect(search.data.data.map((row: any) => row.id)).toEqual([create.data.id]);

    const critical = await request("/api/applications?criticalOnly=true");
    expect(critical.response.status, JSON.stringify(critical.data)).toBe(200);
    expect(critical.data.data.map((row: any) => row.id)).toContain(create.data.id);
    expect(critical.data.data.some((row: any) => row.id === legacy.data.id)).toBe(false);

    const update = await request(`/api/applications/${create.data.id}`, "PUT", {
      description: "Updated application purpose",
      authenticationMethod: "ad_ldap",
      dataClassification: "restricted",
      rto: "2 hours",
      rpo: "15 minutes",
    });
    expect(update.response.status, JSON.stringify(update.data)).toBe(200);
    expect(update.data).toMatchObject({
      description: "Updated application purpose",
      authenticationMethod: "ad_ldap",
      dataClassification: "restricted",
      rto: "2 hours",
      rpo: "15 minutes",
    });

    const invalid = await request(`/api/applications/${create.data.id}`, "PUT", {
      dataClassification: "top_secret",
    });
    expect(invalid.response.status).toBe(400);
  });
});
