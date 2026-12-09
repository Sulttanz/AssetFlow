// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applicationServerLinks, assets, cmdbApplications, dropdownOptions, insertServerSchema, serverPortServices, serverStatusHistory, servers, users } from "@shared/schema";
import { normalizeServerPurpose, STANDARD_SERVER_PURPOSES } from "@shared/server-purpose";
import { getServerBackupPolicyIssue, requiresServerBackupPolicy, formatLinkedPhysicalHostSpecs } from "@shared/server-compliance";
import { buildServerPurposeOptions } from "../client/src/lib/server-purpose-options";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";
import { assertAdditiveMigration } from "./startup-migrations";
import { ensureBuiltinDropdowns } from "./builtin-dropdowns";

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
  it("requires only core backup policy for production and critical servers", () => {
    expect(requiresServerBackupPolicy("production", null)).toBe(true);
    expect(requiresServerBackupPolicy("staging", "P1")).toBe(true);
    expect(requiresServerBackupPolicy("staging", "P2")).toBe(false);
    expect(getServerBackupPolicyIssue({ environment: "production", criticalityRating: null })).toMatch(/Record whether backups are required/);
    expect(getServerBackupPolicyIssue({
      environment: "production", backupRequired: true, backupMethod: null,
    })).toMatch(/Select a backup method/);
    expect(getServerBackupPolicyIssue({
      environment: "production", backupRequired: false, backupRequiredReason: "Immutable workload",
    })).toBeNull();
    expect(getServerBackupPolicyIssue({ environment: "development", backupRequired: null })).toBeNull();
  });

  it("preserves unchanged legacy backup gaps and autofills specs only for physical hosts", () => {
    const legacyProduction = { environment: "production", criticalityRating: null, backupRequired: null };
    expect(getServerBackupPolicyIssue({ ...legacyProduction, backupRequiredReason: "" }, legacyProduction)).toBeNull();
    expect(getServerBackupPolicyIssue({ ...legacyProduction, environment: "staging" }, legacyProduction)).toBeNull();
    expect(formatLinkedPhysicalHostSpecs("physical_host", { processor: "Xeon", ram: "64 GB" }))
      .toBe("CPU: Xeon · RAM: 64 GB");
    expect(formatLinkedPhysicalHostSpecs("virtual_machine", { processor: "Xeon", ram: "64 GB" })).toBeNull();
    expect(formatLinkedPhysicalHostSpecs("physical_host", { processor: null, ram: null })).toBeNull();
  });

  it("validates an optional bounded purpose while accepting legacy null values", () => {
    const base = { hostname: "purpose-test", osPlatform: "linux", environment: "production", status: "online" };
    expect(insertServerSchema.safeParse({ ...base, purpose: null }).success).toBe(true);
    expect(insertServerSchema.safeParse({ ...base, purpose: "   " }).data?.purpose).toBeNull();
    expect(insertServerSchema.safeParse({ ...base, purpose: "database" }).success).toBe(true);
    expect(insertServerSchema.safeParse({ ...base, purpose: "x".repeat(121) }).success).toBe(false);
    expect(STANDARD_SERVER_PURPOSES.map(option => option.value)).toEqual([
      "database", "application", "file", "proxy", "monitoring", "backup", "other", "soc",
    ]);
    expect(normalizeServerPurpose("  Database  ")).toBe("database");
  });

  it("provides a nullable additive migration that leaves existing rows unchanged", async () => {
    const migration = await readFile("migrations/onprem/20261228_server_purpose.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "server-purpose")).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS purpose text/i);
    expect(migration).not.toMatch(/\b(UPDATE|DELETE|DROP)\b/i);
  });

  it("ships only additive infrastructure columns and new server history/configuration tables", async () => {
    const migration = await readFile("migrations/onprem/20270103_server_infrastructure_governance.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20270103_server_infrastructure_governance.sql")).not.toThrow();
    expect(migration).toMatch(/ADD COLUMN IF NOT EXISTS linked_asset_id varchar REFERENCES assets\(id\) ON DELETE RESTRICT/i);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS server_status_history/i);
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS server_port_services/i);
    expect(migration).not.toMatch(/^\s*(UPDATE|DELETE|DROP|TRUNCATE)\b/im);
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
    await ensureBuiltinDropdowns(db);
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
      purpose: "message-broker", applicationIds: [application.id], backupRequired: true, backupMethod: "agent_image",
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

  it("counts distinct servers by purpose, environment and status without multiplying linked applications", async () => {
    const [serverRow] = await db.insert(servers).values({
      hostname: `${prefix}-distribution`, osPlatform: "linux", environment: "staging", status: "degraded", purpose: "database",
    }).returning();
    const applications = await db.insert(cmdbApplications).values([
      { name: `${prefix} Report A`, category: "finance", hostingType: "on_prem" },
      { name: `${prefix} Report B`, category: "finance", hostingType: "on_prem" },
    ]).returning();
    await db.insert(applicationServerLinks).values(applications.map(application => ({ applicationId: application.id, serverId: serverRow.id })));
    const expected = await db.select().from(servers);
    const report = await request("/api/servers/distribution", "GET", undefined, "cmdb_view");
    expect(report.response.status).toBe(200);
    expect(report.data.total).toBe(new Set(expected.map(row => row.id)).size);
    expect(report.data.purposes.reduce((sum: number, row: any) => sum + row.total, 0)).toBe(expected.length);
    const database = report.data.purposes.find((row: any) => row.value === "database");
    expect(database.total).toBe(expected.filter(row => row.purpose?.trim().toLowerCase() === "database").length);
    expect(database.environments.staging).toBe(expected.filter(row => row.purpose === "database" && row.environment === "staging").length);
    expect(database.statuses.degraded).toBe(expected.filter(row => row.purpose === "database" && row.status === "degraded").length);
    expect(report.data.purposes.find((row: any) => row.value === "").total).toBe(expected.filter(row => !row.purpose?.trim()).length);
    expect((await fetch(`${baseUrl}/api/servers/distribution`)).status).toBe(401);
    expect((await request("/api/servers/distribution", "GET", undefined, "employee_view")).response.status).toBe(403);
    const moduleSpy = vi.spyOn(storage, "getModuleSetting");
    moduleSpy.mockResolvedValueOnce({ moduleKey: "cmdb", enabled: false } as any);
    expect((await request("/api/servers/distribution", "GET", undefined, "cmdb_view")).response.status).toBe(403);
  });

  it("returns disabled seeded purposes only when all dropdown options are requested", async () => {
    const [soc] = await db.select().from(dropdownOptions).where(and(
      eq(dropdownOptions.category, "server_purpose"), eq(dropdownOptions.value, "soc"),
    ));
    expect(soc).toMatchObject({ category: "server_purpose", isSystem: true, isActive: true });

    const disabled = await request(`/api/dropdowns/options/${soc.id}`, "PUT", { isActive: false }, "system_admin");
    expect(disabled.response.status, JSON.stringify(disabled.data)).toBe(200);

    const activeOnly = await request("/api/dropdowns/options/server_purpose");
    expect(activeOnly.data.some((option: any) => option.id === soc.id)).toBe(false);

    const allOptions = await request("/api/dropdowns/options/server_purpose?all=true");
    expect(allOptions.data.find((option: any) => option.id === soc.id)).toMatchObject({
      category: "server_purpose", value: "soc", isSystem: true, isActive: false,
    });
    const createPurposeOptions = buildServerPurposeOptions(allOptions.data, null, label => label);
    expect(createPurposeOptions.map(option => option.value)).not.toContain("soc");
    const editPurposeOptions = buildServerPurposeOptions(allOptions.data, "soc", label => label);
    expect(editPurposeOptions).toContainEqual({ value: "soc", label: "SOC" });
    const rejectedServer = await request("/api/servers", "POST", {
      hostname: `${prefix}-disabled-soc`, osPlatform: "linux", environment: "production", status: "online", purpose: "soc",
    });
    expect(rejectedServer.response.status).toBe(400);

    const reenabled = await request(`/api/dropdowns/options/${soc.id}`, "PUT", { isActive: true }, "system_admin");
    expect(reenabled.response.status, JSON.stringify(reenabled.data)).toBe(200);
  }, 20_000);

  it("records outages, protects the host blast radius, and returns linked topology and asset context", async () => {
    const missingReason = await request("/api/servers", "POST", {
      hostname: `${prefix}-without-reason`, osPlatform: "linux", environment: "production", status: "offline",
    });
    expect(missingReason.response.status).toBe(400);
    const missingBackupReason = await request("/api/servers", "POST", {
      hostname: `${prefix}-without-backup-reason`, osPlatform: "linux", environment: "production", status: "online",
      backupRequired: false,
    });
    expect(missingBackupReason.response.status).toBe(400);

    const [criticalApplication] = await db.insert(cmdbApplications).values({
      name: `${prefix} critical application`, category: "finance", hostingType: "on_prem",
      criticalityRating: "P1",
    }).returning();
    const [asset] = await db.insert(assets).values({
      name: `${prefix} physical server`, type: "server", assetTag: `${prefix}-asset`, serialNumber: "SER-100",
      warrantyExpiry: "2028-12-31",
    }).returning();
    const host = await request("/api/servers", "POST", {
      hostname: `${prefix}-host`, osPlatform: "linux", environment: "production", status: "online",
      purpose: "soc", ciType: "physical_host", linkedAssetId: asset.id,
      backupRequired: false, backupRequiredReason: "Archived immutable workload",
      backupMethod: "agent_image", criticalityRating: "critical", rto: "4 hours", rpo: "1 hour",
    });
    expect(host.response.status, JSON.stringify(host.data)).toBe(201);
    const guest = await request("/api/servers", "POST", {
      hostname: `${prefix}-vm`, osPlatform: "linux", environment: "production", status: "online",
      ciType: "virtual_machine", parentServerId: host.data.id, hypervisorPlatform: "VMware ESXi",
      backupRequired: true, backupMethod: "agent_image",
      applicationIds: [criticalApplication.id],
      portServices: [{
        port: 443, protocol: "tcp", direction: "inbound", serviceApplication: "Finance API",
        allowedSourceZone: "VLAN 20", notes: "TLS only",
      }],
    });
    expect(guest.response.status, JSON.stringify(guest.data)).toBe(201);
    expect(guest.data.parentServerId).toBe(host.data.id);
    const clearedHostType = await request(`/api/servers/${host.data.id}`, "PUT", { ciType: null });
    expect(clearedHostType.response.status).toBe(409);
    expect((await db.select().from(servers).where(eq(servers.id, host.data.id)))[0].ciType).toBe("physical_host");
    const noBackupJustification = await request(`/api/servers/${guest.data.id}`, "PUT", { backupRequired: false });
    expect(noBackupJustification.response.status).toBe(400);
    const justifiedBackupExemption = await request(`/api/servers/${guest.data.id}`, "PUT", {
      backupRequired: false, backupRequiredReason: "Rebuilt from immutable image",
    });
    expect(justifiedBackupExemption.response.status).toBe(200);
    const retainedBackupJustification = await request(`/api/servers/${guest.data.id}`, "PUT", { backupRequired: false });
    expect(retainedBackupJustification.response.status).toBe(200);
    expect(retainedBackupJustification.data.backupRequiredReason).toBe("Rebuilt from immutable image");
    const erasedBackupJustification = await request(`/api/servers/${guest.data.id}`, "PUT", { backupRequiredReason: null });
    expect(erasedBackupJustification.response.status).toBe(400);
    const invalidParent = await request("/api/servers", "POST", {
      hostname: `${prefix}-bad-parent`, osPlatform: "linux", environment: "production", status: "online",
      ciType: "virtual_machine", parentServerId: guest.data.id,
    });
    expect(invalidParent.response.status).toBe(400);

    const offlineChange = {
      status: "offline", offlineReasonCategory: "planned_maintenance",
      offlineReasonNotes: "Scheduled storage controller replacement.",
    };
    const blocked = await request(`/api/servers/${host.data.id}`, "PUT", offlineChange);
    expect(blocked.response.status).toBe(409);
    expect(blocked.data.requiresImpactAcknowledgement).toBe(true);
    expect(blocked.data.blastRadius.virtualMachines.map((item: any) => item.id)).toContain(guest.data.id);
    expect(blocked.data.blastRadius.criticalApplications.map((item: any) => item.id)).toContain(criticalApplication.id);

    const offline = await request(`/api/servers/${host.data.id}`, "PUT", { ...offlineChange, acknowledgeDependencyImpact: true });
    expect(offline.response.status, JSON.stringify(offline.data)).toBe(200);
    expect(offline.data.offlineReasonCategory).toBe("planned_maintenance");
    expect((await db.select().from(serverStatusHistory).where(eq(serverStatusHistory.serverId, host.data.id))).map(item => item.newStatus))
      .toEqual(["offline"]);

    const topology = await request(`/api/servers/${host.data.id}/topology`);
    expect(topology.response.status).toBe(200);
    expect(topology.data.hostedVirtualMachines.map((item: any) => item.id)).toContain(guest.data.id);
    expect(topology.data.criticalApplications.map((item: any) => item.id)).toContain(criticalApplication.id);
    expect(topology.data.linkedAsset).toMatchObject({ id: asset.id, assetTag: asset.assetTag, serialNumber: "SER-100" });
    expect(topology.data.portServices).toHaveLength(0);
    const guestTopology = await request(`/api/servers/${guest.data.id}/topology`);
    expect(guestTopology.data.portServices.map((item: any) => item.port)).toEqual([443]);
    const portServiceId = guestTopology.data.portServices[0].id;
    const removePort = await request(`/api/servers/${guest.data.id}`, "PUT", { portServices: [] });
    expect(removePort.response.status).toBe(200);
    expect((await db.select().from(serverPortServices).where(eq(serverPortServices.id, portServiceId)))[0])
      .toMatchObject({ port: 443, isActive: false });
    expect((await request(`/api/servers/${guest.data.id}/topology`)).data.portServices).toHaveLength(0);
    expect((await request(`/api/servers/by-asset/${asset.id}`)).data.map((item: any) => item.id)).toContain(host.data.id);

    const online = await request(`/api/servers/${host.data.id}`, "PUT", {
      status: "online", statusChangeReason: "Maintenance was completed and checks passed.",
    });
    expect(online.response.status).toBe(200);
    expect(online.data.offlineReasonCategory).toBeNull();
    expect(online.data.offlineReasonNotes).toBeNull();
    expect((await db.select().from(serverStatusHistory).where(eq(serverStatusHistory.serverId, host.data.id))).map(item => item.newStatus))
      .toEqual(["offline", "online"]);
    const filtered = await request("/api/servers?criticalOnly=true");
    expect(filtered.data.data.map((item: any) => item.id)).toContain(host.data.id);
  }, 30_000);

  it("requires production backup decisions on create but preserves untouched legacy servers", async () => {
    const missingDecision = await request("/api/servers", "POST", {
      hostname: `${prefix}-missing-decision`, osPlatform: "linux", environment: "production", status: "online",
    });
    expect(missingDecision.response.status).toBe(400);
    expect(missingDecision.data.message).toMatch(/Record whether backups are required/);

    const missingMethod = await request("/api/servers", "POST", {
      hostname: `${prefix}-missing-method`, osPlatform: "linux", environment: "production", status: "online",
      backupRequired: true,
    });
    expect(missingMethod.response.status).toBe(400);
    expect(missingMethod.data.message).toMatch(/Select a backup method/);

    const [legacy] = await db.insert(servers).values({
      hostname: `${prefix}-legacy-policy`, osPlatform: "linux", environment: "production", status: "online",
    }).returning();
    const unrelatedEdit = await request(`/api/servers/${legacy.id}`, "PUT", { location: "Riyadh" });
    expect(unrelatedEdit.response.status, JSON.stringify(unrelatedEdit.data)).toBe(200);
    expect(unrelatedEdit.data.backupRequired).toBeNull();
  });

  it("keeps server creation restricted by the existing permission check", async () => {
    const forbidden = await request("/api/servers", "POST", {
      hostname: `${prefix}-forbidden`, osPlatform: "linux", environment: "production", status: "online", purpose: "database",
    }, "cmdb_view");
    expect(forbidden.response.status).toBe(403);
  });
});
