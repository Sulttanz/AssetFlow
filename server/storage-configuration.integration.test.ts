// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as s from "@shared/schema";
import { requirePermission } from "./auth";
import { db, pool } from "./db";
import { resolveDefaultUploadRoot } from "./storage-paths";
import {
  getStorageConfigurationForFiles,
  registerStorageConfigurationRoutes,
  saveDocumentStorageConfiguration,
} from "./storage-configuration";

const url = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL) : undefined;
const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" && Boolean(url &&
    ["127.0.0.1", "localhost"].includes(url.hostname) &&
    /search_path=test_full_[a-z0-9_]+/.test(url.searchParams.get("options") ?? ""));

describe.runIf(enabled)("Document storage settings over HTTP", () => {
  const administratorId = randomUUID();
  const ordinaryUserId = randomUUID();
  const adminRoleId = randomUUID();
  const roleName = `storage_admin_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let permissionId: string | undefined;
  let createdPermission = false;
  let server: Server | undefined;
  let base = "";
  let pathRoot = "";

  const request = (path: string, userId = administratorId, method = "GET", body?: unknown) =>
    fetch(`${base}${path}`, {
      method,
      headers: { "x-test-user": userId, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });

  beforeAll(async () => {
    pathRoot = await mkdtemp(join(tmpdir(), "assetflow-storage-settings-"));
    const app = express();
    app.use(express.json());
    const auth: RequestHandler = (req, res, next) => {
      const id = req.get("x-test-user");
      if (!id) return void res.status(401).json({ message: "Authentication required" });
      (req as any).isAuthenticated = () => true;
      (req as any).user = { id };
      next();
    };
    registerStorageConfigurationRoutes(app, auth, requirePermission("system_admin"));
    server = await new Promise<Server>(resolve => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await db.insert(s.users).values([
      { id: administratorId, username: `storage-admin-${administratorId}`, email: `${administratorId}@example.test`, password: "test", firstName: "Storage", lastName: "Administrator" },
      { id: ordinaryUserId, username: `storage-user-${ordinaryUserId}`, email: `${ordinaryUserId}@example.test`, password: "test", firstName: "Storage", lastName: "User" },
    ]);
    const [existingPermission] = await db.select({ id: s.permissions.id }).from(s.permissions)
      .where(eq(s.permissions.name, "system_admin")).limit(1);
    if (existingPermission) permissionId = existingPermission.id;
    else {
      const [created] = await db.insert(s.permissions).values({ name: "system_admin" }).returning({ id: s.permissions.id });
      permissionId = created.id;
      createdPermission = true;
    }
    await db.insert(s.roles).values({ id: adminRoleId, name: roleName });
    await db.insert(s.rolePermissions).values({ roleId: adminRoleId, permissionId });
    await db.insert(s.userRoles).values({ userId: administratorId, roleId: adminRoleId });
  }, 60000);

  afterAll(async () => {
    try {
      await db.delete(s.auditLogs).where(eq(s.auditLogs.userId, administratorId));
      await db.delete(s.systemSettings).where(inArray(s.systemSettings.key, [
        "document_storage_mode", "document_storage_local_path",
      ]));
      await db.delete(s.userRoles).where(inArray(s.userRoles.userId, [administratorId, ordinaryUserId]));
      await db.delete(s.rolePermissions).where(eq(s.rolePermissions.roleId, adminRoleId));
      await db.delete(s.roles).where(eq(s.roles.id, adminRoleId));
      await db.delete(s.users).where(inArray(s.users.id, [administratorId, ordinaryUserId]));
      if (createdPermission && permissionId) await db.delete(s.permissions).where(eq(s.permissions.id, permissionId));
    } finally {
      if (server?.listening) await new Promise<void>(resolve => server!.close(() => resolve()));
      if (pathRoot) await rm(pathRoot, { recursive: true, force: true });
      await pool.end();
    }
  });

  it("defaults to Auto with the durable on-prem path", async () => {
    const configuration = await getStorageConfigurationForFiles();
    expect(configuration.mode).toBe("auto");
    expect(configuration.localPath).toBe(resolveDefaultUploadRoot());
  });

  it("blocks non-administrators on every storage settings endpoint", async () => {
    const status = await request("/api/system-settings/storage", ordinaryUserId);
    const testPath = await request("/api/system-settings/storage/test-path", ordinaryUserId, "POST", { localPath: pathRoot });
    const save = await request("/api/system-settings/storage", ordinaryUserId, "PUT", { mode: "local", localPath: pathRoot });
    expect([status.status, testPath.status, save.status]).toEqual([403, 403, 403]);
  });

  it("tests and saves a live local path and writes the before/after audit record", async () => {
    const probe = await request("/api/system-settings/storage/test-path", administratorId, "POST", { localPath: pathRoot });
    expect(probe.status).toBe(200);
    expect((await probe.json()).freeBytes).toBeGreaterThan(0);

    const saved = await request("/api/system-settings/storage", administratorId, "PUT", {
      mode: "local",
      localPath: pathRoot,
    });
    expect(saved.status).toBe(200);
    const result = await saved.json();
    expect(result.mode).toBe("local");
    expect(result.localPath).toBe(pathRoot);
    expect(result.effectiveBackend).toBe("local");
    expect(result.resolvedPath).toBe(pathRoot);

    const settings = await db.select().from(s.systemSettings).where(inArray(s.systemSettings.key, [
      "document_storage_mode", "document_storage_local_path",
    ]));
    expect(new Map(settings.map(row => [row.key, row.value]))).toEqual(new Map([
      ["document_storage_mode", "local"],
      ["document_storage_local_path", pathRoot],
    ]));
    const [audit] = await db.select().from(s.auditLogs).where(and(
      eq(s.auditLogs.userId, administratorId),
      eq(s.auditLogs.tableName, "system_settings"),
      eq(s.auditLogs.recordId, "document-storage"),
    ));
    expect(audit?.action).toBe("UPDATE");
    expect(JSON.parse(audit!.newValues!)).toEqual({ mode: "local", localPath: pathRoot });
  });

  it("saves Cloud mode after a successful live probe and reports that verified result", async () => {
    const saved = await saveDocumentStorageConfiguration(
      { mode: "cloud", localPath: pathRoot },
      { id: administratorId },
      async options => {
        expect(options).toMatchObject({ force: true, timeoutMs: 5000 });
        return true;
      },
    );
    expect(saved).toMatchObject({
      mode: "cloud",
      effectiveBackend: "cloud",
      cloudAvailable: true,
      localPath: pathRoot,
    });

    const settings = await db.select().from(s.systemSettings).where(inArray(s.systemSettings.key, [
      "document_storage_mode", "document_storage_local_path",
    ]));
    expect(new Map(settings.map(row => [row.key, row.value])).get("document_storage_mode")).toBe("cloud");
  });

  it("rejects invalid paths and blocks Cloud mode when a live bucket is unavailable", async () => {
    const invalid = await request("/api/system-settings/storage/test-path", administratorId, "POST", {
      localPath: "\\\\server\\share",
    });
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).message).toMatch(/mounted on Ubuntu/);
    const protectedSave = await request("/api/system-settings/storage", administratorId, "PUT", {
      mode: "local",
      localPath: "/opt/assetflow/.env",
    });
    expect(protectedSave.status).toBe(400);
    expect((await protectedSave.json()).message).toMatch(/protected/);

    await expect(saveDocumentStorageConfiguration(
      { mode: "cloud", localPath: pathRoot },
      { id: administratorId },
      async () => false,
    )).rejects.toMatchObject({ status: 409 });
  });
});
