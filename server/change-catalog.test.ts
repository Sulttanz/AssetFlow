// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { DEFAULT_CHANGE_CATALOG } from "@shared/change-catalog";
import { changeCatalogItems } from "@shared/schema";
import { assertAdditiveMigration } from "./startup-migrations";

const state = vi.hoisted(() => ({
  role: "end_user",
  permissions: [] as string[],
  rows: [] as any[],
  selectRows: [] as any[][],
  filters: [] as any[],
  inserts: [] as any[],
  updates: [] as any[],
  db: {} as any,
}));

vi.mock("./db", () => ({ db: state.db }));
vi.mock("./storage", () => ({
  storage: {
    getUserPermissions: async () => state.permissions,
    getUserRoles: async () => [{ name: state.role }],
  },
}));

import { registerChangeCatalogRoutes } from "./change-catalog";
import { seedDefaultCatalogsInTransaction } from "./default-catalogs";

function query(rows: any[]) {
  const builder: any = {
    from: () => builder,
    where: (condition: any) => { if (condition !== undefined) state.filters.push(condition); return builder; },
    orderBy: () => builder,
    limit: () => builder,
    returning: () => builder,
    then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
  };
  return builder;
}

let server: Server;
let base = "";
beforeAll(async () => {
  state.db.select = vi.fn(() => query(state.selectRows.shift() ?? state.rows));
  state.db.insert = vi.fn((table: any) => ({
    values: (values: any) => {
      state.inserts.push({ table: table[Symbol.for("drizzle:Name")], values });
      const row = { id: "change-catalog-test-id", ...values };
      return query([row]);
    },
  }));
  state.db.update = vi.fn((table: any) => ({
    set: (values: any) => {
      state.updates.push({ table: table[Symbol.for("drizzle:Name")], values });
      return query([{ ...state.rows[0], ...values }]);
    },
  }));
  state.db.execute = vi.fn(async () => undefined);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    state.role = req.get("x-role") ?? "end_user";
    state.permissions = req.get("x-permission") ? [req.get("x-permission")!] : [];
    req.user = { id: "catalog-user" } as any;
    next();
  });
  registerChangeCatalogRoutes(app, (_req, _res, next) => next(), (_req, _res, next) => next());
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => {
  state.role = "end_user";
  state.permissions = [];
  state.rows = [];
  state.selectRows = [];
  state.filters = [];
  state.inserts = [];
  state.updates = [];
  vi.clearAllMocks();
});

const request = (path: string, method = "GET", body?: unknown, role = "end_user", permission?: string) =>
  fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "x-role": role,
      ...(permission ? { "x-permission": permission } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("built-in change catalog seed", () => {
  it("defines unique enterprise templates across the requested infrastructure domains", () => {
    const codes = DEFAULT_CHANGE_CATALOG.map(item => item.code);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.length).toBeGreaterThanOrEqual(8);
    for (const title of [
      "Firewall / ACL Rule Change",
      "Server OS Patching & Reboot",
      "Database Maintenance / Index or Failover Window",
      "Cloud / Virtual Machine Scaling or Configuration",
      "Network Switch / VLAN / Port Change",
      "Certificate / TLS Renewal",
      "Software / Application Release Deployment",
      "Backup / DR Policy or Restore Test",
    ]) expect(DEFAULT_CHANGE_CATALOG.some(item => item.title === title)).toBe(true);
    expect(DEFAULT_CHANGE_CATALOG).toContainEqual(expect.objectContaining({
      code: "other",
      title: "Other",
      isBuiltIn: true,
      isActive: true,
      allowClassificationOverride: true,
    }));
    expect(DEFAULT_CHANGE_CATALOG.filter(item => item.code !== "other").every(item => !item.allowClassificationOverride)).toBe(true);
    expect(DEFAULT_CHANGE_CATALOG.every(item => ["low", "medium", "high", "critical"].includes(item.priority))).toBe(true);
    expect(new Set(DEFAULT_CHANGE_CATALOG.map(item => item.changeType))).toEqual(
      new Set(["standard", "normal", "emergency"]),
    );
  });

  it("seeds built-ins with conflict-do-nothing semantics and keeps the catalog table protected", async () => {
    const inserted: { name: string; values: any; conflictIgnored: boolean }[] = [];
    const tx: any = {
      execute: async () => undefined,
      select: () => query([]),
      insert: (table: any) => ({
        values: (values: any) => {
          const record = { name: table[Symbol.for("drizzle:Name")], values, conflictIgnored: false };
          inserted.push(record);
          return { onConflictDoNothing: async () => { record.conflictIgnored = true; } };
        },
      }),
    };
    await seedDefaultCatalogsInTransaction(tx);
    const seeded = inserted.filter(item => item.name === "change_catalog_items");
    expect(seeded.map(item => item.values.code)).toEqual(DEFAULT_CHANGE_CATALOG.map(item => item.code));
    expect(seeded.every(item => item.conflictIgnored && item.values.isBuiltIn)).toBe(true);

    const resetPolicy = await readFile("shared/system-data-reset.ts", "utf8");
    expect(resetPolicy).toMatch(/RESET_PROTECTED_TABLES[\s\S]*"change_catalog_items"/);
  });

  it("adds catalog schema and the optional change linkage through an additive migration", async () => {
    const migration = await readFile("migrations/onprem/20270122_change_catalog.sql", "utf8");
    expect(() => assertAdditiveMigration(migration, "20270122_change_catalog.sql")).not.toThrow();
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS change_catalog_item_id");
    expect(migration).toContain("ON DELETE SET NULL");

    const classificationMigration = await readFile("migrations/onprem/20270123_change_catalog_classification_controls.sql", "utf8");
    expect(() => assertAdditiveMigration(classificationMigration, "20270123_change_catalog_classification_controls.sql")).not.toThrow();
    expect(classificationMigration).toContain("ADD COLUMN IF NOT EXISTS priority");
    expect(classificationMigration).toContain("ADD COLUMN IF NOT EXISTS allow_classification_override");
    expect(classificationMigration).toMatch(/WHERE code = 'other' AND is_built_in = true/i);
  });
});

describe("change catalog access and management routes", () => {
  const active = { id: "item-active", code: "active", title: "Active item", isActive: true, isBuiltIn: true, priority: "high", allowClassificationOverride: true };
  const inactive = { id: "item-inactive", code: "inactive", title: "Inactive item", isActive: false, isBuiltIn: true };

  it("allows authenticated requesters to browse active templates but not manage them", async () => {
    state.rows = [active];
    const response = await request("/api/change-catalog/items");
    expect(response.status).toBe(200);
    expect(state.filters).toHaveLength(1);
    expect(new PgDialect().sqlToQuery(state.filters[0]).params).toContain(true);
    expect(await response.json()).toEqual({ items: [active], canManage: false });

    const denied = await request("/api/change-catalog/items", "POST", {
      title: "Custom maintenance", category: "Infrastructure", changeType: "normal", risk: "medium",
      impactSummary: "Brief interruption", description: "A custom template",
    });
    expect(denied.status).toBe(403);
    expect(state.inserts).toHaveLength(0);
  });

  it("allows ITSM catalog managers to create and edit items without changing built-in identity", async () => {
    const created = await request("/api/change-catalog/items", "POST", {
      title: "Custom maintenance", category: "Infrastructure", changeType: "normal", risk: "medium",
      impactSummary: "Brief interruption", description: "A custom template",
    }, "it_manager");
    expect(created.status).toBe(201);
    expect(state.inserts[0].table).toBe("change_catalog_items");
    expect(state.inserts[0].values.code).toMatch(/^custom-custom-maintenance-/);
    expect(state.inserts[0].values.isBuiltIn).toBe(false);
    expect(state.inserts[0].values.priority).toBe("medium");
    expect(state.inserts[0].values.allowClassificationOverride).toBe(false);
    expect(state.inserts[1].table).toBe("audit_logs");

    state.selectRows.push([{ ...active, title: "Original built-in" }]);
    const updated = await request("/api/change-catalog/items/item-active", "PUT", {
      title: "Edited built-in", category: "Infrastructure", changeType: "standard", risk: "low",
      impactSummary: "Limited effect", description: "Edited description", isActive: false,
    }, "it_manager");
    expect(updated.status).toBe(200);
    expect(state.updates[0].values).not.toHaveProperty("code");
    expect(state.updates[0].values).not.toHaveProperty("isBuiltIn");
    expect(state.updates[0].values.priority).toBe("high");
    expect(state.updates[0].values.allowClassificationOverride).toBe(true);
    expect(state.inserts.at(-1).table).toBe("audit_logs");
  });

  it("only exposes inactive items to managers and keeps inactive lookup private", async () => {
    state.rows = [active, inactive];
    const response = await request("/api/change-catalog/items?includeInactive=true", "GET", undefined, "it_manager");
    expect(response.status).toBe(200);
    expect(state.filters).toHaveLength(0);
    expect((await response.json()).canManage).toBe(true);

    state.selectRows.push([]);
    expect((await request("/api/change-catalog/items/item-inactive")).status).toBe(404);
  });
});
