// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { DropdownProtectionError } from "./dropdown-governance";

const store = vi.hoisted(() => ({
  getUserPermissions: vi.fn(), getUserRoles: vi.fn().mockResolvedValue([]),
  getPermissions: vi.fn().mockResolvedValue(["ticket_view_all", "ticket_manage", "risk_manage"].map(name => ({ id: name, name }))),
  getRolesWithDetails: vi.fn().mockResolvedValue([]), getModuleSetting: vi.fn().mockResolvedValue(undefined),
  getAllDropdownOptions: vi.fn(), createDropdownOption: vi.fn(), updateDropdownOption: vi.fn(),
  deleteDropdownOption: vi.fn(),
  createAuditLog: vi.fn().mockResolvedValue({}),
}));
const cleanupOptions = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ authenticated: true }));
vi.mock("./storage", () => ({ storage: store }));
vi.mock("./db", () => ({ db: {}, pool: { query: vi.fn() } }));
vi.mock("./dropdown-integrity", () => ({ ensureDropdownIntegrity: cleanupOptions }));
vi.mock("./auth", async importOriginal => ({
  ...await importOriginal<typeof import("./auth")>(),
  setupAuth: (app: express.Express) => app.use((req, _res, next) => {
    req.isAuthenticated = (() => session.authenticated) as typeof req.isAuthenticated;
    req.user = session.authenticated ? { id: "admin" } as Express.User : undefined;
    next();
  }),
}));

describe("dropdown API protection and audit history", () => {
  const saved = {
    id: "current", category: "assetType", value: "kiosk", label: "Kiosk",
    description: "Shared kiosk", parentValue: "End-User Computing",
    isActive: true, displayOrder: 4,
  };
  let server: Server;
  let url: string;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = await (await import("./routes")).registerRoutes(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test listener");
    url = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {
    if (server?.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  });
  beforeEach(() => {
    vi.clearAllMocks();
    session.authenticated = true;
    store.getUserPermissions.mockResolvedValue(["system_admin"]);
    store.getAllDropdownOptions.mockResolvedValue([]);
    store.createDropdownOption.mockReset().mockImplementation(async data => ({
      ...saved, ...data, id: "new",
    }));
    store.updateDropdownOption.mockReset().mockImplementation(async (id, data) => ({
      ...saved, ...data, id,
    }));
    store.deleteDropdownOption.mockReset().mockResolvedValue(true);
    store.createAuditLog.mockReset().mockResolvedValue({});
    cleanupOptions.mockResolvedValue({ deleted: 0, ids: [] });
  });
  const send = (method: string, path: string, body: unknown) =>
    fetch(url + path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("blocks case/space duplicates against inactive options on create", async () => {
    store.getAllDropdownOptions.mockResolvedValue([{ id: "old", category: "AssetType", value: " laptop ", label: "Laptop", isActive: false }]);
    const response = await send("POST", "/api/dropdowns/options", { category: " ASSETTYPE ", value: "LAPTOP", label: "Laptop" });
    expect(response.status).toBe(409);
    expect(store.createDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it("normalizes valid input without changing canonical letter casing", async () => {
    const response = await send("POST", "/api/dropdowns/options", { category: " status ", value: " Available ", label: " Available " });
    expect(response.status).toBe(201);
    expect(store.createDropdownOption).toHaveBeenCalledWith({ category: "status", value: "Available", label: "Available" });
  });
  it("blocks collisions when moving an option into another category", async () => {
    store.getAllDropdownOptions.mockResolvedValue([
      { id: "current", category: "status", value: "open" },
      { id: "other", category: "REQUESTSTATUS", value: " OPEN " },
    ]);
    expect((await send("PUT", "/api/dropdowns/options/current", { category: "requestStatus" })).status).toBe(409);
    expect(store.updateDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it("allows a nonconflicting edit of the same record", async () => {
    store.getAllDropdownOptions.mockResolvedValue([{ id: "current", category: "status", value: "open" }]);
    expect((await send("PUT", "/api/dropdowns/options/current", { label: " Open now " })).status).toBe(200);
    expect(store.updateDropdownOption).toHaveBeenCalledWith("current", { label: "Open now" });
  });
  it.each(["POST", "PUT"])("returns a conflict for a concurrent database collision on %s", async method => {
    const error = Object.assign(new Error("Drizzle query failed"), { cause: { code: "23505" } });
    if (method === "PUT") store.getAllDropdownOptions.mockResolvedValue([{ id: "current", category: "status", value: "open" }]);
    store.createDropdownOption.mockRejectedValueOnce(error);
    store.updateDropdownOption.mockRejectedValueOnce(error);
    const path = `/api/dropdowns/options${method === "PUT" ? "/current" : ""}`;
    expect((await send(method, path, { category: "status", value: "open", label: "Open" })).status).toBe(409);
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it("requires admin permission for cleanup and does not mutate on rejection", async () => {
    store.getUserPermissions.mockResolvedValue([]);
    expect((await send("POST", "/api/dropdowns/cleanup-duplicates", {})).status).toBe(403);
    expect(cleanupOptions).not.toHaveBeenCalled();
  });
  it("validates cleanup scope and records its audit summary", async () => {
    expect((await send("POST", "/api/dropdowns/cleanup-duplicates", { category: 42 })).status).toBe(400);
    expect(cleanupOptions).not.toHaveBeenCalled();
    expect((await send("POST", "/api/dropdowns/cleanup-duplicates", { category: " assetType " })).status).toBe(200);
    expect(cleanupOptions).toHaveBeenCalledWith("assetType");
    expect(store.createAuditLog).toHaveBeenCalled();
  });
  it("requires a parent for new Asset Types and strips attempts to set system protection", async () => {
    expect((await send("POST", "/api/dropdowns/options", { category: "assetType", value: "kiosk", label: "Kiosk" })).status).toBe(400);
    expect(store.createDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
    expect((await send("POST", "/api/dropdowns/options", {
      category: "assetType", value: "kiosk", label: "Kiosk", parentValue: "End-User Computing", isSystem: true,
    })).status).toBe(201);
    expect(store.createDropdownOption).toHaveBeenCalledWith({
      category: "assetType", value: "kiosk", label: "Kiosk", parentValue: "End-User Computing",
    });
  });
  it.each([true, false])("rejects null availability for built-in=%s without changing a row", async isSystem => {
    store.getAllDropdownOptions.mockResolvedValue([{ id: "current", category: "status", value: "open", isActive: true, isSystem }]);
    expect((await send("PUT", "/api/dropdowns/options/current", { isActive: null })).status).toBe(400);
    expect(store.updateDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it("rejects null availability on creation and does not default it on partial updates", async () => {
    expect((await send("POST", "/api/dropdowns/options", { category: "status", value: "custom", label: "Custom", isActive: null })).status).toBe(400);
    expect(store.createDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
    store.getAllDropdownOptions.mockResolvedValue([{ id: "current", category: "status", value: "open", isActive: null }]);
    expect((await send("PUT", "/api/dropdowns/options/current", { label: "Presentation only" })).status).toBe(200);
    expect(store.updateDropdownOption).toHaveBeenCalledWith("current", { label: "Presentation only" });
  });
  it.each(["PUT", "DELETE"])("returns helpful protection errors for %s without a generic failure", async method => {
    store.getAllDropdownOptions.mockResolvedValue([{ id: "current", category: "status", value: "open" }]);
    const error = new DropdownProtectionError("This option is built-in or in use.");
    store.updateDropdownOption.mockRejectedValueOnce(error);
    store.deleteDropdownOption.mockRejectedValueOnce(error);
    const response = await send(method, "/api/dropdowns/options/current", { isActive: false, isSystem: false });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: error.message });
    expect(store.createAuditLog).not.toHaveBeenCalled();
    if (method === "PUT") expect(store.updateDropdownOption).toHaveBeenCalledWith("current", { isActive: false });
  });
  it.each(["POST", "PUT", "DELETE"])("rejects non-admin %s mutations", async method => {
    store.getUserPermissions.mockResolvedValue([]);
    expect((await send(method, `/api/dropdowns/options${method === "POST" ? "" : "/current"}`, {
      category: "status", value: "custom", label: "Custom",
    })).status).toBe(403);
    expect(store.createDropdownOption).not.toHaveBeenCalled();
    expect(store.updateDropdownOption).not.toHaveBeenCalled();
    expect(store.deleteDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it.each(["POST", "PUT", "DELETE"])("rejects unauthenticated %s without mutation or audit", async method => {
    session.authenticated = false;
    expect((await send(method, `/api/dropdowns/options${method === "POST" ? "" : "/current"}`, {
      category: "status", value: "custom", label: "Custom",
    })).status).toBe(401);
    expect(store.createDropdownOption).not.toHaveBeenCalled();
    expect(store.updateDropdownOption).not.toHaveBeenCalled();
    expect(store.deleteDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it("audits a creation using only safe persisted fields and request context", async () => {
    const persisted = { ...saved, id: "generated-id", description: null, displayOrder: 0 };
    store.createDropdownOption.mockResolvedValueOnce({
      ...persisted, password: "not-for-audit", createdAt: new Date(),
    });
    const response = await fetch(url + "/api/dropdowns/options", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "dropdown-audit-test" },
      body: JSON.stringify({ ...saved, id: "spoofed-id", password: "request-secret", isSystem: true }),
    });
    expect(response.status).toBe(201);
    expect(store.createAuditLog).toHaveBeenCalledTimes(1);
    expect(store.createAuditLog).toHaveBeenCalledWith({
      userId: "admin", action: "CREATE", tableName: "dropdown_options",
      recordId: "generated-id", recordName: saved.label,
      oldValues: null, newValues: JSON.stringify(persisted),
      ipAddress: expect.any(String), userAgent: "dropdown-audit-test",
    });
  });
  it("audits complete before/after snapshots including persisted parent normalization", async () => {
    store.getAllDropdownOptions.mockResolvedValue([{ ...saved, password: "old-secret" }]);
    const updated = {
      ...saved, category: "assetType", value: "kiosk-v2", label: "Lobby kiosk",
      description: null, parentValue: "Office Equipment", isActive: false, displayOrder: 9,
    };
    store.updateDropdownOption.mockResolvedValueOnce({ ...updated, token: "new-secret" });
    expect((await send("PUT", "/api/dropdowns/options/current", {
      ...updated, parentValue: "office equipment", password: "request-secret",
    })).status).toBe(200);
    expect(store.createAuditLog).toHaveBeenCalledTimes(1);
    expect(store.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: "admin", action: "UPDATE", tableName: "dropdown_options",
      recordId: saved.id, recordName: updated.label,
      oldValues: JSON.stringify(saved), newValues: JSON.stringify(updated),
    }));
  });
  it("preserves legacy nulls and unchanged fields in a label-only audit", async () => {
    const previous = { ...saved, isActive: null, description: null, parentValue: null, displayOrder: null };
    const updated = { ...previous, label: "New label" };
    store.getAllDropdownOptions.mockResolvedValue([previous]);
    store.updateDropdownOption.mockResolvedValueOnce(updated);
    expect((await send("PUT", "/api/dropdowns/options/current", { label: updated.label })).status).toBe(200);
    expect(store.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      oldValues: JSON.stringify(previous), newValues: JSON.stringify(updated),
    }));
  });
  it("audits deletion with the deleted identity and safe before values", async () => {
    store.getAllDropdownOptions.mockResolvedValue([{ ...saved, secret: "not-for-audit" }]);
    expect((await send("DELETE", "/api/dropdowns/options/current", {})).status).toBe(200);
    expect(store.deleteDropdownOption).toHaveBeenCalledWith("current");
    expect(store.createAuditLog).toHaveBeenCalledTimes(1);
    expect(store.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      userId: "admin", action: "DELETE", tableName: "dropdown_options",
      recordId: saved.id, recordName: saved.label,
      oldValues: JSON.stringify(saved), newValues: null,
    }));
  });
  it.each(["PUT", "DELETE"])("does not audit a missing record on %s", async method => {
    expect((await send(method, "/api/dropdowns/options/missing", { label: "Missing" })).status).toBe(404);
    expect(store.updateDropdownOption).not.toHaveBeenCalled();
    expect(store.deleteDropdownOption).not.toHaveBeenCalled();
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it.each(["PUT", "DELETE"])("does not audit a record removed before %s completes", async method => {
    store.getAllDropdownOptions.mockResolvedValue([saved]);
    store.updateDropdownOption.mockResolvedValueOnce(undefined);
    store.deleteDropdownOption.mockResolvedValueOnce(false);
    expect((await send(method, "/api/dropdowns/options/current", { label: "Missing" })).status).toBe(404);
    expect(store.createAuditLog).not.toHaveBeenCalled();
  });
  it.each(["POST", "PUT", "DELETE"])("does not audit a failed %s storage operation", async method => {
    store.getAllDropdownOptions.mockResolvedValue([saved]);
    const write = method === "POST" ? store.createDropdownOption : method === "PUT" ? store.updateDropdownOption : store.deleteDropdownOption;
    write.mockRejectedValueOnce(new Error("Storage unavailable"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send(method, `/api/dropdowns/options${method === "POST" ? "" : "/current"}`, {
      category: "status", value: "custom", label: "Custom",
    })).status).toBe(500);
    expect(store.createAuditLog).not.toHaveBeenCalled();
    log.mockRestore();
  });
  it.each(["POST", "PUT", "DELETE"])("preserves successful %s responses if audit storage fails", async method => {
    store.getAllDropdownOptions.mockResolvedValue([saved]);
    store.createAuditLog.mockRejectedValueOnce(new Error("Audit unavailable"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await send(method, `/api/dropdowns/options${method === "POST" ? "" : "/current"}`, {
      category: "status", value: "custom", label: "Custom",
    })).status).toBe(method === "POST" ? 201 : 200);
    expect(store.createAuditLog).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("Failed to create audit log:", expect.any(Error));
    log.mockRestore();
  });
});
