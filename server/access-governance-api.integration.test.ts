// @vitest-environment node
import express, { type RequestHandler } from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  cmdbApplications,
  dropdownOptions,
  employeeAccessGovernanceEvents,
  employeeAccessRights,
  employeeAccessSodRules,
  employees,
  servers,
  userRoles,
  users,
} from "@shared/schema";
import { getStandardRoleKey } from "@shared/role-catalog";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const integrationEnabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
const auth: RequestHandler = async (req, res, next) => {
  const id = req.get("x-test-user");
  if (!id) return void res.status(401).json({ message: "Authentication required" });
  const storedPermissions = await (await import("./storage")).storage.getUserPermissions(id);
  const allowed = (req.get("x-test-permissions") ?? "").split(",").filter(Boolean);
  req.user = { id, username: id, permissions: storedPermissions.filter(permission => allowed.includes(permission)) } as any;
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
  let applicationId: string;
  let serverId: string;

  const request = async (actorId: string, path: string, method = "GET", body?: unknown, allowedPermissions = permissions) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "x-test-user": actorId,
        "x-test-permissions": allowedPermissions,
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
    ]);
    const [employee] = await db.insert(employees).values({
      firstName: "Grant",
      lastName: "Recipient",
      position: "Analyst",
      department: `${prefix}-department`,
      status: "active",
    }).returning();
    employeeId = employee.id;
    const [application] = await db.insert(cmdbApplications).values({
      name: `${prefix} application`,
      category: "business",
      hostingType: "saas",
      criticalityRating: "P1",
    }).returning();
    applicationId = application.id;
    const [serverRow] = await db.insert(servers).values({
      hostname: `${prefix}-server`,
      osPlatform: "linux",
      environment: "production",
      status: "online",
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

  it("keeps requests inactive through approval and activates only after evidence is recorded", async () => {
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

    const provisioned = await request(provisionerId, `/api/access-governance/${rightId}/provision`, "POST", {
      evidence: "Provisioned in the application and ticket CHG-ACCESS-42",
    });
    expect(provisioned.response.status, JSON.stringify(provisioned.data)).toBe(200);
    expect(provisioned.data.status).toBe("active");
    expect(provisioned.data.provisionedByUserId).toBe(provisionerId);
    expect(provisioned.data.provisioningEvidence).toContain("CHG-ACCESS-42");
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
    expect(certifiedRecord).toMatchObject({ lastCertifiedBy: auditorId });
    expect(certifiedRecord.lastCertifiedAt).toBeTruthy();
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
  });

  it("flags SoD conflicts and accepts them only with a recorded override reason", async () => {
    const conflicts = await request(requesterId, "/api/access-governance/sod-check", "POST", {
      employeeIds: [employeeId],
      privilegeTier: "admin_privileged",
    });
    expect(conflicts.response.status).toBe(200);
    expect(conflicts.data.conflicts).toHaveLength(1);

    const denied = await request(requesterId, "/api/access-governance/requests", "POST", {
      employeeIds: [employeeId],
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
      employeeIds: [employeeId],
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
