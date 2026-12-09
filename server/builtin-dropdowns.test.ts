// @vitest-environment node
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq, getTableColumns, getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@shared/schema";
import { BUILTIN_ASSET_TYPES, BUILTIN_DROPDOWNS } from "@shared/builtin-dropdowns";
import { ACCESS_DROPDOWN_CATEGORIES } from "@shared/access-governance";
import {
  NETWORK_DEVICE_TYPE_DROPDOWN,
  NETWORK_ENFORCING_DEVICE_TYPES,
  NETWORK_RULE_TYPE_DROPDOWN,
  NETWORK_ZONE_SECURITY_DROPDOWN,
} from "@shared/network-governance";
import { dropdownIdentity } from "@shared/dropdown-utils";
import { ensureBuiltinDropdowns } from "./builtin-dropdowns";
import { createGovernedDropdown, mutateGovernedDropdown, DROPDOWN_REFERENCES } from "./dropdown-governance";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";
import { assertAdditiveMigration } from "./startup-migrations";

describe("built-in reference-data definitions", () => {
  it("has unique stable identities and covers every required type with a parent category", () => {
    expect(new Set(BUILTIN_DROPDOWNS.map(row => dropdownIdentity(row.category, row.value))).size).toBe(BUILTIN_DROPDOWNS.length);
    expect(BUILTIN_ASSET_TYPES).toHaveLength(16);
    const categories = new Set(BUILTIN_DROPDOWNS.filter(row => row.category === "assetCategory").map(row => row.value));
    for (const type of BUILTIN_DROPDOWNS.filter(row => row.category === "assetType")) {
      expect(categories.has(type.parentValue!)).toBe(true);
      expect(type.description).toBeTruthy();
    }
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === "status").map(row => row.value))
      .toEqual(["available", "assigned", "maintenance", "reserved", "retired", "disposed", "lost"]);
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === "server_purpose").map(row => row.value))
      .toEqual(["unspecified", "database", "application", "file", "proxy", "monitoring", "backup", "other", "soc"]);
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === "infrastructure_ci_type").map(row => row.value))
      .toEqual(["physical_host", "virtual_machine", "cloud_instance", "firewall", "core_switch", "access_switch", "access_point", "nvr", "pbx", "ups", "workstation", "other"]);
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === NETWORK_DEVICE_TYPE_DROPDOWN).map(row => row.value))
      .toEqual(["firewall", "router", "switch", "access_point", "load_balancer", "other"]);
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === NETWORK_RULE_TYPE_DROPDOWN).map(row => row.value))
      .toEqual(["acl", "security_policy", "wireless_access_policy", "nat"]);
    expect(BUILTIN_DROPDOWNS.filter(row => row.category === NETWORK_ZONE_SECURITY_DROPDOWN).map(row => row.value))
      .toEqual(["public", "internal", "restricted", "dmz"]);
    expect(NETWORK_ENFORCING_DEVICE_TYPES).toEqual(["firewall", "router", "switch", "access_point"]);
  });

  it("checks only real schema tables and columns for in-use protection", () => {
    const tables = new Map(Object.values(schema).filter(value => is(value, PgTable)).map(table => [
      getTableName(table), new Set(Object.values(getTableColumns(table)).map(column => column.name)),
    ]));
    for (const references of Object.values(DROPDOWN_REFERENCES)) {
      for (const [table, column] of references) expect(tables.get(table)?.has(column), `${table}.${column}`).toBe(true);
    }
  });

  it("ships an additive idempotent metadata migration", async () => {
    const text = await readFile("migrations/onprem/20261219_protected_dropdowns.sql", "utf8");
    expect(() => assertAdditiveMigration(text, "20261219_protected_dropdowns.sql")).not.toThrow();
    expect(text.match(/ADD COLUMN IF NOT EXISTS/g)).toHaveLength(3);
  });

  it("adds network governance fields through an idempotent upgrade without rewriting rows", async () => {
    const text = await readFile("migrations/onprem/20270120_network_device_governance.sql", "utf8");
    expect(() => assertAdditiveMigration(text, "20270120_network_device_governance.sql")).not.toThrow();
    expect(text.match(/ADD COLUMN IF NOT EXISTS/g)).toHaveLength(6);
    expect(text).not.toMatch(/^\s*(?:UPDATE|DELETE|TRUNCATE)\b/im);
    expect(DROPDOWN_REFERENCES[NETWORK_DEVICE_TYPE_DROPDOWN]).toContainEqual(["network_devices", "device_type"]);
    expect(DROPDOWN_REFERENCES[NETWORK_RULE_TYPE_DROPDOWN]).toContainEqual(["firewall_rules", "rule_type"]);
    expect(DROPDOWN_REFERENCES[NETWORK_ZONE_SECURITY_DROPDOWN]).toContainEqual(["network_zones", "security_level"]);
  });
});

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
describe.runIf(integrationEnabled)("built-in defaults and guards in isolated PostgreSQL", () => {
  const namespace = `test_reference_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  let setupPool: Pool;
  let appPool: Pool;
  let database: ReturnType<typeof drizzle<typeof schema>>;
  let laptopId: string;
  let customId: string;

  beforeAll(async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("Disposable test database required");
    const url = new URL(connectionString);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Refusing reference-data tests outside disposable database");
    }
    setupPool = new Pool({ connectionString });
    const client = await setupPool.connect();
    try { await initializeTestSchema(client, namespace); } finally { client.release(); }
    appPool = new Pool({ connectionString: testDatabaseUrlForSchema(connectionString, namespace) });
    database = drizzle(appPool, { schema });
  }, 120_000);

  afterAll(async () => {
    await appPool?.end();
    try { await setupPool?.query(`DROP SCHEMA IF EXISTS "${namespace}" CASCADE`); } finally { await setupPool?.end(); }
  });

  it("applies the new migration twice to a legacy table without changing existing data", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE TEMP TABLE dropdown_options (id text, label text) ON COMMIT DROP");
      await client.query("INSERT INTO dropdown_options (id,label) VALUES ('legacy','Customer label')");
      const migration = await readFile("migrations/onprem/20261219_protected_dropdowns.sql", "utf8");
      await client.query(migration);
      await client.query(migration);
      expect((await client.query("SELECT * FROM dropdown_options")).rows).toEqual([
        { id: "legacy", label: "Customer label", description: null, parent_value: null, is_system: false },
      ]);
      await client.query("ROLLBACK");
    } finally { client.release(); }
  });

  it("applies network governance upgrades twice and keeps existing devices and rules", async () => {
    const client = await appPool.connect();
    try {
      await client.query("BEGIN");
      await client.query('CREATE SCHEMA "network_migration_test"');
      await client.query('SET LOCAL search_path TO "network_migration_test"');
      await client.query("CREATE TABLE locations (id text PRIMARY KEY)");
      await client.query("CREATE TABLE departments (id text PRIMARY KEY)");
      await client.query(`CREATE TABLE network_devices (
        id text PRIMARY KEY, device_type text NOT NULL,
        CONSTRAINT network_devices_device_type_check CHECK (device_type IN ('firewall','router','switch','access_point','load_balancer','other'))
      )`);
      await client.query("CREATE TABLE firewall_rules (id text PRIMARY KEY)");
      await client.query("INSERT INTO network_devices (id, device_type) VALUES ('legacy-device','router')");
      await client.query("INSERT INTO firewall_rules (id) VALUES ('legacy-rule')");
      const migration = await readFile("migrations/onprem/20270120_network_device_governance.sql", "utf8");
      await client.query(migration);
      await client.query(migration);
      expect((await client.query("SELECT id, device_type, location_id, department_id, floor, rack, closet FROM network_devices")).rows)
        .toEqual([{ id: "legacy-device", device_type: "router", location_id: null, department_id: null, floor: null, rack: null, closet: null }]);
      expect((await client.query("SELECT id, rule_type FROM firewall_rules")).rows)
        .toEqual([{ id: "legacy-rule", rule_type: "acl" }]);
      await client.query("INSERT INTO network_devices (id, device_type) VALUES ('custom-device','custom_edge_gateway')");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("backfills default protection and parents without overwriting customer labels, settings, or custom rows", async () => {
    await database.insert(schema.dropdownOptions).values({
      category: " ASSETCATEGORY ", value: " end-user computing ", label: "Customer computing",
    });
    await database.insert(schema.dropdownOptions).values({
      category: "assetType", value: "tablet", label: "Customer tablets", parentValue: "End-User Computing",
    });
    const [laptop] = await database.insert(schema.dropdownOptions).values({
      category: " ASSETTYPE ", value: " laptop ", label: "Customer laptop", isActive: false, displayOrder: 999,
      description: "Customer scope",
    }).returning();
    laptopId = laptop.id;
    const [custom] = await database.insert(schema.dropdownOptions).values({
      category: "assetType", value: "custom-kiosk", label: "Custom kiosk",
    }).returning();
    const [legacyNull] = await database.insert(schema.dropdownOptions).values({
      category: "status", value: "reserved", label: "Legacy unavailable reservation", isActive: null,
    }).returning();
    customId = custom.id;
    const result = await ensureBuiltinDropdowns(database);
    expect(result.created).toBeGreaterThan(0);
    expect(await ensureBuiltinDropdowns(database)).toEqual({ created: 0, protectedCount: 0 });
    const [retained] = await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, laptopId));
    expect(retained).toMatchObject({
      label: "Customer laptop", value: " laptop ", category: " ASSETTYPE ", isActive: false, displayOrder: 999,
      description: "Customer scope", isSystem: true, parentValue: " end-user computing ",
    });
    for (const value of ["desktop", "tablet"]) {
      expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.value, value)))[0].parentValue)
        .toBe(" end-user computing ");
    }
    expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, customId)))[0].isSystem).toBe(false);
    expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, legacyNull.id)))[0])
      .toMatchObject({ isSystem: true, isActive: null, label: "Legacy unavailable reservation" });
    expect(await mutateGovernedDropdown(database, legacyNull.id, { label: "Presentation only" }))
      .toMatchObject({ isSystem: true, isActive: null });
  });

  it("synchronizes infrastructure defaults and permits safe availability changes", async () => {
    await ensureBuiltinDropdowns(database);
    const purposes = await database.select().from(schema.dropdownOptions)
      .where(sql`lower(btrim(${schema.dropdownOptions.category})) = 'server_purpose'`);
    expect(purposes.map(row => row.value)).toContain("soc");
    expect(purposes.map(row => row.value)).toContain("unspecified");
    expect(new Set(purposes.map(row => dropdownIdentity(row.category, row.value))).size).toBe(purposes.length);

    const [soc] = purposes.filter(row => row.value === "soc");
    expect(await mutateGovernedDropdown(database, soc.id, { isActive: false })).toMatchObject({ isActive: false });
    await ensureBuiltinDropdowns(database);
    expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, soc.id)))[0].isActive).toBe(false);
    expect(await mutateGovernedDropdown(database, soc.id, { isActive: true })).toMatchObject({ isActive: true });

    const [databasePurpose] = purposes.filter(row => row.value === "database");
    const [server] = await database.insert(schema.servers).values({
      hostname: `dropdown-reference-${randomUUID()}`, osPlatform: "test", environment: "production",
      purpose: databasePurpose.value,
    }).returning();
    await expect(mutateGovernedDropdown(database, databasePurpose.id, { isActive: false })).rejects.toThrow(/in use/);
    expect((await database.select().from(schema.servers).where(eq(schema.servers.id, server.id)))[0].purpose)
      .toBe(databasePurpose.value);
  });

  it("blocks built-in deletion, renaming, reparenting, and deactivation but permits presentation edits", async () => {
    await expect(mutateGovernedDropdown(database, laptopId)).rejects.toThrow(/built-in.*cannot be deleted/);
    await expect(mutateGovernedDropdown(database, laptopId, { value: "renamed" })).rejects.toThrow(/protected/);
    await expect(mutateGovernedDropdown(database, laptopId, { category: "custom" })).rejects.toThrow(/protected/);
    await expect(mutateGovernedDropdown(database, laptopId, { parentValue: null })).rejects.toThrow(/protected/);
    const [status] = await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.value, "available"));
    await expect(mutateGovernedDropdown(database, status.id, { isActive: false })).rejects.toThrow(/protected/);
    await expect(mutateGovernedDropdown(database, status.id, { isActive: null } as unknown as Partial<schema.InsertDropdownOption>))
      .rejects.toThrow(/protected/);
    expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, status.id)))[0].isActive).toBe(true);
    expect(await mutateGovernedDropdown(database, laptopId, { label: "Readable customer label", description: "Updated scope", displayOrder: 3 }))
      .toMatchObject({ isSystem: true, label: "Readable customer label", description: "Updated scope", displayOrder: 3 });
    expect(await mutateGovernedDropdown(database, laptopId, { category: "ASSETTYPE", value: "laptop", label: "Full form edit" }))
      .toMatchObject({ category: " ASSETTYPE ", value: " laptop ", label: "Full form edit" });
  });

  it("protects value-based asset references, including legacy condition, against deletion/rename/deactivation", async () => {
    const condition = await createGovernedDropdown(database, { category: "assetCondition", value: "custom-state", label: "Custom state" });
    const [asset] = await database.insert(schema.assets).values({ name: "Reference fixture", type: " CUSTOM-KIOSK ", condition: "custom-state" }).returning();
    for (const id of [customId, condition.id]) {
      await expect(mutateGovernedDropdown(database, id)).rejects.toThrow(/in use/);
      await expect(mutateGovernedDropdown(database, id, { isActive: false })).rejects.toThrow(/in use/);
      await expect(mutateGovernedDropdown(database, id, { isActive: null } as unknown as Partial<schema.InsertDropdownOption>))
        .rejects.toThrow(/in use/);
      expect((await database.select().from(schema.dropdownOptions).where(eq(schema.dropdownOptions.id, id)))[0].isActive).toBe(true);
      await expect(mutateGovernedDropdown(database, id, { value: "changed" })).rejects.toThrow(/in use/);
      expect(await mutateGovernedDropdown(database, id, { label: "Customer presentation" })).toMatchObject({ label: "Customer presentation" });
    }
    await database.delete(schema.assets).where(eq(schema.assets.id, asset.id));
    expect(await mutateGovernedDropdown(database, customId)).toBeDefined();
    expect(await mutateGovernedDropdown(database, condition.id)).toBeDefined();
  });

  it("validates parent links, canonicalizes their values, and protects categories with child types", async () => {
    await expect(createGovernedDropdown(database, { category: "status", value: "x", label: "X", parentValue: "End-User Computing" }))
      .rejects.toThrow(/Only Asset Types/);
    await expect(createGovernedDropdown(database, { category: "assetType", value: "x", label: "X", parentValue: "Missing" }))
      .rejects.toThrow(/active parent/);
    const category = await createGovernedDropdown(database, { category: "assetCategory", value: "Custom category", label: "Custom category" });
    const type = await createGovernedDropdown(database, { category: "assetType", value: "custom-type", label: "Custom type", parentValue: " custom CATEGORY " });
    expect(type.parentValue).toBe(category.value);
    await expect(mutateGovernedDropdown(database, category.id)).rejects.toThrow(/Asset Types beneath/);
    await expect(mutateGovernedDropdown(database, category.id, { isActive: false })).rejects.toThrow(/Asset Types beneath/);
    expect(await mutateGovernedDropdown(database, type.id, { parentValue: " end-user computing " }))
      .toMatchObject({ parentValue: " end-user computing " });
    expect(await mutateGovernedDropdown(database, category.id)).toBeDefined();
  });
  it("protects all access-system groups referenced by dropdown ID, including historical entitlements", async () => {
    const [employee] = await database.insert(schema.employees).values({
      firstName: "Access", lastName: "Fixture", position: "Test",
    }).returning();
    for (const [category, accessType] of Object.entries(ACCESS_DROPDOWN_CATEGORIES)) {
      const option = await createGovernedDropdown(database, { category, value: `fixture-${accessType}`, label: "Access fixture" });
      const [right] = await database.insert(schema.employeeAccessRights).values({
        employeeId: employee.id, applicationName: option.label, accessType, catalogSource: "dropdown",
        catalogItemId: option.id, privilegeLevel: "viewer", businessJustification: "Test reference",
      }).returning();
      for (const status of ["active", "revoked"]) {
        await database.update(schema.employeeAccessRights).set({ status }).where(eq(schema.employeeAccessRights.id, right.id));
        await expect(mutateGovernedDropdown(database, option.id)).rejects.toThrow(/in use by employee access rights/);
        await expect(mutateGovernedDropdown(database, option.id, { isActive: false })).rejects.toThrow(/in use/);
        await expect(mutateGovernedDropdown(database, option.id, { value: "renamed" })).rejects.toThrow(/in use/);
      }
      await database.delete(schema.employeeAccessRights).where(eq(schema.employeeAccessRights.id, right.id));
      expect(await mutateGovernedDropdown(database, option.id)).toBeDefined();
    }
    await database.delete(schema.employees).where(eq(schema.employees.id, employee.id));
  });
});
