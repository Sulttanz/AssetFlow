import express from "express";
import type { Server } from "node:http";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { insertAssetHandoverSchema } from "@shared/schema";
import { isPersonaApiAllowed, isPersonaPageAllowed } from "@shared/personas";
import { assertAdditiveMigration } from "./startup-migrations";

const mock = vi.hoisted(() => {
  const state = {
    selects: [] as any[][],
    inserts: [] as Array<{ table: string; values: any }>,
    updates: [] as Array<{ table: string; values: any }>,
    execute: [] as unknown[],
    authenticated: true,
    user: { id: "user-1", email: "alex@example.test" } as any,
  };
  const query = (rows: any[] = []) => {
    const q: any = {
      from: () => q, innerJoin: () => q, leftJoin: () => q, where: () => q,
      orderBy: () => q, groupBy: () => q, limit: () => q, for: () => q,
      returning: () => q,
      then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
    };
    return q;
  };
  const db: any = {
    select: vi.fn(() => query(state.selects.shift() ?? [])),
    selectDistinct: vi.fn(() => query(state.selects.shift() ?? [])),
    insert: (table: any) => ({ values: (values: any) => {
      state.inserts.push({ table: table[Symbol.for("drizzle:Name")], values });
      return query([{ id: "handover-id", ...values }]);
    } }),
    update: (table: any) => ({ set: (values: any) => {
      const tableName = table[Symbol.for("drizzle:Name")];
      state.updates.push({ table: tableName, values });
      return query([{ id: "handover-id", ...(tableName === "asset_handovers" ? { handoverNumber: "HO-2026-0001" } : {}), ...values }]);
    } }),
    execute: vi.fn(async (query: unknown) => { state.execute.push(query); return { rows: [] }; }),
    transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(db)),
  };
  const next = (_req: any, _res: any, done: any) => done();
  return { state, db, next };
});

vi.mock("./db", () => ({ db: mock.db }));
vi.mock("./auth", () => ({
  requireAuth: (req: any, res: any, next: any) => mock.state.authenticated
    ? next()
    : res.status(401).json({ message: "Authentication required" }),
  requirePermission: (permission: string) => (req: any, res: any, next: any) =>
    permission === "system_admin" && !req.user?.permissions?.includes("system_admin")
      ? res.status(403).json({ message: "Insufficient permissions" })
      : mock.next(req, res, next),
  requireAnyPermission: () => mock.next,
}));
vi.mock("./storage", () => ({
  storage: { getUserPermissions: vi.fn(async () => []) },
}));
import { registerAssetHandoverRoutes } from "./asset-handovers";
import { storage } from "./storage";

const employeeId = "11111111-1111-4111-8111-111111111111";
const assetId = "22222222-2222-4222-8222-222222222222";
const handoverInput = {
  type: "Issue / Assignment",
  employeeId,
  assetId,
  handoverDate: "2026-10-22",
  condition: "Excellent",
  includedAccessories: ["Power adapter", "Mouse"],
  notes: "Laptop issued with standard kit",
};
const employee = {
  id: employeeId,
  employeeId: "EMP-001",
  firstName: "Alex",
  lastName: "Morgan",
  email: "alex@example.test",
  status: "active",
  offboardedDate: null,
};
const asset = { id: assetId, name: "Laptop", assetTag: "ASSET-0001", type: "laptop", status: "available" };
let server: Server;
let base = "";

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (mock.state.authenticated) (req as any).user = { ...mock.state.user };
    next();
  });
  registerAssetHandoverRoutes(app);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.on("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));
beforeEach(() => {
  mock.state.selects.length = 0;
  mock.state.inserts.length = 0;
  mock.state.updates.length = 0;
  mock.state.execute.length = 0;
  mock.state.authenticated = true;
  mock.state.user = { id: "user-1", email: "alex@example.test" };
  mock.db.transaction.mockClear();
  vi.mocked(storage.getUserPermissions).mockReset().mockResolvedValue(["assignment_create", "assignment_return"]);
});

const request = (path: string, method = "GET", body?: unknown) => fetch(`${base}${path}`, {
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

describe("asset handover contracts and access policy", () => {
  it("validates the required handover fields and prevents unsupported types", () => {
    expect(insertAssetHandoverSchema.safeParse(handoverInput).success).toBe(true);
    expect(insertAssetHandoverSchema.safeParse({ ...handoverInput, condition: "Broken" }).success).toBe(false);
    expect(insertAssetHandoverSchema.safeParse({ ...handoverInput, includedAccessories: Array(31).fill("Cable") }).success).toBe(false);
    expect(isPersonaPageAllowed(["it_agent"], [], "/asset-handovers")).toBe(true);
    expect(isPersonaApiAllowed(["end_user"], [], "/asset-handovers", "GET")).toBe(false);
    expect(isPersonaApiAllowed(["end_user"], [], "/my/asset-handovers", "GET")).toBe(false);
    expect(isPersonaApiAllowed(["end_user"], [], "/my/asset-handovers", "GET", "employee-1")).toBe(true);
    expect(isPersonaApiAllowed(["end_user"], [], "/my/asset-handovers/id/acknowledge", "POST", "employee-1")).toBe(true);
    expect(isPersonaApiAllowed(["end_user"], [], "/my/asset-handovers/id/acknowledge", "DELETE", "employee-1")).toBe(false);
  });

  it("blocks personal custody access without a linked employee and scopes linked receipts by employee ID", async () => {
    let response = await request("/api/my/asset-handovers");
    expect(response.status).toBe(403);

    mock.state.user = { id: "user-1", email: "alex@example.test", employeeId };
    mock.state.selects.push([]);
    response = await request("/api/my/asset-handovers");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);

    mock.state.user = { id: "user-1", email: "alex@example.test" };
    response = await request("/api/my/asset-handovers/handover-id/acknowledge", "POST", { confirmed: true });
    expect(response.status).toBe(403);
  });

  it("ships an additive migration with a durable receipt record, check constraints, and dropdown seeds", async () => {
    const source = await readFile("migrations/onprem/20261106_asset_handovers.sql", "utf8");
    expect(() => assertAdditiveMigration(source, "asset-handovers")).not.toThrow();
    expect(source).toContain("CREATE TABLE IF NOT EXISTS asset_handovers");
    expect(source).toContain("REFERENCES employees(id) ON DELETE RESTRICT");
    expect(source).toContain("REFERENCES assets(id) ON DELETE RESTRICT");
    expect(source).toContain("REFERENCES assignments(id) ON DELETE RESTRICT");
    expect(source).toContain("asset_handovers_acknowledgement_check");
    expect(source).toContain("'handover_type'");
    expect(source).toContain("'asset_condition'");
    const verificationMigration = await readFile("migrations/onprem/20261222_asset_handover_on_behalf_verification.sql", "utf8");
    expect(() => assertAdditiveMigration(verificationMigration, "20261222_asset_handover_on_behalf_verification.sql")).not.toThrow();
    expect(verificationMigration).toContain("acknowledgement_method");
    expect(verificationMigration).toContain("verified_by_user_id");
    expect(verificationMigration).toContain("on_behalf_of_employee_id");
    expect(verificationMigration).toContain("verification_note");
    const offboardingLinkMigration = await readFile("migrations/onprem/20270118_offboarding_handover_link.sql", "utf8");
    expect(() => assertAdditiveMigration(offboardingLinkMigration, "20270118_offboarding_handover_link.sql")).not.toThrow();
    expect(offboardingLinkMigration).toContain("ADD COLUMN IF NOT EXISTS offboarding_case_id");
    expect(offboardingLinkMigration).toContain("ON DELETE RESTRICT");
  });
});

describe("custody receipt lifecycle API", () => {
  it("rejects invalid calendar dates before opening a transaction", async () => {
    const response = await request("/api/asset-handovers", "POST", { ...handoverInput, handoverDate: "2026-02-30" });
    expect(response.status).toBe(400);
    expect(mock.db.transaction).not.toHaveBeenCalled();
  });

  it("creates an assignment, sets the employee as asset owner, and audits the receipt atomically", async () => {
    mock.state.selects.push(
      [asset],
      [employee],
      [{ value: "Excellent" }],
      [{ value: "Issue / Assignment" }],
      [],
      [],
    );
    const response = await request("/api/asset-handovers", "POST", handoverInput);
    expect(response.status).toBe(201);
    const receipt = await response.json();
    expect(receipt).toMatchObject({ handoverNumber: "HO-2026-0001", employeeId, assetId, type: "Issue / Assignment" });
    expect(mock.db.transaction).toHaveBeenCalledTimes(1);
    expect(mock.state.inserts.find(row => row.table === "assignments")?.values).toMatchObject({
      assetId, employeeId, assignedDate: "2026-10-22",
    });
    expect(mock.state.updates.find(row => row.table === "assets")?.values).toMatchObject({
      status: "assigned",
      assetOwner: "Alex Morgan",
    });
    const audit = mock.state.inserts.find(row => row.table === "audit_logs")?.values;
    expect(audit).toMatchObject({ action: "CREATE", tableName: "asset_handovers", recordName: "HO-2026-0001" });
  });

  it("returns equipment to stock and records the returned condition", async () => {
    const activeAssignment = {
      id: "assignment-1", assetId, employeeId, assignedDate: "2026-10-01", returnedDate: null,
    };
    mock.state.selects.push(
      [{ ...asset, status: "assigned" }],
      [employee],
      [{ value: "Fair" }],
      [{ value: "Return / Offboarding" }],
      [activeAssignment],
      [],
    );
    const response = await request("/api/asset-handovers", "POST", {
      ...handoverInput,
      type: "Return / Offboarding",
      condition: "Fair",
      handoverDate: "2026-10-22",
    });
    expect(response.status).toBe(201);
    expect(mock.state.updates.find(row => row.table === "assignments")?.values.returnedDate).toBe("2026-10-22");
    expect(mock.state.updates.find(row => row.table === "assets")?.values).toMatchObject({
      status: "available",
      assetOwner: null,
      assetCondition: "Fair",
    });
  });

  it("creates an offboarding-linked return receipt with the accessories actually returned", async () => {
    const caseId = "33333333-3333-4333-8333-333333333333";
    const activeAssignment = {
      id: "assignment-1", assetId, employeeId, assignedDate: "2026-10-01", returnedDate: null,
    };
    vi.mocked(storage.getUserPermissions).mockResolvedValue(["offboarding_approve"]);
    mock.state.selects.push(
      [{ ...asset, status: "assigned" }],
      [{ ...employee, status: "offboarding" }],
      [{ id: caseId, employeeId, status: "in_progress" }],
      [{ value: "Fair" }],
      [{ value: "Return / Offboarding" }],
      [activeAssignment],
      [{ includedAccessories: ["Power adapter", "Mouse"] }],
      [],
    );

    const response = await request("/api/asset-handovers", "POST", {
      ...handoverInput,
      type: "Return / Offboarding",
      condition: "Fair",
      handoverDate: "2026-10-22",
      includedAccessories: ["Power adapter"],
      offboardingCaseId: caseId,
    });
    expect(response.status).toBe(201);
    const savedReceipt = mock.state.inserts.find(row => row.table === "asset_handovers")?.values;
    expect(savedReceipt).toMatchObject({
      type: "Return / Offboarding",
      employeeId,
      assetId,
      assignmentId: activeAssignment.id,
      offboardingCaseId: caseId,
      includedAccessories: ["Power adapter"],
      notes: expect.stringContaining("Missing issued accessories not returned: Mouse"),
    });
    expect(mock.state.updates.find(row => row.table === "assignments")?.values.returnedDate).toBe("2026-10-22");
    expect(mock.state.updates.find(row => row.table === "assets")?.values).toMatchObject({
      status: "available",
      assetOwner: null,
      assetCondition: "Fair",
    });
  });

  it("routes a damaged return to maintenance instead of stock", async () => {
    const activeAssignment = {
      id: "assignment-1", assetId, employeeId, assignedDate: "2026-10-01", returnedDate: null,
    };
    mock.state.selects.push(
      [{ ...asset, status: "assigned" }],
      [employee],
      [{ value: "Needs Repair" }],
      [{ value: "Return / Offboarding" }],
      [activeAssignment],
      [],
    );
    const response = await request("/api/asset-handovers", "POST", {
      ...handoverInput,
      type: "Return / Offboarding",
      condition: "Needs Repair",
    });
    expect(response.status).toBe(201);
    expect(mock.state.updates.find(row => row.table === "assets")?.values.status).toBe("maintenance");
  });

  it("returns complete receipt details to its linked recipient without staff permissions", async () => {
    mock.state.user = { id: "employee-user", email: "alex@example.test", employeeId };
    mock.state.selects.push([{
      id: "handover-id",
      handoverNumber: "HO-2026-0042",
      type: "Issue / Assignment",
      employeeId,
      employeeNumber: "EMP-001",
      employeeName: "Alex Morgan",
      employeeEmail: "alex@example.test",
      assetName: "Laptop",
      assetTag: "ASSET-0001",
      serialNumber: "SN-42",
      handoverDate: "2026-10-22",
      condition: "Excellent",
      includedAccessories: ["Charger", "Mouse"],
      notes: "Issued for remote work",
      acknowledged: true,
      acknowledgedAt: new Date("2026-10-22T10:00:00.000Z"),
      issuedByName: "IT Agent",
    }]);

    const response = await request("/api/asset-handovers/handover-id");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      handoverNumber: "HO-2026-0042",
      employeeNumber: "EMP-001",
      employeeEmail: "alex@example.test",
      includedAccessories: ["Charger", "Mouse"],
      acknowledged: true,
    });
    expect(storage.getUserPermissions).not.toHaveBeenCalled();
  });

  it("denies another employee's receipt while allowing authorized asset staff", async () => {
    mock.state.user = { id: "other-user", email: "other@example.test", employeeId: "another-employee" };
    vi.mocked(storage.getUserPermissions).mockResolvedValue([]);
    mock.state.selects.push([{ id: "handover-id", employeeId, employeeEmail: "alex@example.test" }]);
    let response = await request("/api/asset-handovers/handover-id");
    expect(response.status).toBe(403);

    vi.mocked(storage.getUserPermissions).mockResolvedValue(["asset_view"]);
    mock.state.selects.push([{ id: "handover-id", employeeId, employeeEmail: "alex@example.test", handoverNumber: "HO-2026-0042" }]);
    response = await request("/api/asset-handovers/handover-id");
    expect(response.status).toBe(200);
    vi.mocked(storage.getUserPermissions).mockResolvedValue([]);
  });

  it("returns original issued accessories for a selected return asset", async () => {
    mock.state.selects.push(
      [employee],
      [{ id: assetId, name: "Laptop", assetTag: "ASSET-0001", type: "laptop", serialNumber: "SN-42", status: "assigned" }],
      [{ value: "Return / Offboarding", label: "Return / Offboarding" }],
      [{ value: "Excellent", label: "Excellent" }],
      [{ includedAccessories: ["Charger", "Mouse", "Bag"] }],
    );
    const params = new URLSearchParams({ type: "Return / Offboarding", employeeId, assetId });
    const response = await request(`/api/asset-handovers/options?${params}`);
    expect(response.status).toBe(200);
    expect((await response.json()).issuedAccessories).toEqual(["Charger", "Mouse", "Bag"]);
  });

  it("persists only returned accessories and records missing originally issued items", async () => {
    const activeAssignment = {
      id: "assignment-1", assetId, employeeId, assignedDate: "2026-10-01", returnedDate: null,
    };
    mock.state.selects.push(
      [{ ...asset, status: "assigned" }],
      [employee],
      [{ value: "Fair" }],
      [{ value: "Return / Offboarding" }],
      [activeAssignment],
      [{ includedAccessories: ["Charger", "Mouse", "Bag"] }],
      [],
    );
    const response = await request("/api/asset-handovers", "POST", {
      ...handoverInput,
      type: "Return / Offboarding",
      condition: "Fair",
      includedAccessories: ["Charger", "Mouse"],
    });
    expect(response.status).toBe(201);
    const savedReceipt = mock.state.inserts.find(row => row.table === "asset_handovers")?.values;
    expect(savedReceipt?.includedAccessories).toEqual(["Charger", "Mouse"]);
    expect(savedReceipt?.notes).toContain("Missing issued accessories not returned: Bag");
  });

  it("records a private recipient acknowledgement with signer and timestamp", async () => {
    mock.state.user = { id: "employee-user", email: "alex@example.test", employeeId };
    const issue = {
      id: "handover-id",
      handoverNumber: "HO-2026-0001",
      type: "Issue / Assignment",
      employeeId,
      acknowledged: false,
    };
    mock.state.selects.push(
      [{ id: employeeId, firstName: "Alex", lastName: "Morgan" }],
      [issue],
      [{ id: "assignment-1" }],
    );

    const response = await request("/api/my/asset-handovers/handover-id/acknowledge", "POST", { confirmed: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: "handover-id", acknowledged: true });
    const saved = mock.state.updates.find(row => row.table === "asset_handovers")?.values;
    expect(saved?.acknowledged).toBe(true);
    expect(saved?.acknowledgementMethod).toBe("employee_self");
    expect(saved?.verifiedByUserId).toBeNull();
    expect(saved?.acknowledgedAt).toBeInstanceOf(Date);
    expect(JSON.parse(saved?.signatureData)).toMatchObject({ userId: "employee-user", employeeId, signer: "Alex Morgan" });
    expect(mock.state.inserts.find(row => row.table === "audit_logs")?.values.action).toBe("ACKNOWLEDGE");
  });

  it("does not let a different employee acknowledge another employee's receipt", async () => {
    mock.state.user = { id: "other-user", email: "other@example.test", employeeId: "another-employee" };
    mock.state.selects.push(
      [{ id: "another-employee", firstName: "Other", lastName: "Person" }],
      [],
    );
    const response = await request("/api/my/asset-handovers/handover-id/acknowledge", "POST", { confirmed: true });
    expect(response.status).toBe(404);
    expect(mock.state.updates).toHaveLength(0);
  });

  it("blocks non-administrators from verifying another employee's awaiting handover", async () => {
    mock.state.user = { id: "it-agent", email: "agent@example.test", permissions: ["assignment_create"] };
    const response = await request("/api/asset-handovers/handover-id/verify-on-behalf", "POST", {
      confirmed: true,
      note: "Physical receipt signed",
    });
    expect(response.status).toBe(403);
    expect(mock.db.transaction).not.toHaveBeenCalled();
    expect(mock.state.updates).toHaveLength(0);
  });

  it("lets only a System Administrator verify an awaiting handover on behalf and records the full audit metadata", async () => {
    mock.state.user = {
      id: "admin-user",
      email: "admin@example.test",
      firstName: "Sam",
      lastName: "Admin",
      permissions: ["system_admin"],
    };
    vi.mocked(storage.getUserPermissions).mockResolvedValue(["system_admin"]);
    const issue = {
      id: "handover-id",
      handoverNumber: "HO-2026-0001",
      type: "Issue / Assignment",
      employeeId,
      assetId,
      assignmentId: "assignment-1",
      acknowledged: false,
    };
    mock.state.selects.push(
      [issue],
      [{ id: employeeId, firstName: "Alex", lastName: "Morgan" }],
      [{ id: "assignment-1", employeeId, assetId, returnedDate: null }],
    );

    const response = await request("/api/asset-handovers/handover-id/verify-on-behalf", "POST", {
      confirmed: true,
      note: "Physical receipt signed",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: "handover-id",
      acknowledged: true,
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      verifiedByName: "Sam Admin",
      onBehalfOfEmployeeId: employeeId,
      verificationNote: "Physical receipt signed",
      selfAcknowledged: false,
      verifiedOnBehalf: true,
    });
    const saved = mock.state.updates.find(row => row.table === "asset_handovers")?.values;
    expect(saved).toMatchObject({
      acknowledged: true,
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      verifiedByName: "Sam Admin",
      onBehalfOfEmployeeId: employeeId,
      verificationNote: "Physical receipt signed",
    });
    expect(JSON.parse(saved?.signatureData)).toMatchObject({
      kind: "admin_on_behalf_verification",
      verifiedByUserId: "admin-user",
      onBehalfOfEmployeeId: employeeId,
      employeeName: "Alex Morgan",
      note: "Physical receipt signed",
    });
    const audit = mock.state.inserts.find(row => row.table === "audit_logs")?.values;
    expect(audit).toMatchObject({
      action: "VERIFY_ON_BEHALF",
      userId: "admin-user",
      recordId: "handover-id",
      recordName: "HO-2026-0001",
    });
    expect(JSON.parse(audit.newValues)).toMatchObject({
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      onBehalfOfEmployeeId: employeeId,
      employeeName: "Alex Morgan",
      note: "Physical receipt signed",
    });
  });

  it("lets an administrator verify a pending return receipt linked to its returned assignment", async () => {
    mock.state.user = {
      id: "admin-user",
      email: "admin@example.test",
      firstName: "Sam",
      lastName: "Admin",
      permissions: ["system_admin"],
    };
    const returnedAt = new Date("2026-11-30T09:00:00.000Z");
    const receipt = {
      id: "handover-id",
      handoverNumber: "HO-2026-0001",
      type: "Return / Offboarding",
      employeeId,
      assetId,
      assignmentId: "assignment-returned",
      acknowledged: false,
    };
    mock.state.selects.push(
      [receipt],
      [{ id: employeeId, firstName: "Alex", lastName: "Morgan" }],
      [{ id: "assignment-returned", employeeId, assetId, returnedDate: returnedAt }],
    );

    const response = await request("/api/asset-handovers/handover-id/verify-on-behalf", "POST", {
      confirmed: true,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: "handover-id",
      acknowledged: true,
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      verifiedByName: "Sam Admin",
      onBehalfOfEmployeeId: employeeId,
      verificationNote: null,
      selfAcknowledged: false,
      verifiedOnBehalf: true,
    });
    const saved = mock.state.updates.find(row => row.table === "asset_handovers")?.values;
    expect(saved).toMatchObject({
      acknowledged: true,
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      verifiedByName: "Sam Admin",
      onBehalfOfEmployeeId: employeeId,
      verificationNote: null,
    });
    expect(saved?.acknowledgedAt).toBeInstanceOf(Date);
    expect(JSON.parse(saved?.signatureData)).toMatchObject({
      kind: "admin_on_behalf_verification",
      verifiedByUserId: "admin-user",
      onBehalfOfEmployeeId: employeeId,
      employeeName: "Alex Morgan",
      note: null,
    });
    const audit = mock.state.inserts.find(row => row.table === "audit_logs")?.values;
    expect(audit).toMatchObject({
      action: "VERIFY_ON_BEHALF",
      userId: "admin-user",
      recordId: "handover-id",
      recordName: "HO-2026-0001",
    });
    expect(JSON.parse(audit.newValues)).toMatchObject({
      acknowledgementMethod: "admin_on_behalf",
      verifiedByUserId: "admin-user",
      onBehalfOfEmployeeId: employeeId,
      employeeName: "Alex Morgan",
      note: null,
    });
  });

  it("rejects already acknowledged return receipts without changing them", async () => {
    mock.state.user = { id: "admin-user", permissions: ["system_admin"] };
    mock.state.selects.push([{
      id: "return-handover",
      type: "Return / Offboarding",
      employeeId,
      acknowledged: true,
    }]);

    const response = await request("/api/asset-handovers/return-handover/verify-on-behalf", "POST", {
      confirmed: true,
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ message: "This receipt has already been acknowledged" });
    expect(mock.state.updates).toHaveLength(0);
    expect(mock.state.inserts).toHaveLength(0);
  });

  it("rejects unsupported receipt types and return receipts on active assignments", async () => {
    mock.state.user = { id: "admin-user", permissions: ["system_admin"] };
    mock.state.selects.push([{
      id: "cancelled-handover",
      type: "Cancelled",
      employeeId,
      acknowledged: false,
    }]);
    const unsupported = await request("/api/asset-handovers/cancelled-handover/verify-on-behalf", "POST", { confirmed: true });
    expect(unsupported.status).toBe(400);
    expect(mock.state.updates).toHaveLength(0);

    mock.state.selects.push(
      [{
        id: "return-handover",
        type: "Return / Offboarding",
        employeeId,
        assetId,
        assignmentId: "assignment-active",
        acknowledged: false,
      }],
      [{ id: employeeId, firstName: "Alex", lastName: "Morgan" }],
      [{ id: "assignment-active", employeeId, assetId, returnedDate: null }],
    );
    const activeAssignmentReturn = await request("/api/asset-handovers/return-handover/verify-on-behalf", "POST", { confirmed: true });
    expect(activeAssignmentReturn.status).toBe(409);
    expect(await activeAssignmentReturn.json()).toMatchObject({
      message: "This return receipt is not linked to a returned assignment",
    });
    expect(mock.state.updates).toHaveLength(0);
  });
});
