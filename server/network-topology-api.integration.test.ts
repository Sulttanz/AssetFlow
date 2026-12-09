// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assets, departments, dropdownOptions, locations, networkDevices, roles, userRoles, users,
} from "@shared/schema";
import { NETWORK_DEVICE_TYPE_DROPDOWN, NETWORK_RULE_TYPE_DROPDOWN } from "@shared/network-governance";
import { ensureBuiltinDropdowns } from "./builtin-dropdowns";
import { DropdownProtectionError, mutateGovernedDropdown } from "./dropdown-governance";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";

describe.runIf(integrationEnabled)("network governance API", () => {
  const originalUrl = process.env.DATABASE_URL!;
  const schema = `test_network_gov_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const userId = randomUUID();
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let server: Server;
  let baseUrl = "";
  let locationId = "";
  let departmentId = "";
  let hardwareAssetId = "";
  let routerId = "";

  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = text; }
    return { response, data };
  };

  const createDeviceBody = (patch: Record<string, unknown> = {}) => ({
    name: "Edge Router",
    deviceType: "router",
    hostname: "edge-router-01",
    managementIp: null,
    manufacturer: "",
    model: "",
    serialNumber: "",
    firmwareVersion: null,
    zoneId: null,
    assetId: null,
    locationId: null,
    departmentId: null,
    floor: null,
    rack: null,
    closet: null,
    fillFromAsset: false,
    status: "active",
    notes: null,
    ...patch,
  });

  beforeAll(async () => {
    const parsed = new URL(originalUrl);
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname) || !parsed.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Network governance integration tests require the disposable full-suite database.");
    }
    setupPool = new Pool({ connectionString: originalUrl });
    const client = await setupPool.connect();
    try { await initializeTestSchema(client, schema); } finally { client.release(); }
    process.env.DATABASE_URL = testDatabaseUrlForSchema(originalUrl, schema);
    ({ db, pool: appPool } = await import("./db"));
    const network = await import("./network-topology");
    await db.insert(users).values({
      id: userId,
      username: `network-admin-${userId.slice(0, 8)}`,
      password: "not-a-login-credential",
      firstName: "Network",
      lastName: "Administrator",
    });
    const [adminRole] = await db.select().from(roles).where(eq(roles.name, "system_admin"));
    if (!adminRole) throw new Error("Expected the built-in system administrator role in the test schema");
    await db.insert(userRoles).values({ userId, roleId: adminRole.id });
    await ensureBuiltinDropdowns(db);
    const [location] = await db.insert(locations).values({ name: "Head Office", code: "HQ" }).returning();
    locationId = location.id;
    const [department] = await db.insert(departments).values({ name: "Infrastructure" }).returning();
    departmentId = department.id;
    const [asset] = await db.insert(assets).values({
      name: "Router chassis",
      assetTag: `NET-${userId.slice(0, 8)}`,
      type: "network-device",
      category: "Network & Security Infrastructure",
      status: "maintenance",
      lifecycleStatus: "production",
      manufacturer: "NetCo",
      model: "Edge-900",
      serialNumber: "EDGE-900-01",
      ipAddress: "192.0.2.10",
      locationId,
      departmentId,
    }).returning();
    hardwareAssetId = asset.id;
    await db.insert(assets).values({
      name: "Laptop",
      type: "laptop",
      status: "available",
    });

    const app = express();
    app.use(express.json());
    const auth: RequestHandler = (req, _res, next) => {
      req.user = { id: userId, username: "network-admin" } as any;
      next();
    };
    const featureEnabled: RequestHandler = (_req, _res, next) => next();
    network.registerNetworkTopologyRoutes(app, auth, featureEnabled);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Network governance test server failed to start");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }, 120_000);

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    await appPool?.end();
    try { await setupPool?.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await setupPool?.end(); }
    process.env.DATABASE_URL = originalUrl;
  });

  it("links only eligible assets and fills blank device metadata without replacing supplied values", async () => {
    const created = await request("/api/network-topology/devices", "POST", createDeviceBody({
      deviceType: "Router",
      assetId: hardwareAssetId,
      locationId: null,
      departmentId: null,
      fillFromAsset: true,
      manufacturer: "Operator-supplied manufacturer",
    }));
    expect(created.response.status, JSON.stringify(created.data)).toBe(201);
    routerId = created.data.id;
    expect(created.data).toMatchObject({
      deviceType: "router",
      assetId: hardwareAssetId,
      locationId,
      departmentId,
      manufacturer: "Operator-supplied manufacturer",
      model: "Edge-900",
      serialNumber: "EDGE-900-01",
      managementIp: "192.0.2.10",
    });

    const listed = await request("/api/network-topology/devices?search=Infrastructure");
    expect(listed.response.status).toBe(200);
    expect(listed.data[0]).toMatchObject({
      id: routerId,
      locationName: "Head Office",
      departmentName: "Infrastructure",
      assetName: "Router chassis",
      assetStatus: "maintenance",
    });

    const options = await request("/api/network-topology/options");
    expect(options.data.locations).toContainEqual(expect.objectContaining({ id: locationId, name: "Head Office" }));
    expect(options.data.departments).toContainEqual(expect.objectContaining({ id: departmentId, name: "Infrastructure" }));
    expect(options.data.assets).toContainEqual(expect.objectContaining({ id: hardwareAssetId, status: "maintenance" }));
    expect(options.data.deviceTypes.map((option: { value: string }) => option.value)).toContain("access_point");

    const duplicate = await request("/api/network-topology/devices", "POST", createDeviceBody({
      name: "Duplicate hardware link",
      hostname: "edge-router-02",
      assetId: hardwareAssetId,
    }));
    expect(duplicate.response.status).toBe(409);

    const invalidAsset = await request("/api/network-topology/devices", "POST", createDeviceBody({
      name: "Ineligible hardware link",
      hostname: "laptop-link",
      assetId: (await db.select({ id: assets.id }).from(assets).where(eq(assets.type, "laptop")))[0].id,
    }));
    expect(invalidAsset.response.status).toBe(400);
  });

  it("supports router and wireless enforcement, governed rule tags, and server-side type filtering", async () => {
    const [customRuleType] = await db.insert(dropdownOptions).values({
      category: NETWORK_RULE_TYPE_DROPDOWN,
      value: "custom_vpn_policy",
      label: "Custom VPN policy",
      isActive: true,
    }).returning();
    const rule = await request("/api/network-topology/security-rules", "POST", {
      name: "Router VPN policy",
      ruleType: customRuleType.value,
      firewallDeviceId: routerId,
      sourceAddresses: "192.0.2.0/24",
      destinationAddresses: "any",
      protocol: "tcp",
      action: "allow",
      businessJustification: "Permit approved remote support connections",
      reviewIntervalDays: 90,
      status: "active",
    });
    expect(rule.response.status, JSON.stringify(rule.data)).toBe(201);
    expect(rule.data.ruleType).toBe("custom_vpn_policy");
    await expect(mutateGovernedDropdown(db, customRuleType.id, { isActive: false }))
      .rejects.toBeInstanceOf(DropdownProtectionError);

    const [wireless] = await db.insert(networkDevices).values({
      name: "Wireless enforcement point",
      deviceType: "access_point",
      status: "active",
      createdById: userId,
    }).returning();
    const wirelessRule = await request("/api/network-topology/security-rules", "POST", {
      name: "Wireless guest restriction",
      ruleType: "wireless_access_policy",
      firewallDeviceId: wireless.id,
      action: "deny",
      businessJustification: "Keep guest wireless separate from internal networks",
      reviewIntervalDays: 90,
      status: "active",
    });
    expect(wirelessRule.response.status).toBe(201);

    const filtered = await request("/api/network-topology/security-rules?ruleType=custom_vpn_policy");
    expect(filtered.response.status).toBe(200);
    expect(filtered.data).toHaveLength(1);
    expect(filtered.data[0].id).toBe(rule.data.id);

    const unsupported = await db.insert(networkDevices).values({
      name: "Non-enforcing inventory item",
      deviceType: "other",
      status: "active",
      createdById: userId,
    }).returning();
    const rejectedRule = await request("/api/network-topology/security-rules", "POST", {
      name: "Unsupported target rule",
      ruleType: "acl",
      firewallDeviceId: unsupported[0].id,
      action: "allow",
      businessJustification: "This device type does not enforce security rules",
      reviewIntervalDays: 90,
      status: "active",
    });
    expect(rejectedRule.response.status).toBe(400);
  });

  it("preserves legacy devices and prevents deactivating referenced built-in dropdown values", async () => {
    const [legacyDevice] = await db.insert(networkDevices).values({
      name: "Legacy access point",
      deviceType: "access_point",
      status: "active",
      createdById: userId,
    }).returning();
    expect(legacyDevice.locationId).toBeNull();
    expect(legacyDevice.floor).toBeNull();
    expect(legacyDevice.deviceType).toBe("access_point");

    const [routerType] = await db.select().from(dropdownOptions).where(and(
      eq(dropdownOptions.category, NETWORK_DEVICE_TYPE_DROPDOWN),
      eq(dropdownOptions.value, "router"),
    ));
    const [existingRouter] = await db.insert(networkDevices).values({
      name: "Dropdown-reference router",
      deviceType: routerType.value,
      status: "active",
      createdById: userId,
    }).returning();
    expect(existingRouter.deviceType).toBe(routerType.value);
    await expect(mutateGovernedDropdown(db, routerType.id, { isActive: false })).rejects.toBeInstanceOf(DropdownProtectionError);
    const [stillActive] = await db.select().from(dropdownOptions).where(eq(dropdownOptions.id, routerType.id));
    expect(stillActive.isActive).toBe(true);
  });
});
