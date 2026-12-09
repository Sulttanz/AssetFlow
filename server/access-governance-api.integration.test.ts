// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cmdbApplications,
  auditLogs,
  dropdownOptions,
  employeeAccessGovernanceEvents,
  employeeAccessRights,
  employeeAccessSodRules,
  employeeOffboardingCases,
  employees,
  permissions as permissionTable,
  rolePermissions,
  roles,
  servers,
  systemSettings,
  userRoles,
  users,
} from "@shared/schema";
import { getStandardRoleKey } from "@shared/role-catalog";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";
import {
  ACCESS_AUTO_APPROVAL_NOTE,
  ACCESS_SELF_APPROVAL_FLAG,
  ACCESS_SELF_FULFILLMENT_FLAG,
  nextAccessReviewDate,
} from "@shared/access-governance-workflow";
import { KPI_TARGETS_SETTING_KEY } from "@shared/kpi-targets";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
const auth: RequestHandler = async (req, res, next) => {
  const id = req.get("x-test-user");
  if (!id) return void res.status(401).json({ message: "Authentication required" });
  const storage = (await import("./storage")).storage;
  const [storedPermissions, roles, account] = await Promise.all([
    storage.getUserPermissions(id),
    storage.getUserRoles(id),
    storage.getUser(id),
  ]);
  const allowed = (req.get("x-test-permissions") ?? "").split(",").filter(Boolean);
  const permissions = storedPermissions.filter(permission => allowed.includes(permission));
  if (allowed.includes("system_admin") && roles.some(role => getStandardRoleKey(role.name) === "system_admin")) {
    permissions.push("system_admin");
  }
  const role = req.get("x-test-role");
  req.user = { id, username: id, employeeId: account?.employeeId ?? null, permissions, ...(role ? { role } : {}) } as any;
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

describe.runIf(integrationEnabled)("enterprise access governance API", () => {
  const originalUrl = process.env.DATABASE_URL!;
  const schema = `test_access_gov_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const prefix = `access-gov-${randomUUID().slice(0, 8)}`;
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const provisionerId = randomUUID();
  const auditorId = randomUUID();
  const readOnlyId = randomUUID();
  const adminId = randomUUID();
  const personalAccessUserId = randomUUID();
  const otherAccessUserId = randomUUID();
  const unlinkedAccessUserId = randomUUID();
  const permissions = [
    "access_governance_view",
    "access_request_create",
    "access_request_approve",
    "access_request_provision",
    "access_request_revoke",
    "access_review_certify",
    "access_sod_rule_manage",
  ].join(",");
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;
  let server: Server;
  let baseUrl: string;
  let employeeId: string;
  let ownerEmployeeId: string;
  let personalAccessEmployeeId: string;
  let applicationId: string;
  let serverId: string;

  const request = async (
    actorId: string,
    path: string,
    method = "GET",
    body?: unknown,
    allowedPermissions = permissions,
    actorRole?: string,
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-test-user": actorId,
        "x-test-permissions": allowedPermissions,
        ...(actorRole ? { "x-test-role": actorRole } : {}),
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let data: any;
    try { data = JSON.parse(text); } catch { data = text; }
    return { response, data };
  };
  const createActiveEmployee = async (firstName: string, lastName: string) => {
    const [employee] = await db.insert(employees).values({
      firstName,
      lastName,
      position: "Analyst",
      status: "active",
    }).returning();
    return employee;
  };
  const setApprovalPolicy = (policy: {
    requireAccessApproval: boolean;
    allowSelfApproval: boolean;
    allowSelfFulfillment: boolean;
  }) =>
    request(adminId, "/api/system-settings", "PUT", {
      assetIdPrefix: "AST",
      assetIdStartingNumber: 1000,
      dateFormat: "DD-MM-YYYY",
      ...policy,
    }, "system_admin");
  const patchApprovalPolicy = (policy: Partial<{
    requireAccessApproval: boolean;
    allowSelfApproval: boolean;
    allowSelfFulfillment: boolean;
  }>, actorId = adminId) =>
    request(actorId, "/api/access-governance/approval-policy", "PATCH", policy, actorId === adminId ? "system_admin" : permissions);

  beforeAll(async () => {
    const url = new URL(originalUrl);
    if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Access governance integration tests require the disposable full-suite database.");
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

    await db.insert(users).values([
      { id: requesterId, username: `${prefix}-requester`, email: `${prefix}-requester@example.test`, password: "not-a-login-credential", firstName: "Access", lastName: "Requester" },
      { id: approverId, username: `${prefix}-approver`, email: `${prefix}-approver@example.test`, password: "not-a-login-credential", firstName: "Access", lastName: "Approver" },
      { id: provisionerId, username: `${prefix}-provisioner`, email: `${prefix}-provisioner@example.test`, password: "not-a-login-credential", firstName: "Access", lastName: "Provisioner" },
      { id: auditorId, username: `${prefix}-auditor`, password: "not-a-login-credential", firstName: "Access", lastName: "Auditor" },
      { id: readOnlyId, username: `${prefix}-reader`, password: "not-a-login-credential", firstName: "Access", lastName: "Reader" },
      { id: adminId, username: `${prefix}-admin`, password: "not-a-login-credential", firstName: "Access", lastName: "Administrator" },
      { id: personalAccessUserId, username: `${prefix}-personal`, password: "not-a-login-credential", firstName: "Personal", lastName: "Access" },
      { id: otherAccessUserId, username: `${prefix}-other-personal`, password: "not-a-login-credential", firstName: "Other", lastName: "Access" },
      { id: unlinkedAccessUserId, username: `${prefix}-unlinked-personal`, password: "not-a-login-credential", firstName: "Unlinked", lastName: "Access" },
    ]);
    await db.insert(systemSettings).values([
      { key: "asset_id_prefix", value: "AST", description: "Asset ID prefix", category: "asset_management" },
      { key: "asset_id_starting_number", value: "1000", description: "Asset ID starting number", category: "asset_management" },
      { key: "date_format", value: "DD-MM-YYYY", description: "Date format", category: "system" },
    ]);
    const [employee] = await db.insert(employees).values({
      firstName: "Grant",
      lastName: "Recipient",
      position: "Analyst",
      department: `${prefix}-department`,
      status: "active",
    }).returning();
    employeeId = employee.id;
    const [ownerEmployee] = await db.insert(employees).values({
      firstName: "System",
      lastName: "Owner",
      position: "Owner",
      department: `${prefix}-department`,
      status: "active",
    }).returning();
    ownerEmployeeId = ownerEmployee.id;
    const [personalEmployee] = await db.insert(employees).values({
      firstName: "Personal",
      lastName: "Access",
      position: "Analyst",
      department: `${prefix}-department`,
      status: "active",
    }).returning();
    personalAccessEmployeeId = personalEmployee.id;
    await db.update(users).set({ employeeId: personalAccessEmployeeId }).where(eq(users.id, personalAccessUserId));
    await db.update(users).set({ employeeId: ownerEmployeeId }).where(eq(users.id, otherAccessUserId));
    const [application] = await db.insert(cmdbApplications).values({
      name: `${prefix} application`,
      category: "business",
      hostingType: "saas",
      criticalityRating: "P1",
      businessOwner: employeeId,
      technicalOwner: ownerEmployeeId,
      additionalTechnicalOwnerIds: [employeeId],
      accessReviewCadence: "annual",
    }).returning();
    applicationId = application.id;
    const [serverRow] = await db.insert(servers).values({
      hostname: `${prefix}-server`,
      osPlatform: "linux",
      environment: "production",
      status: "online",
      additionalTechnicalOwnerIds: [ownerEmployeeId],
      accessReviewCadence: "semi_annual",
    }).returning();
    serverId = serverRow.id;
    await db.insert(dropdownOptions).values({
      category: "access_network_vpn",
      value: "test-vpn",
      label: "Test VPN",
      isActive: true,
    });

    const app = express();
    app.use(express.json());
    server = await (await import("./routes")).registerRoutes(app);
    const seededRoles = await storage.getRolesWithDetails();
    for (const [userId, roleKey] of [
      [requesterId, "it_manager"], [approverId, "it_manager"],
      [provisionerId, "it_agent"], [auditorId, "auditor"], [readOnlyId, "read_only_user"],
      [adminId, "system_admin"],
      // Real persona roles so the central persona API guard is exercised for My Access.
      [personalAccessUserId, "end_user"], [otherAccessUserId, "it_agent"], [unlinkedAccessUserId, "end_user"],
    ]) {
      const role = seededRoles.find(role => getStandardRoleKey(role.name) === roleKey);
      if (!role) throw new Error(`Missing standard role ${roleKey}`);
      await db.insert(userRoles).values({ userId, roleId: role.id });
    }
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

  it("offers only CMDB and infrastructure targets and rejects generic asset sources", async () => {
    const result = await request(requesterId, "/api/access-governance/catalog");
    expect(result.response.status, JSON.stringify(result.data)).toBe(200);
    expect(result.data.map((item: any) => item.id)).toEqual(expect.arrayContaining([applicationId, serverId]));
    expect(result.data.every((item: any) => ["application", "server"].includes(item.source))).toBe(true);
    expect(result.data.some((item: any) => item.label === "Test VPN")).toBe(false);
    expect(result.data.find((item: any) => item.id === applicationId)).toMatchObject({
      ownerEmployeeIds: expect.arrayContaining([employeeId, ownerEmployeeId]),
      reviewCadence: "annual",
    });
    expect(result.data.find((item: any) => item.id === serverId)).toMatchObject({
      ownerEmployeeIds: [ownerEmployeeId],
      reviewCadence: "semi_annual",
    });
    const applicationDetails = await request(adminId, `/api/applications/${applicationId}`, "GET", undefined, "system_admin");
    expect(applicationDetails.data).toMatchObject({
      businessOwner: employeeId,
      technicalOwner: ownerEmployeeId,
      additionalTechnicalOwnerIds: [employeeId],
      technicalOwnerNames: expect.arrayContaining(["System Owner"]),
      accessReviewCadence: "annual",
    });
    const updatedApplicationOwners = await request(adminId, `/api/applications/${applicationId}`, "PUT", {
      additionalTechnicalOwnerIds: [employeeId],
      accessReviewCadence: "annual",
    }, "system_admin");
    expect(updatedApplicationOwners.response.status, JSON.stringify(updatedApplicationOwners.data)).toBe(200);
    expect(updatedApplicationOwners.data).toMatchObject({
      businessOwner: employeeId,
      technicalOwner: ownerEmployeeId,
    });
    const expiryReview = await request(requesterId, "/api/access-governance?status=expiry_review");
    expect(expiryReview.response.status, JSON.stringify(expiryReview.data)).toBe(200);

    const genericAsset = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [employeeId],
      catalogSource: "asset",
      catalogItemId: randomUUID(),
      privilegeTier: "standard_user",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Approved project work",
    });
    expect(genericAsset.response.status).toBe(400);
    const spoofedSource = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [employeeId], catalogSource: "application", catalogItemId: randomUUID(),
      privilegeTier: "standard_user", grantType: "permanent", startDate: "2026-12-01",
      businessJustification: "An arbitrary ID must not bypass target validation",
    });
    expect(spoofedSource.response.status).toBe(400);
    const viewOnly = await request(requesterId, "/api/access-governance/requests", "POST", {}, "access_governance_view");
    expect(viewOnly.response.status).toBe(403);
    const dropdown = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [employeeId], catalogSource: "dropdown", catalogItemId: randomUUID(),
      privilegeTier: "standard_user", grantType: "permanent", startDate: "2026-12-01",
      businessJustification: "Dropdown values are not approved targets",
    });
    expect(dropdown.response.status).toBe(400);
  });

  it("returns only the signed-in employee's allowlisted access details", async () => {
    await db.insert(employeeAccessRights).values([
      {
        employeeId: personalAccessEmployeeId,
        applicationName: `${prefix} application`,
        accessType: "application",
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeLevel: "read_only",
        status: "active",
        grantDate: "2026-11-01",
        expiresAt: "2027-01-01",
        grantType: "time_bound",
        ticketReference: `${prefix}-own-ticket`,
        businessJustification: `${prefix}-private-justification`,
        accountUsername: `${prefix}-private-account`,
      },
      {
        employeeId: ownerEmployeeId,
        applicationName: `${prefix} private system`,
        accessType: "cloud_tenant",
        catalogSource: "legacy",
        privilegeLevel: "administrator",
        status: "active",
        grantDate: "2026-10-01",
        grantType: "permanent",
        ticketReference: `${prefix}-other-ticket`,
        businessJustification: `${prefix}-other-private-justification`,
      },
    ]);

    const own = await request(personalAccessUserId, "/api/my/access-rights", "GET", undefined, "");
    expect(own.response.status, JSON.stringify(own.data)).toBe(200);
    expect(own.data).toEqual([expect.objectContaining({
      targetName: `${prefix} application`,
      targetType: "application",
      entitlement: "read_only",
      status: "expiring",
      grantDate: "2026-11-01",
      expiresAt: "2027-01-01",
      grantType: "time_bound",
      ticketReference: `${prefix}-own-ticket`,
    })]);
    expect(JSON.stringify(own.data)).not.toContain("private-justification");
    expect(JSON.stringify(own.data)).not.toContain("private-account");
    expect(JSON.stringify(own.data)).not.toContain("other-ticket");

    const other = await request(otherAccessUserId, "/api/my/access-rights", "GET", undefined, "");
    expect(other.response.status, JSON.stringify(other.data)).toBe(200);
    expect(other.data).toEqual([expect.objectContaining({
      targetName: `${prefix} private system`,
      targetType: "system",
      entitlement: "administrator",
      ticketReference: `${prefix}-other-ticket`,
    })]);
    expect(JSON.stringify(other.data)).not.toContain("own-ticket");

    // An end user without a linked employee record cannot use My Access.
    const unlinked = await request(unlinkedAccessUserId, "/api/my/access-rights", "GET", undefined, "");
    expect(unlinked.response.status, JSON.stringify(unlinked.data)).toBe(403);
  });

  it("uses strict default approval policy and restricts policy changes to administrators", async () => {
    const defaults = await request(adminId, "/api/system-settings", "GET", undefined, "system_admin");
    expect(defaults.response.status, JSON.stringify(defaults.data)).toBe(200);
    expect(defaults.data).toMatchObject({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: false,
      riskReviewReminderLeadDays: 30,
    });

    const policyForApprovers = await request(requesterId, "/api/access-governance/approval-policy");
    expect(policyForApprovers.response.status).toBe(200);
    expect(policyForApprovers.data).toEqual({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: false,
    });

    const denied = await request(requesterId, "/api/system-settings", "PUT", {
      assetIdPrefix: "AST",
      assetIdStartingNumber: 1000,
      dateFormat: "DD-MM-YYYY",
      requireAccessApproval: false,
      allowSelfApproval: true,
      allowSelfFulfillment: true,
    });
    expect(denied.response.status).toBe(403);
    const deniedPatch = await patchApprovalPolicy({ allowSelfFulfillment: true }, requesterId);
    expect(deniedPatch.response.status).toBe(403);

    const updated = await setApprovalPolicy({ requireAccessApproval: false, allowSelfApproval: true, allowSelfFulfillment: false });
    expect(updated.response.status, JSON.stringify(updated.data)).toBe(200);
    expect(updated.data).toMatchObject({ requireAccessApproval: false, allowSelfApproval: true, allowSelfFulfillment: false });
    const restored = await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    expect(restored.data).toMatchObject({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    const patched = await patchApprovalPolicy({ allowSelfFulfillment: true });
    expect(patched.response.status, JSON.stringify(patched.data)).toBe(200);
    expect(patched.data).toMatchObject({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: true,
    });
    const restoredAfterPatch = await patchApprovalPolicy({ allowSelfFulfillment: false });
    expect(restoredAfterPatch.data.allowSelfFulfillment).toBe(false);
  });

  it("validates and persists the project risk-review reminder lead time", async () => {
    const saveLeadDays = (riskReviewReminderLeadDays: number) => request(adminId, "/api/system-settings", "PUT", {
      assetIdPrefix: "AST",
      assetIdStartingNumber: 1000,
      dateFormat: "DD-MM-YYYY",
      riskReviewReminderLeadDays,
    }, "system_admin");

    const saved = await saveLeadDays(14);
    expect(saved.response.status, JSON.stringify(saved.data)).toBe(200);
    expect(saved.data.riskReviewReminderLeadDays).toBe(14);
    for (const invalidLeadDays of [0, 366, 14.5]) {
      expect((await saveLeadDays(invalidLeadDays)).response.status).toBe(400);
    }
    const restored = await saveLeadDays(30);
    expect(restored.data.riskReviewReminderLeadDays).toBe(30);
  });

  it("validates, persists, audits, and restores administrator KPI targets", async () => {
    const defaults = await request(adminId, "/api/system-settings/kpi-targets", "GET", undefined, "system_admin");
    expect(defaults.response.status, JSON.stringify(defaults.data)).toBe(200);
    expect(defaults.data.overrides).toEqual({});
    expect(defaults.data.targets.incidentSlaCompliance).toMatchObject({
      good: 90, warn: 75, configured: false,
    });

    const denied = await request(requesterId, "/api/system-settings/kpi-targets");
    expect(denied.response.status).toBe(403);
    expect((await request(requesterId, "/api/system-settings/kpi-targets", "PUT", { overrides: {} })).response.status).toBe(403);

    for (const overrides of [
      { unsupportedMetric: { good: 90, warn: 75 } },
      { incidentSlaCompliance: { good: 101, warn: 75 } },
      { incidentSlaCompliance: { good: 70, warn: 80 } },
      { averageProblemAge: { good: 15, warn: 14 } },
    ]) {
      const invalid = await request(adminId, "/api/system-settings/kpi-targets", "PUT", { overrides }, "system_admin");
      expect(invalid.response.status, JSON.stringify(invalid.data)).toBe(400);
    }

    const overrides = {
      incidentSlaCompliance: { good: 96, warn: 84 },
      averageProblemAge: { good: 5, warn: 12 },
    };
    const saved = await request(adminId, "/api/system-settings/kpi-targets", "PUT", { overrides }, "system_admin");
    expect(saved.response.status, JSON.stringify(saved.data)).toBe(200);
    expect(saved.data.overrides).toEqual(overrides);
    expect(saved.data.targets.incidentSlaCompliance).toMatchObject({ ...overrides.incidentSlaCompliance, configured: true });

    const persisted = await request(adminId, "/api/system-settings/kpi-targets", "GET", undefined, "system_admin");
    expect(persisted.data.overrides).toEqual(overrides);
    const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, KPI_TARGETS_SETTING_KEY));
    expect(audit).toBeTruthy();
    expect(audit.tableName).toBe("system_settings");

    const restored = await request(adminId, "/api/system-settings/kpi-targets", "PUT", { overrides: {} }, "system_admin");
    expect(restored.response.status).toBe(200);
    expect(restored.data.overrides).toEqual({});
    expect(restored.data.targets.incidentSlaCompliance).toMatchObject({ good: 90, warn: 75, configured: false });
  });

  it("keeps requests inactive through approval and activates only after evidence is recorded", async () => {
    await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    await db.insert(employeeAccessSodRules).values({
      tierA: "admin_privileged",
      tierB: "standard_user",
      description: "Separate standard and privileged access",
      isActive: true,
    });
    const requested = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [employeeId],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "standard_user",
      grantType: "time_bound",
      startDate: "2026-12-01",
      endDate: "2027-01-01",
      businessJustification: "Required for the approved finance project",
      ticketReference: "CHG-ACCESS-42",
    });
    expect(requested.response.status, JSON.stringify(requested.data)).toBe(201);
    const rightId = requested.data.records[0].id;
    expect(requested.data.records[0].status).toBe("pending_approval");

    const nonActiveCertification = await request(adminId, `/api/access-governance/${rightId}/certify`, "POST", {
      reason: "Pending grants must not be certified.",
    }, "system_admin");
    expect(nonActiveCertification.response.status).toBe(409);

    const selfApproval = await request(requesterId, `/api/access-governance/${rightId}/approve`, "POST", {
      reason: "Approved by requester",
    });
    expect(selfApproval.response.status).toBe(409);

    const approved = await request(approverId, `/api/access-governance/${rightId}/approve`, "POST", {
      reason: "Manager approved the business need",
    });
    expect(approved.response.status, JSON.stringify(approved.data)).toBe(200);
    expect(approved.data.status).toBe("pending_provisioning");
    expect(approved.data.approvedByUserId).toBe(approverId);

    const approverFulfillment = await request(approverId, `/api/access-governance/${rightId}/provision`, "POST", {
      evidence: "The approving user must not fulfill this request",
    });
    expect(approverFulfillment.response.status).toBe(409);
    const requesterFulfillment = await request(requesterId, `/api/access-governance/${rightId}/provision`, "POST", {
      evidence: "The requesting user must not fulfill this request",
    });
    expect(requesterFulfillment.response.status).toBe(409);

    const provisioned = await request(provisionerId, `/api/access-governance/${rightId}/provision`, "POST", {
      evidence: "Provisioned in the application and ticket CHG-ACCESS-42",
    });
    expect(provisioned.response.status, JSON.stringify(provisioned.data)).toBe(200);
    expect(provisioned.data.status).toBe("active");
    expect(provisioned.data.provisionedByUserId).toBe(provisionerId);
    expect(provisioned.data.provisioningEvidence).toContain("CHG-ACCESS-42");
    expect(provisioned.data.nextReviewAt).toBe(nextAccessReviewDate("annual", new Date(provisioned.data.provisionedAt)));
    for (const path of ["/api/access-governance", "/api/access-governance/catalog", "/api/access-governance/sod-rules", "/api/access-governance/revocation-checklist", `/api/access-governance/${rightId}/events`]) {
      const viewed = await request(auditorId, path);
      expect(viewed.response.status, `${path}: ${JSON.stringify(viewed.data)}`).toBe(200);
    }
    const auditList = await request(auditorId, "/api/access-governance");
    const auditRecord = auditList.data.records.find((record: any) => record.id === rightId);
    expect(auditRecord).toMatchObject({
      requestedBy: requesterId,
      approvedBy: approverId,
      approvalReason: "Manager approved the business need",
      provisionedBy: provisionerId,
      provisioningEvidence: "Provisioned in the application and ticket CHG-ACCESS-42",
    });
    expect(auditRecord.approvedAt).toBeTruthy();
    expect(auditRecord.provisionedAt).toBeTruthy();
    const certified = await request(auditorId, `/api/access-governance/${rightId}/certify`, "POST", { reason: "Reviewed the access evidence" });
    expect(certified.response.status, JSON.stringify(certified.data)).toBe(200);
    const certifiedList = await request(auditorId, "/api/access-governance");
    const certifiedRecord = certifiedList.data.records.find((record: any) => record.id === rightId);
    expect(certifiedRecord).toMatchObject({ lastCertifiedByUserId: auditorId });
    expect(certifiedRecord.lastCertifiedAt).toBeTruthy();
    expect(certifiedRecord.lastCertifiedRole).toBe("Delegated Reviewer");
    expect(certifiedRecord.lastCertificationReason).toBe("Reviewed the access evidence");
    expect(certifiedRecord.nextReviewAt).toBe(nextAccessReviewDate("annual", new Date(certifiedRecord.lastCertifiedAt)));
    const ownerlessApplication = await request(adminId, `/api/applications/${applicationId}`, "PUT", {
      businessOwner: null,
      technicalOwner: null,
      additionalTechnicalOwnerIds: [],
    }, "system_admin");
    expect(ownerlessApplication.response.status, JSON.stringify(ownerlessApplication.data)).toBe(200);
    const adminCertified = await request(adminId, `/api/access-governance/${rightId}/certify`, "POST", {
      reason: "Administrator reviewed this ownerless grant.",
    }, "access_governance_view", "admin");
    expect(adminCertified.response.status, JSON.stringify(adminCertified.data)).toBe(200);
    for (const reason of ["Q3 owner review completed.", "Q4 owner review completed."]) {
      const repeatedCertification = await request(adminId, `/api/access-governance/${rightId}/certify`, "POST", {
        reason,
      }, "access_governance_view", "admin");
      expect(repeatedCertification.response.status, JSON.stringify(repeatedCertification.data)).toBe(200);
    }
    const reviewView = await request(auditorId, "/api/access-governance?reviewView=true");
    expect(reviewView.data.records.every((record: any) => record.status === "active")).toBe(true);
    const adminReviewRecord = reviewView.data.records.find((record: any) => record.id === rightId);
    expect(adminReviewRecord).toMatchObject({
      systemOwner: null,
      lastCertifiedRole: "System Administrator",
      lastCertificationReason: "Q4 owner review completed.",
      reviewCadence: "annual",
      certificationCount: 4,
      lastCertifiedByUserId: adminId,
    });
    expect(adminReviewRecord.certificationTrail).toHaveLength(4);
    expect(adminReviewRecord.certificationTrail.map((entry: any) => entry.reason)).toEqual([
      "Reviewed the access evidence",
      "Administrator reviewed this ownerless grant.",
      "Q3 owner review completed.",
      "Q4 owner review completed.",
    ]);
    expect(adminReviewRecord.certificationTrail.every((entry: any) => entry.certifierName && entry.certifierUserId && entry.certifierRole && entry.certifiedAt && entry.nextReviewAt)).toBe(true);
    const deniedCertification = await request(readOnlyId, `/api/access-governance/${rightId}/certify`, "POST", { reason: "A read-only user cannot certify" });
    expect(deniedCertification.response.status).toBe(403);
    const deniedApproval = await request(provisionerId, `/api/access-governance/${rightId}/approve`, "POST", { reason: "An agent cannot approve" });
    expect(deniedApproval.response.status).toBe(403);

    const events = await db.select().from(employeeAccessGovernanceEvents)
      .where(eq(employeeAccessGovernanceEvents.accessRightId, rightId));
    expect(events.map(event => event.eventType)).toEqual(expect.arrayContaining(["Requested", "Approved", "Provisioned"]));
    expect(events.every(event => Boolean(event.actorSnapshot && event.reason && event.occurredAt))).toBe(true);
    await expect(db.update(employeeAccessGovernanceEvents)
      .set({ reason: "attempted rewrite" })
      .where(eq(employeeAccessGovernanceEvents.id, events[0].id)))
      .rejects.toMatchObject({ cause: expect.objectContaining({ message: expect.stringMatching(/append-only/i) }) });
    await db.update(cmdbApplications).set({
      businessOwner: employeeId,
      technicalOwner: ownerEmployeeId,
      additionalTechnicalOwnerIds: [employeeId],
      backupReviewerEmployeeIds: [],
    }).where(eq(cmdbApplications.id, applicationId));
  });

  it("rejects duplicate target and tier grants in every blocking status", async () => {
    await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    for (const status of ["pending_approval", "pending_provisioning", "active"] as const) {
      const [recipient] = await db.insert(employees).values({
        firstName: "Duplicate",
        lastName: status,
        position: "Analyst",
        status: "active",
      }).returning();
      const [existing] = await db.insert(employeeAccessRights).values({
        employeeId: recipient.id,
        applicationName: `${prefix} application`,
        accessType: "application",
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeLevel: "standard_user",
        businessJustification: "Existing approved access for duplicate prevention",
        grantDate: "2026-12-01",
        expiresAt: status === "active" ? "2027-01-01" : null,
        grantType: status === "active" ? "time_bound" : "permanent",
        status,
      }).returning();

      const duplicate = await request(requesterId, "/api/access-governance/requests", "POST", {
        employeeIds: [recipient.id],
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeTier: "standard_user",
        grantType: "time_bound",
        startDate: "2026-12-09",
        endDate: "2027-02-01",
        businessJustification: "A duplicate entitlement must be rejected",
      });
      expect(duplicate.response.status, JSON.stringify(duplicate.data)).toBe(409);
      expect(duplicate.data.message).toMatch(/already exists or is awaiting approval/i);
      const unchanged = await db.select().from(employeeAccessRights)
        .where(eq(employeeAccessRights.id, existing.id));
      expect(unchanged).toHaveLength(1);
      expect(unchanged[0].status).toBe(status);
      expect(await db.select().from(employeeAccessRights)
        .where(eq(employeeAccessRights.employeeId, recipient.id))).toHaveLength(1);

      if (status === "active") {
        const extended = await request(approverId, `/api/employees/${recipient.id}/access-rights/${existing.id}/extend`, "POST", {
          days: 30,
          businessJustification: "Continue the approved time-bound assignment",
        });
        expect(extended.response.status, JSON.stringify(extended.data)).toBe(200);
        expect(extended.data.id).toBe(existing.id);
        const renewalEvents = await db.select().from(employeeAccessGovernanceEvents)
          .where(eq(employeeAccessGovernanceEvents.accessRightId, existing.id));
        expect(renewalEvents.find(event => event.eventType === "Renewed")).toBeTruthy();
        expect(await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.employeeId, recipient.id)))
          .toHaveLength(1);
      }

      const otherTier = await request(requesterId, "/api/access-governance/requests", "POST", {
        employeeIds: [recipient.id],
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeTier: "read_only",
        grantType: "permanent",
        startDate: "2026-12-09",
        businessJustification: "A different entitlement tier is a distinct grant",
      });
      expect(otherTier.response.status, JSON.stringify(otherTier.data)).toBe(201);

      if (status === "pending_approval") {
        const otherTarget = await request(requesterId, "/api/access-governance/requests", "POST", {
          employeeIds: [recipient.id],
          catalogSource: "server",
          catalogItemId: serverId,
          privilegeTier: "standard_user",
          grantType: "permanent",
          startDate: "2026-12-09",
          businessJustification: "The same tier on a different target is allowed",
        });
        expect(otherTarget.response.status, JSON.stringify(otherTarget.data)).toBe(201);
      }
    }
  });

  it("matches legacy grants by target name when their catalog identity is unavailable", async () => {
    const [recipient] = await db.insert(employees).values({
      firstName: "Legacy",
      lastName: "Grant",
      position: "Analyst",
      status: "active",
    }).returning();
    await db.insert(employeeAccessRights).values({
      employeeId: recipient.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "legacy",
      catalogItemId: null,
      privilegeLevel: " STANDARD_USER ",
      businessJustification: "Historical grant with no CMDB identity",
      status: "active",
    });

    const duplicate = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [recipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "standard_user",
      grantType: "permanent",
      startDate: "2026-12-09",
      businessJustification: "The matching historical grant must block duplication",
    });
    expect(duplicate.response.status, JSON.stringify(duplicate.data)).toBe(409);
  });

  it("serializes simultaneous duplicate submissions for one employee", async () => {
    const [recipient] = await db.insert(employees).values({
      firstName: "Concurrent",
      lastName: "Requester",
      position: "Analyst",
      status: "active",
    }).returning();
    const body = {
      employeeIds: [recipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "read_only",
      grantType: "permanent",
      startDate: "2026-12-09",
      businessJustification: "Concurrent duplicate submissions must serialize safely",
    };
    const results = await Promise.all([
      request(requesterId, "/api/access-governance/requests", "POST", body),
      request(approverId, "/api/access-governance/requests", "POST", body),
    ]);
    expect(results.map(result => result.response.status).sort()).toEqual([201, 409]);
    const saved = await db.select().from(employeeAccessRights)
      .where(eq(employeeAccessRights.employeeId, recipient.id));
    expect(saved).toHaveLength(1);
  });

  it("rechecks duplicates at approval and leaves the request unchanged on conflict", async () => {
    const [recipient] = await db.insert(employees).values({
      firstName: "Approval",
      lastName: "Recheck",
      position: "Analyst",
      status: "active",
    }).returning();
    const created = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [recipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "standard_user",
      grantType: "permanent",
      startDate: "2026-12-09",
      businessJustification: "Approval must recheck for intervening grants",
    });
    expect(created.response.status, JSON.stringify(created.data)).toBe(201);
    const currentId = created.data.records[0].id;
    const [intervening] = await db.insert(employeeAccessRights).values({
      employeeId: recipient.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "standard_user",
      businessJustification: "An intervening grant created after the request",
      status: "active",
    }).returning();

    const approval = await request(approverId, `/api/access-governance/${currentId}/approve`, "POST", {
      reason: "Approval must not create duplicate access",
    });
    expect(approval.response.status).toBe(409);
    expect(approval.data.message).toMatch(/already exists or is awaiting approval/i);
    const [unchanged] = await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, currentId));
    expect(unchanged.status).toBe("pending_approval");
    expect(unchanged.approvedAt).toBeNull();
    expect(await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, intervening.id))).toHaveLength(1);
    const events = await db.select().from(employeeAccessGovernanceEvents)
      .where(eq(employeeAccessGovernanceEvents.accessRightId, currentId));
    expect(events.some(event => event.eventType === "Approved")).toBe(false);
  });

  it("rechecks duplicates at fulfillment and does not record provisioning evidence on conflict", async () => {
    const [recipient] = await db.insert(employees).values({
      firstName: "Fulfillment",
      lastName: "Recheck",
      position: "Analyst",
      status: "active",
    }).returning();
    const created = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [recipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "read_only",
      grantType: "permanent",
      startDate: "2026-12-09",
      businessJustification: "Fulfillment must recheck for intervening grants",
    });
    expect(created.response.status, JSON.stringify(created.data)).toBe(201);
    const currentId = created.data.records[0].id;
    const approval = await request(approverId, `/api/access-governance/${currentId}/approve`, "POST", {
      reason: "Separate approver confirms the documented request",
    });
    expect(approval.response.status, JSON.stringify(approval.data)).toBe(200);
    await db.insert(employeeAccessRights).values({
      employeeId: recipient.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "read_only",
      businessJustification: "An intervening grant created before fulfillment",
      status: "active",
    });

    const provisioning = await request(provisionerId, `/api/access-governance/${currentId}/provision`, "POST", {
      evidence: "Provisioning must be blocked by the duplicate",
    });
    expect(provisioning.response.status).toBe(409);
    expect(provisioning.data.message).toMatch(/already exists or is awaiting approval/i);
    const [unchanged] = await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, currentId));
    expect(unchanged.status).toBe("pending_provisioning");
    expect(unchanged.provisionedAt).toBeNull();
    const events = await db.select().from(employeeAccessGovernanceEvents)
      .where(eq(employeeAccessGovernanceEvents.accessRightId, currentId));
    expect(events.some(event => event.eventType === "Provisioned")).toBe(false);
  });

  it("blocks extending an expired grant when a pending or active replacement grant exists", async () => {
    for (const replacementStatus of ["pending_approval", "pending_provisioning", "active"] as const) {
      const recipient = await createActiveEmployee("Expired", `Extend-${replacementStatus}`);
      const [expiredGrant] = await db.insert(employeeAccessRights).values({
        employeeId: recipient.id,
        applicationName: `${prefix} application`,
        accessType: "application",
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeLevel: "standard_user",
        businessJustification: "Earlier time-bound grant that expired",
        grantDate: "2025-01-01",
        expiresAt: "2025-06-01",
        grantType: "time_bound",
        status: "expired",
      }).returning();
      await db.insert(employeeAccessRights).values({
        employeeId: recipient.id,
        applicationName: `${prefix} application`,
        accessType: "application",
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeLevel: "standard_user",
        businessJustification: "Replacement grant created after expiry",
        grantDate: "2026-12-01",
        grantType: "permanent",
        status: replacementStatus,
      });

      const extended = await request(approverId, `/api/employees/${recipient.id}/access-rights/${expiredGrant.id}/extend`, "POST", {
        days: 60,
        businessJustification: "Attempt to reactivate expired grant alongside replacement",
      });
      expect(extended.response.status, JSON.stringify(extended.data)).toBe(409);
      expect(extended.data.message).toMatch(/already exists or is awaiting approval/i);
      const [unchanged] = await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, expiredGrant.id));
      expect(unchanged.status).toBe("expired");
      expect(unchanged.expiresAt).toBe("2025-06-01");
      const events = await db.select().from(employeeAccessGovernanceEvents)
        .where(eq(employeeAccessGovernanceEvents.accessRightId, expiredGrant.id));
      expect(events.some(event => event.eventType === "Renewed")).toBe(false);
    }

    const legacyRecipient = await createActiveEmployee("Legacy", "Expired-Extend");
    const [expiredLegacy] = await db.insert(employeeAccessRights).values({
      employeeId: legacyRecipient.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "legacy",
      catalogItemId: null,
      privilegeLevel: "standard_user",
      businessJustification: "Legacy grant that expired before CMDB catalog onboarding",
      grantDate: "2025-01-01",
      expiresAt: "2025-06-01",
      grantType: "time_bound",
      status: "expired",
    }).returning();
    await db.insert(employeeAccessRights).values({
      employeeId: legacyRecipient.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "standard_user",
      businessJustification: "Newer CMDB catalog grant replacing legacy access",
      grantDate: "2026-12-01",
      grantType: "permanent",
      status: "active",
    });

    const extendedLegacy = await request(approverId, `/api/employees/${legacyRecipient.id}/access-rights/${expiredLegacy.id}/extend`, "POST", {
      days: 60,
      businessJustification: "Attempt to reactivate expired legacy grant alongside catalog grant",
    });
    expect(extendedLegacy.response.status, JSON.stringify(extendedLegacy.data)).toBe(409);
    const [unchangedLegacy] = await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, expiredLegacy.id));
    expect(unchangedLegacy.status).toBe("expired");
  });

  it("bulk-certifies and revokes eligible grants, flags movers, and resolves fresh delegated reviewers", async () => {
    const [lockedEmployee] = await db.insert(employees).values({
      firstName: "Mover",
      lastName: "Employee",
      position: "Analyst",
      department: `${prefix}-old-department`,
      status: "active",
    }).returning();
    const [secondEmployee] = await db.insert(employees).values({
      firstName: "Bulk",
      lastName: "Recipient",
      position: "Engineer",
      department: `${prefix}-engineering`,
      status: "active",
    }).returning();
    const [bulkApplication] = await db.insert(cmdbApplications).values({
      name: `${prefix} bulk application`,
      category: "business",
      hostingType: "saas",
      criticalityRating: "P2",
      businessOwner: lockedEmployee.id,
      technicalOwner: ownerEmployeeId,
      accessReviewCadence: "annual",
    }).returning();
    const makeGrant = (employee: string, applicationName: string, status = "active") => ({
      employeeId: employee,
      applicationName,
      privilegeLevel: "standard_user",
      businessJustification: "Integration test access grant",
      grantDate: "2026-12-01",
      status,
      grantType: "permanent",
      catalogSource: "application",
      catalogItemId: bulkApplication.id,
    });
    const [lockedGrant, eligibleGrant, pendingGrant] = await db.insert(employeeAccessRights).values([
      makeGrant(lockedEmployee.id, `${prefix} locked grant`),
      makeGrant(secondEmployee.id, `${prefix} eligible grant`),
      makeGrant(lockedEmployee.id, `${prefix} pending grant`, "pending_provisioning"),
    ]).returning();
    const [offboardingCase] = await db.insert(employeeOffboardingCases).values({
      employeeId: lockedEmployee.id,
      startedBy: adminId,
      reason: "Verify bulk review lock behavior",
    }).returning();

    const bulkCertified = await request(adminId, "/api/access-grants/bulk-certify", "POST", {
      accessRightIds: [lockedGrant.id, eligibleGrant.id, pendingGrant.id],
      reason: "Quarterly bulk review completed",
    }, "system_admin");
    expect(bulkCertified.response.status, JSON.stringify(bulkCertified.data)).toBe(200);
    expect(bulkCertified.data.completed).toEqual([eligibleGrant.id]);
    expect(bulkCertified.data.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: lockedGrant.id, reason: "Employee offboarding is in progress" }),
      expect.objectContaining({ id: pendingGrant.id, reason: "Grant is not active" }),
    ]));
    const bulkCertEvents = await db.select().from(employeeAccessGovernanceEvents)
      .where(eq(employeeAccessGovernanceEvents.accessRightId, eligibleGrant.id));
    expect(bulkCertEvents.filter(event => event.eventType === "Certified")).toHaveLength(1);

    const bulkRevoked = await request(adminId, "/api/access-grants/bulk-revoke", "POST", {
      accessRightIds: [eligibleGrant.id, pendingGrant.id],
      reason: "Bulk revocation test",
    }, "system_admin");
    expect(bulkRevoked.response.status, JSON.stringify(bulkRevoked.data)).toBe(200);
    expect(bulkRevoked.data.completed).toEqual([eligibleGrant.id]);
    expect(bulkRevoked.data.skipped).toEqual([expect.objectContaining({ id: pendingGrant.id, reason: "Grant is not active" })]);
    await db.update(employeeOffboardingCases).set({ status: "completed", completedAt: new Date(), completedBy: adminId })
      .where(eq(employeeOffboardingCases.id, offboardingCase.id));

    const moved = await request(adminId, `/api/employees/${lockedEmployee.id}`, "PUT", {
      department: `${prefix}-new-department`,
      position: "Senior Analyst",
    }, "system_admin");
    expect(moved.response.status, JSON.stringify(moved.data)).toBe(200);
    expect(moved.data.accessReview).toMatchObject({
      flaggedGrantCount: 1,
      reason: "role_or_department_changed",
      changedFields: ["department", "position"],
    });
    const reviewRecords = await request(auditorId, "/api/access-governance?reviewView=true");
    const moverGrant = reviewRecords.data.records.find((record: any) => record.id === lockedGrant.id);
    expect(moverGrant).toMatchObject({ status: "active", reviewDue: true, reviewDueReason: "role_or_department_changed" });

    await db.update(cmdbApplications).set({
      businessOwner: employeeId,
      technicalOwner: null,
      additionalTechnicalOwnerIds: [],
      backupReviewerEmployeeIds: [ownerEmployeeId],
    }).where(eq(cmdbApplications.id, bulkApplication.id));
    const reviewerUserId = randomUUID();
    const [reviewerRole] = await db.insert(roles).values({
      name: `${prefix}-delegated-reviewer`,
      description: "Integration-only delegated reviewer",
    }).returning();
    const [viewPermission] = await db.select().from(permissionTable).where(eq(permissionTable.name, "access_governance_view"));
    await db.insert(rolePermissions).values({ roleId: reviewerRole.id, permissionId: viewPermission.id });
    await db.insert(users).values({
      id: reviewerUserId,
      username: `${prefix}-delegated-reviewer`,
      email: `${prefix}-delegated-reviewer@example.test`,
      password: "not-a-login-credential",
      firstName: "Fresh",
      lastName: "Reviewer",
      employeeId: ownerEmployeeId,
    });
    await db.insert(userRoles).values({ userId: reviewerUserId, roleId: reviewerRole.id });
    const freshOwnerCertification = await request(reviewerUserId, `/api/access-governance/${lockedGrant.id}/certify`, "POST", {
      reason: "Delegated reviewer confirmed continuing need",
    }, "access_governance_view");
    expect(freshOwnerCertification.response.status, JSON.stringify(freshOwnerCertification.data)).toBe(200);
    const refreshedGrant = await request(auditorId, "/api/access-governance?reviewView=true");
    expect(refreshedGrant.data.records.find((record: any) => record.id === lockedGrant.id)).toMatchObject({
      reviewDue: false,
      reviewDueReason: null,
      lastCertifiedRole: "Delegated Reviewer",
    });
    const delegatedEvents = await db.select().from(employeeAccessGovernanceEvents)
      .where(eq(employeeAccessGovernanceEvents.accessRightId, lockedGrant.id));
    expect(delegatedEvents.find(event => event.eventType === "Certified")?.payload.certifierEmployeeId).toBe(ownerEmployeeId);
  });

  it("allows a requester or approver to fulfill only when policy permits and audits the exception", async () => {
    const disabled = await setApprovalPolicy({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: false,
    });
    expect(disabled.response.status).toBe(200);
    const approverRecipient = await createActiveEmployee("Approver", "Fulfillment Recipient");
    const requested = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [approverRecipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "read_only",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Self-fulfillment policy test for requester and approver",
    });
    expect(requested.response.status, JSON.stringify(requested.data)).toBe(201);
    const rightId = requested.data.records[0].id;
    const approved = await request(approverId, `/api/access-governance/${rightId}/approve`, "POST", {
      reason: "Approved for fulfillment policy test",
    });
    expect(approved.response.status).toBe(200);

    const policy = await setApprovalPolicy({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: true,
    });
    expect(policy.response.status).toBe(200);
    try {
      const fulfilled = await request(approverId, `/api/access-governance/${rightId}/provision`, "POST", {
        evidence: "Provisioned by the approver under policy",
      });
      expect(fulfilled.response.status, JSON.stringify(fulfilled.data)).toBe(200);
      expect(fulfilled.data.status).toBe("active");

      const events = await request(auditorId, `/api/access-governance/${rightId}/events`);
      const provisionEvent = events.data.find((event: any) => event.eventType === "Provisioned");
      expect(provisionEvent).toMatchObject({
        reason: `${ACCESS_SELF_FULFILLMENT_FLAG}: Provisioned by the approver under policy`,
        payload: {
          selfFulfilledByPolicy: true,
          fulfillmentPolicyFlag: "self_fulfilled_by_policy",
        },
      });
      const listed = await request(auditorId, "/api/access-governance");
      expect(listed.data.records.find((record: any) => record.id === rightId)).toMatchObject({
        selfFulfilledByPolicy: true,
      });
    } finally {
      await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    }

    const requesterRecipient = await createActiveEmployee("Requester", "Fulfillment Recipient");
    const requesterCase = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [requesterRecipient.id],
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeTier: "read_only",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Requester self-fulfillment policy test",
    });
    expect(requesterCase.response.status, JSON.stringify(requesterCase.data)).toBe(201);
    const requesterRightId = requesterCase.data.records[0].id;
    const requesterApproved = await request(approverId, `/api/access-governance/${requesterRightId}/approve`, "POST", {
      reason: "Approved for requester fulfillment test",
    });
    expect(requesterApproved.response.status).toBe(200);
    await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: true });
    try {
      const fulfilled = await request(requesterId, `/api/access-governance/${requesterRightId}/provision`, "POST", {
        evidence: "Provisioned by the requester under policy",
      });
      expect(fulfilled.response.status, JSON.stringify(fulfilled.data)).toBe(200);
      const events = await request(auditorId, `/api/access-governance/${requesterRightId}/events`);
      expect(events.data.find((event: any) => event.eventType === "Provisioned")?.payload)
        .toMatchObject({ selfFulfilledByPolicy: true, fulfillmentPolicyFlag: "self_fulfilled_by_policy" });
    } finally {
      await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    }
  });

  it("flags SoD conflicts and accepts them only with a recorded override reason", async () => {
    const sodEmployee = await createActiveEmployee("SoD", "Override Recipient");
    await db.insert(employeeAccessRights).values({
      employeeId: sodEmployee.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "standard_user",
      businessJustification: "Existing standard access creates an SoD conflict",
      status: "active",
    });
    const conflicts = await request(requesterId, "/api/access-governance/sod-check", "POST", {
      employeeIds: [sodEmployee.id],
      privilegeTier: "admin_privileged",
    });
    expect(conflicts.response.status).toBe(200);
    expect(conflicts.data.conflicts).toHaveLength(1);

    const denied = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [sodEmployee.id],
      catalogSource: "server",
      catalogItemId: serverId,
      privilegeTier: "admin_privileged",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Emergency infrastructure administration",
    });
    expect(denied.response.status).toBe(409);
    expect(denied.data.conflicts).toHaveLength(1);

    const overridden = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [sodEmployee.id],
      catalogSource: "server",
      catalogItemId: serverId,
      privilegeTier: "admin_privileged",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Emergency infrastructure administration",
      sodOverrideReason: "Temporary break-glass access with secondary monitoring",
    });
    expect(overridden.response.status, JSON.stringify(overridden.data)).toBe(201);
    expect(overridden.data.records[0].sodOverrideReason).toBe("Temporary break-glass access with secondary monitoring");
    const audited = await request(auditorId, "/api/access-governance");
    const exportedRecord = audited.data.records.find((record: any) => record.id === overridden.data.records[0].id);
    expect(exportedRecord.sodOverrideReason).toBe("Temporary break-glass access with secondary monitoring");
    expect(exportedRecord.sodConflicts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        existingSystemName: `${prefix} application`,
        existingTier: "standard_user",
        requestedTier: "admin_privileged",
      }),
    ]));
  });

  it("keeps the SoD override requirement when approval is disabled and records auto-approval", async () => {
    const saved = await setApprovalPolicy({ requireAccessApproval: false, allowSelfApproval: false, allowSelfFulfillment: false });
    expect(saved.response.status).toBe(200);
    const sodEmployee = await createActiveEmployee("Auto Approval", "SoD Recipient");
    await db.insert(employeeAccessRights).values({
      employeeId: sodEmployee.id,
      applicationName: `${prefix} application`,
      accessType: "application",
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "standard_user",
      businessJustification: "Existing standard access creates an SoD conflict",
      status: "active",
    });
    try {
      const denied = await request(requesterId, "/api/access-governance/requests", "POST", {
        employeeIds: [sodEmployee.id],
        catalogSource: "server",
        catalogItemId: serverId,
        privilegeTier: "admin_privileged",
        grantType: "permanent",
        startDate: "2026-12-01",
        businessJustification: "Policy-off request still needs documented SoD justification",
      });
      expect(denied.response.status).toBe(409);
      expect(denied.data.conflicts).toHaveLength(1);

      const approved = await request(requesterId, "/api/access-governance/requests", "POST", {
        employeeIds: [sodEmployee.id],
        catalogSource: "server",
        catalogItemId: serverId,
        privilegeTier: "admin_privileged",
        grantType: "permanent",
        startDate: "2026-12-01",
        businessJustification: "Policy-off request with documented SoD justification",
        sodOverrideReason: "Temporary break-glass role with supervisor monitoring",
      });
      expect(approved.response.status, JSON.stringify(approved.data)).toBe(201);
      expect(approved.data.approvalRequired).toBe(false);
      expect(approved.data.records[0]).toMatchObject({
        status: "pending_provisioning",
        approvalReason: ACCESS_AUTO_APPROVAL_NOTE,
        approvedByUserId: null,
      });
      expect(approved.data.records[0].approvedAt).toBeTruthy();
      expect(approved.data.records[0].sodOverrideReason).toBe("Temporary break-glass role with supervisor monitoring");

      const rightId = approved.data.records[0].id;
      const events = await db.select().from(employeeAccessGovernanceEvents)
        .where(eq(employeeAccessGovernanceEvents.accessRightId, rightId));
      expect(events.map(event => event.eventType)).toEqual(expect.arrayContaining(["Requested", "Approved"]));
      expect(events.find(event => event.eventType === "Approved")).toMatchObject({
        actorSnapshot: "System Policy",
        reason: ACCESS_AUTO_APPROVAL_NOTE,
        payload: { approvalPolicyFlag: "auto_approved", status: "pending_provisioning" },
      });
      const listed = await request(auditorId, "/api/access-governance");
      const record = listed.data.records.find((item: any) => item.id === rightId);
      expect(record).toMatchObject({
        approvalPolicyFlag: "auto_approved",
        approvalReason: ACCESS_AUTO_APPROVAL_NOTE,
        status: "pending_provisioning",
      });
    } finally {
      await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    }
  });

  it("allows self-approval only under policy and records the policy flag in grant history", async () => {
    const saved = await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: true, allowSelfFulfillment: false });
    expect(saved.response.status).toBe(200);
    const selfApprovalRecipient = await createActiveEmployee("Self", "Approval Recipient");
    try {
      const requested = await request(requesterId, "/api/access-governance/requests", "POST", {
        employeeIds: [selfApprovalRecipient.id],
        catalogSource: "application",
        catalogItemId: applicationId,
        privilegeTier: "read_only",
        grantType: "permanent",
        startDate: "2026-12-01",
        businessJustification: "Read-only access for project research",
      });
      expect(requested.response.status, JSON.stringify(requested.data)).toBe(201);
      const rightId = requested.data.records[0].id;
      expect(requested.data.records[0].status).toBe("pending_approval");

      const selfApproved = await request(requesterId, `/api/access-governance/${rightId}/approve`, "POST", {
        reason: "I reviewed the access need and supporting ticket",
      });
      expect(selfApproved.response.status, JSON.stringify(selfApproved.data)).toBe(200);
      expect(selfApproved.data.approvalReason).toBe(
        `${ACCESS_SELF_APPROVAL_FLAG}: I reviewed the access need and supporting ticket`,
      );
      const events = await db.select().from(employeeAccessGovernanceEvents)
        .where(eq(employeeAccessGovernanceEvents.accessRightId, rightId));
      expect(events.find(event => event.eventType === "Approved")).toMatchObject({
        eventType: "Approved",
        actorUserId: requesterId,
        reason: selfApproved.data.approvalReason,
        payload: { approvalPolicyFlag: "self_approved" },
      });
      const listed = await request(auditorId, "/api/access-governance");
      const record = listed.data.records.find((item: any) => item.id === rightId);
      expect(record).toMatchObject({
        approvalPolicyFlag: "self_approved",
        approvalReason: `${ACCESS_SELF_APPROVAL_FLAG}: I reviewed the access need and supporting ticket`,
      });
    } finally {
      await setApprovalPolicy({ requireAccessApproval: true, allowSelfApproval: false, allowSelfFulfillment: false });
    }
  });

  it("applies same-target SoD rules only to the matching CMDB target", async () => {
    const [scopedEmployee] = await db.insert(employees).values({
      firstName: "Scope", lastName: "Recipient", position: "Analyst", status: "active",
    }).returning();
    await db.insert(employeeAccessRights).values({
      employeeId: scopedEmployee.id,
      applicationName: `${prefix} application`,
      catalogSource: "application",
      catalogItemId: applicationId,
      privilegeLevel: "power_user_approver",
      businessJustification: "Existing application approval access",
      status: "active",
    });
    const createdRule = await request(requesterId, "/api/access-governance/sod-rules", "POST", {
      tierA: "read_only",
      tierB: "power_user_approver",
      scope: "same_target",
      description: "Separate read-only and approver duties on the same target",
    });
    expect(createdRule.response.status, JSON.stringify(createdRule.data)).toBe(201);
    expect(createdRule.data.scope).toBe("same_target");

    const sameTarget = await request(requesterId, "/api/access-governance/sod-check", "POST", {
      employeeIds: [scopedEmployee.id],
      privilegeTier: "read_only",
      catalogSource: "application",
      catalogItemId: applicationId,
    });
    expect(sameTarget.data.conflicts).toHaveLength(1);
    expect(sameTarget.data.conflicts[0].ruleScope).toBe("same_target");

    const otherTarget = await request(requesterId, "/api/access-governance/sod-check", "POST", {
      employeeIds: [scopedEmployee.id],
      privilegeTier: "read_only",
      catalogSource: "server",
      catalogItemId: serverId,
    });
    expect(otherTarget.data.conflicts).toHaveLength(0);

    const otherTargetRequest = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [scopedEmployee.id],
      catalogSource: "server",
      catalogItemId: serverId,
      privilegeTier: "read_only",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Read-only server access under target-scoped rules",
    });
    expect(otherTargetRequest.response.status, JSON.stringify(otherTargetRequest.data)).toBe(201);
  });

  it("preserves existing access table rows while new lifecycle fields use safe defaults", async () => {
    const [legacy] = await db.insert(employeeAccessRights).values({
      employeeId,
      applicationName: `${prefix} legacy application`,
      privilegeLevel: "Viewer",
      businessJustification: "Existing historical access record",
    }).returning();
    expect(legacy.status).toBe("active");
    expect(legacy.grantType).toBe("permanent");
    expect(legacy.requestedAt).toBeNull();
    expect((await db.select().from(employeeAccessRights).where(eq(employeeAccessRights.id, legacy.id))).length).toBe(1);
    const legacyReview = await request(auditorId, `/api/access-governance?search=${encodeURIComponent(`${prefix} legacy application`)}`);
    expect(legacyReview.response.status, JSON.stringify(legacyReview.data)).toBe(200);
    expect(legacyReview.data.records.find((record: any) => record.id === legacy.id)).toMatchObject({
      reviewCadence: "quarterly",
    });
    expect(legacyReview.data.records.find((record: any) => record.id === legacy.id).nextReviewAt).toBeTruthy();
  });

  it("keeps expired access on an offboarded employee's checklist until an IT agent confirms revocation", async () => {
    const [offboarded] = await db.insert(employees).values({
      firstName: "Offboarded", lastName: "Recipient", position: "Analyst", status: "inactive",
    }).returning();
    const [expired] = await db.insert(employeeAccessRights).values({
      employeeId: offboarded.id, applicationName: "External system access", privilegeLevel: "standard_user",
      businessJustification: "Existing access pending removal", status: "expired", expiresAt: "2020-01-01",
    }).returning();
    const checklist = await request(provisionerId, "/api/access-governance/revocation-checklist");
    expect(checklist.response.status, JSON.stringify(checklist.data)).toBe(200);
    expect(checklist.data.find((row: any) => row.employeeId === offboarded.id)?.openAccessRights.map((right: any) => right.id)).toContain(expired.id);
    const revoked = await request(provisionerId, `/api/employees/${offboarded.id}/access-rights/${expired.id}/revoke`, "POST", { reason: "Removed the external account and confirmed removal" });
    expect(revoked.response.status, JSON.stringify(revoked.data)).toBe(200);
    const after = await request(provisionerId, "/api/access-governance/revocation-checklist");
    expect(after.data.some((row: any) => row.employeeId === offboarded.id)).toBe(false);
  });
});
