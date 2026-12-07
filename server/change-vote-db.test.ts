// @vitest-environment node
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import 
{
 randomUUID 
}
 from "node:crypto"
;

import type 
{
 Server 
}
 from "node:http"
;

import express from "express"
;

import 
{
 Pool 
}
 from "pg"
;

import 
{
 afterAll, beforeAll, beforeEach, describe, expect, it, vi 
}
 from "vitest"
;

import 
{
 and, eq, inArray
}
 from "drizzle-orm"
;

import 
{
  applicationServerLinks, assetRelationships, assets, auditLogs, changeApprovals, changeAssetLinks, changeCiLinks, changeEnvironmentStages, changes, cmdbApplications, projectTasks, projectTeamMembers, projects, risks, roles, servers, userRoles, users
}
 from "@shared/schema"
;
import { getStandardRoleKey } from "@shared/role-catalog";

import 
{
 initializeTestSchema 
}
 from "./test-database"
;


const testDatabaseUrl = process.env.VITEST_TEST_DATABASE_URL
;

const authTestState = vi.hoisted(() => ({
  permissionMiddleware: null as null | ((permission: string) => any),
}));

const databaseIntegrationEnabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" &&
  process.env.VITEST_NATIVE_PG === "1" &&
  Boolean(testDatabaseUrl)
;


vi.mock("./auth", () => (
{

  setupAuth: (app: express.Express) => 
{

    app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => 
{

      const userId = req.header("x-test-user")
;

      req.isAuthenticated = () => !!userId
;

      if (userId) req.user = { id: userId } as express.Request["user"];

      next()
;

    
}
)
;

  
}
,
  requireAuth: (req: express.Request, res: express.Response, next: express.NextFunction) =>
    req.isAuthenticated() ? next() : res.sendStatus(401),
  requirePermission: (permission: string) => (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const realMiddleware = authTestState.permissionMiddleware;
    return realMiddleware ? realMiddleware(permission)(req, res, next) : next();
  },
  requireAnyPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  hashPassword: vi.fn(),
}
))
;


describe.skipIf(!databaseIntegrationEnabled)("concurrent CAB votes (PostgreSQL and HTTP)", () => 
{

  const schema = `test_cab_vote_${randomUUID().replace(/-/g, "")}`
;

  const originalUrl = testDatabaseUrl
;

  let setupPool: Pool
;

  let appPool: Pool
;

  let server: Server
;

  let baseUrl: string
;

  let storage: typeof import("./storage").storage
;

  let db: typeof import("./db").db
;


  beforeAll(async () => 
{

    if (!originalUrl) throw new Error("VITEST_TEST_DATABASE_URL is required for the CAB concurrency test")
;

    setupPool = new Pool(
{
 connectionString: originalUrl 
}
)
;

    const setupClient = await setupPool.connect()
;

    try 
{

      await initializeTestSchema(setupClient, schema)
;

    
}
 finally 
{

      setupClient.release()
;

    
}


    const url = new URL(originalUrl)
;

    url.searchParams.set("options", `-c search_path=${schema}`)
;

    process.env.DATABASE_URL = url.toString()
;

    (
{
 db, pool: appPool 
}
 = await import("./db"))
;

    (
{
 storage 
}
 = await import("./storage"))
;

    vi.spyOn(storage, "getModuleSetting").mockResolvedValue(undefined)
;


    const app = express()
;

    app.set("trust proxy", 1)
;

    app.use(express.json())
;

    server = await (await import("./routes")).registerRoutes(app)
;

    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
;

    const address = server.address()
;

    if (!address || typeof address === "string") throw new Error("Expected a TCP listener")
;

    baseUrl = `http://127.0.0.1:${address.port}`
;

  
}
, 60_000)
;


  it("allocates unique change numbers concurrently and does not reuse a number after deletion", async () => {
    const concurrentChanges = await Promise.all(Array.from({ length: 12 }, (_, index) =>
      storage.createChange({
        ...{ changeNumber: "CHG-CALLER-SUPPLIED" },
        title: `Concurrent sequence allocation ${index + 1}`,
      }),
    ));
    const changeNumbers = concurrentChanges.map(change => change.changeNumber);
    const numericSuffixes = changeNumbers.map(changeNumber => Number(changeNumber.slice("CHG-".length)));

    expect(new Set(changeNumbers).size).toBe(concurrentChanges.length);
    expect(changeNumbers).not.toContain("CHG-CALLER-SUPPLIED");
    expect(numericSuffixes.every(Number.isSafeInteger)).toBe(true);

    const highestChange = concurrentChanges.reduce((highest, current) =>
      current.changeNumber > highest.changeNumber ? current : highest,
    );
    await db.delete(changes).where(eq(changes.id, highestChange.id));

    const afterDeletion = await storage.createChange({ title: "Change created after a numbered change was deleted" });
    expect(afterDeletion.changeNumber).not.toBe(highestChange.changeNumber);
    expect(Number(afterDeletion.changeNumber.slice("CHG-".length))).toBeGreaterThan(Math.max(...numericSuffixes));
  });

  it("initializes change numbering above historical numbers and never rewinds on migration reruns", async () => {
    const legacyId = randomUUID();
    await db.insert(changes).values([
      { id: legacyId, title: "Historical numbered change", changeNumber: "CHG-999999" },
      { title: "Historical custom reference", changeNumber: `LEGACY-${randomUUID()}` },
    ]);
    const migration = await readFile("migrations/onprem/20270105_change_number_sequence.sql", "utf8")
      + await readFile("migrations/onprem/20270106_change_number_sequence_alignment.sql", "utf8");
    const applyMigration = async () => {
      const client = await appPool.connect();
      try {
        await client.query("BEGIN");
        await client.query(migration);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };

    await applyMigration();
    const first = await storage.createChange({ title: "First change after legacy number migration" });
    expect(first.changeNumber).toBe("CHG-1000000");
    await db.delete(changes).where(inArray(changes.id, [legacyId, first.id]));
    await applyMigration();
    const second = await storage.createChange({ title: "Change after migration rerun and deletion" });
    expect(second.changeNumber).toBe("CHG-1000001");
  });


  it("counts active CAB assignments with a null decision in report pending totals", async () => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const baselineSummary = await storage.getChangeReportSummary(new Date(0));

    await db.insert(users).values({
      id: approverId,
      username: `null-decision-${approverId}`,
      password: "test-only",
      firstName: "Unresolved",
      lastName: "Approver",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Report unresolved CAB assignment",
      status: "submitted",
      cabRequired: true,
      cabReviewVersion: 1,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "Unresolved Approver",
      decision: null,
      reviewVersion: 1,
    });

    const [reportPage, reportSummary] = await Promise.all([
      storage.getChangeReportPage({ page: 1, pageSize: 20, changeIds: [changeId] }),
      storage.getChangeReportSummary(new Date(0)),
    ]);
    const [change] = reportPage.changes;

    expect(change).toMatchObject({ activeApprovalCount: 1, pendingCount: 1 });
    expect(reportSummary.pendingApprovals - baselineSummary.pendingApprovals).toBe(change.pendingCount);
  });

  it("marks only CAB decisions recorded strictly after implementation start in the change list", async () => {
    const start = new Date("2026-10-15T12:00:00.000Z");
    const fixtures = [
      { id: randomUUID(), decisionAt: new Date(start.getTime() - 1), expected: false },
      { id: randomUUID(), decisionAt: new Date(start.getTime()), expected: false },
      { id: randomUUID(), decisionAt: new Date(start.getTime() + 1), expected: true },
    ];
    const userId = randomUUID();
    const changeIds = fixtures.map(fixture => fixture.id);
    await db.insert(changes).values(fixtures.map((fixture, index) => ({
      id: fixture.id,
      changeNumber: `TEST-LATE-CAB-${randomUUID()}`,
      title: `Late CAB decision boundary ${index}`,
      status: "in_progress",
      actualStart: start,
    })));
    await db.insert(changeApprovals).values(fixtures.map(fixture => ({
      id: randomUUID(),
      changeId: fixture.id,
      originalApproverId: `former-approver-${fixture.id}`,
      approverLabel: "Boundary Test Approver",
      decision: "approved",
      decidedAt: fixture.decisionAt,
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_view_all"]);
    try {
      const response = await fetch(`${baseUrl}/api/changes?page=1&pageSize=100`, {
        headers: { "x-test-user": userId },
      });
      const page = await response.json();
      expect(response.status, JSON.stringify(page)).toBe(200);
      const listRows = new Map(page.changes
        .filter((row: { id: string }) => changeIds.includes(row.id))
        .map((row: { id: string; hasLateCabDecision: boolean }) => [row.id, row.hasLateCabDecision]));

      for (const fixture of fixtures) {
        expect(listRows.get(fixture.id)).toBe(fixture.expected);
      }
    } finally {
      permissionSpy.mockRestore();
    }
  });

  it("records manager follow-up for late CAB decisions without changing the vote or change status", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const lateApprovalId = randomUUID();
    const onTimeApprovalId = randomUUID();
    const actualStart = new Date("2026-10-15T12:00:00.000Z");
    const lateDecisionAt = new Date(actualStart.getTime() + 60_000);
    await db.insert(users).values([
      { id: managerId, username: `follow-up-manager-${managerId}`, password: "test-only", firstName: "Casey", lastName: "Manager" },
      { id: approverId, username: `follow-up-approver-${approverId}`, password: "test-only", firstName: "Riley", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-LATE-FOLLOW-UP-${randomUUID()}`,
      title: "Late CAB decision follow-up",
      status: "in_progress",
      actualStart,
    });
    await db.insert(changeApprovals).values([
      {
        id: lateApprovalId,
        changeId,
        approverId,
        originalApproverId: approverId,
        approverLabel: "Riley Approver",
        decision: "approved",
        decidedAt: lateDecisionAt,
      },
      {
        id: onTimeApprovalId,
        changeId,
        approverId,
        originalApproverId: approverId,
        approverLabel: "Riley Approver",
        decision: "rejected",
        decidedAt: new Date(actualStart.getTime() - 60_000),
      },
    ]);

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockImplementation(async userId =>
      userId === managerId ? ["change_manage"] : [],
    );
    const postNote = async (approvalId: string, userId: string, note: string) => {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}/follow-ups`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ note }),
      });
      return { status: response.status, body: await response.json() };
    };
    try {
      const onTimeResponse = await postNote(onTimeApprovalId, managerId, "Reviewed this decision");
      expect(onTimeResponse.status).toBe(409);
      const unauthorizedResponse = await postNote(lateApprovalId, approverId, "Reviewed this decision");
      expect(unauthorizedResponse.status).toBe(403);

      const before = await storage.getChange(changeId);
      const saveResponse = await postNote(lateApprovalId, managerId, "Reviewed and retained the approved decision.");
      expect(saveResponse.status).toBe(201);
      expect(saveResponse.body).toMatchObject({
        approvalId: lateApprovalId,
        approverLabel: "Riley Approver",
        decision: "approved",
        managerLabel: "Casey Manager",
        note: "Reviewed and retained the approved decision.",
      });

      const after = await storage.getChange(changeId);
      expect(after).toMatchObject({
        status: before?.status,
        actualStart: before?.actualStart,
        approvals: expect.arrayContaining([
          expect.objectContaining({ id: lateApprovalId, decision: "approved", decidedAt: lateDecisionAt }),
        ]),
      });
      const detailResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        headers: { "x-test-user": managerId },
      });
      const detail = await detailResponse.json();
      expect(detailResponse.status).toBe(200);
      expect(detail.lateCabFollowUps).toEqual([
        expect.objectContaining({
          id: saveResponse.body.id,
          approvalId: lateApprovalId,
          approverLabel: "Riley Approver",
          decision: "approved",
          managerLabel: "Casey Manager",
          note: "Reviewed and retained the approved decision.",
        }),
      ]);
    } finally {
      permissionSpy.mockRestore();
    }
  });

  it("reloads saved targets and keeps relationship exposure identical in review, tracker, risk and report responses", async () => {
    const userId = randomUUID();
    const applicationId = randomUUID();
    const hostedApplicationId = randomUUID();
    const serverId = randomUUID();
    const hostingServerId = randomUUID();
    const assetId = randomUUID();
    const relatedAssetId = randomUUID();
    await db.insert(users).values({ id: userId, username: `impact-${userId}`, password: "test-only", firstName: "Impact", lastName: "Reviewer" });
    await db.insert(cmdbApplications).values([
      { id: applicationId, name: "Impact Payroll", category: "internal", hostingType: "on_premise" },
      { id: hostedApplicationId, name: "Impact Reporting", category: "internal", hostingType: "on_premise" },
    ]);
    await db.insert(servers).values([
      { id: serverId, hostname: "impact-direct-server", osPlatform: "linux", environment: "production" },
      { id: hostingServerId, hostname: "impact-hosting-server", osPlatform: "linux", environment: "production" },
    ]);
    await db.insert(applicationServerLinks).values([
      { applicationId, serverId: hostingServerId },
      { applicationId: hostedApplicationId, serverId },
    ]);
    await db.insert(assets).values([
      { id: assetId, name: "Impact Router", assetTag: "IMP-01", type: "network" },
      { id: relatedAssetId, name: "Impact Switch", assetTag: "IMP-02", type: "network" },
    ]);
    await db.insert(assetRelationships).values({
      parentAssetId: relatedAssetId, childAssetId: assetId, relationshipType: "connected-to",
    });
    const permissions = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["system_admin", "change_manage", "risk_manage", "reports_view"]);
    const disabledModules = new Set<string>();
    const moduleSettings = vi.spyOn(storage, "getModuleSetting").mockImplementation(async moduleKey =>
      disabledModules.has(moduleKey) ? { moduleKey, enabled: false } as any : undefined,
    );
    const request = async (path: string, method = "GET", body?: unknown) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method, headers: { "content-type": "application/json", "x-test-user": userId },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = await response.json();
      expect(response.status, `${method} ${path}: ${JSON.stringify(result)}`).toBe(method === "POST" ? 201 : 200);
      return result;
    };
    try {
      const targets = { targetApplicationIds: [applicationId], targetServerIds: [serverId], targetAssetIds: [assetId] };
      const saved = await request("/api/changes", "POST", {
        title: "Relationship impact regression", type: "standard", risk: "low", ...targets,
      });
      const check = async () => {
        const detail = await request(`/api/changes/${saved.id}`);
        expect(detail.impactAnalysis).toMatchObject({
          selectedApplicationIds: [applicationId], selectedServerIds: [serverId], selectedAssetIds: [assetId],
        });
        expect(detail.impactAnalysis.applications).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: hostedApplicationId, affectedThrough: ["Hosted on target server impact-direct-server"] }),
        ]));
        expect(detail.impactAnalysis.servers).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: hostingServerId, affectedThrough: ["Hosts target application Impact Payroll"] }),
        ]));
        expect(detail.impactAnalysis.assets).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: relatedAssetId, affectedThrough: ["connected-to relationship with Impact Router"] }),
        ]));
        const expected = {
          services: detail.impactAnalysis.applications.map((row: any) => row.name).sort(),
          assets: [
            ...detail.impactAnalysis.servers.map((row: any) => row.hostname),
            ...detail.impactAnalysis.assets.map((row: any) => `${row.assetTag} — ${row.name}`),
          ].sort((a, b) => a.localeCompare(b)),
        };
        for (const path of ["/api/changes?page=1&pageSize=100", "/api/reports/changes?page=1&pageSize=100"]) {
          const page = await request(path);
          expect(page.changes.find((row: any) => row.id === saved.id)?.impactSummary).toEqual(expected);
        }
        const riskRows = await request("/api/risks");
        const linkedRisk = riskRows.find((row: any) => row.changeId === saved.id);
        expect(linkedRisk?.change.impactSummary).toEqual(expected);
        const riskDetail = await request(`/api/risks/${linkedRisk.id}`);
        expect(riskDetail.change.impactSummary).toEqual(expected);
      };
      await db.insert(risks).values({
        title: "Linked exposure", category: "Service Delivery & ITSM", changeId: saved.id,
        likelihood: 2, impact: 3,
      });
      let persistedCiLinks: unknown[] = [];
      let persistedAssetLinks: unknown[] = [];
      const assertLinksPersisted = async () => {
        expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, saved.id))).toEqual(persistedCiLinks);
        expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, saved.id))).toEqual(persistedAssetLinks);
      };
      const assertLinkedChangeSummary = async (expected: { services: string[]; assets: string[] }) => {
        const tracker = await request("/api/changes?page=1&pageSize=100");
        const report = await request("/api/reports/changes?page=1&pageSize=100");
        const riskRows = await request("/api/risks");
        const linkedRisk = riskRows.find((row: any) => row.changeId === saved.id);
        expect(tracker.changes.find((row: any) => row.id === saved.id)?.impactSummary).toEqual(expected);
        expect(report.changes.find((row: any) => row.id === saved.id)?.impactSummary).toEqual(expected);
        expect(linkedRisk?.change.impactSummary).toEqual(expected);
        expect((await request(`/api/risks/${linkedRisk.id}`)).change.impactSummary).toEqual(expected);
      };
      await check();
      await request(`/api/changes/${saved.id}`, "PUT", { title: "Edited impact", ...targets });
      await check();
      persistedCiLinks = await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, saved.id));
      persistedAssetLinks = await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, saved.id));
      await db.update(cmdbApplications).set({ name: "Renamed Impact Payroll" }).where(eq(cmdbApplications.id, applicationId));
      await db.update(cmdbApplications).set({ name: "Renamed Impact Reporting" }).where(eq(cmdbApplications.id, hostedApplicationId));
      await db.update(servers).set({ hostname: "renamed-impact-direct-server" }).where(eq(servers.id, serverId));
      await db.update(servers).set({ hostname: "renamed-impact-hosting-server" }).where(eq(servers.id, hostingServerId));
      await db.update(assets).set({ name: "Renamed Impact Router", assetTag: "NEW-IMP-01" }).where(eq(assets.id, assetId));
      await db.update(assets).set({ name: "Renamed Impact Switch", assetTag: "NEW-IMP-02" }).where(eq(assets.id, relatedAssetId));
      const renamedDetail = await request(`/api/changes/${saved.id}`);
      expect(renamedDetail.impactAnalysis.applications.map((application: any) => application.name))
        .toEqual(["Renamed Impact Payroll", "Renamed Impact Reporting"]);
      expect(renamedDetail.impactAnalysis.servers.map((server: any) => server.hostname).sort())
        .toEqual(["renamed-impact-direct-server", "renamed-impact-hosting-server"]);
      expect(renamedDetail.impactAnalysis.assets.map((asset: any) => `${asset.assetTag} — ${asset.name}`).sort())
        .toEqual(["NEW-IMP-01 — Renamed Impact Router", "NEW-IMP-02 — Renamed Impact Switch"]);
      const renamedSummary = {
        services: ["Renamed Impact Payroll", "Renamed Impact Reporting"],
        assets: [
          "NEW-IMP-01 — Renamed Impact Router",
          "NEW-IMP-02 — Renamed Impact Switch",
          "renamed-impact-direct-server",
          "renamed-impact-hosting-server",
        ].sort((a, b) => a.localeCompare(b)),
      };
      await assertLinkedChangeSummary(renamedSummary);
      const exportBatch = await request(`/api/reports/changes?cursorPaging=true&exportChangeIds=${saved.id}`);
      expect(exportBatch.changes.find((row: any) => row.id === saved.id)?.impactSummary).toEqual(renamedSummary);
      const serializedImpact = JSON.stringify({
        reviewer: renamedDetail.impactAnalysis,
        summaries: renamedSummary,
        export: exportBatch.changes[0]?.impactSummary,
      });
      expect(serializedImpact).toContain("Renamed Impact Payroll");
      const currentNames = [
        ...renamedDetail.impactAnalysis.applications.map((application: any) => application.name),
        ...renamedDetail.impactAnalysis.servers.map((server: any) => server.hostname),
        ...renamedDetail.impactAnalysis.assets.map((asset: any) => `${asset.assetTag} — ${asset.name}`),
        ...renamedSummary.services,
        ...renamedSummary.assets,
      ];
      for (const oldName of ["Impact Payroll", "Impact Reporting", "impact-direct-server", "impact-hosting-server", "IMP-01 — Impact Router", "IMP-02 — Impact Switch"]) {
        expect(currentNames).not.toContain(oldName);
      }
      await db.update(cmdbApplications).set({ name: "Impact Payroll" }).where(eq(cmdbApplications.id, applicationId));
      await db.update(cmdbApplications).set({ name: "Impact Reporting" }).where(eq(cmdbApplications.id, hostedApplicationId));
      await db.update(servers).set({ hostname: "impact-direct-server" }).where(eq(servers.id, serverId));
      await db.update(servers).set({ hostname: "impact-hosting-server" }).where(eq(servers.id, hostingServerId));
      await db.update(assets).set({ name: "Impact Router", assetTag: "IMP-01" }).where(eq(assets.id, assetId));
      await db.update(assets).set({ name: "Impact Switch", assetTag: "IMP-02" }).where(eq(assets.id, relatedAssetId));
      await check();
      disabledModules.add("cmdb");
      const cmdbDisabled = await request(`/api/changes/${saved.id}`);
      expect(cmdbDisabled.impactAnalysis).toMatchObject({
        selectedApplicationIds: [], selectedServerIds: [], selectedAssetIds: [assetId],
        applications: [], servers: [],
      });
      expect(cmdbDisabled.impactAnalysis.assets.map((asset: any) => asset.id).sort()).toEqual([assetId, relatedAssetId].sort());
      await assertLinkedChangeSummary({
        services: [],
        assets: ["IMP-01 — Impact Router", "IMP-02 — Impact Switch"],
      });
      await assertLinksPersisted();

      disabledModules.delete("cmdb");
      disabledModules.add("asset_management");
      const assetsDisabled = await request(`/api/changes/${saved.id}`);
      expect(assetsDisabled.impactAnalysis).toMatchObject({
        selectedApplicationIds: [applicationId], selectedServerIds: [serverId], selectedAssetIds: [],
        assets: [],
      });
      expect(assetsDisabled.impactAnalysis.applications.map((application: any) => application.id))
        .toEqual(expect.arrayContaining([applicationId, hostedApplicationId]));
      expect(assetsDisabled.impactAnalysis.servers.map((server: any) => server.id))
        .toEqual(expect.arrayContaining([serverId, hostingServerId]));
      await assertLinkedChangeSummary({
        services: ["Impact Payroll", "Impact Reporting"],
        assets: ["impact-direct-server", "impact-hosting-server"],
      });
      await assertLinksPersisted();

      disabledModules.add("cmdb");
      const bothDisabled = await request(`/api/changes/${saved.id}`);
      expect(bothDisabled.impactAnalysis).toMatchObject({
        selectedApplicationIds: [], selectedServerIds: [], selectedAssetIds: [],
        applications: [], servers: [], assets: [],
      });
      await assertLinkedChangeSummary({ services: [], assets: [] });
      await assertLinksPersisted();
      disabledModules.clear();
      await check();
      await request(`/api/changes/${saved.id}`, "PUT", {
        targetApplicationIds: [], targetServerIds: [], targetAssetIds: [],
      });
      expect((await request(`/api/changes/${saved.id}`)).impactAnalysis).toMatchObject({
        selectedApplicationIds: [], selectedServerIds: [], selectedAssetIds: [],
        applications: [], servers: [], assets: [],
      });
      const page = await request("/api/reports/changes?page=1&pageSize=100");
      expect(page.changes.find((row: any) => row.id === saved.id).impactSummary).toEqual({ services: [], assets: [] });
      await request(`/api/changes/${saved.id}`, "PUT", targets);
      await check();
    } finally {
      permissions.mockRestore();
      moduleSettings.mockRestore();
    }
  });

  it("retains both risk and type escalations when their PostgreSQL transactions race", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const decidedAt = new Date("2026-11-01T12:00:00.000Z");
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent risk and type escalations",
      type: "standard", risk: "low", status: "submitted", cabRequired: true,
      cabReviewVersion: 1,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "approved",
      comments: "Approved before escalation", decidedAt, reviewVersion: 1,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const blocker = await appPool.connect();
    const requests: Promise<Response>[] = [];
    let transactionOpen = false;
    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const locked = await blocker.query(
        'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
        [changeId],
      );
      expect(locked.rowCount).toBe(1);

      const escalate = (update: { risk?: string; type?: string }) => fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify(update),
      });
      requests.push(escalate({ risk: "high" }), escalate({ type: "emergency" }));

      // Ensure both requests reached PostgreSQL's parent-row lock before
      // releasing it; Promise.all alone would not prove a real transaction race.
      await vi.waitFor(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT COUNT(*)::int AS waiting
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND activity.query ILIKE '%"changes"%'
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation = $1::regclass
            )
        `, [`"${schema}".changes`]);
        expect(result.rows[0].waiting).toBe(2);
      }, { timeout: 5_000, interval: 10 });

      await blocker.query("COMMIT");
      transactionOpen = false;
      const responses = await Promise.all(requests);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      const bodies = await Promise.all(responses.map(response => response.json()));
      expect(bodies.map((body: { cabReviewVersion: number }) => body.cabReviewVersion).sort())
        .toEqual([2, 3]);

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        type: "emergency", risk: "high", status: "submitted", cabRequired: true,
        cabReviewVersion: 3, approvedAt: null,
      });
      expect(savedChange.cabEscalationHistory).toHaveLength(2);
      const [firstEscalation, secondEscalation] = savedChange.cabEscalationHistory;
      expect(firstEscalation).toMatchObject({
        previousRisk: "low", previousType: "standard",
        previousReviewVersion: 1, reviewVersion: 2,
      });
      expect(
        (firstEscalation.resultingRisk === "high" && firstEscalation.resultingType === "standard") ||
        (firstEscalation.resultingRisk === "low" && firstEscalation.resultingType === "emergency"),
      ).toBe(true);
      expect(secondEscalation).toMatchObject({
        previousRisk: firstEscalation.resultingRisk,
        previousType: firstEscalation.resultingType,
        resultingRisk: "high", resultingType: "emergency",
        previousReviewVersion: 2, reviewVersion: 3,
      });

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending", comments: null, decidedAt: null, reviewVersion: 3,
      });
      expect(savedApproval.decisionHistory).toEqual([
        expect.objectContaining({
          decision: "approved", comments: "Approved before escalation",
          decidedAt: decidedAt.toISOString(), reviewVersion: 1,
          supersededAt: expect.any(String),
        }),
      ]);
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(requests);
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("keeps two ordered risk increases as separate PostgreSQL CAB review resets", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const decidedAt = new Date("2026-11-02T12:00:00.000Z");
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent risk-only escalations",
      type: "standard", risk: "low", status: "submitted", cabRequired: true,
      cabReviewVersion: 1,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "approved",
      comments: "Approved before risk increases", decidedAt, reviewVersion: 1,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const blocker = await appPool.connect();
    const requests: Promise<Response>[] = [];
    let transactionOpen = false;
    const expectWaitingUpdates = async (expected: number) => {
      await vi.waitFor(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT COUNT(*)::int AS waiting
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND activity.query ILIKE '%"changes"%'
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation = $1::regclass
            )
        `, [`"${schema}".changes`]);
        expect(result.rows[0].waiting).toBe(expected);
      }, { timeout: 5_000, interval: 10 });
    };

    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const locked = await blocker.query(
        'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
        [changeId],
      );
      expect(locked.rowCount).toBe(1);

      const escalate = (risk: "medium" | "high") => fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ risk }),
      });
      requests.push(escalate("medium"));
      // Confirm the first increase is queued on the real PostgreSQL row lock
      // before queuing the second, so both requests are stale but ordered.
      await expectWaitingUpdates(1);
      requests.push(escalate("high"));
      await expectWaitingUpdates(2);

      await blocker.query("COMMIT");
      transactionOpen = false;
      const responses = await Promise.all(requests);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      const bodies = await Promise.all(responses.map(response => response.json()));
      expect(bodies.map((body: { risk: string; cabReviewVersion: number; cabReviewReset: boolean }) => body))
        .toEqual([
          expect.objectContaining({ risk: "medium", cabReviewVersion: 2, cabReviewReset: true }),
          expect.objectContaining({ risk: "high", cabReviewVersion: 3, cabReviewReset: true }),
        ]);

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        risk: "high", type: "standard", status: "submitted", cabRequired: true,
        cabReviewVersion: 3, approvedAt: null,
      });
      expect(savedChange.cabEscalationHistory).toEqual([
        expect.objectContaining({
          previousRisk: "low", resultingRisk: "medium",
          previousReviewVersion: 1, reviewVersion: 2,
        }),
        expect.objectContaining({
          previousRisk: "medium", resultingRisk: "high",
          previousReviewVersion: 2, reviewVersion: 3,
        }),
      ]);

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending", comments: null, decidedAt: null, reviewVersion: 3,
      });
      expect(savedApproval.decisionHistory).toEqual([
        expect.objectContaining({
          decision: "approved", comments: "Approved before risk increases",
          decidedAt: decidedAt.toISOString(), reviewVersion: 1,
          supersededAt: expect.any(String),
        }),
      ]);
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(requests);
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it.each([
    ["create", "server"],
    ["create", "asset"],
    ["update", "server"],
    ["update", "asset"],
  ] as const)("rolls back a %s and all targets when the %s link insert fails, then retries cleanly", async (operation, failingTarget) => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const applicationIds = [randomUUID(), randomUUID()];
    const serverIds = [randomUUID(), randomUUID()];
    const assetIds = [randomUUID(), randomUUID()];
    const title = `Atomic targets ${randomUUID()}`;
    await db.insert(users).values({
      id: userId, username: `atomic-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Atomic", lastName: "Save",
    });
    await db.insert(cmdbApplications).values(applicationIds.map(id => ({
      id, name: `Application ${id}`, category: "internal", hostingType: "on_premise",
    })));
    await db.insert(servers).values(serverIds.map(id => ({
      id, hostname: `server-${id}`, osPlatform: "linux", environment: "production",
    })));
    await db.insert(assets).values(assetIds.map(id => ({ id, name: `Asset ${id}`, type: "laptop" })));
    if (operation === "update") {
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Original fields",
        type: "normal", risk: "low", status: "approved", cabRequired: true,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId: userId, originalApproverId: userId,
        approverLabel: "Atomic Save", decision: "approved", decidedAt: new Date(),
      });
      await db.insert(changeCiLinks).values([
        { changeRequestId: changeId, applicationId: applicationIds[0] },
        { changeRequestId: changeId, serverId: serverIds[0] },
      ]);
      await db.insert(changeAssetLinks).values({ changeRequestId: changeId, assetId: assetIds[0] });
    }
    const originalChange = await db.select().from(changes).where(eq(changes.id, changeId));
    const originalApproval = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
    const originalCiLinks = await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, changeId));
    const originalAssetLinks = await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, changeId));
    const table = failingTarget === "server" ? "change_ci_links" : "change_asset_links";
    const column = failingTarget === "server" ? "server_id" : "asset_id";
    const rejectedId = failingTarget === "server" ? serverIds[1] : assetIds[1];
    const dropTrigger = async () => {
      await appPool.query(`DROP TRIGGER IF EXISTS fail_atomic_target ON ${table}`);
      await appPool.query("DROP FUNCTION IF EXISTS reject_atomic_target()");
    };
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const save = () => fetch(`${baseUrl}/api/changes${operation === "update" ? `/${changeId}` : ""}`, {
      method: operation === "create" ? "POST" : "PUT",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify({
        title, type: operation === "create" ? "standard" : "normal",
        risk: operation === "create" ? "low" : "high",
        targetApplicationIds: [applicationIds[1]],
        targetServerIds: [serverIds[1]],
        targetAssetIds: [assetIds[1]],
      }),
    });
    try {
      // Fail after earlier target writes, not during preflight validation.
      await appPool.query(`
        CREATE FUNCTION reject_atomic_target() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.${column} = '${rejectedId}' THEN
            RAISE EXCEPTION 'simulated target insert failure';
          END IF;
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER fail_atomic_target BEFORE INSERT ON ${table}
        FOR EACH ROW EXECUTE FUNCTION reject_atomic_target();
      `);
      expect((await save()).status).toBe(500);
      expect(await db.select().from(changes).where(eq(changes.title, title))).toHaveLength(0);
      expect(await db.select().from(changes).where(eq(changes.id, changeId))).toEqual(originalChange);
      expect(await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId))).toEqual(originalApproval);
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, changeId))).toEqual(originalCiLinks);
      expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, changeId))).toEqual(originalAssetLinks);
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.applicationId, applicationIds[1]))).toHaveLength(0);
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.serverId, serverIds[1]))).toHaveLength(0);
      expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.assetId, assetIds[1]))).toHaveLength(0);

      await dropTrigger();
      const retry = await save();
      expect(retry.status).toBe(operation === "create" ? 201 : 200);
      const saved = await retry.json();
      expect(saved.title).toBe(title);
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, saved.id)))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ applicationId: applicationIds[1], serverId: null }),
          expect.objectContaining({ applicationId: null, serverId: serverIds[1] }),
        ]));
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, saved.id))).toHaveLength(2);
      expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, saved.id)))
        .toEqual([expect.objectContaining({ assetId: assetIds[1] })]);
      if (operation === "update") {
        expect(saved).toMatchObject({ status: "submitted", risk: "high", cabReviewVersion: 2 });
        expect((await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId)))[0])
          .toMatchObject({ decision: "pending", reviewVersion: 2 });
      }
    } finally {
      await dropTrigger();
      permissionSpy.mockRestore();
    }
  });

  it("preserves omitted targets and allows explicitly clearing targets in atomic partial saves", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const applicationId = randomUUID();
    const serverId = randomUUID();
    const assetId = randomUUID();
    await db.insert(users).values({
      id: userId, username: `partial-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Partial", lastName: "Save",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Partial targets",
      type: "standard", risk: "low", status: "draft",
    });
    await db.insert(cmdbApplications).values({
      id: applicationId, name: `Application ${applicationId}`, category: "internal", hostingType: "on_premise",
    });
    await db.insert(servers).values({
      id: serverId, hostname: `server-${serverId}`, osPlatform: "linux", environment: "production",
    });
    await db.insert(assets).values({ id: assetId, name: "Partial asset", type: "laptop" });
    await db.insert(changeCiLinks).values([
      { changeRequestId: changeId, applicationId },
      { changeRequestId: changeId, serverId },
    ]);
    await db.insert(changeAssetLinks).values({ changeRequestId: changeId, assetId });
    const update = (body: object) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify(body),
    });
    expect((await update({ targetApplicationIds: [] })).status).toBe(200);
    expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, changeId)))
      .toEqual([expect.objectContaining({ applicationId: null, serverId })]);
    expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, changeId)))
      .toEqual([expect.objectContaining({ assetId })]);
    expect((await update({ title: "Fields only" })).status).toBe(200);
    expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, changeId))).toHaveLength(1);
    expect((await update({ targetServerIds: [], targetAssetIds: [] })).status).toBe(200);
    expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.changeRequestId, changeId))).toHaveLength(0);
    expect(await db.select().from(changeAssetLinks).where(eq(changeAssetLinks.changeRequestId, changeId))).toHaveLength(0);
  });

  it("does not write targets when CAB blocks the field save", async () => {
    const changeId = randomUUID();
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "CAB blocked targets",
      type: "normal", risk: "low", status: "submitted", cabRequired: true,
    });
    const syncTargets = vi.fn();
    const result = await storage.updateChangeWithCabStatusGuard(changeId, { status: "approved" }, { syncTargets });
    expect(result.cabPending).toBe(true);
    expect(syncTargets).not.toHaveBeenCalled();
    expect((await db.select().from(changes).where(eq(changes.id, changeId)))[0].status).toBe("submitted");
  });

  it("rejects inactive and status-missing assignees for changes and environment stages", async () => {
    const managerId = randomUUID();
    const activeAssigneeId = randomUUID();
    const inactiveAssigneeId = randomUUID();
    const statusMissingAssigneeId = randomUUID();
    const changeId = randomUUID();
    const previouslyAssignedChangeId = randomUUID();
    const previouslyAssignedUpdateChangeId = randomUUID();
    const partialUpdateChangeId = randomUUID();
    const stageChangeId = randomUUID();
    const stageId = randomUUID();

    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      },
      {
        id: activeAssigneeId, username: `active-${activeAssigneeId}`, email: `${activeAssigneeId}@example.invalid`,
        password: "test-only", firstName: "Active", lastName: "Assignee", isActive: true,
      },
      {
        id: inactiveAssigneeId, username: `inactive-${inactiveAssigneeId}`, email: `${inactiveAssigneeId}@example.invalid`,
        password: "test-only", firstName: "Inactive", lastName: "Assignee", isActive: true,
      },
      {
        id: statusMissingAssigneeId, username: `status-missing-${statusMissingAssigneeId}`,
        email: `${statusMissingAssigneeId}@example.invalid`,
        password: "test-only", firstName: "Status Missing", lastName: "Assignee", isActive: null,
      },
    ]);
    await db.insert(changes).values([
      {
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Direct change assignment",
        status: "draft",
      },
      {
        id: stageChangeId, changeNumber: `TEST-${stageChangeId}`, title: "Direct stage assignment",
        status: "in_progress",
      },
      {
        id: previouslyAssignedChangeId, changeNumber: `TEST-${previouslyAssignedChangeId}`,
        title: "Previously assigned change", status: "draft", assignedToId: inactiveAssigneeId,
      },
      {
        id: previouslyAssignedUpdateChangeId, changeNumber: `TEST-${previouslyAssignedUpdateChangeId}`,
        title: "Previously assigned change update", status: "draft", assignedToId: inactiveAssigneeId,
      },
      {
        id: partialUpdateChangeId, changeNumber: `TEST-${partialUpdateChangeId}`,
        title: "Keep assignment on partial update", status: "draft", assignedToId: activeAssigneeId,
      },
    ]);
    await db.insert(changeEnvironmentStages).values({
      id: stageId, changeId: stageChangeId, environment: "development", order: 1,
      assignedToId: inactiveAssigneeId,
    });
    await db.update(users).set({ isActive: false }).where(eq(users.id, inactiveAssigneeId));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const headers = { "content-type": "application/json", "x-test-user": managerId };
    const assignChange = (assignedToId: string | null, targetChangeId = changeId) => fetch(`${baseUrl}/api/changes/${targetChangeId}/assign`, {
      method: "POST", headers, body: JSON.stringify({ assignedToId }),
    });
    const updateChangeAssignment = (assignedToId: string | null, targetChangeId = changeId) => fetch(`${baseUrl}/api/changes/${targetChangeId}`, {
      method: "PUT", headers, body: JSON.stringify({ assignedToId }),
    });
    const assignStage = (assignedToId: string | null) => fetch(`${baseUrl}/api/changes/${stageChangeId}/stages/${stageId}`, {
      method: "PUT", headers, body: JSON.stringify({ assignedToId }),
    });
    const updatePartialChange = (targetChangeId: string) => fetch(`${baseUrl}/api/changes/${targetChangeId}`, {
      method: "PUT", headers, body: JSON.stringify({ title: "Only the title changed" }),
    });
    const assignWithoutOwnerField = (targetChangeId: string) => fetch(`${baseUrl}/api/changes/${targetChangeId}/assign`, {
      method: "POST", headers, body: JSON.stringify({ departmentId: null }),
    });

    try {
      for (const assigneeId of [inactiveAssigneeId, statusMissingAssigneeId]) {
        const changeResponse = await assignChange(assigneeId);
        expect(changeResponse.status).toBe(400);
        const changeUpdateResponse = await updateChangeAssignment(assigneeId);
        expect(changeUpdateResponse.status).toBe(400);
        const stageResponse = await assignStage(assigneeId);
        expect(stageResponse.status).toBe(400);
      }

      const [unchangedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      const [unchangedStage] = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.id, stageId));
      expect(unchangedChange.assignedToId).toBeNull();
      expect(unchangedStage.assignedToId).toBe(inactiveAssigneeId);

      expect((await updatePartialChange(partialUpdateChangeId)).status).toBe(200);
      expect((await assignWithoutOwnerField(partialUpdateChangeId)).status).toBe(200);
      const [partialUpdateChange] = await db.select().from(changes).where(eq(changes.id, partialUpdateChangeId));
      expect(partialUpdateChange.assignedToId).toBe(activeAssigneeId);

      expect((await assignChange(null, previouslyAssignedChangeId)).status).toBe(200);
      expect((await updateChangeAssignment(null, previouslyAssignedUpdateChangeId)).status).toBe(200);
      expect((await assignStage(null)).status).toBe(200);
      expect((await assignChange(null, randomUUID())).status).toBe(404);
      expect((await fetch(`${baseUrl}/api/changes/${stageChangeId}/stages/${randomUUID()}`, {
        method: "PUT", headers, body: JSON.stringify({ assignedToId: null }),
      })).status).toBe(404);
      const [clearedChange] = await db.select().from(changes).where(eq(changes.id, previouslyAssignedChangeId));
      const [clearedUpdateChange] = await db.select().from(changes).where(eq(changes.id, previouslyAssignedUpdateChangeId));
      const [clearedStage] = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.id, stageId));
      expect(clearedChange.assignedToId).toBeNull();
      expect(clearedUpdateChange.assignedToId).toBeNull();
      expect(clearedStage.assignedToId).toBeNull();
      const [changeClearAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, previouslyAssignedChangeId));
      const [formClearAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, previouslyAssignedUpdateChangeId));
      const [stageClearAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, stageId));
      expect(changeClearAudit).toMatchObject({
        userId: managerId,
        actorName: "Change Manager",
        action: "UPDATE",
        tableName: "changes",
        recordName: expect.stringContaining(`TEST-${previouslyAssignedChangeId}`),
      });
      expect(JSON.parse(changeClearAudit.oldValues!)).toMatchObject({
        assignedToId: inactiveAssigneeId,
        previousAssigneeId: inactiveAssigneeId,
        previousAssigneeLabel: "Inactive Assignee",
      });
      expect(JSON.parse(changeClearAudit.newValues!)).toMatchObject({
        assignedToId: null,
        clearedById: managerId,
        clearedByLabel: "Change Manager",
      });
      expect(formClearAudit).toMatchObject({
        userId: managerId,
        tableName: "changes",
        recordId: previouslyAssignedUpdateChangeId,
      });
      expect(stageClearAudit).toMatchObject({
        userId: managerId,
        tableName: "change_environment_stages",
        recordId: stageId,
        recordName: expect.stringContaining("development"),
      });
      expect(JSON.parse(stageClearAudit.oldValues!)).toMatchObject({
        changeId: stageChangeId,
        environment: "development",
        previousAssigneeId: inactiveAssigneeId,
      });
      expect(await db.select().from(auditLogs).where(eq(auditLogs.recordId, partialUpdateChangeId))).toHaveLength(0);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.recordId, stageChangeId))).toHaveLength(0);

      expect((await assignChange(activeAssigneeId)).status).toBe(200);
      expect((await updateChangeAssignment(activeAssigneeId)).status).toBe(200);
      expect((await assignStage(activeAssigneeId)).status).toBe(200);
      const [assignedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      const [assignedStage] = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.id, stageId));
      expect(assignedChange.assignedToId).toBe(activeAssigneeId);
      expect(assignedStage.assignedToId).toBe(activeAssigneeId);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.recordId, previouslyAssignedChangeId))).toHaveLength(1);
      expect(await db.select().from(auditLogs).where(eq(auditLogs.recordId, stageId))).toHaveLength(1);
    } finally {
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("rejects a change assignment when account deactivation commits first", async () => {
    const managerId = randomUUID();
    const assigneeId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager" },
      { id: assigneeId, username: `assignee-${assigneeId}`, email: `${assigneeId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Assignee", isActive: true },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Assignment after account deactivation",
      status: "draft",
    });

    const deactivationClient = await appPool.connect();
    let assignmentPromise: Promise<Response> | undefined;
    let transactionOpen = false;
    try {
      await deactivationClient.query("BEGIN");
      transactionOpen = true;
      await deactivationClient.query(
        'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
        [assigneeId],
      );
      assignmentPromise = fetch(`${baseUrl}/api/changes/${changeId}/assign`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ assignedToId: assigneeId }),
      });

      const lockWaitDeadline = Date.now() + 5_000;
      let assignmentWaitingOnAssignee = false;
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%users%'
          ) AS waiting
        `);
        if (result.rows[0]?.waiting) {
          assignmentWaitingOnAssignee = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(assignmentWaitingOnAssignee).toBe(true);
      await deactivationClient.query("COMMIT");
      transactionOpen = false;

      const response = await assignmentPromise;
      expect(response.status).toBe(400);

      const [savedUser] = await db.select().from(users).where(eq(users.id, assigneeId));
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedUser.isActive).toBe(false);
      expect(savedChange.assignedToId).toBeNull();
    } catch (error) {
      if (transactionOpen) await deactivationClient.query("ROLLBACK");
      await assignmentPromise?.catch(() => undefined);
      throw error;
    } finally {
      deactivationClient.release();
    }
  }, 15_000);

  it("rejects change creation for an explicitly inactive assignee", async () => {
    const managerId = randomUUID();
    const assigneeId = randomUUID();
    const title = `Inactive initial assignee ${randomUUID()}`;
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      },
      {
        id: assigneeId, username: `inactive-${assigneeId}`, email: `${assigneeId}@example.invalid`,
        password: "test-only", firstName: "Inactive", lastName: "Assignee", isActive: false,
      },
    ]);
    const permissionsSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    try {
      const response = await fetch(`${baseUrl}/api/changes`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ title, type: "standard", risk: "low", assignedToId: assigneeId }),
      });
      expect(response.status).toBe(400);
      expect(await db.select().from(changes).where(eq(changes.title, title))).toHaveLength(0);
    } finally {
      permissionsSpy.mockRestore();
      await db.delete(changes).where(eq(changes.title, title));
      await db.delete(users).where(inArray(users.id, [managerId, assigneeId]));
    }
  }, 15_000);

  it("rejects change creation when account deactivation commits first", async () => {
    const assigneeId = randomUUID();
    const title = `Creation after account deactivation ${randomUUID()}`;
    await db.insert(users).values({
      id: assigneeId, username: `assignee-${assigneeId}`, email: `${assigneeId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Assignee", isActive: true,
    });

    const deactivationClient = await appPool.connect();
    let createPromise: Promise<Awaited<ReturnType<typeof storage.createChange>>> | undefined;
    let transactionOpen = false;
    try {
      await deactivationClient.query("BEGIN");
      transactionOpen = true;
      await deactivationClient.query(
        'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
        [assigneeId],
      );
      createPromise = storage.createChange({ title, assignedToId: assigneeId });

      const lockWaitDeadline = Date.now() + 5_000;
      let creationWaitingOnAssignee = false;
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%users%'
          ) AS waiting
        `);
        if (result.rows[0]?.waiting) {
          creationWaitingOnAssignee = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(creationWaitingOnAssignee).toBe(true);
      await deactivationClient.query("COMMIT");
      transactionOpen = false;

      await expect(createPromise).rejects.toMatchObject({
        status: 400,
        code: "CHANGE_ASSIGNEE_INACTIVE",
      });
      const [savedUser] = await db.select().from(users).where(eq(users.id, assigneeId));
      expect(savedUser.isActive).toBe(false);
      expect(await db.select().from(changes).where(eq(changes.title, title))).toHaveLength(0);
    } catch (error) {
      if (transactionOpen) await deactivationClient.query("ROLLBACK");
      await createPromise?.catch(() => undefined);
      throw error;
    } finally {
      deactivationClient.release();
      await db.delete(changes).where(eq(changes.title, title));
      await db.delete(users).where(eq(users.id, assigneeId));
    }
  }, 15_000);

  it("rejects a stage assignment when account deactivation commits first", async () => {
    const managerId = randomUUID();
    const previousAssigneeId = randomUUID();
    const nextAssigneeId = randomUUID();
    const changeId = randomUUID();
    const stageId = randomUUID();
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      },
      {
        id: previousAssigneeId, username: `previous-${previousAssigneeId}`,
        email: `${previousAssigneeId}@example.invalid`,
        password: "test-only", firstName: "Previous", lastName: "Assignee", isActive: true,
      },
      {
        id: nextAssigneeId, username: `next-${nextAssigneeId}`, email: `${nextAssigneeId}@example.invalid`,
        password: "test-only", firstName: "Next", lastName: "Assignee", isActive: true,
      },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Stage assignment after deactivation",
      status: "in_progress",
    });
    await db.insert(changeEnvironmentStages).values({
      id: stageId, changeId, environment: "testing", order: 1, assignedToId: previousAssigneeId,
    });

    const deactivationClient = await appPool.connect();
    let assignmentPromise: Promise<Response> | undefined;
    let transactionOpen = false;
    try {
      await deactivationClient.query("BEGIN");
      transactionOpen = true;
      await deactivationClient.query(
        'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
        [nextAssigneeId],
      );
      assignmentPromise = fetch(`${baseUrl}/api/changes/${changeId}/stages/${stageId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ assignedToId: nextAssigneeId }),
      });

      const lockWaitDeadline = Date.now() + 5_000;
      let assignmentWaitingOnAssignee = false;
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%users%'
          ) AS waiting
        `);
        if (result.rows[0]?.waiting) {
          assignmentWaitingOnAssignee = true;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(assignmentWaitingOnAssignee).toBe(true);
      await deactivationClient.query("COMMIT");
      transactionOpen = false;

      const response = await assignmentPromise;
      expect(response.status).toBe(400);
      const [savedUser] = await db.select().from(users).where(eq(users.id, nextAssigneeId));
      const [savedStage] = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.id, stageId));
      expect(savedUser.isActive).toBe(false);
      expect(savedStage.assignedToId).toBe(previousAssigneeId);
    } catch (error) {
      if (transactionOpen) await deactivationClient.query("ROLLBACK");
      await assignmentPromise?.catch(() => undefined);
      throw error;
    } finally {
      deactivationClient.release();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(inArray(users.id, [managerId, previousAssigneeId, nextAssigneeId]));
    }
  }, 15_000);

  it("preserves captured CAB labels after approver and remover profile changes", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const activeApproverId = randomUUID();
    const changeId = randomUUID();

    await db.insert(users).values([
      {
        id: managerId,
        username: `manager-${managerId}`,
        email: `${managerId}@example.invalid`,
        password: "test-only",
        firstName: "Original",
        lastName: "Manager",
      },
      {
        id: approverId,
        username: `approver-${approverId}`,
        email: `${approverId}@example.invalid`,
        password: "test-only",
        firstName: "Original",
        lastName: "Approver",
      },
      {
        id: activeApproverId,
        username: `approver-${activeApproverId}`,
        email: `${activeApproverId}@example.invalid`,
        password: "test-only",
        firstName: "Active",
        lastName: "Approver",
      },
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "CAB labels survive profile changes",
      status: "submitted",
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    let removedApproval: Awaited<ReturnType<typeof storage.createChangeApproval>>;
    try {
      const assignmentResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId }),
      });
      expect(assignmentResponse.status).toBe(201);
      removedApproval = await assignmentResponse.json();
    } finally {
      permissionSpy.mockRestore();
    }
    const activeApproval = await storage.createChangeApproval({
      changeId,
      approverId: activeApproverId,
      decision: "pending",
    });
    expect(removedApproval.approverLabel).toBe("Original Approver");

    const removed = await storage.removeChangeApproval(removedApproval.id, managerId);
    expect(removed).toMatchObject({
      id: removedApproval.id,
      approverLabel: "Original Approver",
      removedById: managerId,
      removedByLabel: "Original Manager",
    });
    expect(removed.removedAt).toBeInstanceOf(Date);
    const removedAt = removed.removedAt!;

    await storage.updateUser(approverId, { firstName: "Updated", lastName: "Approver" });
    await storage.updateUser(managerId, { firstName: "Updated", lastName: "Manager" });

    expect(await storage.getUser(approverId)).toMatchObject({
      firstName: "Updated",
      lastName: "Approver",
    });
    expect(await storage.getUser(managerId)).toMatchObject({
      firstName: "Updated",
      lastName: "Manager",
    });

    expect(await storage.deleteUser(managerId)).toBe(true);

    const cabAuditEvents = await db.select().from(auditLogs).where(eq(auditLogs.recordId, removedApproval.id));
    const assignmentAudit = cabAuditEvents.find(event => event.action === "CREATE");
    const removalAudit = cabAuditEvents.find(event => event.action === "DELETE");
    expect(cabAuditEvents).toHaveLength(2);
    expect(assignmentAudit).toMatchObject({
      userId: null,
      actorName: "Original Manager",
      action: "CREATE",
      tableName: "change_approvals",
      recordName: `CAB approver Original Approver on change ${changeId}`,
    });
    expect(JSON.parse(assignmentAudit!.newValues!)).toMatchObject({
      changeId,
      approverId,
      approverLabel: "Original Approver",
      decision: "pending",
    });
    expect(removalAudit).toMatchObject({
      userId: null,
      actorName: "Original Manager",
      action: "DELETE",
      tableName: "change_approvals",
      recordName: `CAB approver Original Approver on change ${changeId}`,
    });
    expect(JSON.parse(removalAudit!.newValues!)).toMatchObject({
      changeId,
      approverId,
      approverLabel: "Original Approver",
      removedById: managerId,
      removedByLabel: "Original Manager",
    });

    const history = await storage.getAllChangeApprovalRecords(changeId);
    expect(history).toHaveLength(2);
    expect(history.find(record => record.id === removedApproval.id)).toMatchObject({
      approverId,
      originalApproverId: approverId,
      approverLabel: "Original Approver",
      removedById: null,
      removedByLabel: "Original Manager",
      removedAt,
    });
    expect((await storage.getChange(changeId))?.removedApprovals).toMatchObject([{
      id: removedApproval.id,
      removedById: null,
      removedByLabel: "Original Manager",
      removedAt,
    }]);
    expect(history.find(record => record.id === activeApproval.id)).toMatchObject({
      approverId: activeApproverId,
      approverLabel: "Active Approver",
      removedAt: null,
    });
    expect(await storage.getChangeApprovals(changeId)).toEqual([expect.objectContaining({
      id: activeApproval.id,
      approverId: activeApproverId,
      approverLabel: "Active Approver",
      removedAt: null,
    })]);
  });

  afterAll(async () => 
{

    vi.restoreAllMocks()
;

    if (server?.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
;

    if (appPool) await appPool.end()
;

    process.env.DATABASE_URL = originalUrl
;

    if (setupPool) 
{

      try 
{

        await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
;

      
}
 finally 
{

        await setupPool.end()
;

      
}

    
}

  
}
)
;


  beforeEach(() => 
{

    // Vitest restores spies between tests; keep the route's module gate enabled
    // independently of system_settings values in the isolated test schema.
    vi.spyOn(storage, "getModuleSetting").mockResolvedValue(undefined)
;

  
}
)
;


  it("uses server time when a rejected change is resubmitted with a client timestamp", async () =>
{
    const userId = randomUUID();
    const changeId = randomUUID();
    const previousSubmission = new Date("2025-01-01T00:00:00.000Z");

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Manual resubmission",
      type: "standard", status: "rejected", risk: "low", submittedAt: previousSubmission,
    });

    const update = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify(body),
    });

    const forgedSubmission = new Date("2099-12-31T23:59:59.000Z");
    const resubmissionStartedAt = Date.now();
    const submitResponse = await update({
      status: "submitted",
      submittedAt: forgedSubmission.toISOString(),
    });
    const resubmissionFinishedAt = Date.now();
    expect(submitResponse.status).toBe(200);
    const submittedResponse = await submitResponse.json() as { submittedAt: string };
    const [submitted] = await db.select().from(changes).where(eq(changes.id, changeId));
    expect(submitted.status).toBe("submitted");
    expect(submitted.submittedAt).toBeInstanceOf(Date);
    expect(submitted.submittedAt!.getTime()).toBeGreaterThan(previousSubmission.getTime());
    expect(submitted.submittedAt!.getTime()).toBeGreaterThanOrEqual(resubmissionStartedAt);
    expect(submitted.submittedAt!.getTime()).toBeLessThanOrEqual(resubmissionFinishedAt);
    expect(submitted.submittedAt!.getTime()).not.toBe(forgedSubmission.getTime());
    expect(new Date(submittedResponse.submittedAt).getTime()).toBe(submitted.submittedAt!.getTime());

    const clientSuppliedTime = new Date("2026-11-30T12:34:56.000Z");
    const repeatedSubmitResponse = await update({
      status: "submitted",
      submittedAt: clientSuppliedTime.toISOString(),
    });
    expect(repeatedSubmitResponse.status).toBe(200);
    const repeatedSubmitBody = await repeatedSubmitResponse.json() as { submittedAt: string };
    const [repeatedSubmit] = await db.select().from(changes).where(eq(changes.id, changeId));
    expect(new Date(repeatedSubmitBody.submittedAt).getTime()).toBe(submitted.submittedAt!.getTime());
    expect(repeatedSubmit.submittedAt?.getTime()).toBe(submitted.submittedAt!.getTime());

    const editResponse = await update({ title: "Manual resubmission edited" });
    expect(editResponse.status).toBe(200);
    const [edited] = await db.select().from(changes).where(eq(changes.id, changeId));
    expect(edited.submittedAt?.getTime()).toBe(submitted.submittedAt!.getTime());
  });

  it("preserves a submitted change's review-entry time when an ordinary edit forges one", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const recordedSubmission = new Date("2025-04-15T11:30:00.000Z");
    const forgedSubmission = new Date("2001-01-01T00:00:00.000Z");
    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Submitted change before ordinary edit",
      type: "standard", status: "submitted", risk: "low", submittedAt: recordedSubmission,
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({
          title: "Submitted change after ordinary edit",
          submittedAt: forgedSubmission.toISOString(),
        }),
      });
      expect(response.status).toBe(200);
      const responseChange = await response.json() as {
        title: string;
        status: string;
        submittedAt: string;
      };
      expect(responseChange).toMatchObject({
        title: "Submitted change after ordinary edit",
        status: "submitted",
        submittedAt: recordedSubmission.toISOString(),
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.title).toBe("Submitted change after ordinary edit");
      expect(savedChange.status).toBe("submitted");
      expect(savedChange.submittedAt).toEqual(recordedSubmission);
      expect(savedChange.submittedAt?.toISOString()).not.toBe(forgedSubmission.toISOString());
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  }, 15_000);

  it("preserves the first submission time when manual submitted updates race", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const previousSubmission = new Date("2025-01-01T00:00:00.000Z");

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent manual submission",
      type: "standard", status: "rejected", risk: "low", submittedAt: previousSubmission,
    });

    const update = () => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify({ status: "submitted" }),
    });

    let operationCount = 0;
    let releaseBothOperations!: () => void;
    const bothOperationsStarted = new Promise<void>(resolve => { releaseBothOperations = resolve; });
    const waitForBothOperations = async () => {
      if (++operationCount === 2) releaseBothOperations();
      await bothOperationsStarted;
    };
    let releaseSecond!: () => void;
    const firstCommitted = new Promise<void>(resolve => { releaseSecond = resolve; });
    let firstSubmittedAt: Date | undefined;
    const originalUpdate = storage.updateChangeWithCabStatusGuard.bind(storage);
    const updateSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (...args) => {
      const operation = operationCount + 1;
      await waitForBothOperations();
      if (operation === 2) {
        await firstCommitted;
        // Ensure a buggy repeated submission would produce a visibly newer timestamp.
        await new Promise(resolve => setTimeout(resolve, 50));
      }

      try {
        const result = await originalUpdate(...args);
        if (operation === 1) firstSubmittedAt = result.change?.submittedAt;
        return result;
      } finally {
        if (operation === 1) releaseSecond();
      }
    });

    try {
      const responses = await Promise.all([update(), update()]);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      const responseChanges = await Promise.all(
        responses.map(response => response.json() as Promise<{ status: string; submittedAt: string }>),
      );
      expect(firstSubmittedAt).toBeInstanceOf(Date);
      expect(firstSubmittedAt!.getTime()).toBeGreaterThan(previousSubmission.getTime());
      expect(responseChanges).toEqual([
        expect.objectContaining({ status: "submitted", submittedAt: firstSubmittedAt!.toISOString() }),
        expect.objectContaining({ status: "submitted", submittedAt: firstSubmittedAt!.toISOString() }),
      ]);

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("submitted");
      expect(savedChange.submittedAt?.getTime()).toBe(firstSubmittedAt!.getTime());
    } finally {
      updateSpy.mockRestore();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  }, 15_000);

  it("preserves the submission time when a draft update commits after submission", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const previousSubmission = new Date("2025-01-01T00:00:00.000Z");

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent status update",
      type: "standard", status: "rejected", risk: "low", submittedAt: previousSubmission,
    });

    const update = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": userId },
      body: JSON.stringify(body),
    });

    let releaseDraftUpdate!: () => void;
    const submissionCommitted = new Promise<void>(resolve => { releaseDraftUpdate = resolve; });
    const originalUpdate = storage.updateChangeWithCabStatusGuard.bind(storage);
    const updateSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (...args) => {
      const [updatedChangeId, update] = args;
      const isTargetChange = updatedChangeId === changeId;
      if (isTargetChange && update.status === "draft") await submissionCommitted;

      try {
        return await originalUpdate(...args);
      } finally {
        if (isTargetChange && update.status === "submitted") releaseDraftUpdate();
      }
    });

    try {
      const responses = await Promise.all([
        update({ status: "submitted" }),
      // Simulate a stale form submitting its old lifecycle timestamp.
      update({ status: "draft", submittedAt: previousSubmission.toISOString() }),
      ]);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      const responseChanges = await Promise.all(
        responses.map(response => response.json() as Promise<{ status: string; submittedAt: string }>),
      );

      expect(responseChanges[0].status).toBe("submitted");
      expect(new Date(responseChanges[0].submittedAt).getTime()).toBeGreaterThan(previousSubmission.getTime());
      expect(responseChanges[1]).toMatchObject({
        status: "draft",
        submittedAt: responseChanges[0].submittedAt,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("draft");
      expect(savedChange.submittedAt?.getTime()).toBe(new Date(responseChanges[0].submittedAt).getTime());
    } finally {
      updateSpy.mockRestore();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  }, 15_000);

  it.each([
    { scenario: "ignoring a backdated timestamp", submittedAt: "2000-01-01T00:00:00.000Z" },
    { scenario: "ignoring a malformed timestamp", submittedAt: "not-a-valid-timestamp" },
  ])("creates a draft without trusting a client submission timestamp ($scenario)", async ({ submittedAt }) => {
    const userId = randomUUID();
    const createdIds: string[] = [];
    const scheduledStart = "2027-01-05T09:00:00.000Z";
    const scheduledEnd = "2027-01-05T10:00:00.000Z";
    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    try {
      const response = await fetch(`${baseUrl}/api/changes`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({
          title: `Draft with untrusted submission time ${randomUUID()}`,
          type: "standard",
          risk: "low",
          status: "draft",
          submittedAt,
          scheduledStart,
          scheduledEnd,
        }),
      });
      expect(response.status).toBe(201);
      const created = await response.json() as {
        id: string;
        status: string;
        submittedAt: string | null;
        scheduledStart: string | null;
        scheduledEnd: string | null;
      };
      createdIds.push(created.id);
      expect(created).toMatchObject({
        status: "draft",
        submittedAt: null,
        scheduledStart,
        scheduledEnd,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, created.id));
      expect(savedChange.status).toBe("draft");
      expect(savedChange.submittedAt).toBeNull();
      expect(savedChange.scheduledStart?.toISOString()).toBe(scheduledStart);
      expect(savedChange.scheduledEnd?.toISOString()).toBe(scheduledEnd);
    } finally {
      permissionSpy.mockRestore();
      if (createdIds.length) await db.delete(changes).where(inArray(changes.id, createdIds));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it.each([
    { scenario: "without a client timestamp", submittedAt: undefined },
    { scenario: "ignoring a backdated client timestamp", submittedAt: "2000-01-01T00:00:00.000Z" },
  ])("persists the server submission time when a project change is created for review $scenario", async ({ submittedAt }) => {
    const requesterId = randomUUID();
    const approverId = randomUUID();
    const projectId = randomUUID();

    await db.insert(users).values([
      {
        id: requesterId, username: `requester-${requesterId}`, email: `${requesterId}@example.invalid`,
        password: "test-only", firstName: "Project", lastName: "Requester",
      },
      {
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "Project", lastName: "Approver",
      },
    ]);
    const [endUserRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, "end_user"));
    const [adminRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, "system_admin"));
    expect(endUserRole).toBeDefined();
    expect(adminRole).toBeDefined();
    await db.insert(userRoles).values([
      { userId: requesterId, roleId: endUserRole!.id },
      { userId: approverId, roleId: adminRole!.id },
    ]);
    await db.insert(projects).values({
      id: projectId, name: `Submission project ${projectId}`, title: "Submission project",
    });
    await db.insert(projectTeamMembers).values({ projectId, userId: requesterId });

    const requestStartedAt = Date.now();
    const response = await fetch(`${baseUrl}/api/changes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": requesterId },
      body: JSON.stringify({
        title: "Submitted project change",
        type: "standard",
        risk: "low",
        status: "submitted",
        projectId,
        submittedAt,
      }),
    });
    const requestFinishedAt = Date.now();

    expect(response.status).toBe(201);
    const responseChange = await response.json() as { id: string; status: string; submittedAt: string };
    const [savedChange] = await db.select().from(changes).where(eq(changes.id, responseChange.id));

    expect(responseChange.status).toBe("submitted");
    expect(responseChange.submittedAt).toBeTruthy();
    expect(savedChange.status).toBe("submitted");
    expect(savedChange.submittedAt).toBeInstanceOf(Date);
    expect(savedChange.submittedAt!.getTime()).toBeGreaterThanOrEqual(requestStartedAt);
    expect(savedChange.submittedAt!.getTime()).toBeLessThanOrEqual(requestFinishedAt);
    expect(new Date(responseChange.submittedAt).getTime()).toBe(savedChange.submittedAt!.getTime());
    if (submittedAt) {
      expect(savedChange.submittedAt!.getTime()).not.toBe(new Date(submittedAt).getTime());
    }
  });

  it("rolls back project creation without relying on compensating deletion, then succeeds on retry", async () => {
    const requesterId = randomUUID();
    const approverIds = [randomUUID(), randomUUID()];
    const projectId = randomUUID();
    const applicationId = randomUUID();
    const request = () => fetch(`${baseUrl}/api/changes`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": requesterId },
      body: JSON.stringify({
        title: "Atomic project change submission",
        type: "standard",
        risk: "low",
        projectId,
        targetApplicationIds: [applicationId],
      }),
    });

    await db.insert(users).values([requesterId, ...approverIds].map(id => ({
      id, username: `project-review-${id}`, email: `${id}@example.invalid`,
      password: "test-only", firstName: "Project", lastName: "Reviewer",
    })));
    const [endUserRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, "end_user"));
    const [adminRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, "system_admin"));
    expect(endUserRole).toBeDefined();
    expect(adminRole).toBeDefined();
    await db.insert(userRoles).values([
      { userId: requesterId, roleId: endUserRole!.id },
      ...approverIds.map(userId => ({ userId, roleId: adminRole!.id })),
    ]);
    const reviewerRows = await db.select({
      userId: userRoles.userId,
      roleName: roles.name,
    }).from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .innerJoin(users, eq(userRoles.userId, users.id))
      .where(eq(users.isActive, true));
    const eligibleApproverIds = Array.from(new Set(reviewerRows
      .filter(row => ["system_admin", "it_manager", "cab_member"].includes(getStandardRoleKey(row.roleName) ?? ""))
      .map(row => row.userId)
      .filter(id => id !== requesterId))).sort();
    expect(eligibleApproverIds).toEqual(expect.arrayContaining(approverIds));
    await db.insert(projects).values({
      id: projectId, name: `Atomic submission ${projectId}`, title: "Atomic submission",
    });
    await db.insert(projectTeamMembers).values({ projectId, userId: requesterId });
    await db.insert(cmdbApplications).values({
      id: applicationId,
      name: `Atomic application ${applicationId}`,
      category: "application",
      hostingType: "on_premise",
    });

    await appPool.query(`
      CREATE FUNCTION reject_second_project_reviewer() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM change_approvals WHERE change_id = NEW.change_id) THEN
          RAISE EXCEPTION 'Simulated later project reviewer assignment failure';
        END IF;
        RETURN NEW;
      END
      $$;
      CREATE TRIGGER reject_second_project_reviewer
      BEFORE INSERT ON change_approvals
      FOR EACH ROW EXECUTE FUNCTION reject_second_project_reviewer();
    `);

    const deleteChangeSpy = vi.spyOn(storage, "deleteChange")
      .mockRejectedValue(new Error("Compensating deletion is unavailable"));
    try {
      const failedResponse = await request();
      expect(failedResponse.status).toBe(500);
      expect(await failedResponse.json()).toMatchObject({ message: "Failed to create change" });
      expect(deleteChangeSpy).not.toHaveBeenCalled();
      expect(await db.select().from(changes).where(eq(changes.projectId, projectId))).toEqual([]);
      expect(await db.select().from(changeCiLinks).where(eq(changeCiLinks.applicationId, applicationId))).toEqual([]);
      expect(await db.select({ id: changeApprovals.id }).from(changeApprovals)
        .innerJoin(changes, eq(changes.id, changeApprovals.changeId))
        .where(eq(changes.projectId, projectId))).toEqual([]);

      await appPool.query("DROP TRIGGER reject_second_project_reviewer ON change_approvals");
      const retryResponse = await request();
      expect(retryResponse.status).toBe(201);
      const savedChange = await retryResponse.json() as { id: string; status: string; cabRequired: boolean };
      expect(savedChange).toMatchObject({ status: "submitted", cabRequired: true });

      const projectChanges = await db.select({
        id: changes.id,
        status: changes.status,
      }).from(changes).where(eq(changes.projectId, projectId));
      expect(projectChanges).toEqual([{ id: savedChange.id, status: "submitted" }]);

      const [persistedChange] = await db.select().from(changes).where(eq(changes.id, savedChange.id));
      expect(persistedChange).toMatchObject({
        projectId,
        requestedById: requesterId,
        status: "submitted",
        cabRequired: true,
      });
      const projectApprovals = await db.select({
        changeId: changeApprovals.changeId,
        approverId: changeApprovals.approverId,
        decision: changeApprovals.decision,
      }).from(changeApprovals)
        .innerJoin(changes, eq(changes.id, changeApprovals.changeId))
        .where(eq(changes.projectId, projectId));
      expect(projectApprovals.map(approval => approval.changeId)).toEqual(
        Array.from({ length: eligibleApproverIds.length }, () => savedChange.id),
      );
      expect(projectApprovals.map(approval => approval.approverId).sort()).toEqual(eligibleApproverIds);
      expect(projectApprovals.every(approval => approval.decision === "pending")).toBe(true);
      expect(await db.select().from(changeCiLinks)
        .where(eq(changeCiLinks.changeRequestId, savedChange.id))).toHaveLength(1);
    } finally {
      deleteChangeSpy.mockRestore();
      await appPool.query("DROP TRIGGER IF EXISTS reject_second_project_reviewer ON change_approvals");
      await appPool.query("DROP FUNCTION IF EXISTS reject_second_project_reviewer()");
    }
  });

  it.each([
    { status: "approved", timestamp: "approvedAt" },
    { status: "in_progress", timestamp: "actualStart" },
    { status: "completed", timestamp: "actualEnd" },
  ] as const)("records and preserves the $timestamp lifecycle timestamp for a manual $status transition", async (
{
 status, timestamp 
}
) => 
{

    const userId = randomUUID()
;

    const changeId = randomUUID()
;

    await db.insert(users).values(
{

      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    
}
)
;

    await db.insert(changes).values(
{

      id: changeId, changeNumber: `TEST-${changeId}`, title: "Manual lifecycle update",
      type: "standard", status: "submitted", risk: "low",
    
}
)
;


    const update = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, 
{

      method: "PUT",
      headers: 
{
 "content-type": "application/json", "x-test-user": userId 
}
,
      body: JSON.stringify(body),
    
}
)
;


    const transitionResponse = await update(
{
 status 
}
)
;

    expect(transitionResponse.status).toBe(200)
;

    const [transitioned] = await db.select().from(changes).where(eq(changes.id, changeId))
;

    const firstTimestamp = transitioned[timestamp]
;

    expect(firstTimestamp).toBeInstanceOf(Date)
;


    const editResponse = await update(
{
 status, title: "Manual lifecycle update edited" 
}
)
;

    expect(editResponse.status).toBe(200)
;

    const [edited] = await db.select().from(changes).where(eq(changes.id, changeId))
;

    expect(edited[timestamp]?.getTime()).toBe(firstTimestamp?.getTime())
;

  
}
)
;

  it("stores and returns actualEnd when the dedicated completion action succeeds", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Dedicated completion action",
      type: "standard", status: "in_progress", risk: "low",
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
        method: "POST",
        headers: { "x-test-user": userId },
      });
      expect(response.status).toBe(200);

      const responseChange = await response.json() as { status: string; actualEnd: string };
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));

      expect(responseChange.status).toBe("completed");
      expect(responseChange.actualEnd).toBeTruthy();
      expect(savedChange.status).toBe("completed");
      expect(savedChange.actualEnd).toBeInstanceOf(Date);
      expect(new Date(responseChange.actualEnd).getTime()).toBe(savedChange.actualEnd!.getTime());
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it("preserves a server-recorded finish time when a manual edit supplies a replacement", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const savedActualEnd = new Date("2026-10-05T11:32:00.000Z");
    const forgedActualEnd = "2099-12-31T23:59:59.000Z";

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Completed change with saved finish time",
      type: "standard",
      status: "completed",
      risk: "low",
      actualEnd: savedActualEnd,
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({
          title: "Edited completed change",
          actualEnd: forgedActualEnd,
        }),
      });
      expect(response.status).toBe(200);

      const responseChange = await response.json() as { title: string; actualEnd: string };
      const [persistedChange] = await db.select().from(changes).where(eq(changes.id, changeId));

      expect(responseChange.title).toBe("Edited completed change");
      expect(new Date(responseChange.actualEnd).getTime()).toBe(savedActualEnd.getTime());
      expect(persistedChange.actualEnd?.getTime()).toBe(savedActualEnd.getTime());
      expect(persistedChange.actualEnd?.toISOString()).not.toBe(forgedActualEnd);
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it("rejects a manual reopen and preserves the saved finish time in reports", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const previousActualEnd = new Date("2024-04-15T09:30:00.000Z");

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Reopened completed change",
      type: "standard",
      status: "completed",
      risk: "low",
      actualEnd: previousActualEnd,
    });

    try {
      const reopenResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ status: "in_progress" }),
      });
      expect(reopenResponse.status).toBe(409);
      expect(await reopenResponse.json()).toMatchObject({ code: "CHANGE_STATUS_CLOSED" });

      const [afterRejectedReopen] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterRejectedReopen.status).toBe("completed");
      expect(afterRejectedReopen.actualEnd?.getTime()).toBe(previousActualEnd.getTime());

      const reportResponse = await fetch(
        `${baseUrl}/api/reports/changes?page=1&pageSize=100&cursorPaging=true&exportChangeIds=${changeId}`,
        { headers: { "x-test-user": userId } },
      );
      expect(reportResponse.status).toBe(200);
      const report = await reportResponse.json() as {
        changes: Array<{ status: string; actualEnd: string | null }>;
      };
      expect(report.changes[0]).toMatchObject({
        status: "completed",
        actualEnd: previousActualEnd.toISOString(),
      });

      const completeResponse = await fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
        method: "POST",
        headers: { "x-test-user": userId },
      });
      expect(completeResponse.status).toBe(400);
      const [afterRejectedCompletion] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterRejectedCompletion.status).toBe("completed");
      expect(afterRejectedCompletion.actualEnd?.getTime()).toBe(previousActualEnd.getTime());
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.recordId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it("rejects dedicated completion for a user without change_manage", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const roleId = randomUUID();
    const { requirePermission: realRequirePermission } =
      await vi.importActual<typeof import("./auth")>("./auth");

    await db.insert(users).values({
      id: userId, username: `employee-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Employee",
    });
    await db.insert(roles).values({
      id: roleId,
      name: `completion-test-no-manager-${roleId}`,
      isSystemRole: false,
    });
    await db.insert(userRoles).values({ userId, roleId });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Unauthorized completion",
      type: "standard", status: "in_progress", risk: "low", actualEnd: null,
    });

    try {
      expect(await storage.getUserPermissions(userId)).not.toContain("change_manage");
      authTestState.permissionMiddleware = realRequirePermission;

      const response = await fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
        method: "POST",
        headers: { "x-test-user": userId },
      });
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: "Insufficient permissions" });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("in_progress");
      expect(savedChange.actualEnd).toBeNull();
    } finally {
      authTestState.permissionMiddleware = null;
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(userRoles).where(eq(userRoles.userId, userId));
      await db.delete(roles).where(eq(roles.id, roleId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it("stores a cancellation reason without recording an actual end time", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Dedicated cancellation action",
      type: "standard", status: "in_progress", risk: "low",
    });

    try {
      const forgedCancelledAt = "2099-12-31T23:59:59.000Z";
      const manualUpdateResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ title: "Dedicated cancellation action", cancelledAt: forgedCancelledAt }),
      });
      expect(manualUpdateResponse.status).toBe(200);
      const [beforeCancellation] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(beforeCancellation.cancelledAt).toBeNull();

      const directStatusResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ status: "cancelled" }),
      });
      expect(directStatusResponse.status).toBe(400);
      const [afterRejectedDirectStatus] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterRejectedDirectStatus.status).toBe("in_progress");
      expect(afterRejectedDirectStatus.cancelledAt).toBeNull();

      const response = await fetch(`${baseUrl}/api/changes/${changeId}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ reason: "The maintenance window is no longer available." }),
      });
      expect(response.status).toBe(200);

      const responseChange = await response.json() as {
        status: string;
        actualEnd: string | null;
        cancellationReason: string;
        cancelledAt: string;
      };
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));

      expect(responseChange.status).toBe("cancelled");
      expect(responseChange.actualEnd).toBeNull();
      expect(responseChange.cancelledAt).toBeTruthy();
      expect(responseChange.cancellationReason).toBe("The maintenance window is no longer available.");
      expect(savedChange.status).toBe("cancelled");
      expect(savedChange.actualEnd).toBeNull();
      expect(savedChange.cancelledAt).toBeInstanceOf(Date);
      expect(new Date(responseChange.cancelledAt).getTime()).toBe(savedChange.cancelledAt!.getTime());
      expect(savedChange.cancellationReason).toBe("The maintenance window is no longer available.");

      const reportResponse = await fetch(
        `${baseUrl}/api/reports/changes?page=1&pageSize=100&cursorPaging=true&exportChangeIds=${changeId}`,
        { headers: { "x-test-user": userId } },
      );
      expect(reportResponse.status).toBe(200);
      const report = await reportResponse.json() as { changes: Array<{ actualEnd: string | null; cancelledAt: string | null }> };
      expect(report.changes[0]).toMatchObject({
        actualEnd: null,
        cancelledAt: responseChange.cancelledAt,
      });
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it.each(["", "   "])("requires a non-empty reason before cancelling a change (%j)", async reason => {
    const userId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Cancellation needs a reason",
      type: "standard", status: "approved", risk: "low",
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/cancel`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ reason }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: "A cancellation reason between 1 and 2000 characters is required",
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("approved");
      expect(savedChange.cancellationReason).toBeNull();
      expect(savedChange.actualEnd).toBeNull();
      expect(savedChange.cancelledAt).toBeNull();
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it.each([
    { status: "completed", decision: "approved" },
    { status: "completed", decision: "rejected" },
    { status: "cancelled", decision: "approved" },
    { status: "cancelled", decision: "rejected" },
  ] as const)("audits a late $decision vote on a $status change", async ({ status, decision }) => {
    const voterId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const voterLabel = "Late CAB Voter";

    await db.insert(users).values({
      id: voterId, username: `late-voter-${voterId}`, email: `${voterId}@example.invalid`,
      password: "test-only", firstName: "Late", lastName: "CAB Voter",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Late CAB vote audit",
      type: "standard", status, risk: "low",
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId: voterId, originalApproverId: voterId,
      approverLabel: voterLabel, decision: "pending",
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": voterId },
        body: JSON.stringify({ decision, comments: "Recorded after closure" }),
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        decision,
        lateVote: true,
        changeStatus: status,
      });

      const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(savedApproval.decision).toBe(decision);
      expect(savedApproval.decidedAt).toBeInstanceOf(Date);

      const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(audit).toMatchObject({
        userId: voterId,
        action: "UPDATE",
        tableName: "change_approvals",
        recordId: approvalId,
        recordName: `CAB approver ${voterLabel} on change ${changeId}`,
      });
      expect(audit.timestamp).toBeInstanceOf(Date);
      expect(JSON.parse(audit.oldValues!)).toMatchObject({ decision: "pending" });
      expect(JSON.parse(audit.newValues!)).toMatchObject({
        changeId,
        approverId: voterId,
        approverLabel: voterLabel,
        decision,
        comments: "Recorded after closure",
        decidedAt: savedApproval.decidedAt!.toISOString(),
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe(status);
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, voterId));
    }
  });

  it.each(["complete", "cancel"] as const)(
    "preserves the first committed %s when completion and cancellation race",
    async firstAction => {
      const managerId = randomUUID();
      const changeId = randomUUID();

      await db.insert(users).values({
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent completion and cancellation",
        type: "standard", status: "in_progress", risk: "low",
      });

      const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
      const actionReachedGuard: Record<"complete" | "cancel", () => void> = {
        complete: () => {},
        cancel: () => {},
      };
      const allowAction: Record<"complete" | "cancel", () => void> = {
        complete: () => {},
        cancel: () => {},
      };
      const actionCommitted: Record<"complete" | "cancel", () => void> = {
        complete: () => {},
        cancel: () => {},
      };
      const reachedPromises = {
        complete: new Promise<void>(resolve => { actionReachedGuard.complete = resolve; }),
        cancel: new Promise<void>(resolve => { actionReachedGuard.cancel = resolve; }),
      };
      const allowedPromises = {
        complete: new Promise<void>(resolve => { allowAction.complete = resolve; }),
        cancel: new Promise<void>(resolve => { allowAction.cancel = resolve; }),
      };
      const committedPromises = {
        complete: new Promise<void>(resolve => { actionCommitted.complete = resolve; }),
        cancel: new Promise<void>(resolve => { actionCommitted.cancel = resolve; }),
      };
      const actionForStatus = (status: unknown): "complete" | "cancel" | undefined =>
        status === "completed" ? "complete" : status === "cancelled" ? "cancel" : undefined;
      const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
        const action = id === changeId ? actionForStatus(update.status) : undefined;
        if (!action) return originalGuard(id, update, options);

        actionReachedGuard[action]();
        await allowedPromises[action];
        try {
          return await originalGuard(id, update, options);
        } finally {
          actionCommitted[action]();
        }
      });

      const request = (action: "complete" | "cancel") => fetch(`${baseUrl}/api/changes/${changeId}/${action}`, {
        method: "POST",
        headers: action === "cancel"
          ? { "content-type": "application/json", "x-test-user": managerId }
          : { "x-test-user": managerId },
        ...(action === "cancel" ? { body: JSON.stringify({ reason: "The change is no longer needed." }) } : {}),
      });
      const requests = {
        complete: request("complete"),
        cancel: request("cancel"),
      };
      const competingAction = firstAction === "complete" ? "cancel" : "complete";

      try {
        await Promise.all([reachedPromises.complete, reachedPromises.cancel]);

        allowAction[firstAction]();
        const firstResponse = await requests[firstAction];
        expect(firstResponse.status).toBe(200);
        const firstBody = await firstResponse.json() as {
          status: string;
          actualEnd: string | null;
          cancelledAt: string | null;
        };
        await committedPromises[firstAction];

        const [afterFirstCommit] = await db.select().from(changes).where(eq(changes.id, changeId));
        if (firstAction === "complete") {
          expect(firstBody.status).toBe("completed");
          expect(firstBody.actualEnd).toBeTruthy();
          expect(firstBody.cancelledAt).toBeNull();
          expect(afterFirstCommit.status).toBe("completed");
          expect(afterFirstCommit.actualEnd).toBeInstanceOf(Date);
          expect(afterFirstCommit.cancelledAt).toBeNull();
          expect(new Date(firstBody.actualEnd!).getTime()).toBe(afterFirstCommit.actualEnd!.getTime());
        } else {
          expect(firstBody.status).toBe("cancelled");
          expect(firstBody.actualEnd).toBeNull();
          expect(firstBody.cancelledAt).toBeTruthy();
          expect(afterFirstCommit.status).toBe("cancelled");
          expect(afterFirstCommit.actualEnd).toBeNull();
          expect(afterFirstCommit.cancelledAt).toBeInstanceOf(Date);
          expect(new Date(firstBody.cancelledAt!).getTime()).toBe(afterFirstCommit.cancelledAt!.getTime());
        }

        allowAction[competingAction]();
        const competingResponse = await requests[competingAction];
        expect(competingResponse.status).toBe(400);
        await competingResponse.json();

        const [afterBothActions] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(afterBothActions.status).toBe(afterFirstCommit.status);
        expect(afterBothActions.actualEnd?.getTime() ?? null).toBe(afterFirstCommit.actualEnd?.getTime() ?? null);
        expect(afterBothActions.cancelledAt?.getTime() ?? null).toBe(afterFirstCommit.cancelledAt?.getTime() ?? null);
      } finally {
        allowAction.complete();
        allowAction.cancel();
        await Promise.allSettled(Object.values(requests));
        guardSpy.mockRestore();
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, managerId));
      }
    },
    15_000,
  );

  it.each([
    { terminalAction: "complete", firstOperation: "terminal" },
    { terminalAction: "complete", firstOperation: "manual" },
    { terminalAction: "cancel", firstOperation: "terminal" },
    { terminalAction: "cancel", firstOperation: "manual" },
  ] as const)(
    "does not let a manual status edit reopen a change when $terminalAction commits $firstOperation",
    async ({ terminalAction, firstOperation }) => {
      const managerId = randomUUID();
      const changeId = randomUUID();
      const submittedAt = new Date("2026-10-01T10:00:00.000Z");
      const actualStart = new Date("2026-10-02T10:00:00.000Z");

      await db.insert(users).values({
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `TEST-${changeId}`,
        title: "Concurrent manual status and closure",
        type: "standard",
        status: "in_progress",
        risk: "low",
        submittedAt,
        actualStart,
        actualEnd: null,
        cancelledAt: null,
      });

      type Operation = "manual" | "terminal";
      const reached: Record<Operation, () => void> = { manual: () => {}, terminal: () => {} };
      const release: Record<Operation, () => void> = { manual: () => {}, terminal: () => {} };
      const committed: Record<Operation, () => void> = { manual: () => {}, terminal: () => {} };
      const reachedPromises = {
        manual: new Promise<void>(resolve => { reached.manual = resolve; }),
        terminal: new Promise<void>(resolve => { reached.terminal = resolve; }),
      };
      const releasePromises = {
        manual: new Promise<void>(resolve => { release.manual = resolve; }),
        terminal: new Promise<void>(resolve => { release.terminal = resolve; }),
      };
      const committedPromises = {
        manual: new Promise<void>(resolve => { committed.manual = resolve; }),
        terminal: new Promise<void>(resolve => { committed.terminal = resolve; }),
      };
      const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
      const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard")
        .mockImplementation(async (id, update, options) => {
          if (id !== changeId) return originalGuard(id, update, options);
          const operation: Operation = update.status === "in_progress" ? "manual" : "terminal";
          reached[operation]();
          await releasePromises[operation];
          try {
            return await originalGuard(id, update, options);
          } finally {
            committed[operation]();
          }
        });

      const manualRequest = fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ status: "in_progress", title: "Stale manual edit" }),
      });
      const terminalRequest = terminalAction === "complete"
        ? fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
            method: "POST",
            headers: { "x-test-user": managerId },
          })
        : fetch(`${baseUrl}/api/changes/${changeId}/cancel`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-test-user": managerId },
            body: JSON.stringify({ reason: "The change is no longer needed." }),
          });

      try {
        await Promise.all([reachedPromises.manual, reachedPromises.terminal]);
        const first: Operation = firstOperation;
        const second: Operation = first === "manual" ? "terminal" : "manual";

        release[first]();
        const firstResponse = first === "manual" ? await manualRequest : await terminalRequest;
        expect(firstResponse.status).toBe(200);
        await firstResponse.json();
        await committedPromises[first];

        release[second]();
        const secondResponse = second === "manual" ? await manualRequest : await terminalRequest;
        if (second === "manual") {
          expect(secondResponse.status).toBe(409);
          expect(await secondResponse.json()).toMatchObject({ code: "CHANGE_STATUS_CLOSED" });
        } else {
          expect(secondResponse.status).toBe(200);
          await secondResponse.json();
        }
        await committedPromises[second];

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        const expectedStatus = terminalAction === "complete" ? "completed" : "cancelled";
        expect(savedChange.status).toBe(expectedStatus);
        expect(savedChange.submittedAt).toEqual(submittedAt);
        expect(savedChange.actualStart).toEqual(actualStart);
        expect(savedChange.title).toBe(first === "manual" ? "Stale manual edit" : "Concurrent manual status and closure");
        if (terminalAction === "complete") {
          expect(savedChange.actualEnd).toBeInstanceOf(Date);
          expect(savedChange.cancelledAt).toBeNull();
        } else {
          expect(savedChange.actualEnd).toBeNull();
          expect(savedChange.cancelledAt).toBeInstanceOf(Date);
        }
      } finally {
        release.manual();
        release.terminal();
        await Promise.allSettled([manualRequest, terminalRequest]);
        guardSpy.mockRestore();
        await db.delete(auditLogs).where(eq(auditLogs.recordId, changeId));
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, managerId));
      }
    },
    15_000,
  );

  it("rejects dedicated completion before work starts without changing the saved change", async () => {
    const userId = randomUUID();
    const changeId = randomUUID();
    const actualEnd = new Date("2026-10-03T10:00:00.000Z");

    await db.insert(users).values({
      id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Completion before start",
      type: "standard", status: "approved", risk: "low", actualEnd,
    });

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
        method: "POST",
        headers: { "x-test-user": userId },
      });
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ message: "Change must be in progress to complete" });
      expect(savedChange.status).toBe("approved");
      expect(savedChange.actualEnd).toEqual(actualEnd);
    } finally {
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, userId));
    }
  });

  it.each([
    { status: "cancelled", actualEnd: null },
    { status: "failed", actualEnd: new Date("2026-10-03T10:00:00.000Z") },
  ] as const)(
    "rejects completion of a $status change without changing its saved status or finish time",
    async ({ status, actualEnd }) => {
      const userId = randomUUID();
      const changeId = randomUUID();
      const forgedActualEnd = new Date("2099-12-31T23:59:59.000Z");
      await db.insert(users).values({
        id: userId, username: `manager-${userId}`, email: `${userId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: `Terminal ${status} change`,
        type: "standard", status, risk: "low", actualEnd,
      });

      try {
        const response = await fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ actualEnd: forgedActualEnd.toISOString() }),
        });
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          message: "Change must be in progress to complete",
        });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe(status);
        expect(savedChange.actualEnd).toEqual(actualEnd);
        expect(savedChange.actualEnd?.getTime()).not.toBe(forgedActualEnd.getTime());
      } finally {
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, userId));
      }
    },
  );

  it("keeps actualEnd unchanged when concurrent manual completions race", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();

    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent manual completion",
      type: "standard", status: "in_progress", risk: "low",
    });

    const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
    let guardCalls = 0;
    let reportFirstGuard!: () => void;
    let reportBothGuards!: () => void;
    let releaseFirstGuard!: () => void;
    let releaseSecondGuard!: () => void;
    const firstGuardReached = new Promise<void>(resolve => { reportFirstGuard = resolve; });
    const bothGuardsReached = new Promise<void>(resolve => { reportBothGuards = resolve; });
    const allowFirstGuard = new Promise<void>(resolve => { releaseFirstGuard = resolve; });
    const allowSecondGuard = new Promise<void>(resolve => { releaseSecondGuard = resolve; });
    let firstGuardCommitted!: () => void;
    const firstCommit = new Promise<void>(resolve => { firstGuardCommitted = resolve; });
    const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
      if (id !== changeId) return originalGuard(id, update, options);

      const callNumber = ++guardCalls;
      if (callNumber === 1) {
        reportFirstGuard();
        await allowFirstGuard;
      } else if (callNumber === 2) {
        reportBothGuards();
        await firstCommit;
        await allowSecondGuard;
      }

      try {
        return await originalGuard(id, update, options);
      } finally {
        if (callNumber === 1) firstGuardCommitted();
      }
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    const requests: Promise<Response>[] = [];
    const completeManually = () => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify({ status: "completed" }),
    });

    try {
      requests.push(completeManually());
      await firstGuardReached;
      requests.push(completeManually());
      await bothGuardsReached;

      releaseFirstGuard();
      const firstResponse = await requests[0];
      expect(firstResponse.status).toBe(200);
      const firstChange = await firstResponse.json() as { actualEnd: string };
      const firstActualEnd = new Date(firstChange.actualEnd);
      expect(firstActualEnd.getTime()).toBeGreaterThan(0);

      const [afterFirstCompletion] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterFirstCompletion.actualEnd).toBeInstanceOf(Date);
      expect(afterFirstCompletion.actualEnd!.getTime()).toBe(firstActualEnd.getTime());

      releaseSecondGuard();
      const secondResponse = await requests[1];
      expect(secondResponse.status).toBe(200);
      const secondChange = await secondResponse.json() as { actualEnd: string };
      expect(new Date(secondChange.actualEnd).getTime()).toBe(firstActualEnd.getTime());

      const [afterBothCompletions] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterBothCompletions.actualEnd).toBeInstanceOf(Date);
      expect(afterBothCompletions.actualEnd!.getTime()).toBe(firstActualEnd.getTime());
    } finally {
      releaseFirstGuard();
      releaseSecondGuard();
      await Promise.allSettled(requests);
      permissionSpy.mockRestore();
      guardSpy.mockRestore();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);

  it("keeps actualEnd unchanged when dedicated and manual completions race", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();

    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent completion routes",
      type: "standard", status: "in_progress", risk: "low",
    });

    const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
    let dedicatedReachedGuard!: () => void;
    let releaseDedicated!: () => void;
    const dedicatedGuardReached = new Promise<void>(resolve => { dedicatedReachedGuard = resolve; });
    const allowDedicatedGuard = new Promise<void>(resolve => { releaseDedicated = resolve; });
    const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
      if (id === changeId && options?.allowedCurrentStatuses?.includes("in_progress")) {
        dedicatedReachedGuard();
        await allowDedicatedGuard;
      }
      return originalGuard(id, update, options);
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    let dedicatedRequest: Promise<Response> | undefined;
    try {
      dedicatedRequest = fetch(`${baseUrl}/api/changes/${changeId}/complete`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      await dedicatedGuardReached;

      const manualResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ status: "completed" }),
      });
      expect(manualResponse.status).toBe(200);
      const manualChange = await manualResponse.json() as { actualEnd: string };
      const firstActualEnd = new Date(manualChange.actualEnd);
      expect(firstActualEnd.getTime()).toBeGreaterThan(0);

      const [afterManualCompletion] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterManualCompletion.actualEnd?.getTime()).toBe(firstActualEnd.getTime());

      releaseDedicated();
      const dedicatedResponse = await dedicatedRequest;
      expect(dedicatedResponse.status).toBe(400);
      expect(await dedicatedResponse.json()).toMatchObject({
        message: "Change must be in progress to complete",
      });

      const [afterBothRequests] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterBothRequests.status).toBe("completed");
      expect(afterBothRequests.actualEnd?.getTime()).toBe(firstActualEnd.getTime());
    } finally {
      releaseDedicated();
      if (dedicatedRequest) await Promise.allSettled([dedicatedRequest]);
      permissionSpy.mockRestore();
      guardSpy.mockRestore();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);


  it.each(["pending", null] as const)(
    "accepts exactly one of two competing votes when the original decision is %s",
    async initial => 
{

      const userId = randomUUID()
;

      const changeId = randomUUID()
;

      const approvalId = randomUUID()
;

      await db.insert(users).values(
{

        id: userId, username: `voter-${userId}`, email: `${userId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Voter",
      
}
)
;

      await db.insert(changes).values(
{

        id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent CAB vote",
        status: "submitted",
      
}
)
;

      await db.insert(changeApprovals).values(
{

        id: approvalId, changeId, approverId: userId, originalApproverId: userId,
        approverLabel: "CAB Voter", decision: initial,
      
}
)
;


      // Hold each request after its initial read, so both see the same uncast
      // approval before either reaches the real conditional UPDATE.
      const originalRead = storage.getChangeApprovals.bind(storage)
;

      let arrived = 0
;

      let release!: () => void
;

      const bothRead = new Promise<void>(resolve => 
{
 release = resolve
;
 
}
)
;

      const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => 
{

        const rows = await originalRead(id)
;

        if (id === changeId && arrived < 2) 
{

          arrived++
;

          if (arrived === 2) release()
;

          await bothRead
;

        
}

        return rows
;

      
}
)
;


      try 
{

        const path = `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`
;

        const cast = (decision: string) => fetch(path, 
{

          method: "PUT",
          headers: 
{
 "content-type": "application/json", "x-test-user": userId 
}
,
          body: JSON.stringify(
{
 decision, comments: `Vote: ${decision}` 
}
),
        
}
)
;

        const responses = await Promise.all([cast("approved"), cast("rejected")])
;

        if (arrived !== 2) 
{

          throw new Error(`Both requests did not reach the approval read: ${JSON.stringify(await Promise.all(responses.map(async response => ({ status: response.status, body: await response.text() }))))}`)
;

        
}

        expect(arrived).toBe(2)
;

        expect(responses.map(response => response.status).sort()).toEqual([200, 409])
;

        const winner = responses.find(response => response.status === 200)!
;

        const loser = responses.find(response => response.status === 409)!
;

        const recorded = await winner.json() as 
{
 id: string
;
 decision: string
;
 comments: string 
}
;

        expect(recorded.id).toBe(approvalId)
;

        expect(recorded.decision).toMatch(/^(approved|rejected)$/)
;

        expect(recorded.comments).toBe(`Vote: ${recorded.decision}`)
;

        expect((await loser.json()).message).toMatch(/already voted on|already been recorded/)
;


        const [saved] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId))
;

        expect(saved).toMatchObject(
{

          decision: recorded.decision, comments: recorded.comments, approverId: userId,
        
}
)
;

        expect(saved.decidedAt).toBeInstanceOf(Date)
;

      
}
 finally 
{

        readSpy.mockRestore()
;

      
}

    
}
,
    15_000,
  )
;


  it.each(["vote", "removal"] as const)(
    "keeps only the %s when a vote races an assignment removal",
    async first => 
{

      const voterId = randomUUID()
;

      const managerId = randomUUID()
;

      const changeId = randomUUID()
;

      const approvalId = randomUUID()
;

      await db.insert(users).values([
        
{
 id: voterId, username: `voter-${voterId}`, email: `${voterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
        
{
 id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" 
}
,
      ])
;

      await db.insert(changes).values(
{

        id: changeId, changeNumber: `TEST-${changeId}`, title: "Vote versus removal",
        status: "submitted",
      
}
)
;

      await db.insert(changeApprovals).values(
{

        id: approvalId, changeId, approverId: voterId, originalApproverId: voterId,
        approverLabel: "CAB Voter", decision: "pending",
      
}
)
;


      // Both HTTP handlers must read the same pending row before either writes.
      const originalRead = storage.getChangeApprovals.bind(storage)
;

      let arrived = 0
;

      let releaseReads!: () => void
;

      const bothRead = new Promise<void>(resolve => 
{
 releaseReads = resolve
;
 
}
)
;

      const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => 
{

        const rows = await originalRead(id)
;

        if (id === changeId && arrived < 2) 
{

          expect(rows.find(row => row.id === approvalId)).toMatchObject(
{

            decision: "pending", removedAt: null,
          
}
)
;

          if (++arrived === 2) releaseReads()
;

          await bothRead
;

        
}

        return rows
;

      
}
)
;

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never)
;


      // Release the second storage call only after the first real DB update
      // commits. This covers both possible outcomes without replacing either UPDATE.
      let releaseSecond!: () => void
;

      const firstFinished = new Promise<void>(resolve => 
{
 releaseSecond = resolve
;
 
}
)
;

      const originalVote = storage.updateChangeApproval.bind(storage)
;

      const originalRemove = storage.removeChangeApproval.bind(storage)
;

      const voteSpy = vi.spyOn(storage, "updateChangeApproval").mockImplementation(async (...args) => 
{

        if (first === "removal") await firstFinished
;

        try 
{

          return await originalVote(...args)
;

        
}
 finally 
{

          if (first === "vote") releaseSecond()
;

        
}

      
}
)
;

      const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => 
{

        if (first === "vote") await firstFinished
;

        try 
{

          return await originalRemove(...args)
;

        
}
 finally 
{

          if (first === "removal") releaseSecond()
;

        
}

      
}
)
;


      try 
{

        const path = `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`
;

        const [vote, removal] = await Promise.all([
          fetch(path, 
{

            method: "PUT",
            headers: 
{
 "content-type": "application/json", "x-test-user": voterId 
}
,
            body: JSON.stringify(
{
 decision: "approved", comments: "Approved in race" 
}
),
          
}
),
          fetch(path, 
{
 method: "DELETE", headers: 
{
 "x-test-user": managerId 
}
 
}
),
        ])
;

        expect(arrived).toBe(2)
;

        expect([vote.status, removal.status].sort()).toEqual([200, 409])
;

        expect([vote.status, removal.status]).toEqual(first === "vote" ? [200, 409] : [409, 200])
;

        const loser = first === "vote" ? removal : vote
;

        expect((await loser.json()).message).toBe("This CAB approval was already voted on or removed")
;

        if (first === "vote") 
{

          expect(await vote.json()).toMatchObject(
{
 id: approvalId, decision: "approved" 
}
)
;

        
}
 else 
{

          expect(await removal.json()).toEqual(
{
 success: true 
}
)
;

        
}


        const [saved] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId))
;

        expect(saved).toMatchObject(
{

          decision: first === "vote" ? "approved" : "pending",
          comments: first === "vote" ? "Approved in race" : null,
          removedById: first === "removal" ? managerId : null,
          removedByLabel: first === "removal" ? "CAB Manager" : null,
        
}
)
;

        expect(saved.decidedAt instanceof Date).toBe(first === "vote")
;

        expect(saved.removedAt instanceof Date).toBe(first === "removal")
;

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

        expect(savedChange.status).toBe(first === "vote" ? "approved" : "submitted")
;

        const history = await storage.getAllChangeApprovalRecords(changeId)
;

        expect(history).toHaveLength(1)
;

        expect(history[0].id).toBe(approvalId)
;

        expect((await storage.getChangeApprovals(changeId)).map(row => row.id))
          .toEqual(first === "vote" ? [approvalId] : [])
;

      
}
 finally 
{

        readSpy.mockRestore()
;

        permissionSpy.mockRestore()
;

        auditSpy.mockRestore()
;

        voteSpy.mockRestore()
;

        removeSpy.mockRestore()
;

      
}

    
}
,
    15_000,
  )
;


  it("approves a change when removing the last pending member leaves only approved votes", async () => 
{

    const managerId = randomUUID()
;

    const approvedVoterId = randomUUID()
;

    const pendingVoterId = randomUUID()
;

    const changeId = randomUUID()
;

    const approvedId = randomUUID()
;

    const pendingId = randomUUID()
;

    await db.insert(users).values([
      
{
 id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" 
}
,
      
{
 id: approvedVoterId, username: `voter-${approvedVoterId}`, email: `${approvedVoterId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
      
{
 id: pendingVoterId, username: `voter-${pendingVoterId}`, email: `${pendingVoterId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
    ])
;

    await db.insert(changes).values(
{

      id: changeId, changeNumber: `TEST-${changeId}`, title: "Remove final pending CAB member",
      status: "submitted",
    
}
)
;

    await db.insert(changeApprovals).values([
      
{
 id: approvedId, changeId, approverId: approvedVoterId, originalApproverId: approvedVoterId,
        approverLabel: "CAB Voter", decision: "approved", decidedAt: new Date() 
}
,
      
{
 id: pendingId, changeId, approverId: pendingVoterId, originalApproverId: pendingVoterId,
        approverLabel: "CAB Voter", decision: "pending" 
}
,
    ])
;

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never)
;


    try 
{

      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${pendingId}`, 
{

        method: "DELETE",
        headers: 
{
 "x-test-user": managerId 
}
,
      
}
)
;

      expect(response.status).toBe(200)
;

      expect(await response.json()).toEqual(
{
 success: true 
}
)
;


      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

      expect(savedChange.status).toBe("approved")
;

      expect(savedChange.approvedAt).toBeInstanceOf(Date)
;

      const active = await storage.getChangeApprovals(changeId)
;

      expect(active).toHaveLength(1)
;

      expect(active[0]).toMatchObject(
{
 id: approvedId, decision: "approved" 
}
)
;

      const [removed] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, pendingId))
;

      expect(removed.removedAt).toBeInstanceOf(Date)
;

      expect(removed.removedById).toBe(managerId)
;

    
}
 finally 
{

      permissionSpy.mockRestore()
;

      auditSpy.mockRestore()
;

    
}

  
}
)
;


  it("keeps one accurate removal record when managers concurrently remove the same CAB assignment", async () => {
    const managerAId = randomUUID();
    const managerBId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();

    await db.insert(users).values([
      {
        id: managerAId,
        username: `manager-${managerAId}`,
        email: `${managerAId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Manager A",
      },
      {
        id: managerBId,
        username: `manager-${managerBId}`,
        email: `${managerBId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Manager B",
      },
      {
        id: approverId,
        username: `approver-${approverId}`,
        email: `${approverId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Approver",
      },
    ]);

    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Concurrent removal of one CAB assignment",
      status: "submitted",
    });

    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "CAB Approver",
      decision: "pending",
    });

    // Ensure both route-level reads see the active assignment before either
    // request reaches the real transactional removal.
    const originalRead = storage.getChangeApprovals.bind(storage);
    let readCount = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>(resolve => {
      releaseReads = resolve;
    });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (id === changeId && readCount < 2) {
        if (++readCount === 2) releaseReads();
        await bothRead;
      }
      return rows;
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    try {
      const remove = (managerId: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        { method: "DELETE", headers: { "x-test-user": managerId } },
      );
      const responses = await Promise.all([remove(managerAId), remove(managerBId)]);

      expect(readCount).toBe(2);
      expect(responses.map(response => response.status).sort()).toEqual([200, 409]);

      const winnerIndex = responses.findIndex(response => response.status === 200);
      const loserIndex = 1 - winnerIndex;
      const winnerId = winnerIndex === 0 ? managerAId : managerBId;
      const winnerLabel = winnerIndex === 0 ? "CAB Manager A" : "CAB Manager B";

      expect(await responses[winnerIndex].json()).toEqual({ success: true });
      expect(await responses[loserIndex].json()).toMatchObject({
        message: "This CAB approval was already voted on or removed",
      });

      const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        id: approvalId,
        decision: "pending",
        removedById: winnerId,
        removedByLabel: winnerLabel,
      });
      expect(history[0].removedAt).toBeInstanceOf(Date);
      expect(await storage.getChangeApprovals(changeId)).toEqual([]);

      const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(audit).toMatchObject({
        userId: winnerId,
        action: "DELETE",
        tableName: "change_approvals",
        recordId: approvalId,
      });
      expect(JSON.parse(audit.newValues!)).toMatchObject({
        removedById: winnerId,
      });
    } finally {
      readSpy.mockRestore();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("recalculates status after concurrent removals leave only approved CAB members", async () => 
{

    const managerAId = randomUUID()
;

    const managerBId = randomUUID()
;

    const approvedVoterId = randomUUID()
;

    const pendingVoterAId = randomUUID()
;

    const pendingVoterBId = randomUUID()
;

    const changeId = randomUUID()
;

    const approvedId = randomUUID()
;

    const pendingAId = randomUUID()
;

    const pendingBId = randomUUID()
;

    await db.insert(users).values([
      
{
 id: managerAId, username: `manager-${managerAId}`, email: `${managerAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager A" 
}
,
      
{
 id: managerBId, username: `manager-${managerBId}`, email: `${managerBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager B" 
}
,
      
{
 id: approvedVoterId, username: `voter-${approvedVoterId}`, email: `${approvedVoterId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" 
}
,
      
{
 id: pendingVoterAId, username: `voter-${pendingVoterAId}`, email: `${pendingVoterAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" 
}
,
      
{
 id: pendingVoterBId, username: `voter-${pendingVoterBId}`, email: `${pendingVoterBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" 
}
,
    ])
;

    await db.insert(changes).values(
{

      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent CAB member removals",
      status: "submitted",
    
}
)
;

    await db.insert(changeApprovals).values([
      
{
 id: approvedId, changeId, approverId: approvedVoterId, originalApproverId: approvedVoterId,
        approverLabel: "CAB Approver", decision: "approved", decidedAt: new Date() 
}
,
      
{
 id: pendingAId, changeId, approverId: pendingVoterAId, originalApproverId: pendingVoterAId,
        approverLabel: "CAB Approver", decision: "pending" 
}
,
      
{
 id: pendingBId, changeId, approverId: pendingVoterBId, originalApproverId: pendingVoterBId,
        approverLabel: "CAB Approver", decision: "pending" 
}
,
    ])
;


    // Both requests must pass their route-level membership read before either
    // removal reaches storage, then enter the real database operation together.
    const originalRead = storage.getChangeApprovals.bind(storage)
;

    let readCount = 0
;

    let releaseReads!: () => void
;

    const bothRead = new Promise<void>(resolve => 
{
 releaseReads = resolve
;
 
}
)
;

    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => 
{

      const rows = await originalRead(id)
;

      if (id === changeId && readCount < 2) 
{

        if (++readCount === 2) releaseReads()
;

        await bothRead
;

      
}

      return rows
;

    
}
)
;

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

    const originalRemove = storage.removeChangeApproval.bind(storage)
;

    let removalCount = 0
;

    let releaseRemovals!: () => void
;

    const bothRemovals = new Promise<void>(resolve => 
{
 releaseRemovals = resolve
;
 
}
)
;

    const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => 
{

      if (++removalCount === 2) releaseRemovals()
;

      await bothRemovals
;

      return originalRemove(...args)
;

    
}
)
;


    try 
{

      const remove = (approvalId: string, managerId: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        
{
 method: "DELETE", headers: 
{
 "x-test-user": managerId 
}
 
}
,
      )
;

      const responses = await Promise.all([
        remove(pendingAId, managerAId),
        remove(pendingBId, managerBId),
      ])
;

      expect(readCount).toBe(2)
;

      expect(removalCount).toBe(2)
;

      expect(responses.map(response => response.status)).toEqual([200, 200])
;

      expect(await Promise.all(responses.map(response => response.json())))
        .toEqual([
{
 success: true 
}
, 
{
 success: true 
}
])
;


      const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId))
;

      expect(history).toHaveLength(3)
;

      expect(history.find(row => row.id === pendingAId))
        .toMatchObject(
{
 decision: "pending", removedById: managerAId 
}
)
;

      expect(history.find(row => row.id === pendingBId))
        .toMatchObject(
{
 decision: "pending", removedById: managerBId 
}
)
;

      expect(history.find(row => row.id === pendingAId)?.removedAt).toBeInstanceOf(Date)
;

      expect(history.find(row => row.id === pendingBId)?.removedAt).toBeInstanceOf(Date)
;

      const removalAudits = await Promise.all(
        [pendingAId, pendingBId].map(async approvalId => {
          const events = await db.select().from(auditLogs)
            .where(eq(auditLogs.recordId, approvalId));
          expect(events).toHaveLength(1);
          return events[0];
        }),
      );
      expect(removalAudits).toEqual(expect.arrayContaining([
        expect.objectContaining({
          userId: managerAId,
          action: "DELETE",
          tableName: "change_approvals",
          recordId: pendingAId,
          recordName: `CAB approver CAB Approver on change ${changeId}`,
        }),
        expect.objectContaining({
          userId: managerBId,
          action: "DELETE",
          tableName: "change_approvals",
          recordId: pendingBId,
          recordName: `CAB approver CAB Approver on change ${changeId}`,
        }),
      ]));
      expect(JSON.parse(removalAudits[0].newValues!)).toMatchObject({
        changeId,
        approverId: pendingVoterAId,
        removedById: managerAId,
      });
      expect(JSON.parse(removalAudits[1].newValues!)).toMatchObject({
        changeId,
        approverId: pendingVoterBId,
        removedById: managerBId,
      });

      const active = await storage.getChangeApprovals(changeId)
;

      expect(active.map(row => row.id)).toEqual([approvedId])
;

      expect(active[0].decision).toBe("approved")
;


      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

      expect(savedChange.status).toBe("approved")
;

      expect(savedChange.approvedAt).toBeInstanceOf(Date)
;

    
}
 finally 
{

      readSpy.mockRestore()
;

      permissionSpy.mockRestore()
;

      removeSpy.mockRestore()
;

    
}

  
}
, 15_000)
;


  it("writes separate audit events when one manager concurrently removes multiple CAB assignments", async () => {
    const managerId = randomUUID();
    const approverAId = randomUUID();
    const approverBId = randomUUID();
    const changeId = randomUUID();
    const approvalAId = randomUUID();
    const approvalBId = randomUUID();

    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverAId, username: `approver-${approverAId}`, email: `${approverAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver A",
      },
      {
        id: approverBId, username: `approver-${approverBId}`, email: `${approverBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver B",
      },
    ]);

    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Concurrent CAB removals by one manager",
      status: "submitted",
    });

    await db.insert(changeApprovals).values([
      {
        id: approvalAId, changeId, approverId: approverAId, originalApproverId: approverAId,
        approverLabel: "CAB Approver A", decision: "pending",
      },
      {
        id: approvalBId, changeId, approverId: approverBId, originalApproverId: approverBId,
        approverLabel: "CAB Approver B", decision: "pending",
      },
    ]);

    // Both requests must pass their route-level membership read before either
    // removal reaches the real transactional operation.
    const originalRead = storage.getChangeApprovals.bind(storage);
    let readCount = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>(resolve => {
      releaseReads = resolve;
    });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (id === changeId && readCount < 2) {
        if (++readCount === 2) releaseReads();
        await bothRead;
      }
      return rows;
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    const originalRemove = storage.removeChangeApproval.bind(storage);
    let removalCount = 0;
    let releaseRemovals!: () => void;
    const bothRemovals = new Promise<void>(resolve => {
      releaseRemovals = resolve;
    });
    const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => {
      if (++removalCount === 2) releaseRemovals();
      await bothRemovals;
      return originalRemove(...args);
    });

    try {
      const remove = (approvalId: string, ipAddress: string, userAgent: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        {
          method: "DELETE",
          headers: {
            "x-test-user": managerId,
            "x-forwarded-for": ipAddress,
            "user-agent": userAgent,
          },
        },
      );
      const responses = await Promise.all([
        remove(approvalAId, "198.51.100.41", "cab-removal-test-a"),
        remove(approvalBId, "198.51.100.42", "cab-removal-test-b"),
      ]);

      expect(readCount).toBe(2);
      expect(removalCount).toBe(2);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      expect(await Promise.all(responses.map(response => response.json())))
        .toEqual([{ success: true }, { success: true }]);

      const approvalHistory = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(approvalHistory).toHaveLength(2);
      expect(approvalHistory).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: approvalAId, removedById: managerId }),
        expect.objectContaining({ id: approvalBId, removedById: managerId }),
      ]));

      const auditEvents = await Promise.all([approvalAId, approvalBId].map(async approvalId => {
        const events = await db.select().from(auditLogs)
          .where(eq(auditLogs.recordId, approvalId));
        expect(events).toHaveLength(1);
        return events[0];
      }));
      expect(auditEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({
          userId: managerId,
          action: "DELETE",
          tableName: "change_approvals",
          recordId: approvalAId,
          ipAddress: "198.51.100.41",
          userAgent: "cab-removal-test-a",
        }),
        expect.objectContaining({
          userId: managerId,
          action: "DELETE",
          tableName: "change_approvals",
          recordId: approvalBId,
          ipAddress: "198.51.100.42",
          userAgent: "cab-removal-test-b",
        }),
      ]));
      expect(JSON.parse(auditEvents[0].newValues!)).toMatchObject({
        changeId,
        approverId: approverAId,
        removedById: managerId,
      });
      expect(JSON.parse(auditEvents[1].newValues!)).toMatchObject({
        changeId,
        approverId: approverBId,
        removedById: managerId,
      });
    } finally {
      readSpy.mockRestore();
      permissionSpy.mockRestore();
      removeSpy.mockRestore();
    }
  }, 15_000);

  it("keeps removal audit records attached to the correct changes when one manager removes across changes", async () => {
    const managerId = randomUUID();
    const approverAId = randomUUID();
    const approverBId = randomUUID();
    const changeAId = randomUUID();
    const changeBId = randomUUID();
    const approvalAId = randomUUID();
    const approvalBId = randomUUID();
    const changeIds = new Set([changeAId, changeBId]);

    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverAId, username: `approver-${approverAId}`, email: `${approverAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver A",
      },
      {
        id: approverBId, username: `approver-${approverBId}`, email: `${approverBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver B",
      },
    ]);
    await db.insert(changes).values([
      {
        id: changeAId, changeNumber: `TEST-${changeAId}`, title: "First concurrent CAB removal",
        status: "submitted",
      },
      {
        id: changeBId, changeNumber: `TEST-${changeBId}`, title: "Second concurrent CAB removal",
        status: "submitted",
      },
    ]);
    await db.insert(changeApprovals).values([
      {
        id: approvalAId, changeId: changeAId, approverId: approverAId, originalApproverId: approverAId,
        approverLabel: "CAB Approver A", decision: "pending",
      },
      {
        id: approvalBId, changeId: changeBId, approverId: approverBId, originalApproverId: approverBId,
        approverLabel: "CAB Approver B", decision: "pending",
      },
    ]);

    const originalRead = storage.getChangeApprovals.bind(storage);
    let readCount = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>(resolve => {
      releaseReads = resolve;
    });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (changeIds.has(id) && readCount < 2) {
        if (++readCount === 2) releaseReads();
        await bothRead;
      }
      return rows;
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    try {
      const remove = (changeId: string, approvalId: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        { method: "DELETE", headers: { "x-test-user": managerId } },
      );
      const responses = await Promise.all([
        remove(changeAId, approvalAId),
        remove(changeBId, approvalBId),
      ]);

      expect(readCount).toBe(2);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      expect(await Promise.all(responses.map(response => response.json())))
        .toEqual([{ success: true }, { success: true }]);

      const history = await db.select().from(changeApprovals);
      expect(history).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: approvalAId, changeId: changeAId, removedById: managerId }),
        expect.objectContaining({ id: approvalBId, changeId: changeBId, removedById: managerId }),
      ]));
      expect(history.find(row => row.id === approvalAId)?.removedAt).toBeInstanceOf(Date);
      expect(history.find(row => row.id === approvalBId)?.removedAt).toBeInstanceOf(Date);

      const auditA = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalAId));
      const auditB = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalBId));
      expect(auditA).toHaveLength(1);
      expect(auditB).toHaveLength(1);
      expect(auditA[0]).toMatchObject({
        userId: managerId,
        action: "DELETE",
        tableName: "change_approvals",
        recordId: approvalAId,
         recordName: `CAB approver CAB Approver A on change ${changeAId}`,
      });
      expect(JSON.parse(auditA[0].newValues!)).toMatchObject({
        changeId: changeAId, approverId: approverAId, removedById: managerId,
      });
      expect(auditB[0]).toMatchObject({
        userId: managerId,
        action: "DELETE",
        tableName: "change_approvals",
        recordId: approvalBId,
         recordName: `CAB approver CAB Approver B on change ${changeBId}`,
      });
      expect(JSON.parse(auditB[0].newValues!)).toMatchObject({
        changeId: changeBId, approverId: approverBId, removedById: managerId,
      });
    } finally {
      readSpy.mockRestore();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("keeps successful removal history when another concurrent removal fails", async () => {
    const managerId = randomUUID();
    const failedApproverId = randomUUID();
    const successfulApproverId = randomUUID();
    const failedChangeId = randomUUID();
    const successfulChangeId = randomUUID();
    const failedApprovalId = randomUUID();
    const successfulApprovalId = randomUUID();
    const changeIds = new Set([failedChangeId, successfulChangeId]);
    const triggerName = `reject_cab_removal_${failedApprovalId.replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;
    let triggerInstalled = false;

    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: failedApproverId, username: `approver-${failedApproverId}`, email: `${failedApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Failed Approver",
      },
      {
        id: successfulApproverId, username: `approver-${successfulApproverId}`,
        email: `${successfulApproverId}@example.invalid`, password: "test-only",
        firstName: "CAB", lastName: "Successful Approver",
      },
    ]);
    await db.insert(changes).values([
      {
        id: failedChangeId, changeNumber: `TEST-${failedChangeId}`, title: "Failed concurrent CAB removal",
        status: "submitted",
      },
      {
        id: successfulChangeId, changeNumber: `TEST-${successfulChangeId}`,
        title: "Successful concurrent CAB removal", status: "submitted",
      },
    ]);
    await db.insert(changeApprovals).values([
      {
        id: failedApprovalId, changeId: failedChangeId, approverId: failedApproverId,
        originalApproverId: failedApproverId, approverLabel: "Failed CAB Approver", decision: "pending",
      },
      {
        id: successfulApprovalId, changeId: successfulChangeId, approverId: successfulApproverId,
        originalApproverId: successfulApproverId, approverLabel: "Successful CAB Approver", decision: "pending",
      },
    ]);

    const originalRead = storage.getChangeApprovals.bind(storage);
    let readCount = 0;
    let releaseReads!: () => void;
    const bothRead = new Promise<void>(resolve => {
      releaseReads = resolve;
    });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (changeIds.has(id) && readCount < 2) {
        if (++readCount === 2) releaseReads();
        await bothRead;
      }
      return rows;
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    try {
      await appPool.query(`
        CREATE FUNCTION ${functionName}() RETURNS trigger AS $$
        BEGIN
          IF NEW.table_name = 'change_approvals'
            AND NEW.action = 'DELETE'
            AND NEW.record_id = '${failedApprovalId}' THEN
            RAISE EXCEPTION 'simulated audit storage outage';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER ${triggerName}
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION ${functionName}();
      `);
      triggerInstalled = true;

      const remove = (changeId: string, approvalId: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        { method: "DELETE", headers: { "x-test-user": managerId } },
      );
      const responses = await Promise.all([
        remove(failedChangeId, failedApprovalId),
        remove(successfulChangeId, successfulApprovalId),
      ]);

      expect(readCount).toBe(2);
      expect(responses.map(response => response.status)).toEqual([503, 200]);
      expect(await responses[0].json()).toMatchObject({ code: "CAB_AUDIT_UNAVAILABLE" });
      expect(await responses[1].json()).toEqual({ success: true });

      const [failedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, failedApprovalId));
      const [successfulApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, successfulApprovalId));
      expect(failedApproval).toMatchObject({
        id: failedApprovalId, changeId: failedChangeId, decision: "pending",
        removedAt: null, removedById: null,
      });
      expect(successfulApproval).toMatchObject({
        id: successfulApprovalId, changeId: successfulChangeId, decision: "pending",
        removedById: managerId,
      });
      expect(successfulApproval.removedAt).toBeInstanceOf(Date);
      expect(await storage.getChangeApprovals(failedChangeId)).toHaveLength(1);
      expect(await storage.getChangeApprovals(successfulChangeId)).toEqual([]);

      const failedAudits = await db.select().from(auditLogs).where(eq(auditLogs.recordId, failedApprovalId));
      const successfulAudits = await db.select().from(auditLogs)
        .where(eq(auditLogs.recordId, successfulApprovalId));
      expect(failedAudits).toHaveLength(0);
      expect(successfulAudits).toHaveLength(1);
      expect(successfulAudits[0]).toMatchObject({
        userId: managerId,
        action: "DELETE",
        tableName: "change_approvals",
        recordId: successfulApprovalId,
      });
      expect(JSON.parse(successfulAudits[0].newValues!)).toMatchObject({
        changeId: successfulChangeId,
        approverId: successfulApproverId,
        removedById: managerId,
      });
    } finally {
      if (triggerInstalled) {
        await appPool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON audit_logs`);
        await appPool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
      readSpy.mockRestore();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("keeps an active rejection when multiple pending CAB assignments are removed concurrently", async () => {
    const managerAId = randomUUID();
    const managerBId = randomUUID();
    const rejectedVoterId = randomUUID();
    const pendingVoterAId = randomUUID();
    const pendingVoterBId = randomUUID();
    const changeId = randomUUID();
    const rejectedApprovalId = randomUUID();
    const pendingApprovalAId = randomUUID();
    const pendingApprovalBId = randomUUID();
    const rejectedAt = new Date();

    await db.insert(users).values([
      {
        id: managerAId, username: `manager-${managerAId}`, email: `${managerAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager A",
      },
      {
        id: managerBId, username: `manager-${managerBId}`, email: `${managerBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager B",
      },
      {
        id: rejectedVoterId, username: `voter-${rejectedVoterId}`, email: `${rejectedVoterId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
      {
        id: pendingVoterAId, username: `voter-${pendingVoterAId}`, email: `${pendingVoterAId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
      {
        id: pendingVoterBId, username: `voter-${pendingVoterBId}`, email: `${pendingVoterBId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
    ]);

    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Concurrent removals preserve CAB rejection",
      status: "rejected",
      cabRequired: true,
    });

    await db.insert(changeApprovals).values([
      {
        id: rejectedApprovalId,
        changeId,
        approverId: rejectedVoterId,
        originalApproverId: rejectedVoterId,
        approverLabel: "CAB Approver",
        decision: "rejected",
        decidedAt: rejectedAt,
      },
      {
        id: pendingApprovalAId,
        changeId,
        approverId: pendingVoterAId,
        originalApproverId: pendingVoterAId,
        approverLabel: "CAB Approver",
        decision: "pending",
      },
      {
        id: pendingApprovalBId,
        changeId,
        approverId: pendingVoterBId,
        originalApproverId: pendingVoterBId,
        approverLabel: "CAB Approver",
        decision: "pending",
      },
    ]);

    const removals = await Promise.all([
      storage.removeChangeApproval(pendingApprovalAId, managerAId),
      storage.removeChangeApproval(pendingApprovalBId, managerBId),
    ]);

    expect(removals.map(row => row?.id).sort()).toEqual([pendingApprovalAId, pendingApprovalBId].sort());

    const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
    expect(history).toHaveLength(3);
    expect(history.find(row => row.id === rejectedApprovalId)).toMatchObject({
      decision: "rejected",
      approverId: rejectedVoterId,
      removedAt: null,
      decidedAt: rejectedAt,
    });
    expect(history.find(row => row.id === pendingApprovalAId)).toMatchObject({
      decision: "pending",
      removedById: managerAId,
      removedByLabel: "CAB Manager A",
    });
    expect(history.find(row => row.id === pendingApprovalBId)).toMatchObject({
      decision: "pending",
      removedById: managerBId,
      removedByLabel: "CAB Manager B",
    });
    expect(history.find(row => row.id === pendingApprovalAId)?.removedAt).toBeInstanceOf(Date);
    expect(history.find(row => row.id === pendingApprovalBId)?.removedAt).toBeInstanceOf(Date);

    const active = await storage.getChangeApprovals(changeId);
    expect(active.map(row => row.id)).toEqual([rejectedApprovalId]);
    expect(active[0]).toMatchObject({ decision: "rejected", approverId: rejectedVoterId });

    const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
    expect(savedChange.status).toBe("rejected");
    expect(savedChange.approvedAt).toBeNull();
  }, 15_000);

  it.each(["manual-update", "removal"] as const)(
    "keeps status and active CAB membership accurate when the %s commits first",
    async first =>
{

      const managerId = randomUUID()
;

      const approvedVoterId = randomUUID()
;

      const pendingVoterId = randomUUID()
;

      const changeId = randomUUID()
;

      const approvedId = randomUUID()
;

      const pendingId = randomUUID()
;

      await db.insert(users).values([
        
{
 id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" 
}
,
        
{
 id: approvedVoterId, username: `voter-${approvedVoterId}`, email: `${approvedVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" 
}
,
        
{
 id: pendingVoterId, username: `voter-${pendingVoterId}`, email: `${pendingVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" 
}
,
      ])
;

      await db.insert(changes).values(
{

        id: changeId, changeNumber: `TEST-${changeId}`, title: "Manual status versus CAB removal",
        status: "submitted", cabRequired: true,
      
}
)
;

      await db.insert(changeApprovals).values([
        
{
 id: approvedId, changeId, approverId: approvedVoterId, originalApproverId: approvedVoterId,
          approverLabel: "CAB Approver", decision: "approved", decidedAt: new Date() 
}
,
        
{
 id: pendingId, changeId, approverId: pendingVoterId, originalApproverId: pendingVoterId,
          approverLabel: "CAB Approver", decision: "pending" 
}
,
      ])
;


      // Hold both real storage operations until each request has arrived, then
      // allow the selected operation to commit before the other one proceeds.
      let arrived = 0
;

      let releaseBoth!: () => void
;

      const bothArrived = new Promise<void>(resolve => 
{
 releaseBoth = resolve
;
 
}
)
;

      const rendezvous = async () => 
{

        if (++arrived === 2) releaseBoth()
;

        await bothArrived
;

      
}
;

      let releaseSecond!: () => void
;

      const firstCommitted = new Promise<void>(resolve => 
{
 releaseSecond = resolve
;
 
}
)
;

      const originalManualUpdate = storage.updateChangeWithCabStatusGuard.bind(storage)
;

      const originalRemove = storage.removeChangeApproval.bind(storage)
;

      const manualUpdateSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (...args) => 
{

        await rendezvous()
;

        if (first === "removal") await firstCommitted
;

        try 
{

          return await originalManualUpdate(...args)
;

        
}
 finally 
{

          if (first === "manual-update") releaseSecond()
;

        
}

      
}
)
;

      const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => 
{

        await rendezvous()
;

        if (first === "manual-update") await firstCommitted
;

        try 
{

          return await originalRemove(...args)
;

        
}
 finally 
{

          if (first === "removal") releaseSecond()
;

        
}

      
}
)
;

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never)
;


      try 
{

        const [manual, removal] = await Promise.all([
          fetch(`${baseUrl}/api/changes/${changeId}`, 
{

            method: "PUT",
            headers: 
{
 "content-type": "application/json", "x-test-user": managerId 
}
,
            body: JSON.stringify(
{
 status: "in_progress" 
}
),
          
}
),
          fetch(`${baseUrl}/api/changes/${changeId}/approvals/${pendingId}`, 
{

            method: "DELETE",
            headers: 
{
 "x-test-user": managerId 
}
,
          
}
),
        ])
;

        expect(arrived).toBe(2)
;

        expect(removal.status).toBe(200)
;

        expect(await removal.json()).toEqual(
{
 success: true 
}
)
;

        if (first === "manual-update") 
{

          expect(manual.status).toBe(403)
;

          expect(await manual.json()).toMatchObject(
{
 code: "CAB_PENDING" 
}
)
;

        
}
 else 
{

          expect(manual.status).toBe(200)
;

          expect((await manual.json()).status).toBe("in_progress")
;

        
}


        const [removed, approved] = await Promise.all([
          db.select().from(changeApprovals).where(eq(changeApprovals.id, pendingId)).then(rows => rows[0]),
          db.select().from(changeApprovals).where(eq(changeApprovals.id, approvedId)).then(rows => rows[0]),
        ])
;

        expect(removed.removedAt).toBeInstanceOf(Date)
;

        expect(removed.removedById).toBe(managerId)
;

        expect(approved).toMatchObject(
{
 decision: "approved", removedAt: null 
}
)
;

        expect((await storage.getChangeApprovals(changeId)).map(row => row.id)).toEqual([approvedId])
;


        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

        expect(savedChange.status).toBe(first === "manual-update" ? "approved" : "in_progress")
;

        expect(savedChange.approvedAt).toBeInstanceOf(Date)
;

        expect(savedChange.actualStart instanceof Date).toBe(first === "removal")
;

      
}
 finally 
{

        manualUpdateSpy.mockRestore()
;

        removeSpy.mockRestore()
;

        permissionSpy.mockRestore()
;

        auditSpy.mockRestore()
;

      
}

    
}
,
    15_000,
  )
;


  it("keeps an opted-in change unapproved when removing its final pending assignment leaves no active voters", async () => 
{

    const managerId = randomUUID()
;

    const pendingVoterId = randomUUID()
;

    const changeId = randomUUID()
;

    const pendingId = randomUUID()
;

    await db.insert(users).values([
      
{
 id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" 
}
,
      
{
 id: pendingVoterId, username: `voter-${pendingVoterId}`, email: `${pendingVoterId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
    ])
;

    await db.insert(changes).values(
{

      id: changeId, changeNumber: `TEST-${changeId}`, title: "Remove the final pending CAB assignment",
      status: "submitted", cabRequired: true,
    
}
)
;

    await db.insert(changeApprovals).values(
{

      id: pendingId, changeId, approverId: pendingVoterId, originalApproverId: pendingVoterId,
      approverLabel: "CAB Voter", decision: "pending",
    
}
)
;

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never)
;


    try 
{

      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${pendingId}`, 
{

        method: "DELETE",
        headers: 
{
 "x-test-user": managerId 
}
,
      
}
)
;

      expect(response.status).toBe(200)
;

      expect(await response.json()).toEqual(
{
 success: true 
}
)
;


      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

      // With no active CAB approvals, the change remains submitted and cannot
      // be treated as approved merely because there are no pending votes.
      expect(savedChange).toMatchObject(
{

        status: "submitted", cabRequired: true, approvedAt: null,
      
}
)
;

      expect(await storage.getChangeApprovals(changeId)).toEqual([])
;

      const [removed] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, pendingId))
;

      expect(removed.removedAt).toBeInstanceOf(Date)
;

      expect(removed.removedById).toBe(managerId)
;

    
}
 finally 
{

      permissionSpy.mockRestore()
;

      auditSpy.mockRestore()
;

    
}

  
}
)
;


  it.each([
    
{
 first: "vote", decision: "approved" 
}
,
    
{
 first: "removal", decision: "approved" 
}
,
    
{
 first: "vote", decision: "rejected" 
}
,
    
{
 first: "removal", decision: "rejected" 
}
,
  ] as const)(
    "serializes a $decision vote on another assignment against removal when the $first commits first",
    async (
{
 first, decision 
}
) => 
{

      const managerId = randomUUID()
;

      const alreadyApprovedId = randomUUID()
;

      const removedVoterId = randomUUID()
;

      const votingVoterId = randomUUID()
;

      const changeId = randomUUID()
;

      const alreadyApprovedApprovalId = randomUUID()
;

      const removedApprovalId = randomUUID()
;

      const votingApprovalId = randomUUID()
;

      await db.insert(users).values([
        
{
 id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" 
}
,
        
{
 id: alreadyApprovedId, username: `voter-${alreadyApprovedId}`, email: `${alreadyApprovedId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
        
{
 id: removedVoterId, username: `voter-${removedVoterId}`, email: `${removedVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
        
{
 id: votingVoterId, username: `voter-${votingVoterId}`, email: `${votingVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" 
}
,
      ])
;

      await db.insert(changes).values(
{

        id: changeId, changeNumber: `TEST-${changeId}`, title: "Vote and removal on separate CAB assignments",
        status: "submitted",
      
}
)
;

      await db.insert(changeApprovals).values([
        
{
 id: alreadyApprovedApprovalId, changeId, approverId: alreadyApprovedId,
          originalApproverId: alreadyApprovedId, approverLabel: "CAB Voter",
          decision: "approved", decidedAt: new Date() 
}
,
        
{
 id: removedApprovalId, changeId, approverId: removedVoterId,
          originalApproverId: removedVoterId, approverLabel: "CAB Voter", decision: "pending" 
}
,
        
{
 id: votingApprovalId, changeId, approverId: votingVoterId,
          originalApproverId: votingVoterId, approverLabel: "CAB Voter", decision: "pending" 
}
,
      ])
;


      // Both routes inspect the initial membership before either storage write.
      const originalRead = storage.getChangeApprovals.bind(storage)
;

      let arrived = 0
;

      let releaseReads!: () => void
;

      const bothRead = new Promise<void>(resolve => 
{
 releaseReads = resolve
;
 
}
)
;

      const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => 
{

        const rows = await originalRead(id)
;

        if (id === changeId && arrived < 2) 
{

          if (++arrived === 2) releaseReads()
;

          await bothRead
;

        
}

        return rows
;

      
}
)
;

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"])
;

      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never)
;


      let releaseSecond!: () => void
;

      const firstCommitted = new Promise<void>(resolve => 
{
 releaseSecond = resolve
;
 
}
)
;

      const originalVote = storage.updateChangeApproval.bind(storage)
;

      const originalRemove = storage.removeChangeApproval.bind(storage)
;

      const voteSpy = vi.spyOn(storage, "updateChangeApproval").mockImplementation(async (...args) => 
{

        if (first === "removal") await firstCommitted
;

        try 
{

          return await originalVote(...args)
;

        
}
 finally 
{

          if (first === "vote") releaseSecond()
;

        
}

      
}
)
;

      const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => 
{

        if (first === "vote") await firstCommitted
;

        try 
{

          return await originalRemove(...args)
;

        
}
 finally 
{

          if (first === "removal") releaseSecond()
;

        
}

      
}
)
;


      try 
{

        const [vote, removal] = await Promise.all([
          fetch(`${baseUrl}/api/changes/${changeId}/approvals/${votingApprovalId}`, 
{

            method: "PUT",
            headers: 
{
 "content-type": "application/json", "x-test-user": votingVoterId 
}
,
            body: JSON.stringify(
{
 decision, comments: "Voted during removal" 
}
),
          
}
),
          fetch(`${baseUrl}/api/changes/${changeId}/approvals/${removedApprovalId}`, 
{

            method: "DELETE",
            headers: 
{
 "x-test-user": managerId 
}
,
          
}
),
        ])
;

        expect(arrived).toBe(2)
;

        expect(vote.status).toBe(200)
;

        expect(removal.status).toBe(200)
;


        const savedApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId))
;

        expect(savedApprovals.find(row => row.id === alreadyApprovedApprovalId)?.decision).toBe("approved")
;

        expect(savedApprovals.find(row => row.id === votingApprovalId))
          .toMatchObject(
{
 decision, comments: "Voted during removal" 
}
)
;

        expect(savedApprovals.find(row => row.id === removedApprovalId)?.removedAt).toBeInstanceOf(Date)
;

        const active = await storage.getChangeApprovals(changeId)
;

        expect(active.map(row => row.id).sort()).toEqual([alreadyApprovedApprovalId, votingApprovalId].sort())
;

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId))
;

        expect(savedChange.status).toBe(decision)
;

        expect(savedChange.approvedAt instanceof Date).toBe(decision === "approved")
;

      
}
 finally 
{

        readSpy.mockRestore()
;

        permissionSpy.mockRestore()
;

        auditSpy.mockRestore()
;

        voteSpy.mockRestore()
;

        removeSpy.mockRestore()
;

      
}

    
}
,
    15_000,
  )
;


  it.each(["approved", "rejected"] as const)(
    "preserves submittedAt when a CAB $decision vote changes the change status",
    async decision => {
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      const submittedAt = new Date("2026-10-01T10:00:00.000Z");
      await db.insert(users).values({
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: `CAB ${decision} submission time`,
        type: "standard", risk: "low", status: "submitted", cabRequired: true, submittedAt,
      });
      await db.insert(changeApprovals).values({
        id: approvalId,
        changeId,
        approverId,
        originalApproverId: approverId,
        approverLabel: "CAB Approver",
        decision: "pending",
      });

      try {
        const vote = await storage.updateChangeApproval(
          changeId,
          approvalId,
          decision,
          `Test ${decision} vote`,
        );
        expect(vote).toMatchObject({ id: approvalId, decision });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe(decision);
        expect(savedChange.submittedAt).toEqual(submittedAt);
        expect(savedChange.approvedAt instanceof Date).toBe(decision === "approved");
      } finally {
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, approverId));
      }
    },
  );

  it.each(["approved", "rejected"] as const)(
    "keeps the change rejected when the %s vote commits first on a separate approval",
    async firstDecision => 
{

      const changeId = randomUUID()
;

      const voters = [
        
{
 id: randomUUID(), decision: "approved" 
}
,
        
{
 id: randomUUID(), decision: "rejected" 
}
,
      ] as const
;

      const approvalIds = [randomUUID(), randomUUID()]
;

      for (const voter of voters)
{

        await db.insert(users).values(
{

          id: voter.id, username: `voter-${voter.id}`, email: `${voter.id}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter",

}
)
;


}

      await db.insert(changes).values(
{

        id: changeId, changeNumber: `TEST-${changeId}`, title: "Competing CAB decisions",
        status: "submitted",

}
)
;

      for (const [index, voter] of voters.entries())
{

        await db.insert(changeApprovals).values(
{

          id: approvalIds[index], changeId, approverId: voter.id,
          originalApproverId: voter.id, approverLabel: "CAB Voter", decision: "pending",

}
)
;


}


      // Both requests pass the route's initial approval read before either vote
      // starts. Control the commit order while still using real database writes.
      const originalRead = storage.getChangeApprovals.bind(storage);
      let arrived = 0;
      let releaseReads!: () => void;
      const bothRead = new Promise<void>(resolve => { releaseReads = resolve; });
      const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
        const rows = await originalRead(id);
        if (id === changeId && arrived < 2) {
          if (++arrived === 2) releaseReads();
          await bothRead;
        }
        return rows;
      });
      const originalVote = storage.updateChangeApproval.bind(storage);
      let releaseSecond!: () => void;
      const firstSaved = new Promise<void>(resolve => { releaseSecond = resolve; });
      const voteSpy = vi.spyOn(storage, "updateChangeApproval").mockImplementation(async (id, approvalId, decision, comments) => {
        if (decision !== firstDecision) await firstSaved;
        const result = await originalVote(id, approvalId, decision, comments);
        if (decision === firstDecision) releaseSecond();
        return result;
      });

      try {
        const responses = await Promise.all(voters.map((voter, index) =>
          fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalIds[index]}`, {
            method: "PUT",
            headers: { "content-type": "application/json", "x-test-user": voter.id },
            body: JSON.stringify({ decision: voter.decision }),
          })));
        expect(arrived).toBe(2);
        expect(responses.map(response => response.status)).toEqual([200, 200]);
        const savedApprovals = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
        expect(savedApprovals.map(a => a.decision).sort()).toEqual(["approved", "rejected"]);
        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe("rejected");
        expect(savedChange.approvedAt).toBeNull();
      } finally {
        readSpy.mockRestore();
        voteSpy.mockRestore();
      }
    },
    15_000,
  );

  it("measures concurrent votes that contend on the same change row", async () => {
    const voteCount = 8;
    const changeId = randomUUID();
    const voters = Array.from({ length: voteCount }, () => ({
      userId: randomUUID(),
      approvalId: randomUUID(),
    }));
    await db.insert(users).values(voters.map(({ userId }) => ({
      id: userId,
      username: `same-change-voter-${userId}`,
      email: `${userId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Voter",
    })));
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Concurrent votes on one change",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values(voters.map(({ userId, approvalId }) => ({
      id: approvalId,
      changeId,
      approverId: userId,
      originalApproverId: userId,
      approverLabel: "CAB Voter",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const blocker = await appPool.connect();
    let transactionOpen = false;

    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const lockedChange = await blocker.query(
        'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
        [changeId],
      );
      expect(lockedChange.rowCount).toBe(1);

      const requestStartedAt = new Map<string, bigint>();
      const castVote = ({ userId, approvalId }: typeof voters[number]) => {
        requestStartedAt.set(approvalId, process.hrtime.bigint());
        return fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ decision: "approved", comments: "Concurrent benchmark vote" }),
        }).then(response => ({
          response,
          elapsedMs: Number(process.hrtime.bigint() - requestStartedAt.get(approvalId)!) / 1_000_000,
        }));
      };

      const benchmarkStartedAt = process.hrtime.bigint();
      const voteResultsPromise = Promise.all(voters.map(castVote));
      const lockWaitDeadline = Date.now() + 10_000;
      let observedWaiters = 0;
      let lockWaitSample = { totalMs: 0, averageMs: 0, maximumMs: 0 };
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{
          waiting: string;
          total_wait_ms: string | null;
          maximum_wait_ms: string | null;
        }>(`
          SELECT
            COUNT(*)::text AS waiting,
            COALESCE(SUM(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS total_wait_ms,
            COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS maximum_wait_ms
          FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FOR UPDATE%'
            AND query ILIKE '%"changes"%'
        `);
        observedWaiters = Number(result.rows[0]?.waiting ?? 0);
        if (observedWaiters >= voteCount) {
          lockWaitSample = {
            totalMs: Number(result.rows[0]?.total_wait_ms ?? 0),
            averageMs: Number(result.rows[0]?.total_wait_ms ?? 0) / observedWaiters,
            maximumMs: Number(result.rows[0]?.maximum_wait_ms ?? 0),
          };
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(observedWaiters).toBe(voteCount);

      await blocker.query("COMMIT");
      transactionOpen = false;
      const voteResults = await voteResultsPromise;
      const elapsedMs = Number(process.hrtime.bigint() - benchmarkStartedAt) / 1_000_000;
      const statuses = voteResults.map(({ response }) => response.status);
      expect(statuses).toEqual(Array(voteCount).fill(200));

      const savedApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(savedApprovals).toHaveLength(voteCount);
      expect(savedApprovals.every(approval => approval.decision === "approved")).toBe(true);
      expect(savedApprovals.every(approval => approval.decidedAt instanceof Date)).toBe(true);
      const pendingResult = await appPool.query<{ pending: number }>(`
        SELECT COUNT(*)::int AS pending
        FROM "change_approvals"
        WHERE "change_id" = $1 AND "removed_at" IS NULL
          AND ("decision" = 'pending' OR "decision" IS NULL)
      `, [changeId]);
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(pendingResult.rows[0]?.pending).toBe(0);
      expect(savedChange.status).toBe("approved");
      expect(savedChange.approvedAt).toBeInstanceOf(Date);

      const requestElapsedMs = voteResults.map(result => result.elapsedMs);
      console.info("CAB same-change concurrent vote workload", JSON.stringify({
        voters: voteCount,
        completedVotes: statuses.filter(status => status === 200).length,
        elapsedMs,
        votesPerSecond: voteCount / (elapsedMs / 1000),
        averageRequestMs: requestElapsedMs.reduce((total, value) => total + value, 0) / voteCount,
        maximumRequestMs: Math.max(...requestElapsedMs),
        observedParentLockWaiters: observedWaiters,
        parentLockWaitMs: lockWaitSample,
        finalStatus: savedChange.status,
        pendingCount: pendingResult.rows[0]?.pending,
      }));
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 30_000);

  it("measures a manual status update queued behind a concurrent CAB vote batch", async () => {
    const voteCount = 8;
    const managerId = randomUUID();
    const changeId = randomUUID();
    const voters = Array.from({ length: voteCount }, () => ({
      userId: randomUUID(),
      approvalId: randomUUID(),
    }));
    await db.insert(users).values([
      {
        id: managerId,
        username: `status-race-manager-${managerId}`,
        email: `${managerId}@example.invalid`,
        password: "test-only",
        firstName: "Change",
        lastName: "Manager",
      },
      ...voters.map(({ userId }) => ({
        id: userId,
        username: `status-race-voter-${userId}`,
        email: `${userId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Voter",
      })),
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Manual status update behind a vote batch",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values(voters.map(({ userId, approvalId }) => ({
      id: approvalId,
      changeId,
      approverId: userId,
      originalApproverId: userId,
      approverLabel: "CAB Voter",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockImplementation(async userId =>
      userId === managerId ? ["change_manage"] : ["change_approve"],
    );
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const blocker = await appPool.connect();
    let transactionOpen = false;

    const waitForChangeLockWaiters = async (expected: number, requireStatusUpdate: boolean) => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const result = await setupPool.query<{
          waiting: string;
          status_waiters: string;
          total_wait_ms: string | null;
          maximum_wait_ms: string | null;
          status_wait_ms: string | null;
        }>(`
          SELECT
            COUNT(*)::text AS waiting,
            COUNT(*) FILTER (WHERE query ILIKE '%cab_escalation_history%')::text AS status_waiters,
            COALESCE(SUM(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS total_wait_ms,
            COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS maximum_wait_ms,
            COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000)
              FILTER (WHERE query ILIKE '%cab_escalation_history%'), 0)::text AS status_wait_ms
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND activity.query ILIKE '%"changes"%'
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation = $1::regclass
            )
        `, [`"${schema}".changes`]);
        const sample = result.rows[0];
        const waiting = Number(sample?.waiting ?? 0);
        const statusWaiters = Number(sample?.status_waiters ?? 0);
        if (waiting >= expected && (!requireStatusUpdate || statusWaiters === 1)) {
          return {
            waiting,
            totalWaitMs: Number(sample?.total_wait_ms ?? 0),
            maximumWaitMs: Number(sample?.maximum_wait_ms ?? 0),
            statusUpdateWaitMs: Number(sample?.status_wait_ms ?? 0),
          };
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(
        `Expected ${expected} change-row lock waiter(s)${requireStatusUpdate ? " including the manual status update" : ""}`,
      );
    };

    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const lockedChange = await blocker.query(
        'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
        [changeId],
      );
      expect(lockedChange.rowCount).toBe(1);

      const requestStartedAt = new Map<string, bigint>();
      const castVote = ({ userId, approvalId }: typeof voters[number]) => {
        requestStartedAt.set(approvalId, process.hrtime.bigint());
        return fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ decision: "approved", comments: "Concurrent status benchmark vote" }),
        }).then(response => ({
          response,
          elapsedMs: Number(process.hrtime.bigint() - requestStartedAt.get(approvalId)!) / 1_000_000,
        }));
      };

      const workloadStartedAt = process.hrtime.bigint();
      const voteResultsPromise = Promise.all(voters.map(castVote));
      await waitForChangeLockWaiters(voteCount, false);

      const statusStartedAt = process.hrtime.bigint();
      const statusUpdatePromise = fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ status: "in_progress" }),
      }).then(response => ({
        response,
        elapsedMs: Number(process.hrtime.bigint() - statusStartedAt) / 1_000_000,
      }));
      const lockWaitSample = await waitForChangeLockWaiters(voteCount + 1, true);

      await blocker.query("COMMIT");
      transactionOpen = false;
      const [voteResults, statusResult] = await Promise.all([voteResultsPromise, statusUpdatePromise]);
      const elapsedMs = Number(process.hrtime.bigint() - workloadStartedAt) / 1_000_000;
      const voteStatuses = voteResults.map(({ response }) => response.status);
      expect(voteStatuses).toEqual(Array(voteCount).fill(200));
      expect(statusResult.response.status).toBe(200);
      expect(await statusResult.response.json()).toMatchObject({ status: "in_progress" });

      const savedApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(savedApprovals).toHaveLength(voteCount);
      expect(savedApprovals.every(approval =>
        approval.decision === "approved" && approval.decidedAt instanceof Date,
      )).toBe(true);
      const pendingResult = await appPool.query<{ pending: number }>(`
        SELECT COUNT(*)::int AS pending
        FROM "change_approvals"
        WHERE "change_id" = $1 AND "removed_at" IS NULL
          AND ("decision" = 'pending' OR "decision" IS NULL)
      `, [changeId]);
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(pendingResult.rows[0]?.pending).toBe(0);
      expect(savedChange.status).toBe("in_progress");
      expect(savedChange.approvedAt).toBeInstanceOf(Date);
      expect(savedChange.actualStart).toBeInstanceOf(Date);
      expect(lockWaitSample.statusUpdateWaitMs).toBeGreaterThan(0);

      const requestElapsedMs = voteResults.map(result => result.elapsedMs);
      console.info("CAB vote batch with queued manual status update", JSON.stringify({
        voters: voteCount,
        completedVotes: voteStatuses.filter(status => status === 200).length,
        totalElapsedMs: elapsedMs,
        averageVoteRequestMs: requestElapsedMs.reduce((total, value) => total + value, 0) / voteCount,
        maximumVoteRequestMs: Math.max(...requestElapsedMs),
        statusUpdateLockWaitMs: lockWaitSample.statusUpdateWaitMs,
        statusUpdateCompletionMs: statusResult.elapsedMs,
        observedParentLockWaiters: lockWaitSample.waiting,
        aggregateParentLockWaitMs: {
          totalMs: lockWaitSample.totalWaitMs,
          maximumMs: lockWaitSample.maximumWaitMs,
        },
        finalStatus: savedChange.status,
        pendingCount: pendingResult.rows[0]?.pending,
      }));
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
      for (const { userId } of voters) await db.delete(users).where(eq(users.id, userId));
    }
  }, 30_000);

  it("measures concurrent CAB removals that contend on the same change row", async () => {
    const removalCount = 8;
    const managerId = randomUUID();
    const changeId = randomUUID();
    const removals = Array.from({ length: removalCount }, () => ({
      approverId: randomUUID(),
      approvalId: randomUUID(),
    }));
    await db.insert(users).values([
      {
        id: managerId,
        username: `removal-manager-${managerId}`,
        email: `${managerId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Manager",
      },
      ...removals.map(({ approverId }) => ({
        id: approverId,
        username: `removal-approver-${approverId}`,
        email: `${approverId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Approver",
      })),
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Concurrent CAB removal workload",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values(removals.map(({ approverId, approvalId }) => ({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "CAB Approver",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_manage"]);
    const blocker = await appPool.connect();
    let transactionOpen = false;

    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const lockedChange = await blocker.query(
        'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
        [changeId],
      );
      expect(lockedChange.rowCount).toBe(1);

      const requestStartedAt = new Map<string, bigint>();
      const removeApproval = ({ approvalId }: typeof removals[number]) => {
        requestStartedAt.set(approvalId, process.hrtime.bigint());
        return fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "DELETE",
          headers: { "x-test-user": managerId },
        }).then(response => ({
          response,
          elapsedMs: Number(process.hrtime.bigint() - requestStartedAt.get(approvalId)!) / 1_000_000,
        }));
      };

      const workloadStartedAt = process.hrtime.bigint();
      const removalResultsPromise = Promise.all(removals.map(removeApproval));
      const lockWaitDeadline = Date.now() + 10_000;
      let observedWaiters = 0;
      let parentLockWaitMs = { totalMs: 0, averageMs: 0, maximumMs: 0 };
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{
          waiting: string;
          total_wait_ms: string | null;
          maximum_wait_ms: string | null;
        }>(`
          SELECT
            COUNT(*)::text AS waiting,
            COALESCE(SUM(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS total_wait_ms,
            COALESCE(MAX(EXTRACT(EPOCH FROM clock_timestamp() - query_start) * 1000), 0)::text
              AS maximum_wait_ms
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND activity.query ILIKE '%"changes"%'
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation = $1::regclass
            )
        `, [`"${schema}".changes`]);
        observedWaiters = Number(result.rows[0]?.waiting ?? 0);
        if (observedWaiters >= removalCount) {
          parentLockWaitMs = {
            totalMs: Number(result.rows[0]?.total_wait_ms ?? 0),
            averageMs: Number(result.rows[0]?.total_wait_ms ?? 0) / observedWaiters,
            maximumMs: Number(result.rows[0]?.maximum_wait_ms ?? 0),
          };
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(observedWaiters).toBe(removalCount);

      await blocker.query("COMMIT");
      transactionOpen = false;
      const removalResults = await removalResultsPromise;
      const elapsedMs = Number(process.hrtime.bigint() - workloadStartedAt) / 1_000_000;
      const statuses = removalResults.map(({ response }) => response.status);
      expect(statuses).toEqual(Array(removalCount).fill(200));
      expect(await Promise.all(removalResults.map(({ response }) => response.json())))
        .toEqual(Array(removalCount).fill({ success: true }));

      const approvalHistory = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(approvalHistory).toHaveLength(removalCount);
      expect(approvalHistory.every(approval =>
        approval.removedAt instanceof Date &&
        approval.removedById === managerId &&
        approval.decision === "pending",
      )).toBe(true);
      const activeApprovalResult = await appPool.query<{ active: number }>(`
        SELECT COUNT(*)::int AS active
        FROM "change_approvals"
        WHERE "change_id" = $1 AND "removed_at" IS NULL
      `, [changeId]);
      const auditResult = await appPool.query<{ count: number }>(`
        SELECT COUNT(*)::int AS count
        FROM "audit_logs"
        WHERE "record_id" = ANY($1::text[]) AND "table_name" = 'change_approvals'
      `, [removals.map(({ approvalId }) => approvalId)]);
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(activeApprovalResult.rows[0]?.active).toBe(0);
      expect(auditResult.rows[0]?.count).toBe(removalCount);
      expect(savedChange.status).toBe("submitted");
      expect(savedChange.approvedAt).toBeNull();

      const requestElapsedMs = removalResults.map(result => result.elapsedMs);
      console.info("CAB same-change concurrent removal workload", JSON.stringify({
        assignments: removalCount,
        completedRemovals: statuses.filter(status => status === 200).length,
        elapsedMs,
        removalsPerSecond: removalCount / (elapsedMs / 1000),
        averageRequestMs: requestElapsedMs.reduce((total, value) => total + value, 0) / removalCount,
        maximumRequestMs: Math.max(...requestElapsedMs),
        observedParentLockWaiters: observedWaiters,
        parentLockWaitMs,
        activeApprovalCount: activeApprovalResult.rows[0]?.active,
        auditEvents: auditResult.rows[0]?.count,
        finalStatus: savedChange.status,
      }));
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      permissionSpy.mockRestore();
    }
  }, 30_000);

  it("rolls back one failed concurrent CAB vote and keeps the pending count accurate", async () => {
    const voterCount = 8;
    const changeId = randomUUID();
    const voters = Array.from({ length: voterCount }, () => ({
      userId: randomUUID(),
      approvalId: randomUUID(),
    }));
    await db.insert(users).values(voters.map(({ userId }) => ({
      id: userId,
      username: `failed-batch-voter-${userId}`,
      email: `${userId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Voter",
    })));
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Failed concurrent CAB vote batch",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values(voters.map(({ userId, approvalId }) => ({
      id: approvalId,
      changeId,
      approverId: userId,
      originalApproverId: userId,
      approverLabel: "CAB Voter",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const originalRead = storage.getChangeApprovals.bind(storage);
    let arrivals = 0;
    let releaseReads!: () => void;
    const allReadsReached = new Promise<void>(resolve => { releaseReads = resolve; });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (id === changeId && arrivals < voterCount) {
        arrivals += 1;
        if (arrivals === voterCount) releaseReads();
        await allReadsReached;
      }
      return rows;
    });
    let requests: Promise<Response>[] = [];

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_concurrent_cab_vote_status() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${changeId}' AND NEW.status = 'approved' THEN
            RAISE EXCEPTION 'simulated concurrent CAB vote failure';
          END IF;
          RETURN NEW;
        END
        $$;
        CREATE TRIGGER fail_concurrent_cab_vote_status
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_concurrent_cab_vote_status();
      `);

      requests = voters.map(({ userId, approvalId }) =>
        fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ decision: "approved", comments: "Concurrent batch vote" }),
        }));
      await allReadsReached;
      const responses = await Promise.all(requests);

      expect(arrivals).toBe(voterCount);
      expect(responses.filter(response => response.status === 200)).toHaveLength(voterCount - 1);
      expect(responses.filter(response => response.status === 500)).toHaveLength(1);

      const savedApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(savedApprovals.filter(approval => approval.decision === "approved")).toHaveLength(voterCount - 1);
      expect(savedApprovals.filter(approval => approval.decision === "pending")).toHaveLength(1);
      expect(savedApprovals.filter(approval => approval.decision === "approved")
        .every(approval => approval.decidedAt instanceof Date)).toBe(true);
      const pendingResult = await appPool.query<{ pending: number }>(`
        SELECT COUNT(*)::int AS pending
        FROM "change_approvals"
        WHERE "change_id" = $1 AND "removed_at" IS NULL
          AND ("decision" = 'pending' OR "decision" IS NULL)
      `, [changeId]);
      expect(pendingResult.rows[0]?.pending).toBe(1);

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });
    } finally {
      releaseReads();
      await Promise.allSettled(requests);
      readSpy.mockRestore();
      auditSpy.mockRestore();
      permissionSpy.mockRestore();
      await setupPool.query(`
        DROP TRIGGER IF EXISTS fail_concurrent_cab_vote_status ON "${schema}".changes;
        DROP FUNCTION IF EXISTS "${schema}".fail_concurrent_cab_vote_status();
      `);
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, voters[0].userId));
      for (const { userId } of voters.slice(1)) {
        await db.delete(users).where(eq(users.id, userId));
      }
    }
  }, 20_000);

  it("rolls back a concurrent CAB vote rejected by a deferred constraint at commit", async () => {
    const voterCount = 8;
    const changeId = randomUUID();
    const voters = Array.from({ length: voterCount }, () => ({
      userId: randomUUID(),
      approvalId: randomUUID(),
    }));
    const failedApprovalId = voters[0].approvalId;
    await db.insert(users).values(voters.map(({ userId }) => ({
      id: userId,
      username: `deferred-vote-voter-${userId}`,
      email: `${userId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Voter",
    })));
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Deferred CAB vote commit failure",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values(voters.map(({ userId, approvalId }) => ({
      id: approvalId,
      changeId,
      approverId: userId,
      originalApproverId: userId,
      approverLabel: "CAB Voter",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const originalRead = storage.getChangeApprovals.bind(storage);
    let arrivals = 0;
    let releaseReads!: () => void;
    const allReadsReached = new Promise<void>(resolve => { releaseReads = resolve; });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (id === changeId && arrivals < voterCount) {
        arrivals += 1;
        if (arrivals === voterCount) releaseReads();
        await allReadsReached;
      }
      return rows;
    });
    let requests: Promise<Response>[] = [];

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".reject_deferred_cab_vote() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.id = '${failedApprovalId}'
            AND OLD.decision = 'pending'
            AND NEW.decision = 'approved' THEN
            RAISE EXCEPTION 'fixture deferred CAB vote commit failure'
              USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END
        $$;
        CREATE CONSTRAINT TRIGGER reject_deferred_cab_vote
        AFTER UPDATE ON "${schema}".change_approvals
        DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_deferred_cab_vote();
      `);

      requests = voters.map(({ userId, approvalId }) =>
        fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ decision: "approved", comments: "Concurrent deferred vote" }),
        }));
      await allReadsReached;
      const responses = await Promise.all(requests);

      expect(arrivals).toBe(voterCount);
      expect(responses.filter(response => response.status === 200)).toHaveLength(voterCount - 1);
      const failedResponses = responses.filter(response => response.status !== 200);
      expect(failedResponses).toHaveLength(1);
      expect(failedResponses[0]?.status).toBe(400);
      expect(await failedResponses[0]?.json()).toMatchObject({
        code: "CAB_VOTE_NOT_SAVED",
        message: "Your CAB vote was not recorded. The approval remains pending. Please try again.",
      });

      const savedApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(savedApprovals.filter(approval => approval.decision === "approved")).toHaveLength(voterCount - 1);
      expect(savedApprovals.filter(approval => approval.decision === "pending")).toHaveLength(1);
      expect(savedApprovals.find(approval => approval.id === failedApprovalId)).toMatchObject({
        decision: "pending",
        comments: null,
        decidedAt: null,
      });
      const pendingResult = await appPool.query<{ pending: number }>(`
        SELECT COUNT(*)::int AS pending
        FROM "change_approvals"
        WHERE "change_id" = $1 AND "removed_at" IS NULL
          AND ("decision" = 'pending' OR "decision" IS NULL)
      `, [changeId]);
      expect(pendingResult.rows[0]?.pending).toBe(1);

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });
    } finally {
      releaseReads();
      await Promise.allSettled(requests);
      readSpy.mockRestore();
      auditSpy.mockRestore();
      permissionSpy.mockRestore();
      await setupPool.query(`
        DROP TRIGGER IF EXISTS reject_deferred_cab_vote ON "${schema}".change_approvals;
        DROP FUNCTION IF EXISTS "${schema}".reject_deferred_cab_vote();
      `);
      await db.delete(changes).where(eq(changes.id, changeId));
      for (const { userId } of voters) {
        await db.delete(users).where(eq(users.id, userId));
      }
    }
  }, 20_000);

  it("keeps a failed CAB vote on one change independent from another change", async () => {
    const changeIds = [randomUUID(), randomUUID()];
    const voters = changeIds.map(() => ({
      userId: randomUUID(),
      approvalId: randomUUID(),
    }));
    const failedChangeId = changeIds[0];
    const triggerName = `fail_independent_cab_vote_${randomUUID().replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;

    await db.insert(users).values(voters.map(({ userId }) => ({
      id: userId,
      username: `independent-vote-${userId}`,
      email: `${userId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Voter",
    })));
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id,
      changeNumber: `TEST-${id}`,
      title: `Independent CAB vote ${index + 1}`,
      status: "submitted",
      cabRequired: true,
    })));
    await db.insert(changeApprovals).values(voters.map(({ userId, approvalId }, index) => ({
      id: approvalId,
      changeId: changeIds[index],
      approverId: userId,
      originalApproverId: userId,
      approverLabel: "CAB Voter",
      decision: "pending",
    })));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const originalRead = storage.getChangeApprovals.bind(storage);
    const readChangeIds = new Set<string>();
    let releaseReads!: () => void;
    const allReadsReached = new Promise<void>(resolve => { releaseReads = resolve; });
    const readSpy = vi.spyOn(storage, "getChangeApprovals").mockImplementation(async id => {
      const rows = await originalRead(id);
      if (changeIds.includes(id) && !readChangeIds.has(id)) {
        readChangeIds.add(id);
        if (readChangeIds.size === changeIds.length) releaseReads();
        await allReadsReached;
      }
      return rows;
    });
    let requests: Promise<Response>[] = [];

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}"."${functionName}"() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${failedChangeId}' AND NEW.status = 'approved' THEN
            RAISE EXCEPTION 'simulated CAB status recalculation failure for one change';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${functionName}"()
      `);

      requests = voters.map(({ userId, approvalId }, index) =>
        fetch(`${baseUrl}/api/changes/${changeIds[index]}/approvals/${approvalId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": userId },
          body: JSON.stringify({ decision: "approved", comments: "Independent change vote" }),
        }));
      await allReadsReached;
      const responses = await Promise.all(requests);

      expect([...readChangeIds].sort()).toEqual([...changeIds].sort());
      expect(responses.map(response => response.status)).toEqual([500, 200]);

      const savedApprovals = await db.select().from(changeApprovals)
        .where(inArray(changeApprovals.changeId, changeIds));
      const approvalByChange = new Map(savedApprovals.map(approval => [approval.changeId, approval]));
      expect(approvalByChange.get(failedChangeId)).toMatchObject({
        decision: "pending",
        decidedAt: null,
      });
      const successfulChangeId = changeIds[1];
      expect(approvalByChange.get(successfulChangeId)).toMatchObject({
        decision: "approved",
        decidedAt: expect.any(Date),
      });

      const savedChanges = await db.select().from(changes).where(inArray(changes.id, changeIds));
      const changeById = new Map(savedChanges.map(change => [change.id, change]));
      expect(changeById.get(failedChangeId)).toMatchObject({ status: "submitted", approvedAt: null });
      expect(changeById.get(successfulChangeId)).toMatchObject({ status: "approved" });

      const pendingCounts = await Promise.all(changeIds.map(async changeId => {
        const result = await appPool.query<{ pending: number }>(`
          SELECT COUNT(*)::int AS pending
          FROM "change_approvals"
          WHERE "change_id" = $1 AND "removed_at" IS NULL
            AND ("decision" = 'pending' OR "decision" IS NULL)
        `, [changeId]);
        return result.rows[0]?.pending;
      }));
      expect(pendingCounts).toEqual([1, 0]);
    } finally {
      releaseReads();
      await Promise.allSettled(requests);
      readSpy.mockRestore();
      auditSpy.mockRestore();
      permissionSpy.mockRestore();
      await setupPool.query(`
        DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}".changes;
        DROP FUNCTION IF EXISTS "${schema}"."${functionName}"();
      `);
      await db.delete(changes).where(inArray(changes.id, changeIds));
      for (const { userId } of voters) {
        await db.delete(users).where(eq(users.id, userId));
      }
    }
  }, 20_000);

  it("rejects a new CAB assignment when the change is already approved", async () => {
    const managerId = randomUUID();
    const existingApproverId = randomUUID();
    const newApproverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const approvedAt = new Date("2026-01-02T03:04:05.000Z");
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: existingApproverId, username: `approver-${existingApproverId}`, email: `${existingApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
      { id: newApproverId, username: `approver-${newApproverId}`, email: `${newApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Approved change",
      status: "approved", approvedAt,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId: existingApproverId, originalApproverId: existingApproverId,
      approverLabel: "CAB Approver", decision: "approved",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId: newApproverId }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "CAB_CHANGE_ALREADY_APPROVED",
        message: expect.stringMatching(/cannot be added after a change is approved/i),
      });
      const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
      expect(history).toHaveLength(1);
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("approved");
      expect(savedChange.approvedAt?.getTime()).toBe(approvedAt.getTime());
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("rejects a new CAB assignment when the change has failed", async () => {
    const managerId = randomUUID();
    const existingApproverId = randomUUID();
    const newApproverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: existingApproverId, username: `approver-${existingApproverId}`, email: `${existingApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
      { id: newApproverId, username: `approver-${newApproverId}`, email: `${newApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Failed change",
      status: "failed", actualEnd: new Date(),
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId: existingApproverId, originalApproverId: existingApproverId,
      approverLabel: "CAB Approver", decision: "pending",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId: newApproverId }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        code: "CAB_CHANGE_FAILED",
        message: "CAB approvers cannot be added after a change has failed.",
      });
      const assignments = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      const activeAssignments = assignments.filter(assignment => !assignment.removedAt);
      expect(activeAssignments).toHaveLength(1);
      expect(activeAssignments[0]).toMatchObject({
        id: approvalId, approverId: existingApproverId, decision: "pending",
      });
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "failed" });
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it.each([
    { isActive: true, expectedStatus: 201 },
    { isActive: false, expectedStatus: 409 },
  ])("assigns CAB approvers only when their account is active (isActive=$isActive)", async ({ isActive, expectedStatus }) => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver", isActive },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "CAB assignment account status",
      status: "submitted",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId }),
      });
      expect(response.status).toBe(expectedStatus);

      if (isActive) {
        expect(await response.json()).toMatchObject({ approverId, decision: "pending" });
      } else {
        expect(await response.json()).toEqual({
          code: "CAB_APPROVER_INACTIVE",
          message: "This account is inactive and cannot be assigned as a CAB approver.",
        });
      }

      const assignments = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
      expect(assignments).toHaveLength(isActive ? 1 : 0);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it.each([
    { first: "deactivation", decision: "approved", expectedDecision: "pending", expectedStatus: "submitted" },
    { first: "vote", decision: "approved", expectedDecision: "approved", expectedStatus: "approved" },
    { first: "vote", decision: "rejected", expectedDecision: "rejected", expectedStatus: "rejected" },
  ] as const)(
    "keeps account deactivation and CAB voting consistent when $first commits first",
    async ({ first, decision, expectedDecision, expectedStatus }) => {
      const managerId = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Account deactivation and CAB vote",
        status: "submitted", cabRequired: true,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending",
      });
      const permissionSpy = vi.spyOn(storage, "getUserPermissions")
        .mockResolvedValue(["user_update", "change_manage", "ticket_view_all"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
      let votePromise: Promise<Response> | undefined;

      const castVote = () => fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision }),
      });
      const deactivate = () => storage.updateUser(approverId, { isActive: false });

      try {
        if (first === "deactivation") {
          const deactivationClient = await appPool.connect();
          try {
            await deactivationClient.query("BEGIN");
            await deactivationClient.query(
              'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
              [approverId],
            );
            votePromise = castVote();

            const lockWaitDeadline = Date.now() + 5_000;
            let voteWaitingOnApprover = false;
            while (Date.now() < lockWaitDeadline) {
              const result = await appPool.query<{ waiting: boolean }>(`
                SELECT EXISTS (
                  SELECT 1 FROM pg_stat_activity
                  WHERE wait_event_type = 'Lock'
                    AND state = 'active'
                    AND query ILIKE '%FOR UPDATE%'
                    AND query ILIKE '%users%'
                ) AS waiting
              `);
              if (result.rows[0]?.waiting) {
                voteWaitingOnApprover = true;
                break;
              }
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            expect(voteWaitingOnApprover).toBe(true);
            await deactivationClient.query("COMMIT");
          } catch (error) {
            await deactivationClient.query("ROLLBACK");
            throw error;
          } finally {
            deactivationClient.release();
          }

          const voteResponse = await votePromise;
          expect(voteResponse.status).toBe(409);
        } else {
          const voteResponse = await castVote();
          expect(voteResponse.status).toBe(200);
          const deactivatedUser = await deactivate();
          expect(deactivatedUser?.isActive).toBe(false);
        }

        const [savedUser] = await db.select().from(users).where(eq(users.id, approverId));
        expect(savedUser.isActive).toBe(false);
        const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
        expect(savedApproval).toMatchObject({ decision: expectedDecision, approverId, removedAt: null });
        expect(savedApproval.decidedAt instanceof Date).toBe(first === "vote");
        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({ status: expectedStatus });
        expect(savedChange.approvedAt instanceof Date).toBe(expectedStatus === "approved");
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
  );

  it("releases waiting CAB votes when account deactivation rolls back", async () => {
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Deactivation rollback CAB vote ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve", "change_manage", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const castVote = (index: number) => fetch(
      `${baseUrl}/api/changes/${changeIds[index]}/approvals/${approvalIds[index]}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "approved" }),
      },
    );
    const deactivationClient = await appPool.connect();
    const inFlightVotes: Promise<Response>[] = [];
    let transactionOpen = false;

    try {
      await deactivationClient.query("BEGIN");
      transactionOpen = true;
      await deactivationClient.query(
        'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
        [approverId],
      );

      inFlightVotes.push(castVote(0), castVote(1));
      const lockWaitDeadline = Date.now() + 5_000;
      let waitingVoteCount = 0;
      while (Date.now() < lockWaitDeadline) {
        const result = await appPool.query<{ waiting: string }>(`
          SELECT COUNT(*)::text AS waiting
          FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE '%FOR UPDATE%'
            AND query ILIKE '%users%'
        `);
        waitingVoteCount = Number(result.rows[0]?.waiting ?? 0);
        if (waitingVoteCount >= 2) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waitingVoteCount).toBeGreaterThanOrEqual(2);

      await deactivationClient.query("ROLLBACK");
      transactionOpen = false;
      const voteResponses = await Promise.all(inFlightVotes);
      expect(voteResponses.map(response => response.status)).toEqual([200, 200]);
    } catch (error) {
      if (transactionOpen) {
        await deactivationClient.query("ROLLBACK");
        transactionOpen = false;
      }
      await Promise.allSettled(inFlightVotes);
      throw error;
    } finally {
      if (transactionOpen) await deactivationClient.query("ROLLBACK");
      deactivationClient.release();
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }

    const [savedUser] = await db.select().from(users).where(eq(users.id, approverId));
    expect(savedUser.isActive).toBe(true);

    const savedApprovals = await Promise.all(approvalIds.map(async id => {
      const [approval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, id));
      return approval;
    }));
    for (const approval of savedApprovals) {
      expect(approval).toMatchObject({ decision: "approved", approverId, removedAt: null });
      expect(approval.decidedAt).toBeInstanceOf(Date);
    }

    const savedChanges = await Promise.all(changeIds.map(async id => {
      const [change] = await db.select().from(changes).where(eq(changes.id, id));
      return change;
    }));
    for (const change of savedChanges) {
      expect(change).toMatchObject({ status: "approved" });
      expect(change.approvedAt).toBeInstanceOf(Date);
    }
  }, 15_000);

  it("keeps a shared change submitted until the second reviewer votes after reactivation", async () => {
    const approverIds = [randomUUID(), randomUUID()];
    const changeId = randomUUID();
    const approvalIds = [randomUUID(), randomUUID()];
    await db.insert(users).values(approverIds.map((id, index) => ({
      id, username: `shared-reactivated-${id}`, email: `${id}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: `Approver ${index + 1}`,
    })));
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Shared reactivated CAB review",
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values(approverIds.map((approverId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: `CAB Approver ${index + 1}`, decision: "pending",
    })));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const castVote = (index: number) => fetch(
      `${baseUrl}/api/changes/${changeId}/approvals/${approvalIds[index]}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverIds[index] },
        body: JSON.stringify({ decision: "approved", comments: `Reviewer ${index + 1} approved` }),
      },
    );

    try {
      expect((await storage.updateUser(approverIds[0], { isActive: false }))?.isActive).toBe(false);
      expect((await castVote(0)).status).toBe(409);
      expect((await storage.updateUser(approverIds[0], { isActive: true }))?.isActive).toBe(true);

      const firstVote = await castVote(0);
      expect(firstVote.status).toBe(200);
      expect(await firstVote.json()).toMatchObject({
        id: approvalIds[0], decision: "approved", comments: "Reviewer 1 approved",
      });
      const [changeAfterFirstVote] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(changeAfterFirstVote).toMatchObject({ status: "submitted", approvedAt: null });
      const [secondPendingVote] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalIds[1]));
      expect(secondPendingVote).toMatchObject({
        approverId: approverIds[1], decision: "pending", comments: null, decidedAt: null, removedAt: null,
      });

      const secondVote = await castVote(1);
      expect(secondVote.status).toBe(200);
      expect(await secondVote.json()).toMatchObject({
        id: approvalIds[1], decision: "approved", comments: "Reviewer 2 approved",
      });
      const [changeAfterBothVotes] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(changeAfterBothVotes.status).toBe("approved");
      expect(changeAfterBothVotes.approvedAt).toBeInstanceOf(Date);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("allows a reactivated approver to vote without changing other pending assignments", async () => {
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Reactivated CAB approver change ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const castVote = (index: number) => fetch(
      `${baseUrl}/api/changes/${changeIds[index]}/approvals/${approvalIds[index]}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "approved", comments: "Reviewed after reactivation" }),
      },
    );

    try {
      const deactivatedUser = await storage.updateUser(approverId, { isActive: false });
      expect(deactivatedUser?.isActive).toBe(false);
      const inactiveVote = await castVote(0);
      expect(inactiveVote.status).toBe(409);

      const reactivatedUser = await storage.updateUser(approverId, { isActive: true });
      expect(reactivatedUser?.isActive).toBe(true);
      const voteResponse = await castVote(0);
      expect(voteResponse.status).toBe(200);
      expect(await voteResponse.json()).toMatchObject({
        id: approvalIds[0], decision: "approved", comments: "Reviewed after reactivation",
      });

      const savedApprovals = await Promise.all(approvalIds.map(async id => {
        const [approval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, id));
        return approval;
      }));
      expect(savedApprovals[0]).toMatchObject({ decision: "approved", approverId, removedAt: null });
      expect(savedApprovals[0].decidedAt).toBeInstanceOf(Date);
      expect(savedApprovals[1]).toMatchObject({
        decision: "pending", approverId, comments: null, decidedAt: null, removedAt: null,
      });

      const savedChanges = await Promise.all(changeIds.map(async id => {
        const [change] = await db.select().from(changes).where(eq(changes.id, id));
        return change;
      }));
      expect(savedChanges[0]).toMatchObject({ status: "approved" });
      expect(savedChanges[0].approvedAt).toBeInstanceOf(Date);
      expect(savedChanges[1]).toMatchObject({ status: "submitted", approvedAt: null });
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("rejects only the voted change after its approver is reactivated", async () => {
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    await db.insert(users).values({
      id: approverId, username: `reactivated-reject-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Reactivated CAB rejection ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_approve", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const castRejection = () => fetch(
      `${baseUrl}/api/changes/${changeIds[0]}/approvals/${approvalIds[0]}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "rejected", comments: "Rejected after reactivation" }),
      },
    );

    try {
      expect((await storage.updateUser(approverId, { isActive: false }))?.isActive).toBe(false);
      expect((await castRejection()).status).toBe(409);
      expect((await storage.updateUser(approverId, { isActive: true }))?.isActive).toBe(true);

      const response = await castRejection();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: approvalIds[0], decision: "rejected", comments: "Rejected after reactivation",
      });

      const approvals = await Promise.all(approvalIds.map(async id => {
        const [approval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, id));
        return approval;
      }));
      expect(approvals[0]).toMatchObject({
        decision: "rejected", approverId, comments: "Rejected after reactivation", removedAt: null,
      });
      expect(approvals[0].decidedAt).toBeInstanceOf(Date);
      expect(approvals[1]).toMatchObject({
        decision: "pending", approverId, comments: null, decidedAt: null, removedAt: null,
      });

      const savedChanges = await Promise.all(changeIds.map(async id => {
        const [change] = await db.select().from(changes).where(eq(changes.id, id));
        return change;
      }));
      expect(savedChanges[0]).toMatchObject({ status: "rejected", approvedAt: null });
      expect(savedChanges[1]).toMatchObject({ status: "submitted", approvedAt: null });
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("releases votes on separate changes when account deletion rolls back", async () => {
    const approverId = randomUUID();
    const decisions = ["approved", "rejected"] as const;
    const changeIds = decisions.map(() => randomUUID());
    const approvalIds = decisions.map(() => randomUUID());
    await db.insert(users).values({
      id: approverId, username: `delete-rollback-${approverId}`,
      password: "test-only", firstName: "Deletion", lastName: "Rollback",
    });
    await db.insert(changes).values(changeIds.map(id => ({
      id, changeNumber: `TEST-${id}`, title: "Account deletion rollback",
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "Deletion Rollback", decision: "pending",
    })));
    const deletionClient = await appPool.connect();
    const votes: Promise<unknown>[] = [];
    let transactionOpen = false;
    try {
      await deletionClient.query("BEGIN");
      transactionOpen = true;
      const deleted = await deletionClient.query('DELETE FROM users WHERE id = $1 RETURNING id', [approverId]);
      expect(deleted.rows).toEqual([{ id: approverId }]);
      const { rows: [{ pid: deletionPid }] } = await deletionClient.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");

      votes.push(...decisions.map((decision, index) =>
        storage.updateChangeApproval(changeIds[index], approvalIds[index], decision, `After rollback: ${decision}`),
      ));
      await expect.poll(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          WITH RECURSIVE waiting_votes(pid) AS (
            SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
            UNION
            SELECT activity.pid FROM pg_stat_activity activity
            JOIN waiting_votes parent ON parent.pid = ANY(pg_blocking_pids(activity.pid))
          )
          SELECT count(DISTINCT activity.pid)::int AS waiting
          FROM pg_stat_activity activity JOIN waiting_votes USING (pid)
          WHERE activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%users%'
            AND activity.query ILIKE '%FOR UPDATE%'
        `, [deletionPid]);
        return result.rows[0].waiting;
      }, { timeout: 5_000 }).toBe(2);

      await deletionClient.query("ROLLBACK");
      transactionOpen = false;
      const results = await Promise.all(votes);
      expect(results).toMatchObject(decisions.map((decision, index) => ({
        id: approvalIds[index], approverId, decision,
      })));
      const [user] = await db.select().from(users).where(eq(users.id, approverId));
      expect(user).toMatchObject({ id: approverId, isActive: true });
      for (const [index, decision] of decisions.entries()) {
        const [approval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalIds[index]));
        expect(approval).toMatchObject({
          approverId, decision, removedAt: null, comments: `After rollback: ${decision}`,
        });
        expect(approval.decidedAt).toBeInstanceOf(Date);
        const [change] = await db.select().from(changes).where(eq(changes.id, changeIds[index]));
        expect(change.status).toBe(decision);
        expect(change.approvedAt instanceof Date).toBe(decision === "approved");
      }
    } finally {
      if (transactionOpen) await deletionClient.query("ROLLBACK");
      await Promise.allSettled(votes);
      deletionClient.release();
    }
  });

  it("rolls back role removal when a database reference blocks account deletion", async () => {
    const userId = randomUUID();
    const roleId = randomUUID();
    const blockerTable = `account_deletion_blocker_${randomUUID().replaceAll("-", "")}`;
    const qualifiedBlockerTable = `"${schema}"."${blockerTable}"`;
    let blockerCreated = false;

    await db.insert(users).values({
      id: userId,
      username: `delete-atomic-${userId}`,
      email: `${userId}@example.invalid`,
      password: "test-only",
      firstName: "Atomic",
      lastName: "Delete",
    });
    await db.insert(roles).values({
      id: roleId,
      name: `delete-atomic-${roleId}`,
      description: "Temporary role for account deletion test",
      isSystemRole: false,
    });
    await db.insert(userRoles).values({ userId, roleId });

    try {
      await setupPool.query(`
        CREATE TABLE ${qualifiedBlockerTable} (
          user_id varchar NOT NULL REFERENCES "${schema}"."users"("id")
        )
      `);
      blockerCreated = true;
      await setupPool.query(`INSERT INTO ${qualifiedBlockerTable} (user_id) VALUES ($1)`, [userId]);

      await expect(storage.deleteUser(userId)).rejects.toThrow();
      expect(await db.select().from(users).where(eq(users.id, userId))).toHaveLength(1);
      expect(await db.select().from(userRoles).where(eq(userRoles.userId, userId))).toMatchObject([
        { userId, roleId },
      ]);

      await setupPool.query(`DROP TABLE ${qualifiedBlockerTable}`);
      blockerCreated = false;
      expect(await storage.deleteUser(userId)).toBe(true);
      expect(await db.select().from(users).where(eq(users.id, userId))).toHaveLength(0);
      expect(await db.select().from(userRoles).where(eq(userRoles.userId, userId))).toHaveLength(0);
    } finally {
      if (blockerCreated) await setupPool.query(`DROP TABLE IF EXISTS ${qualifiedBlockerTable}`);
      await db.delete(userRoles).where(eq(userRoles.userId, userId));
      await db.delete(users).where(eq(users.id, userId));
      await db.delete(roles).where(eq(roles.id, roleId));
    }
  });

  it.each(["approved", "rejected"] as const)(
    "does not commit a CAB %s vote after PostgreSQL commits account deletion first",
    async decision => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Account deletion before CAB vote",
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    });

    const deletionLockClient = await appPool.connect();
    let deletion: Promise<boolean> | undefined;
    let vote: ReturnType<typeof storage.updateChangeApproval> | undefined;
    let transactionOpen = false;
    try {
      await deletionLockClient.query("BEGIN");
      transactionOpen = true;
      await deletionLockClient.query('SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE', [approverId]);

      // Queue deletion before the vote behind the held approver row lock, then
      // release both only after PostgreSQL confirms each operation is waiting.
      deletion = storage.deleteUser(approverId);
      const waitForLockingQuery = async (pattern: string) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const result = await appPool.query<{ waiting: boolean }>(`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE wait_event_type = 'Lock'
                AND state = 'active'
                AND query ILIKE $1
            ) AS waiting
          `, [pattern]);
          if (result.rows[0]?.waiting) return true;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return false;
      };

      expect(await waitForLockingQuery('%delete from "users"%')).toBe(true);
      vote = storage.updateChangeApproval(changeId, approvalId, decision);
      expect(await waitForLockingQuery('%users%for update%')).toBe(true);

      await deletionLockClient.query("COMMIT");
      transactionOpen = false;
      await expect(deletion).resolves.toBe(true);
      await expect(vote).resolves.toBeUndefined();

      expect(await db.select().from(users).where(eq(users.id, approverId))).toEqual([]);
      const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        approverId: null, originalApproverId: approverId, decision: "pending", removedAt: null,
      });
      expect(savedApproval.decidedAt).toBeNull();
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });
    } catch (error) {
      if (transactionOpen) {
        await deletionLockClient.query("ROLLBACK");
        transactionOpen = false;
      }
      await Promise.allSettled([deletion, vote].filter((operation): operation is Promise<unknown> => !!operation));
      throw error;
    } finally {
      deletionLockClient.release();
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
    }
    },
    15_000,
  );

  it.each(["approved", "rejected"] as const)(
    "preserves a CAB %s vote committed before PostgreSQL deletes its approver",
    async decision => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const triggerName = `hold_cab_vote_status_${randomUUID().replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;
    const advisoryKey = BigInt(`0x${randomUUID().replaceAll("-", "").slice(0, 15)}`).toString();
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: `CAB ${decision} vote before account deletion`,
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    });

    const advisoryLockClient = await appPool.connect();
    let advisoryLockHeld = false;
    let triggerCreated = false;
    let vote: ReturnType<typeof storage.updateChangeApproval> | undefined;
    let deletion: Promise<boolean> | undefined;
    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}"."${functionName}"() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${changeId}' THEN
            PERFORM pg_advisory_xact_lock(${advisoryKey}::bigint);
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${functionName}"()
      `);
      triggerCreated = true;

      await advisoryLockClient.query("SELECT pg_advisory_lock($1::bigint)", [advisoryKey]);
      advisoryLockHeld = true;
      vote = storage.updateChangeApproval(changeId, approvalId, decision);
      const waitForLockingQuery = async (pattern: string) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const result = await appPool.query<{ waiting: boolean }>(`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity
              WHERE wait_event_type = 'Lock'
                AND state = 'active'
                AND query ILIKE $1
            ) AS waiting
          `, [pattern]);
          if (result.rows[0]?.waiting) return true;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return false;
      };

      // The status trigger pauses the vote after it has locked the approver
      // and written the decision, allowing account deletion to queue behind it.
      expect(await waitForLockingQuery('%update%changes%')).toBe(true);
      deletion = storage.deleteUser(approverId);
      expect(await waitForLockingQuery('%delete from "users"%')).toBe(true);

      await advisoryLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [advisoryKey]);
      advisoryLockHeld = false;
      await expect(vote).resolves.toMatchObject({ decision, approverId });
      await expect(deletion).resolves.toBe(true);

      expect(await db.select().from(users).where(eq(users.id, approverId))).toEqual([]);
      const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        approverId: null, originalApproverId: approverId, decision, removedAt: null,
      });
      expect(savedApproval.decidedAt).toBeInstanceOf(Date);
      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe(decision);
      if (decision === "approved") {
        expect(savedChange.approvedAt).toBeInstanceOf(Date);
      } else {
        expect(savedChange.approvedAt).toBeNull();
      }
    } finally {
      if (advisoryLockHeld) {
        await advisoryLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [advisoryKey]);
      }
      await Promise.allSettled([vote, deletion].filter((operation): operation is Promise<unknown> => !!operation));
      advisoryLockClient.release();
      if (triggerCreated) {
        await setupPool.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}".changes`);
      }
      await setupPool.query(`DROP FUNCTION IF EXISTS "${schema}"."${functionName}"()`);
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
    }
    },
    15_000,
  );

  it("cancels votes on multiple changes when account deletion locks the approver first", async () => {
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    const decisions = ["approved", "rejected"] as const;
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Deletion-first CAB vote ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));

    const deletionLockClient = await appPool.connect();
    let deletion: Promise<boolean> | undefined;
    const votes: ReturnType<typeof storage.updateChangeApproval>[] = [];
    let transactionOpen = false;
    const waitForLockingQueries = async (pattern: string, count: number) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT count(*)::int AS waiting
          FROM pg_stat_activity
          WHERE wait_event_type = 'Lock'
            AND state = 'active'
            AND query ILIKE $1
        `, [pattern]);
        if (result.rows[0]?.waiting >= count) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return false;
    };
    try {
      await deletionLockClient.query("BEGIN");
      transactionOpen = true;
      await deletionLockClient.query('SELECT "id" FROM "users" WHERE "id" = $1 FOR UPDATE', [approverId]);

      deletion = storage.deleteUser(approverId);
      expect(await waitForLockingQueries('%delete from "users"%', 1)).toBe(true);
      for (let index = 0; index < changeIds.length; index += 1) {
        votes.push(storage.updateChangeApproval(changeIds[index], approvalIds[index], decisions[index]));
      }
      expect(await waitForLockingQueries('%users%for update%', changeIds.length)).toBe(true);

      await deletionLockClient.query("COMMIT");
      transactionOpen = false;
      await expect(deletion).resolves.toBe(true);
      await expect(Promise.all(votes)).resolves.toEqual([undefined, undefined]);

      expect(await db.select().from(users).where(eq(users.id, approverId))).toEqual([]);
      const savedApprovals = await db.select().from(changeApprovals)
        .where(inArray(changeApprovals.id, approvalIds));
      for (let index = 0; index < approvalIds.length; index += 1) {
        expect(savedApprovals.find(row => row.id === approvalIds[index])).toMatchObject({
          approverId: null, originalApproverId: approverId, decision: "pending", removedAt: null,
          decidedAt: null,
        });
      }
      const savedChanges = await db.select().from(changes).where(inArray(changes.id, changeIds));
      for (const change of savedChanges) {
        expect(change).toMatchObject({ status: "submitted", approvedAt: null });
      }
    } catch (error) {
      if (transactionOpen) {
        await deletionLockClient.query("ROLLBACK");
        transactionOpen = false;
      }
      await Promise.allSettled([
        ...(deletion ? [deletion] : []),
        ...votes,
      ]);
      throw error;
    } finally {
      deletionLockClient.release();
      await db.delete(changes).where(inArray(changes.id, changeIds));
      await db.delete(users).where(eq(users.id, approverId));
    }
  }, 15_000);

  it("preserves votes on multiple changes when both votes lock the account before deletion", async () => {
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    const decisions = ["approved", "rejected"] as const;
    const triggerName = `hold_multi_cab_vote_${randomUUID().replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;
    const advisoryKeys = changeIds.map(() =>
      BigInt(`0x${randomUUID().replaceAll("-", "").slice(0, 15)}`).toString(),
    );
    await db.insert(users).values({
      id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Approver",
    });
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Vote-first CAB change ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));

    const advisoryLockClient = await appPool.connect();
    const advisoryLocksHeld = [false, false];
    let triggerCreated = false;
    let functionCreated = false;
    let firstVote: ReturnType<typeof storage.updateChangeApproval> | undefined;
    let secondVote: ReturnType<typeof storage.updateChangeApproval> | undefined;
    let deletion: Promise<boolean> | undefined;
    const waitForLockingQuery = async (pattern: string) => {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const result = await appPool.query<{ waiting: boolean }>(`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE $1
          ) AS waiting
        `, [pattern]);
        if (result.rows[0]?.waiting) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return false;
    };
    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}"."${functionName}"() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${changeIds[0]}' THEN
            PERFORM pg_advisory_xact_lock(${advisoryKeys[0]}::bigint);
          ELSIF NEW.id = '${changeIds[1]}' THEN
            PERFORM pg_advisory_xact_lock(${advisoryKeys[1]}::bigint);
          END IF;
          RETURN NEW;
        END
        $$
      `);
      functionCreated = true;
      await setupPool.query(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${functionName}"()
      `);
      triggerCreated = true;

      for (let index = 0; index < advisoryKeys.length; index += 1) {
        await advisoryLockClient.query("SELECT pg_advisory_lock($1::bigint)", [advisoryKeys[index]]);
        advisoryLocksHeld[index] = true;
      }

      firstVote = storage.updateChangeApproval(changeIds[0], approvalIds[0], decisions[0]);
      expect(await waitForLockingQuery("%update%changes%")).toBe(true);
      secondVote = storage.updateChangeApproval(changeIds[1], approvalIds[1], decisions[1]);
      expect(await waitForLockingQuery("%users%for update%")).toBe(true);
      deletion = storage.deleteUser(approverId);
      expect(await waitForLockingQuery('%delete from "users"%')).toBe(true);

      await advisoryLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [advisoryKeys[0]]);
      advisoryLocksHeld[0] = false;
      await expect(firstVote).resolves.toMatchObject({ decision: decisions[0], approverId });
      expect(await waitForLockingQuery("%update%changes%")).toBe(true);

      await advisoryLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [advisoryKeys[1]]);
      advisoryLocksHeld[1] = false;
      await expect(secondVote).resolves.toMatchObject({ decision: decisions[1], approverId });
      await expect(deletion).resolves.toBe(true);

      expect(await db.select().from(users).where(eq(users.id, approverId))).toEqual([]);
      const savedApprovals = await db.select().from(changeApprovals)
        .where(inArray(changeApprovals.id, approvalIds));
      const savedChanges = await db.select().from(changes).where(inArray(changes.id, changeIds));
      for (let index = 0; index < approvalIds.length; index += 1) {
        const approval = savedApprovals.find(row => row.id === approvalIds[index]);
        expect(approval).toMatchObject({
          approverId: null, originalApproverId: approverId, decision: decisions[index], removedAt: null,
        });
        expect(approval?.decidedAt).toBeInstanceOf(Date);
        const change = savedChanges.find(row => row.id === changeIds[index]);
        expect(change?.status).toBe(decisions[index]);
        expect(change?.approvedAt instanceof Date).toBe(decisions[index] === "approved");
      }
    } finally {
      for (let index = 0; index < advisoryKeys.length; index += 1) {
        if (advisoryLocksHeld[index]) {
          await advisoryLockClient.query("SELECT pg_advisory_unlock($1::bigint)", [advisoryKeys[index]]);
        }
      }
      await Promise.allSettled([
        ...(firstVote ? [firstVote] : []),
        ...(secondVote ? [secondVote] : []),
        ...(deletion ? [deletion] : []),
      ]);
      advisoryLockClient.release();
      if (triggerCreated) {
        await setupPool.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}".changes`);
      }
      if (functionCreated) {
        await setupPool.query(`DROP FUNCTION IF EXISTS "${schema}"."${functionName}"()`);
      }
      await db.delete(changes).where(inArray(changes.id, changeIds));
      await db.delete(users).where(eq(users.id, approverId));
    }
  }, 20_000);

  it("blocks votes on every active change when deactivation holds the approver row lock", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeIds = [randomUUID(), randomUUID(), randomUUID()];
    const approvalIds = changeIds.map(() => randomUUID());
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
    ]);
    await db.insert(changes).values(changeIds.map((id, index) => ({
      id, changeNumber: `TEST-${id}`, title: `Account deactivation race ${index + 1}`,
      status: "submitted", cabRequired: true,
    })));
    await db.insert(changeApprovals).values(changeIds.map((changeId, index) => ({
      id: approvalIds[index], changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    })));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["user_update", "change_approve", "change_manage", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const castVote = (changeIndex: number) => fetch(
      `${baseUrl}/api/changes/${changeIds[changeIndex]}/approvals/${approvalIds[changeIndex]}`,
      {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "approved" }),
      },
    );

    try {
      const committedVote = await castVote(0);
      expect(committedVote.status).toBe(200);

      const deactivationClient = await appPool.connect();
      let voteResponses: Response[];
      try {
        await deactivationClient.query("BEGIN");
        await deactivationClient.query(
          'UPDATE "users" SET "is_active" = FALSE WHERE "id" = $1',
          [approverId],
        );

        const inFlightVotes = [castVote(1), castVote(2)];
        const lockWaitDeadline = Date.now() + 5_000;
        let waitingVoteCount = 0;
        while (Date.now() < lockWaitDeadline) {
          const result = await appPool.query<{ waiting: string }>(`
            SELECT COUNT(*)::text AS waiting
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%users%'
          `);
          waitingVoteCount = Number(result.rows[0]?.waiting ?? 0);
          if (waitingVoteCount >= 2) break;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        expect(waitingVoteCount).toBeGreaterThanOrEqual(2);
        await deactivationClient.query("COMMIT");
        voteResponses = await Promise.all(inFlightVotes);
      } catch (error) {
        await deactivationClient.query("ROLLBACK");
        throw error;
      } finally {
        deactivationClient.release();
      }

      expect(voteResponses.map(response => response.status)).toEqual([409, 409]);
      const [savedUser] = await db.select().from(users).where(eq(users.id, approverId));
      expect(savedUser.isActive).toBe(false);

      const savedApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.approverId, approverId));
      expect(savedApprovals).toHaveLength(3);
      const approvalsByChange = new Map(savedApprovals.map(approval => [approval.changeId, approval]));
      expect(approvalsByChange.get(changeIds[0])).toMatchObject({
        decision: "approved", approverId, removedAt: null,
      });
      expect(approvalsByChange.get(changeIds[0])?.decidedAt).toBeInstanceOf(Date);
      for (const changeId of changeIds.slice(1)) {
        expect(approvalsByChange.get(changeId)).toMatchObject({
          decision: "pending", approverId, removedAt: null, decidedAt: null,
        });
      }

      const savedChanges = await db.select().from(changes);
      const changesById = new Map(savedChanges.map(change => [change.id, change]));
      expect(changesById.get(changeIds[0])).toMatchObject({ status: "approved" });
      expect(changesById.get(changeIds[0])?.approvedAt).toBeInstanceOf(Date);
      for (const changeId of changeIds.slice(1)) {
        expect(changesById.get(changeId)).toMatchObject({ status: "submitted", approvedAt: null });
      }
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("includes disabled reviewers with null decisions in manager blocker results without changing their vote", async () => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values({
      id: approverId,
      username: `disabled-null-vote-${approverId}`,
      password: "test-only",
      firstName: "Legacy",
      lastName: "Approver",
      isActive: false,
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Disabled reviewer with legacy null vote",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "Legacy Approver",
      decision: null,
    });
    const [beforeRead] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));

    const blockers = await storage.getDisabledCabAlertChanges();
    expect(blockers.find(blocker => blocker.id === changeId)).toMatchObject({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Disabled reviewer with legacy null vote",
      approverLabel: "Legacy Approver",
      approverAccountStatus: "disabled",
    });

    const [afterRead] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
    expect(afterRead).toEqual(beforeRead);
    expect(afterRead).toMatchObject({
      id: approvalId,
      decision: null,
      approverId,
      removedAt: null,
      decidedAt: null,
    });
  });

  it("keeps a disabled approver's vote pending, exposes the disabled state, and allows manager removal", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Disabled CAB approver",
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    });
    await db.update(users).set({ isActive: false }).where(eq(users.id, approverId));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage", "ticket_view_all"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const detailResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        headers: { "x-test-user": managerId },
      });
      expect(detailResponse.status).toBe(200);
      const detail = await detailResponse.json();
      expect(detail).toMatchObject({
        status: "submitted",
        approvedAt: null,
        approvals: [{
          id: approvalId,
          decision: "pending",
          approver: { id: approverId, isActive: false },
        }],
      });

      const voteResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "approved" }),
      });
      expect(voteResponse.status).toBe(409);
      const [stillPending] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(stillPending).toMatchObject({ decision: "pending", approverId, removedAt: null, decidedAt: null });
      const [notApproved] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(notApproved).toMatchObject({ status: "submitted", approvedAt: null });

      const removalResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "DELETE",
        headers: { "x-test-user": managerId },
      });
      expect(removalResponse.status).toBe(200);
      const [removed] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(removed).toMatchObject({ decision: "pending", approverId, removedById: managerId });
      expect(removed.removedAt).toBeInstanceOf(Date);
      const [removalAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(removalAudit).toMatchObject({
        userId: managerId,
        action: "DELETE",
        tableName: "change_approvals",
      });
      expect(JSON.parse(removalAudit.newValues!)).toMatchObject({
        changeId,
        approverId,
        removedById: managerId,
      });
      const [afterRemoval] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterRemoval).toMatchObject({ status: "submitted", approvedAt: null });
      expect(await storage.getChangeApprovals(changeId)).toEqual([]);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it.each(["approved", "in_progress"] as const)(
    "blocks a manual %s transition while a disabled approver's vote has no decision",
    async status => {
      const managerId = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Manual CAB status transition",
        type: "standard", risk: "low", status: "submitted", cabRequired: true,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: null,
      });

      const disabledApprover = await storage.updateUser(approverId, { isActive: false });
      expect(disabledApprover?.isActive).toBe(false);
      const [changeBefore] = await db.select().from(changes).where(eq(changes.id, changeId));
      const [approvalBefore] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(approvalBefore.decision).toBeNull();
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

      try {
        const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ status }),
        });
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "CAB_PENDING" });

        const [unchangedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(unchangedChange).toEqual(changeBefore);
        const [unchangedApproval] = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.id, approvalId));
        expect(unchangedApproval).toEqual(approvalBefore);
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
  );

  it("rolls back CAB removal when its audit event cannot be stored", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "CAB audit persistence failure",
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const eventMessages: string[] = [];
    const stateAtPublish: Array<Promise<{ removedAt: Date | null | undefined; auditCount: number }>> = [];
    let unsubscribeCabEvents: (() => Promise<void>) | undefined;

    try {
      const { subscribeToCabEvents } = await import("./cab-events");
      const eventResponse = Object.assign(new EventEmitter(), {
        destroyed: false,
        writableEnded: false,
        write: (message: string) => {
          eventMessages.push(message);
          stateAtPublish.push((async () => {
            const [approvalAtPublish] = await db.select().from(changeApprovals)
              .where(eq(changeApprovals.id, approvalId));
            const auditsAtPublish = await db.select().from(auditLogs)
              .where(eq(auditLogs.recordId, approvalId));
            return { removedAt: approvalAtPublish?.removedAt, auditCount: auditsAtPublish.length };
          })());
          return true;
        },
      });
      unsubscribeCabEvents = await subscribeToCabEvents(eventResponse as any, managerId, randomUUID()) ?? undefined;
      if (!unsubscribeCabEvents) throw new Error("Could not subscribe to CAB change events for the test");

      await appPool.query(`
        CREATE FUNCTION reject_cab_removal_audit() RETURNS trigger AS $$
        BEGIN
          IF NEW.table_name = 'change_approvals' AND NEW.action = 'DELETE' THEN
            RAISE EXCEPTION 'simulated audit storage outage';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER reject_cab_removal_audit
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_cab_removal_audit();
      `);

      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "DELETE",
        headers: {
          "x-test-user": managerId,
          "x-forwarded-for": "198.51.100.31",
          "user-agent": "cab-removal-failed-attempt",
        },
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        message: "CAB approver was not removed because the audit record could not be saved. Please try again later.",
        code: "CAB_AUDIT_UNAVAILABLE",
      });

      const [stillAssigned] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(stillAssigned).toMatchObject({
        id: approvalId,
        removedAt: null,
        removedById: null,
      });
      const [missingAudit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(missingAudit).toBeUndefined();
      expect(await storage.getChangeApprovals(changeId)).toHaveLength(1);
      expect(eventMessages).toEqual([]);
      expect(stateAtPublish).toHaveLength(0);

      await appPool.query("DROP TRIGGER reject_cab_removal_audit ON audit_logs");
      const retryResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "DELETE",
        headers: {
          "x-test-user": managerId,
          "x-forwarded-for": "198.51.100.42",
          "user-agent": "cab-removal-successful-retry",
        },
      });
      expect(retryResponse.status).toBe(200);
      expect(await retryResponse.json()).toEqual({ success: true });

      const [removedAssignment] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(removedAssignment).toMatchObject({
        id: approvalId,
        removedById: managerId,
      });
      expect(removedAssignment.removedAt).toBeInstanceOf(Date);
      expect(await storage.getChangeApprovals(changeId)).toHaveLength(0);
      const removalAudits = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(removalAudits).toHaveLength(1);
      expect(removalAudits[0]).toMatchObject({
        action: "DELETE",
        tableName: "change_approvals",
        recordId: approvalId,
        userId: managerId,
        ipAddress: "198.51.100.42",
        userAgent: "cab-removal-successful-retry",
      });
      expect(eventMessages).toEqual(["event: cab-change\ndata: {}\n\n"]);
      const publishState = await Promise.all(stateAtPublish);
      expect(publishState).toHaveLength(1);
      expect(publishState[0]?.removedAt).toBeInstanceOf(Date);
      expect(publishState[0]?.auditCount).toBe(1);
    } finally {
      await appPool.query("DROP TRIGGER IF EXISTS reject_cab_removal_audit ON audit_logs");
      await appPool.query("DROP FUNCTION IF EXISTS reject_cab_removal_audit()");
      await unsubscribeCabEvents?.();
      permissionSpy.mockRestore();
    }
  });

  it("does not save a CAB vote when its audit event cannot be stored", async () => {
    const voterId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values({
      id: voterId,
      username: `voter-${voterId}`,
      email: `${voterId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Voter",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "CAB vote audit persistence failure",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId: voterId,
      originalApproverId: voterId,
      approverLabel: "CAB Voter",
      decision: "pending",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_approve"]);

    try {
      await appPool.query(`
        CREATE FUNCTION reject_cab_vote_audit() RETURNS trigger AS $$
        BEGIN
          IF NEW.table_name = 'change_approvals' AND NEW.action = 'UPDATE' THEN
            RAISE EXCEPTION 'simulated vote audit storage outage';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER reject_cab_vote_audit
        BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION reject_cab_vote_audit();
      `);

      const castVote = (comments: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "x-test-user": voterId,
            "x-forwarded-for": "198.51.100.65",
            "user-agent": "cab-vote-audit-failed-attempt",
          },
          body: JSON.stringify({ decision: "approved", comments }),
        },
      );
      const failedResponse = await castVote("Must not be saved without audit");
      expect(failedResponse.status).toBe(503);
      expect(await failedResponse.json()).toEqual({
        message: "Your CAB vote was not recorded because its audit record could not be saved. The approval remains pending. Please try again later.",
        code: "CAB_AUDIT_UNAVAILABLE",
      });

      const [unchangedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(unchangedApproval).toMatchObject({
        decision: "pending",
        comments: null,
        decidedAt: null,
      });
      const [unchangedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(unchangedChange).toMatchObject({ status: "submitted", approvedAt: null });
      expect(await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId))).toHaveLength(0);

      await appPool.query("DROP TRIGGER reject_cab_vote_audit ON audit_logs");
      const retryResponse = await castVote("Saved with its audit record");
      expect(retryResponse.status).toBe(200);
      expect(await retryResponse.json()).toMatchObject({
        decision: "approved",
        comments: "Saved with its audit record",
      });

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "approved",
        comments: "Saved with its audit record",
      });
      expect(savedApproval.decidedAt).toBeInstanceOf(Date);
      const [audit] = await db.select().from(auditLogs).where(eq(auditLogs.recordId, approvalId));
      expect(audit).toMatchObject({
        userId: voterId,
        action: "UPDATE",
        tableName: "change_approvals",
        recordId: approvalId,
        ipAddress: "198.51.100.65",
        userAgent: "cab-vote-audit-failed-attempt",
      });
      expect(JSON.parse(audit.oldValues!)).toMatchObject({ decision: "pending", comments: null });
      expect(JSON.parse(audit.newValues!)).toMatchObject({
        changeId,
        approverId: voterId,
        approverLabel: "CAB Voter",
        decision: "approved",
        comments: "Saved with its audit record",
        decidedAt: savedApproval.decidedAt!.toISOString(),
      });
    } finally {
      await appPool.query("DROP TRIGGER IF EXISTS reject_cab_vote_audit ON audit_logs");
      await appPool.query("DROP FUNCTION IF EXISTS reject_cab_vote_audit()");
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, voterId));
      permissionSpy.mockRestore();
    }
  });

  it("allows only one concurrent CAB assignment across separate app instances", async () => {
    const managerIds = [randomUUID(), randomUUID()];
    const approverId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values([
      ...managerIds.map(id => ({
        id, username: `manager-${id}`, email: `${id}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      })),
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent CAB assignment",
      status: "submitted",
    });

    const secondApp = express();
    secondApp.set("trust proxy", 1);
    secondApp.use(express.json());
    const secondServer = await (await import("./routes")).registerRoutes(secondApp);
    await new Promise<void>(resolve => secondServer.listen(0, "127.0.0.1", resolve));
    const secondAddress = secondServer.address();
    if (!secondAddress || typeof secondAddress === "string") {
      await new Promise<void>(resolve => secondServer.close(() => resolve()));
      throw new Error("Expected a TCP listener for the second CAB app instance");
    }
    const secondBaseUrl = `http://127.0.0.1:${secondAddress.port}`;

    let arrivals = 0;
    let releaseAssignments!: () => void;
    const bothArrived = new Promise<void>(resolve => { releaseAssignments = resolve; });
    const originalCreate = storage.createChangeApproval.bind(storage);
    const assignmentSpy = vi.spyOn(storage, "createChangeApproval").mockImplementation(async approval => {
      if (++arrivals === 2) releaseAssignments();
      await bothArrived;
      return originalCreate(approval);
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const publishSpy = vi.spyOn(appPool, "query");

    try {
      const request = (url: string, managerId: string) =>
        fetch(`${url}/api/changes/${changeId}/approvals`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ approverId }),
        });
      const responses = await Promise.all([
        request(baseUrl, managerIds[0]),
        request(secondBaseUrl, managerIds[1]),
      ]);
      expect(arrivals).toBe(2);
      expect(responses.map(response => response.status).sort()).toEqual([201, 409]);

      const outcomes = await Promise.all(responses.map(response => response.json()));
      expect(outcomes.find(body => body.code === "CAB_APPROVER_DUPLICATE")).toMatchObject({
        message: "This CAB member is already assigned to the change.",
      });
      const saved = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
      expect(saved).toHaveLength(1);
      expect(saved[0].originalApproverId).toBe(approverId);
      expect(publishSpy.mock.calls.filter(([query]) => String(query).includes("pg_notify($1, $2)"))).toHaveLength(1);
    } finally {
      assignmentSpy.mockRestore();
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
      publishSpy.mockRestore();
      await new Promise<void>((resolve, reject) =>
        secondServer.close(error => error ? reject(error) : resolve()),
      );
    }
  }, 15_000);

  it("does not allow a removed CAB member to be assigned again", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Removed CAB assignment",
      status: "submitted",
    });
    await db.insert(changeApprovals).values({
      changeId, approverId, originalApproverId: approverId, approverLabel: "CAB Approver",
      decision: "pending", removedAt: new Date(), removedByLabel: "CAB Manager",
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId }),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "CAB_APPROVER_REMOVED",
        message: "This CAB member was removed from the change and cannot be re-added.",
      });
      const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
      expect(history).toHaveLength(1);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  });

  it("keeps removed CAB history readable after the approver account is deleted", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "Casey", lastName: "Reviewer" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Deleted CAB approver history",
      status: "submitted",
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "Casey Reviewer", decision: "pending",
    });

    try {
      const removed = await storage.removeChangeApproval(approvalId, managerId);
      expect(removed?.removedAt).toBeInstanceOf(Date);
      expect(removed).toMatchObject({
        id: approvalId,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        removedById: managerId,
        removedByLabel: "CAB Manager",
      });

      expect(await storage.deleteUser(approverId)).toBe(true);

      const [historyRecord] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(historyRecord).toMatchObject({
        id: approvalId,
        changeId,
        approverId: null,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedById: managerId,
        removedByLabel: "CAB Manager",
        removedAt: removed!.removedAt,
      });
      expect(await storage.getAllChangeApprovalRecords(changeId)).toHaveLength(1);
      expect(await storage.getChangeApprovals(changeId)).toEqual([]);

      const details = await storage.getChange(changeId);
      expect(details?.approvals).toEqual([]);
      expect(details?.removedApproverIds).toEqual([approverId]);
      expect(details?.removedApprovals).toMatchObject([{
        id: approvalId,
        approverId: null,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        removedById: managerId,
        removedByLabel: "CAB Manager",
        removedAt: removed!.removedAt,
      }]);
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  });

  it("clears a deleted-reviewer blocker from the change list after a manager removes the assignment", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      {
        id: managerId,
        username: `manager-${managerId}`,
        email: `${managerId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Manager",
      },
      {
        id: approverId,
        username: `approver-${approverId}`,
        email: `${approverId}@example.invalid`,
        password: "test-only",
        firstName: "Casey",
        lastName: "Reviewer",
      },
    ]);
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Deleted CAB blocker removal",
      status: "submitted",
      requestedById: managerId,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "Casey Reviewer",
      decision: "pending",
    });
    const permissionsSpy = vi.spyOn(storage, "getUserPermissions")
      .mockResolvedValue(["change_manage", "change_view_all"]);

    const getListedChange = async () => {
      const response = await fetch(`${baseUrl}/api/changes?page=1&pageSize=100`, {
        headers: { "x-test-user": managerId },
      });
      expect(response.status).toBe(200);
      const page = await response.json();
      const listed = page.changes.find((row: { id: string }) => row.id === changeId);
      expect(listed).toBeDefined();
      return listed;
    };

    try {
      expect(await storage.deleteUser(approverId)).toBe(true);

      const blockedChange = await getListedChange();
      expect(blockedChange.approvals).toMatchObject([{
        id: approvalId,
        approverId: null,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedAt: null,
      }]);

      const removeResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "DELETE",
        headers: { "x-test-user": managerId },
      });
      expect(removeResponse.status).toBe(200);
      expect(await removeResponse.json()).toEqual({ success: true });

      const refreshedChange = await getListedChange();
      expect(refreshedChange.approvals).toEqual([]);
      expect(refreshedChange.removedApprovals).toMatchObject([{
        id: approvalId,
        approverId: null,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedById: managerId,
        removedByLabel: "CAB Manager",
      }]);
      expect(refreshedChange.removedApprovals[0].removedAt).toBeTruthy();
    } finally {
      permissionsSpy.mockRestore();
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  });

  it("preserves removed CAB history when account deletion races assignment removal", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "Casey", lastName: "Reviewer" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent CAB account deletion",
      status: "submitted",
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "Casey Reviewer", decision: "pending",
    });

    try {
      const [deletionResult, removalResult] = await Promise.allSettled([
        storage.deleteUser(approverId),
        storage.removeChangeApproval(approvalId, managerId),
      ]);

      expect(deletionResult.status).toBe("fulfilled");
      if (deletionResult.status !== "fulfilled") throw deletionResult.reason;
      expect(deletionResult.value).toBe(true);

      expect(removalResult.status).toBe("fulfilled");
      if (removalResult.status !== "fulfilled") throw removalResult.reason;
      expect(removalResult.value?.removedAt).toBeInstanceOf(Date);

      const history = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({
        id: approvalId,
        changeId,
        approverId: null,
        originalApproverId: approverId,
        approverLabel: "Casey Reviewer",
        decision: "pending",
        removedById: managerId,
        removedByLabel: "CAB Manager",
        removedAt: removalResult.value!.removedAt,
      });
      expect(await storage.getChangeApprovals(changeId)).toEqual([]);
      expect(await storage.getAllChangeApprovalRecords(changeId)).toHaveLength(1);
    } finally {
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  });

  it("rolls back CAB removal when PostgreSQL rejects status recalculation", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const remainingApproverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
      { id: remainingApproverId, username: `approver-${remainingApproverId}`,
        email: `${remainingApproverId}@example.invalid`, password: "test-only",
        firstName: "CAB", lastName: "Remaining Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Atomic CAB removal",
      status: "submitted", cabRequired: true,
    });
    await db.insert(changeApprovals).values([
      {
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending",
      },
      {
        changeId, approverId: remainingApproverId, originalApproverId: remainingApproverId,
        approverLabel: "CAB Remaining Approver", decision: "approved", decidedAt: new Date(),
      },
    ]);

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_cab_status_recalculation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${changeId}' AND NEW.status = 'approved' THEN
            RAISE EXCEPTION 'fixture CAB status recalculation failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER fail_cab_status_recalculation
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_cab_status_recalculation()
      `);

      await expect(storage.removeChangeApproval(approvalId, managerId))
        .rejects.toThrow(/Failed query: update "changes"/);

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending",
        approverId,
        removedAt: null,
        removedById: null,
        removedByLabel: null,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });
    } finally {
      await setupPool.query(`DROP TRIGGER IF EXISTS fail_cab_status_recalculation ON "${schema}".changes`);
      await setupPool.query(`DROP FUNCTION IF EXISTS "${schema}".fail_cab_status_recalculation()`);
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
      await db.delete(users).where(eq(users.id, approverId));
      await db.delete(users).where(eq(users.id, remainingApproverId));
    }
  });

  it("retries a CAB vote after PostgreSQL rejects status recalculation once", async () => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values({
      id: approverId,
      username: `approver-${approverId}`,
      email: `${approverId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Approver",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Atomic CAB vote",
      status: "submitted",
      cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "CAB Approver",
      decision: "pending",
      comments: null,
      decidedAt: null,
    });

    try {
      const castVote = (comments: string) => fetch(
        `${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`,
        {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": approverId },
          body: JSON.stringify({ decision: "approved", comments }),
        },
      );
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_cab_vote_status_recalculation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.id = '${changeId}' AND NEW.status = 'approved' THEN
            RAISE EXCEPTION 'fixture CAB vote status recalculation failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER fail_cab_vote_status_recalculation
        BEFORE UPDATE OF status ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_cab_vote_status_recalculation()
      `);

      const failedResponse = await castVote("Vote must roll back");
      expect(failedResponse.status).toBe(500);
      expect(await failedResponse.json()).toEqual({
        message: "Your CAB vote was not recorded. The approval remains pending. Please try again.",
        code: "CAB_VOTE_NOT_SAVED",
      });

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending",
        comments: null,
        decidedAt: null,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });

      await setupPool.query(`
        DROP TRIGGER fail_cab_vote_status_recalculation ON "${schema}".changes
      `);
      const retryResponse = await castVote("Vote succeeded after retry");
      expect(retryResponse.status).toBe(200);
      const retriedVote = await retryResponse.json();
      expect(retriedVote).toMatchObject({
        decision: "approved",
        comments: "Vote succeeded after retry",
        approverId,
      });
      expect(retriedVote?.decidedAt).toBeTruthy();

      const [approvedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(approvedApproval?.decidedAt).toBeInstanceOf(Date);
      const [approvedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(approvedChange?.status).toBe("approved");
      expect(approvedChange?.approvedAt).toBeInstanceOf(Date);
    } finally {
      await setupPool.query(`
        DROP TRIGGER IF EXISTS fail_cab_vote_status_recalculation ON "${schema}".changes
      `);
      await setupPool.query(`
        DROP FUNCTION IF EXISTS "${schema}".fail_cab_vote_status_recalculation()
      `);
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, approverId));
    }
  });

  it("rolls back CAB removal and approval when PostgreSQL rejects its project task", async () => {
    const managerId = randomUUID();
    const pendingApproverId = randomUUID();
    const approvedApproverId = randomUUID();
    const projectId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      {
        id: managerId,
        username: `manager-${managerId}`,
        email: `${managerId}@example.invalid`,
        password: "test-only",
        firstName: "CAB",
        lastName: "Manager",
      },
      {
        id: pendingApproverId,
        username: `approver-${pendingApproverId}`,
        email: `${pendingApproverId}@example.invalid`,
        password: "test-only",
        firstName: "Pending",
        lastName: "Approver",
      },
      {
        id: approvedApproverId,
        username: `approver-${approvedApproverId}`,
        email: `${approvedApproverId}@example.invalid`,
        password: "test-only",
        firstName: "Approved",
        lastName: "Approver",
      },
    ]);
    await db.insert(projects).values({
      id: projectId,
      name: `CAB removal task project ${projectId}`,
      title: "CAB removal task project",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "CAB removal task rollback",
      status: "submitted",
      cabRequired: true,
      projectId,
    });
    await db.insert(changeApprovals).values([
      {
        id: approvalId,
        changeId,
        approverId: pendingApproverId,
        originalApproverId: pendingApproverId,
        approverLabel: "Pending Approver",
        decision: "pending",
      },
      {
        changeId,
        approverId: approvedApproverId,
        originalApproverId: approvedApproverId,
        approverLabel: "Approved Approver",
        decision: "approved",
        decidedAt: new Date(),
      },
    ]);
    const [initialChange] = await db.select().from(changes).where(eq(changes.id, changeId));

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_cab_removal_task_creation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.change_request_id = '${changeId}' THEN
            IF NOT EXISTS (
              SELECT 1 FROM "${schema}".change_approvals
              WHERE id = '${approvalId}' AND removed_at IS NOT NULL
            ) THEN
              RAISE EXCEPTION 'fixture did not reach task creation after CAB removal';
            END IF;
            IF NOT EXISTS (
              SELECT 1 FROM "${schema}".changes
              WHERE id = '${changeId}' AND status = 'approved'
            ) THEN
              RAISE EXCEPTION 'fixture did not reach task creation after CAB approval';
            END IF;
            RAISE EXCEPTION 'fixture CAB removal project task failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER fail_cab_removal_task_creation
        BEFORE INSERT ON "${schema}".project_tasks
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_cab_removal_task_creation()
      `);

      let taskWriteFailure: unknown;
      try {
        await storage.removeChangeApproval(approvalId, managerId);
      } catch (error) {
        taskWriteFailure = error;
      }
      expect(taskWriteFailure).toMatchObject({
        query: expect.stringContaining('insert into "project_tasks"'),
        cause: expect.objectContaining({
          message: expect.stringContaining("fixture CAB removal project task failure"),
        }),
      });

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending",
        approverId: pendingApproverId,
        removedAt: null,
        removedById: null,
        removedByLabel: null,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        status: "submitted",
        approvedAt: null,
        updatedAt: initialChange?.updatedAt,
      });
      expect(await db.select().from(projectTasks)
        .where(eq(projectTasks.changeRequestId, changeId))).toHaveLength(0);
      expect(await db.select().from(auditLogs).where(and(
        eq(auditLogs.tableName, "change_approvals"),
        eq(auditLogs.recordId, approvalId),
      ))).toHaveLength(0);
    } finally {
      await setupPool.query(`
        DROP TRIGGER IF EXISTS fail_cab_removal_task_creation ON "${schema}".project_tasks
      `);
      await setupPool.query(`
        DROP FUNCTION IF EXISTS "${schema}".fail_cab_removal_task_creation()
      `);
      await db.delete(projectTasks).where(eq(projectTasks.changeRequestId, changeId));
      await db.delete(auditLogs).where(eq(auditLogs.recordId, approvalId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(projects).where(eq(projects.id, projectId));
      await db.delete(users).where(inArray(users.id, [managerId, pendingApproverId, approvedApproverId]));
    }
  });

  it("rolls back manual approval and its timestamp when PostgreSQL rejects the project task", async () => {
    const projectId = randomUUID();
    const changeId = randomUUID();
    await db.insert(projects).values({
      id: projectId,
      name: `Manual approval task project ${projectId}`,
      title: "Manual approval task project",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Manual approval task rollback",
      type: "standard",
      risk: "low",
      status: "submitted",
      cabRequired: false,
      projectId,
    });
    const [initialChange] = await db.select().from(changes).where(eq(changes.id, changeId));

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_manual_approval_task_creation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.change_request_id = '${changeId}' THEN
            IF NOT EXISTS (
              SELECT 1 FROM "${schema}".changes
              WHERE id = '${changeId}' AND status = 'approved' AND approved_at IS NOT NULL
            ) THEN
              RAISE EXCEPTION 'fixture did not reach task creation after manual approval';
            END IF;
            RAISE EXCEPTION 'fixture manual approval project task failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER fail_manual_approval_task_creation
        BEFORE INSERT ON "${schema}".project_tasks
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_manual_approval_task_creation()
      `);

      let taskWriteFailure: unknown;
      try {
        await storage.updateChangeWithCabStatusGuard(changeId, { status: "approved" });
      } catch (error) {
        taskWriteFailure = error;
      }
      expect(taskWriteFailure).toMatchObject({
        query: expect.stringContaining('insert into "project_tasks"'),
        cause: expect.objectContaining({
          message: expect.stringContaining("fixture manual approval project task failure"),
        }),
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        status: "submitted",
        approvedAt: null,
        updatedAt: initialChange?.updatedAt,
      });
      expect(await db.select().from(projectTasks)
        .where(eq(projectTasks.changeRequestId, changeId))).toHaveLength(0);
    } finally {
      await setupPool.query(`
        DROP TRIGGER IF EXISTS fail_manual_approval_task_creation ON "${schema}".project_tasks
      `);
      await setupPool.query(`
        DROP FUNCTION IF EXISTS "${schema}".fail_manual_approval_task_creation()
      `);
      await db.delete(projectTasks).where(eq(projectTasks.changeRequestId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(projects).where(eq(projects.id, projectId));
    }
  });

  it("rolls back a CAB vote and parent status when PostgreSQL rejects the approved-change task", async () => {
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const projectId = randomUUID();
    await db.insert(users).values({
      id: approverId,
      username: `approver-${approverId}`,
      email: `${approverId}@example.invalid`,
      password: "test-only",
      firstName: "CAB",
      lastName: "Approver",
    });
    await db.insert(projects).values({
      id: projectId,
      name: `Atomic CAB task project ${projectId}`,
      title: "Atomic CAB task project",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "Atomic CAB task creation",
      status: "submitted",
      cabRequired: true,
      projectId,
    });
    await db.insert(changeApprovals).values({
      id: approvalId,
      changeId,
      approverId,
      originalApproverId: approverId,
      approverLabel: "CAB Approver",
      decision: "pending",
      comments: null,
      decidedAt: null,
    });

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}".fail_approved_change_task_creation() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.change_request_id = '${changeId}' THEN
            IF NOT EXISTS (
              SELECT 1 FROM "${schema}".change_approvals
              WHERE id = '${approvalId}' AND decision = 'approved'
            ) OR NOT EXISTS (
              SELECT 1 FROM "${schema}".changes
              WHERE id = '${changeId}' AND status = 'approved'
            ) THEN
              RAISE EXCEPTION 'fixture did not reach task creation after CAB approval';
            END IF;
            RAISE EXCEPTION 'fixture approved-change task creation failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER fail_approved_change_task_creation
        BEFORE INSERT ON "${schema}".project_tasks
        FOR EACH ROW EXECUTE FUNCTION "${schema}".fail_approved_change_task_creation()
      `);

      let taskWriteFailure: unknown;
      try {
        await storage.updateChangeApproval(
          changeId,
          approvalId,
          "approved",
          "Approval and task must roll back together",
        );
      } catch (error) {
        taskWriteFailure = error;
      }
      expect(taskWriteFailure).toMatchObject({
        query: expect.stringContaining('insert into "project_tasks"'),
        cause: expect.objectContaining({
          message: expect.stringContaining("fixture approved-change task creation failure"),
        }),
      });

      const [savedApproval] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, approvalId));
      expect(savedApproval).toMatchObject({
        decision: "pending",
        comments: null,
        decidedAt: null,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({ status: "submitted", approvedAt: null });

      expect(await db.select().from(projectTasks)
        .where(eq(projectTasks.changeRequestId, changeId))).toHaveLength(0);
    } finally {
      await setupPool.query(`
        DROP TRIGGER IF EXISTS fail_approved_change_task_creation ON "${schema}".project_tasks
      `);
      await setupPool.query(`
        DROP FUNCTION IF EXISTS "${schema}".fail_approved_change_task_creation()
      `);
      await db.delete(projectTasks).where(eq(projectTasks.changeRequestId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(projects).where(eq(projects.id, projectId));
      await db.delete(users).where(eq(users.id, approverId));
    }
  });

  it.each([
    { status: "completed", first: "removal" },
    { status: "completed", first: "terminal update" },
    { status: "cancelled", first: "removal" },
    { status: "cancelled", first: "terminal update" },
    { status: "failed", first: "removal" },
    { status: "failed", first: "terminal update" },
  ] as const)(
    "preserves a $status change when CAB removal races and the $first commits first",
    async ({ status, first }) => {
      const managerId = randomUUID();
      const approvedVoterId = randomUUID();
      const pendingVoterId = randomUUID();
      const changeId = randomUUID();
      const approvedId = randomUUID();
      const pendingId = randomUUID();
      const submittedAt = new Date("2026-10-01T10:00:00.000Z");
      const actualStart = new Date("2026-10-02T10:00:00.000Z");
      const actualEnd = new Date("2026-10-03T10:00:00.000Z");

      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: approvedVoterId, username: `approver-${approvedVoterId}`, email: `${approvedVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
        { id: pendingVoterId, username: `approver-${pendingVoterId}`, email: `${pendingVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Terminal change versus CAB removal",
        status: "submitted", cabRequired: true, submittedAt, actualStart,
      });
      await db.insert(changeApprovals).values([
        {
          id: approvedId, changeId, approverId: approvedVoterId, originalApproverId: approvedVoterId,
          approverLabel: "CAB Approver", decision: "approved", decidedAt: submittedAt,
        },
        {
          id: pendingId, changeId, approverId: pendingVoterId, originalApproverId: pendingVoterId,
          approverLabel: "CAB Approver", decision: "pending",
        },
      ]);

      let operationCount = 0;
      let releaseBothOperations!: () => void;
      const bothOperationsStarted = new Promise<void>(resolve => { releaseBothOperations = resolve; });
      const waitForBothOperations = async () => {
        if (++operationCount === 2) releaseBothOperations();
        await bothOperationsStarted;
      };
      let releaseFirst!: () => void;
      const firstCommitted = new Promise<void>(resolve => { releaseFirst = resolve; });
      const originalTerminalUpdate = storage.updateChangeWithCabStatusGuard.bind(storage);
      const originalRemove = storage.removeChangeApproval.bind(storage);
      const terminalUpdateSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard")
        .mockImplementation(async (...args) => {
          await waitForBothOperations();
          if (first === "removal") await firstCommitted;
          try {
            return await originalTerminalUpdate(args[0], {
              ...args[1],
              ...(status === "failed" ? { actualEnd } : {}),
            }, args[2]);
          } finally {
            if (first === "terminal update") releaseFirst();
          }
        });
      const removeSpy = vi.spyOn(storage, "removeChangeApproval").mockImplementation(async (...args) => {
        await waitForBothOperations();
        if (first === "terminal update") await firstCommitted;
        try {
          return await originalRemove(...args);
        } finally {
          if (first === "removal") releaseFirst();
        }
      });

      try {
        const [terminalUpdate, removal] = await Promise.all([
          storage.updateChangeWithCabStatusGuard(changeId, { status }),
          storage.removeChangeApproval(pendingId, managerId),
        ]);
        expect(terminalUpdate.change?.status).toBe(status);
        expect(removal?.removedAt).toBeInstanceOf(Date);

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe(status);
        expect(savedChange.submittedAt).toEqual(submittedAt);
        expect(savedChange.actualStart).toEqual(actualStart);
        if (status === "completed") {
          expect(savedChange.actualEnd).toBeInstanceOf(Date);
        } else if (status === "failed") {
          expect(savedChange.actualEnd).toEqual(actualEnd);
        } else {
          expect(savedChange.actualEnd).toBeNull();
        }
        expect(savedChange.updatedAt).toEqual(terminalUpdate.change?.updatedAt);
        // Removal can establish approval before a later terminal transition,
        // but must not manufacture approval after the terminal status commits.
        expect(savedChange.approvedAt instanceof Date).toBe(first === "removal");

        const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, pendingId));
        expect(savedApproval.removedAt).toBeInstanceOf(Date);
        expect(savedApproval.removedById).toBe(managerId);
      } finally {
        terminalUpdateSpy.mockRestore();
        removeSpy.mockRestore();
        await db.delete(auditLogs).where(eq(auditLogs.recordId, pendingId));
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, pendingVoterId));
        await db.delete(users).where(eq(users.id, approvedVoterId));
        await db.delete(users).where(eq(users.id, managerId));
      }
    },
    15_000,
  );

  it.each(["start", "removal"] as const)(
    "keeps CAB removal and change start consistent when %s commits first",
    async first => {
      const managerId = randomUUID();
      const rejectedApproverId = randomUUID();
      const pendingApproverId = randomUUID();
      const changeId = randomUUID();
      const rejectedApprovalId = randomUUID();
      const pendingApprovalId = randomUUID();
      const submittedAt = new Date("2026-10-01T10:00:00.000Z");

      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: rejectedApproverId, username: `approver-${rejectedApproverId}`,
          email: `${rejectedApproverId}@example.invalid`, password: "test-only",
          firstName: "CAB", lastName: "Approver" },
        { id: pendingApproverId, username: `approver-${pendingApproverId}`,
          email: `${pendingApproverId}@example.invalid`, password: "test-only",
          firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `TEST-${changeId}`,
        title: "CAB removal versus change start",
        type: "standard",
        risk: "low",
        status: "approved",
        cabRequired: false,
        submittedAt,
      });
      await db.insert(changeApprovals).values([
        {
          id: rejectedApprovalId,
          changeId,
          approverId: rejectedApproverId,
          originalApproverId: rejectedApproverId,
          approverLabel: "CAB Approver",
          decision: "rejected",
          decidedAt: submittedAt,
        },
        {
          id: pendingApprovalId,
          changeId,
          approverId: pendingApproverId,
          originalApproverId: pendingApproverId,
          approverLabel: "CAB Approver",
          decision: "pending",
        },
      ]);

      const blocker = await appPool.connect();
      let transactionOpen = false;
      let startRequest: Promise<Response> | undefined;
      let removalRequest: Promise<Response> | undefined;
      let blockerPid = 0;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const { rows: [{ waiting }] } = await appPool.query<{ waiting: number }>(`
            WITH RECURSIVE blocked_chain(pid) AS (
              SELECT activity.pid
              FROM pg_stat_activity AS activity
              WHERE $1 = ANY(pg_blocking_pids(activity.pid))
                AND activity.wait_event_type = 'Lock'
                AND activity.state = 'active'
                AND (
                  (
                    activity.query ILIKE '%FOR UPDATE%'
                    AND (
                      activity.query ILIKE '%"changes"%'
                      OR activity.query ILIKE '%"users"%'
                    )
                  )
                  OR (
                    activity.query ILIKE '%FOR KEY SHARE%'
                    AND activity.query ILIKE '%"users"%'
                  )
                )
              UNION
              SELECT activity.pid
              FROM pg_stat_activity AS activity
              JOIN blocked_chain AS upstream
                ON upstream.pid = ANY(pg_blocking_pids(activity.pid))
              WHERE activity.wait_event_type = 'Lock'
                AND activity.state = 'active'
                AND (
                  (
                    activity.query ILIKE '%FOR UPDATE%'
                    AND (
                      activity.query ILIKE '%"changes"%'
                      OR activity.query ILIKE '%"users"%'
                    )
                  )
                  OR (
                    activity.query ILIKE '%FOR KEY SHARE%'
                    AND activity.query ILIKE '%"users"%'
                  )
                )
            )
            SELECT COUNT(*)::int AS waiting
            FROM blocked_chain
          `, [blockerPid]);
          if (waiting >= expected) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Expected ${expected} HTTP operation(s) waiting on the change row lock`);
      };
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const { rows: [{ pid }] } = await blocker.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );
        blockerPid = pid;
        await blocker.query('SELECT id FROM "changes" WHERE id = $1 FOR UPDATE', [changeId]);

        const start = () => fetch(`${baseUrl}/api/changes/${changeId}/start`, {
          method: "POST",
          headers: { "x-test-user": managerId },
        });
        const remove = () => fetch(
          `${baseUrl}/api/changes/${changeId}/approvals/${pendingApprovalId}`,
          { method: "DELETE", headers: { "x-test-user": managerId } },
        );

        if (first === "start") {
          startRequest = start();
          await waitForLockWaiters(1);
          removalRequest = remove();
        } else {
          removalRequest = remove();
          await waitForLockWaiters(1);
          startRequest = start();
        }
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        transactionOpen = false;

        const [startResponse, removalResponse] = await Promise.all([startRequest, removalRequest]);
        expect(removalResponse.status).toBe(200);
        expect(await removalResponse.json()).toEqual({ success: true });
        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        const [removedApproval] = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.id, pendingApprovalId));

        expect(removedApproval.removedAt).toBeInstanceOf(Date);
        expect(removedApproval.removedById).toBe(managerId);
        expect(savedChange.submittedAt).toEqual(submittedAt);
        if (first === "start") {
          expect(startResponse.status).toBe(200);
          const started = await startResponse.json();
          expect(started).toMatchObject({ status: "in_progress", actualStart: expect.any(String) });
          expect(savedChange.status).toBe("in_progress");
          expect(savedChange.actualStart).toEqual(new Date(started.actualStart));
          expect(await storage.getChangeStages(changeId)).toHaveLength(4);
        } else {
          expect(startResponse.status).toBe(400);
          expect(await startResponse.json()).toMatchObject({
            message: "Change must be approved before starting",
          });
          expect(savedChange.status).toBe("rejected");
          expect(savedChange.actualStart).toBeNull();
          expect(savedChange.approvedAt).toBeNull();
          expect(await storage.getChangeStages(changeId)).toHaveLength(0);
        }
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        await Promise.allSettled([
          ...(startRequest ? [startRequest] : []),
          ...(removalRequest ? [removalRequest] : []),
        ]);
        permissionSpy.mockRestore();
        await db.delete(auditLogs).where(eq(auditLogs.recordId, pendingApprovalId));
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(inArray(users.id, [
          managerId, rejectedApproverId, pendingApproverId,
        ]));
      }
    },
    15_000,
  );

  it.each(["start", "assignment"] as const)(
    "finishes concurrent start and explicit assignment when %s reaches the account lock first",
    async first => {
      const managerId = randomUUID();
      const changeId = randomUUID();
      await db.insert(users).values({
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Start versus explicit assignment",
        type: "standard", risk: "low", status: "approved", cabRequired: false,
      });
      const blocker = await appPool.connect();
      const requests: Partial<Record<"start" | "assignment", Promise<Response>>> = {};
      let transactionOpen = false;
      let blockerPid = 0;
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const waitForAccountWaiters = async (expected: number) => {
        await vi.waitFor(async () => {
          const { rows: [{ waiting }] } = await appPool.query<{ waiting: number }>(`
            WITH RECURSIVE blocked_chain(pid) AS (
              SELECT activity.pid FROM pg_stat_activity AS activity
              WHERE $1 = ANY(pg_blocking_pids(activity.pid))
                AND activity.datname = current_database()
                AND activity.wait_event_type = 'Lock'
                AND activity.query ILIKE '%"users"%'
                AND activity.query ILIKE '%FOR UPDATE%'
              UNION
              SELECT activity.pid FROM pg_stat_activity AS activity
              JOIN blocked_chain AS upstream ON upstream.pid = ANY(pg_blocking_pids(activity.pid))
              WHERE activity.datname = current_database()
                AND activity.wait_event_type = 'Lock'
                AND activity.query ILIKE '%"users"%'
                AND activity.query ILIKE '%FOR UPDATE%'
            )
            SELECT COUNT(*)::int AS waiting FROM blocked_chain
          `, [blockerPid]);
          expect(waiting).toBe(expected);
        }, { timeout: 5_000, interval: 10 });
      };
      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const { rows: [{ pid }] } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        blockerPid = pid;
        await blocker.query('SELECT id FROM "users" WHERE id = $1 FOR UPDATE', [managerId]);
        const request = (operation: "start" | "assignment") => fetch(
          `${baseUrl}/api/changes/${changeId}/${operation === "start" ? "start" : "assign"}`,
          {
            method: "POST",
            headers: { "x-test-user": managerId, "content-type": "application/json" },
            ...(operation === "assignment" ? { body: JSON.stringify({ assignedToId: managerId }) } : {}),
          },
        );
        // Start queues on the account first. The old assignment path would
        // hold the parent while waiting here, then deadlock after this release.
        requests[first] = request(first);
        await waitForAccountWaiters(1);
        const second = first === "start" ? "assignment" : "start";
        requests[second] = request(second);
        await waitForAccountWaiters(2);
        await blocker.query("COMMIT");
        transactionOpen = false;

        const [startResponse, assignmentResponse] = await Promise.all([requests.start!, requests.assignment!]);
        expect(startResponse.status).toBe(200);
        expect(assignmentResponse.status).toBe(200);
        const started = await startResponse.json();
        expect(started).toMatchObject({
          id: changeId, status: "in_progress", assignedToId: managerId, actualStart: expect.any(String),
        });
        expect(await assignmentResponse.json()).toMatchObject({ id: changeId, assignedToId: managerId });
        const [saved] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(saved).toMatchObject({
          status: "in_progress", assignedToId: managerId, actualStart: new Date(started.actualStart),
        });
        expect(await storage.getChangeStages(changeId)).toHaveLength(4);
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
        await Promise.allSettled(Object.values(requests));
        permissionSpy.mockRestore();
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, managerId));
      }
    },
    15_000,
  );

  it.each([
    { status: "failed", decision: "approved", first: "vote" },
    { status: "failed", decision: "approved", first: "terminal update" },
    { status: "failed", decision: "rejected", first: "vote" },
    { status: "failed", decision: "rejected", first: "terminal update" },
    { status: "completed", decision: "approved", first: "vote" },
    { status: "completed", decision: "approved", first: "terminal update" },
    { status: "completed", decision: "rejected", first: "vote" },
    { status: "completed", decision: "rejected", first: "terminal update" },
    { status: "cancelled", decision: "approved", first: "vote" },
    { status: "cancelled", decision: "approved", first: "terminal update" },
    { status: "cancelled", decision: "rejected", first: "vote" },
    { status: "cancelled", decision: "rejected", first: "terminal update" },
  ] as const)(
    "preserves $status status and lifecycle timestamps when a CAB $decision vote races and the $first commits first",
    async ({ status, decision, first }) => {
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      const submittedAt = new Date("2026-10-01T10:00:00.000Z");
      const actualStart = new Date("2026-10-02T10:00:00.000Z");
      const actualEnd = new Date("2026-10-03T10:00:00.000Z");
      await db.insert(users).values({
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Terminal change versus CAB vote",
        status: "submitted", cabRequired: true, submittedAt, actualStart,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending",
      });

      const blocker = await appPool.connect();
      let transactionOpen = false;
      let votePromise: ReturnType<typeof storage.updateChangeApproval> | undefined;
      let terminalPromise: ReturnType<typeof storage.updateChangeWithCabStatusGuard> | undefined;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const result = await appPool.query<{ waiting: number }>(`
            SELECT COUNT(*)::int AS waiting
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%"changes"%'
          `);
          if ((result.rows[0]?.waiting ?? 0) >= expected) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Expected ${expected} operation(s) waiting on the change row lock`);
      };

      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const lockedRow = await blocker.query(
          'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
          [changeId],
        );
        expect(lockedRow.rowCount).toBe(1);
        // Hold the actual row lock so the two storage transactions queue in a
        // known order and PostgreSQL, rather than an application pause, decides
        // which state each transaction observes.
        const startVote = () => storage.updateChangeApproval(changeId, approvalId, decision, `${decision} in race`);
        const startTerminalUpdate = () => storage.updateChangeWithCabStatusGuard(changeId, {
          status,
          ...(status === "failed" ? { actualEnd } : {}),
        });
        if (first === "vote") {
          votePromise = startVote();
          await waitForLockWaiters(1);
          terminalPromise = startTerminalUpdate();
        } else {
          terminalPromise = startTerminalUpdate();
          await waitForLockWaiters(1);
          votePromise = startVote();
        }
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        transactionOpen = false;

        const [vote, terminalUpdate] = await Promise.all([votePromise, terminalPromise]);
        expect(vote?.decision).toBe(decision);
        expect(terminalUpdate.change?.status).toBe(status);

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe(status);
        expect(savedChange.submittedAt).toEqual(submittedAt);
        expect(savedChange.actualStart).toEqual(actualStart);
        expect(savedChange.actualEnd instanceof Date).toBe(["completed", "failed"].includes(status));
        if (status === "failed") expect(savedChange.actualEnd).toEqual(actualEnd);
        expect(savedChange.approvedAt instanceof Date).toBe(first === "vote" && decision === "approved");
        if (first === "terminal update") {
          expect(savedChange.updatedAt).toEqual(terminalUpdate.change?.updatedAt);
        }

        const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
        expect(savedApproval).toMatchObject({ decision, approverId });
        expect(savedApproval.decidedAt).toBeInstanceOf(Date);
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled([
          ...(votePromise ? [votePromise] : []),
          ...(terminalPromise ? [terminalPromise] : []),
        ]);
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, approverId));
      }
    },
    15_000,
  );

  it.each(["removal", "assignment"] as const)(
    "keeps removed CAB history consistent when %s gets the change lock first",
    async first => {
      const managerId = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Assignment and removal race",
        status: "submitted",
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending",
      });

      const blocker = await appPool.connect();
      let transactionOpen = false;
      let assignmentPromise: Promise<Response> | undefined;
      let removalPromise: Promise<Response> | undefined;
      let blockerPid = 0;
      const waitForLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const result = await appPool.query<{ waiting: number }>(`
            WITH RECURSIVE blocked_chain(pid) AS (
              SELECT activity.pid
              FROM pg_stat_activity AS activity
              WHERE $1 = ANY(pg_blocking_pids(activity.pid))
                AND activity.wait_event_type = 'Lock'
                AND activity.state = 'active'
                AND activity.query ILIKE '%FOR UPDATE%'
                AND activity.query ILIKE '%"changes"%'
              UNION
              SELECT activity.pid
              FROM pg_stat_activity AS activity
              JOIN blocked_chain AS upstream
                ON upstream.pid = ANY(pg_blocking_pids(activity.pid))
              WHERE activity.wait_event_type = 'Lock'
                AND activity.state = 'active'
                AND activity.query ILIKE '%FOR UPDATE%'
                AND activity.query ILIKE '%"changes"%'
            )
            SELECT COUNT(*)::int AS waiting
            FROM blocked_chain
          `, [blockerPid]);
          if ((result.rows[0]?.waiting ?? 0) >= expected) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Expected ${expected} CAB operation(s) waiting on the change row lock`);
      };
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const { rows: blockerRows } = await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
        blockerPid = blockerRows[0]?.pid ?? 0;
        if (!blockerPid) throw new Error("Could not identify the CAB lock blocker connection");
        const lockedRow = await blocker.query(
          'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
          [changeId],
        );
        expect(lockedRow.rowCount).toBe(1);

        const startAssignment = () => fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ approverId }),
        });
        const startRemoval = () => fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
          method: "DELETE",
          headers: { "x-test-user": managerId },
        });
        // Queue the first request at PostgreSQL's real parent-row lock before
        // starting the second, then let the database decide both outcomes.
        if (first === "removal") {
          removalPromise = startRemoval();
          await waitForLockWaiters(1);
          assignmentPromise = startAssignment();
        } else {
          assignmentPromise = startAssignment();
          await waitForLockWaiters(1);
          removalPromise = startRemoval();
        }
        await waitForLockWaiters(2);
        await blocker.query("COMMIT");
        transactionOpen = false;

        const [assignment, removal] = await Promise.all([assignmentPromise!, removalPromise!]);
        expect(assignment.status).toBe(409);
        expect(removal.status).toBe(200);
        const expectedAssignmentCode = first === "removal" ? "CAB_APPROVER_REMOVED" : "CAB_APPROVER_DUPLICATE";
        expect(await assignment.json()).toMatchObject({ code: expectedAssignmentCode });
        expect(await removal.json()).toEqual({ success: true });

        const history = await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId));
        expect(history).toHaveLength(1);
        expect(history[0]).toMatchObject({
          id: approvalId,
          approverId,
          originalApproverId: approverId,
          decision: "pending",
          removedById: managerId,
          removedByLabel: "CAB Manager",
        });
        expect(history[0].removedAt).toBeInstanceOf(Date);
        expect(await storage.getChangeApprovals(changeId)).toEqual([]);
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled([
          ...(assignmentPromise ? [assignmentPromise] : []),
          ...(removalPromise ? [removalPromise] : []),
        ]);
        permissionSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each(["vote", "assignment"] as const)(
    "serializes a new CAB assignment against a vote when the %s commits first",
    async first => {
      const voterId = randomUUID();
      const managerId = randomUUID();
      const newApproverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values([
        { id: voterId, username: `voter-${voterId}`, email: `${voterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" },
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: newApproverId, username: `approver-${newApproverId}`, email: `${newApproverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Assignment and vote race",
        status: "submitted",
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId: voterId, originalApproverId: voterId,
        approverLabel: "CAB Voter", decision: "pending",
      });

      // Make both requests reach storage before controlling which transaction
      // reaches the shared parent-row lock first.
      let operationCount = 0;
      let releaseOperations!: () => void;
      const bothOperationsStarted = new Promise<void>(resolve => { releaseOperations = resolve; });
      const waitForBothOperations = async () => {
        if (++operationCount === 2) releaseOperations();
        await bothOperationsStarted;
      };
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

      let releaseFirst!: () => void;
      const firstCommitted = new Promise<void>(resolve => { releaseFirst = resolve; });
      const originalAssignment = storage.createChangeApproval.bind(storage);
      const originalVote = storage.updateChangeApproval.bind(storage);
      const assignmentSpy = vi.spyOn(storage, "createChangeApproval").mockImplementation(async (...args) => {
        await waitForBothOperations();
        if (first === "vote") await firstCommitted;
        try {
          return await originalAssignment(...args);
        } finally {
          if (first === "assignment") releaseFirst();
        }
      });
      const voteSpy = vi.spyOn(storage, "updateChangeApproval").mockImplementation(async (...args) => {
        await waitForBothOperations();
        if (first === "assignment") await firstCommitted;
        try {
          return await originalVote(...args);
        } finally {
          if (first === "vote") releaseFirst();
        }
      });

      try {
        const [vote, assignment] = await Promise.all([
          fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
            method: "PUT",
            headers: { "content-type": "application/json", "x-test-user": voterId },
            body: JSON.stringify({ decision: "approved" }),
          }),
          fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-test-user": managerId },
            body: JSON.stringify({ approverId: newApproverId }),
          }),
        ]);

        expect(operationCount).toBe(2);
        expect(vote.status).toBe(200);
        if (first === "vote") {
          expect(assignment.status).toBe(409);
          expect(await assignment.json()).toMatchObject({ code: "CAB_CHANGE_ALREADY_APPROVED" });
        } else {
          expect(assignment.status).toBe(201);
          expect((await assignment.json()).decision).toBe("pending");
        }

        const savedApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(savedApprovals).toHaveLength(first === "vote" ? 1 : 2);
        expect(savedApprovals.find(row => row.id === approvalId)?.decision).toBe("approved");
        if (first === "assignment") {
          expect(savedApprovals.find(row => row.approverId === newApproverId)?.decision).toBe("pending");
        }
        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe(first === "vote" ? "approved" : "submitted");
        expect(savedChange.approvedAt instanceof Date).toBe(first === "vote");
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
        assignmentSpy.mockRestore();
        voteSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each(["assignment", "escalation"] as const)(
    "keeps a new CAB assignment on the final review when %s commits first",
    async first => {
      const managerId = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      await db.insert(users).values([
        {
          id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager",
        },
        {
          id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "New Approver",
        },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "CAB assignment during escalation",
        type: "standard", risk: "low", status: "submitted", cabRequired: true,
        cabReviewVersion: 1,
      });

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
      const blocker = await appPool.connect();
      const requests: Promise<Response>[] = [];
      let transactionOpen = false;
      const expectWaitingUpdates = async (expected: number) => {
        await vi.waitFor(async () => {
          const result = await appPool.query<{ waiting: number }>(`
            SELECT COUNT(*)::int AS waiting
            FROM pg_stat_activity AS activity
            WHERE activity.datname = current_database()
              AND activity.state = 'active'
              AND activity.wait_event_type = 'Lock'
              AND activity.query ILIKE '%FOR UPDATE%'
              AND activity.query ILIKE '%"changes"%'
              AND EXISTS (
                SELECT 1 FROM pg_locks
                WHERE pid = activity.pid AND relation = $1::regclass
              )
          `, [`"${schema}".changes`]);
          expect(result.rows[0].waiting).toBe(expected);
        }, { timeout: 5_000, interval: 10 });
      };

      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const locked = await blocker.query(
          'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
          [changeId],
        );
        expect(locked.rowCount).toBe(1);

        const assignApprover = () => fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ approverId }),
        });
        const escalateRisk = () => fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ risk: "high" }),
        });
        requests.push(first === "assignment" ? assignApprover() : escalateRisk());
        await expectWaitingUpdates(1);
        requests.push(first === "assignment" ? escalateRisk() : assignApprover());
        await expectWaitingUpdates(2);

        await blocker.query("COMMIT");
        transactionOpen = false;
        const responses = await Promise.all(requests);
        const assignmentResponse = responses[first === "assignment" ? 0 : 1];
        const escalationResponse = responses[first === "escalation" ? 0 : 1];
        expect(assignmentResponse.status).toBe(201);
        expect(escalationResponse.status).toBe(200);
        expect(await escalationResponse.json()).toMatchObject({
          risk: "high", status: "submitted", cabRequired: true,
          cabReviewVersion: 2, cabReviewReset: true,
        });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          risk: "high", type: "standard", status: "submitted", cabRequired: true,
          cabReviewVersion: 2,
        });
        expect(savedChange.cabEscalationHistory).toEqual([
          expect.objectContaining({
            previousRisk: "low", resultingRisk: "high",
            previousType: "standard", resultingType: "standard",
            previousReviewVersion: 1, reviewVersion: 2,
          }),
        ]);

        const approvals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(approvals).toHaveLength(1);
        expect(approvals[0]).toMatchObject({
          approverId, originalApproverId: approverId,
          approverLabel: "CAB New Approver",
          decision: "pending", reviewVersion: 2, removedAt: null,
          decisionHistory: [],
        });
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK");
        blocker.release();
        await Promise.allSettled(requests);
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each([
    { escalation: "type", updates: { type: "emergency" }, targetStatus: "approved" },
    { escalation: "type", updates: { type: "normal" }, targetStatus: "in_progress" },
    { escalation: "risk", updates: { risk: "high" }, targetStatus: "approved" },
    { escalation: "risk", updates: { risk: "critical" }, targetStatus: "in_progress" },
  ] as const)(
    "requires all active CAB approvals when a $escalation escalation and $targetStatus status are requested together",
    async ({ updates, targetStatus }) => {
      const managerId = randomUUID();
      const approvedApproverId = randomUUID();
      const pendingApproverId = randomUUID();
      const changeId = randomUUID();
      const approvedId = randomUUID();
      const pendingId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: approvedApproverId, username: `approver-${approvedApproverId}`, email: `${approvedApproverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
        { id: pendingApproverId, username: `approver-${pendingApproverId}`, email: `${pendingApproverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Escalate change while requesting approval",
        type: "standard", risk: "low", status: "submitted", cabRequired: false,
      });
      await db.insert(changeApprovals).values([
        { id: approvedId, changeId, approverId: approvedApproverId, originalApproverId: approvedApproverId,
          approverLabel: "CAB Approver", decision: "approved", decidedAt: new Date() },
        { id: pendingId, changeId, approverId: pendingApproverId, originalApproverId: pendingApproverId,
          approverLabel: "CAB Approver", decision: "pending" },
      ]);
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
      const update = { ...updates, status: targetStatus, cabRequired: false };
      const request = (body: Record<string, unknown> = update) => fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify(body),
      });

      try {
        const escalationResponse = await request();
        expect(escalationResponse.status).toBe(200);
        expect(await escalationResponse.json()).toMatchObject({
          ...updates, status: "submitted", cabRequired: true, cabReviewVersion: 2, cabReviewReset: true,
        });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          ...updates, status: "submitted", cabRequired: true, cabReviewVersion: 2,
        });
        const activeApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(activeApprovals.map(approval => approval.decision)).toEqual(["pending", "pending"]);
        expect(activeApprovals.find(approval => approval.id === approvedId)?.decisionHistory)
          .toEqual([expect.objectContaining({ decision: "approved", reviewVersion: 1 })]);

        const statusResponse = await request({ status: targetStatus });
        expect(statusResponse.status).toBe(403);
        expect(await statusResponse.json()).toMatchObject({ code: "CAB_PENDING" });
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each([
    { escalation: "risk", updates: { risk: "high" }, first: "approval" },
    { escalation: "risk", updates: { risk: "high" }, first: "escalation" },
    { escalation: "type", updates: { type: "emergency" }, first: "approval" },
    { escalation: "type", updates: { type: "emergency" }, first: "escalation" },
  ] as const)(
    "serializes concurrent approval and $escalation escalation when both requests read stale state ($first first)",
    async ({ escalation, updates, first }) => {
      const managerId = randomUUID();
      const changeId = randomUUID();
      await db.insert(users).values({
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Approval racing risk escalation",
        type: "standard", risk: "low", status: "submitted", cabRequired: false,
      });

      // Force both HTTP handlers to capture the same old standard/low state.
      const originalRead = storage.getChange.bind(storage);
      let readCount = 0;
      let releaseReads!: () => void;
      const bothReads = new Promise<void>(resolve => { releaseReads = resolve; });
      const readSpy = vi.spyOn(storage, "getChange").mockImplementation(async id => {
        const change = await originalRead(id);
        if (id === changeId && readCount < 2) {
          expect(change).toMatchObject({ type: "standard", risk: "low", status: "submitted", cabRequired: false });
          if (++readCount === 2) releaseReads();
          await bothReads;
        }
        return change;
      });

      // Both handlers have already read the old state; choose which guarded
      // transaction commits first to exercise both lock orderings.
      const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
      let releaseFirstGuard!: () => void;
      const firstGuardFinished = new Promise<void>(resolve => { releaseFirstGuard = resolve; });
      const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update) => {
        if (id === changeId) {
          const isEscalation = update.risk === "high" || update.type === "emergency";
          const isFirst = first === "approval" ? update.status === "approved" : isEscalation;
          if (!isFirst) await firstGuardFinished;
          try {
            return await originalGuard(id, update);
          } finally {
            if (isFirst) releaseFirstGuard();
          }
        }
        return originalGuard(id, update);
      });
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

      try {
        const update = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify(body),
        });
        const approvalRequest = update({ status: "approved" });
        const escalationRequest = update({ ...updates, cabRequired: false });
        // Reaching both stale reads guarantees the race setup is real rather
        // than relying on request timing or a single sequential update.
        await bothReads;
        expect(readCount).toBe(2);
        releaseReads();

        const [approvalResponse, escalationResponse] = await Promise.all([
          approvalRequest, escalationRequest,
        ]);
        const firstResponse = first === "approval" ? approvalResponse : escalationResponse;
        const secondResponse = first === "approval" ? escalationResponse : approvalResponse;
        expect(firstResponse.status).toBe(200);
        expect(secondResponse.status).toBe(first === "approval" ? 200 : 403);
        if (first === "escalation") {
          expect(await secondResponse.json()).toMatchObject({ code: "CAB_PENDING" });
        }

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        // Whether approval or escalation wins first, an escalation cannot
        // leave a change approved using votes from the prior risk/type.
        expect(savedChange).toMatchObject({
          type: escalation === "type" ? "emergency" : "standard",
          risk: escalation === "risk" ? "high" : "low",
          status: "submitted", cabRequired: true, cabReviewVersion: 2,
        });
        const activeApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(savedChange.status === "approved" && savedChange.cabRequired)
          .toBe(activeApprovals.length > 0 && activeApprovals.every(row => row.decision === "approved"));
      } finally {
        releaseReads();
        releaseFirstGuard();
        readSpy.mockRestore();
        guardSpy.mockRestore();
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each(["approved", "in_progress"] as const)(
    "keeps CAB required when opting out while moving to %s with an inactive pending approver",
    async targetStatus => {
      const managerId = randomUUID();
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values([
        {
          id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager",
        },
        {
          id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver", isActive: true,
        },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Opt out with inactive pending approver",
        type: "standard", risk: "low", status: "submitted", cabRequired: true,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending",
      });
      await db.update(users).set({ isActive: false }).where(eq(users.id, approverId));

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
      try {
        const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ cabRequired: false, status: targetStatus }),
        });

        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "CAB_PENDING" });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({ status: "submitted", cabRequired: true });
        const [savedApproval] = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.id, approvalId));
        expect(savedApproval).toMatchObject({
          decision: "pending", comments: null, decidedAt: null, removedAt: null,
        });
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each(["approved", "in_progress"] as const)(
    "allows a non-CAB change with no approvals to move to %s through the general update route",
    async targetStatus => {
      const managerId = randomUUID();
      const changeId = randomUUID();
      await db.insert(users).values({
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Optional CAB change",
        type: "standard", risk: "low", status: "submitted", cabRequired: false,
      });
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

      try {
        const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ status: targetStatus }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          id: changeId, type: "standard", risk: "low", status: targetStatus, cabRequired: false,
        });
        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          type: "standard", risk: "low", status: targetStatus, cabRequired: false,
        });
        expect(await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId)))
          .toHaveLength(0);
      } finally {
        permissionSpy.mockRestore();
      }
    },
    15_000,
  );

  it.each([
    { name: "risk", firstUpdate: { risk: "medium" }, update: { risk: "critical" } },
    { name: "type", firstUpdate: { type: "normal" }, update: { type: "emergency" } },
  ])(
    "preserves prior reviews and starts a fresh submission time after consecutive $name escalations",
    async ({ firstUpdate, update }) => {
      const managerId = randomUUID();
      const approverIds = [randomUUID(), randomUUID()];
      const changeId = randomUUID();
      const approvalIds = [randomUUID(), randomUUID()];
      const decidedAt = new Date("2026-10-30T12:00:00.000Z");
      const priorSubmittedAt = new Date("2026-10-01T10:00:00.000Z");
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        ...approverIds.map(id => ({
          id, username: `approver-${id}`, email: `${id}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver",
        })),
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Approved change before escalation",
        type: "standard", risk: "low", status: "approved", cabRequired: true,
        cabReviewVersion: 1, approvedAt: decidedAt, submittedAt: priorSubmittedAt, requestedById: managerId,
      });
      await db.insert(changeApprovals).values(approvalIds.map((id, index) => ({
        id, changeId, approverId: approverIds[index], originalApproverId: approverIds[index],
        approverLabel: "CAB Approver", decision: "approved", comments: `Approved vote ${index + 1}`,
        decidedAt, reviewVersion: 1,
      })));

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
      const escalate = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify(body),
      });
      try {
        const forgedSubmittedAt = new Date("2099-12-31T23:59:59.000Z");
        const firstRequestStartedAt = Date.now();
        const firstEscalation = await escalate({
          ...firstUpdate,
          submittedAt: forgedSubmittedAt.toISOString(),
        });
        const firstRequestFinishedAt = Date.now();
        expect(firstEscalation.status).toBe(200);
        const firstEscalationBody = await firstEscalation.json() as {
          submittedAt: string;
          [key: string]: unknown;
        };
        expect(firstEscalationBody).toMatchObject({
          ...firstUpdate,
          status: "submitted",
          cabRequired: true,
          cabReviewVersion: 2,
          cabReviewReset: true,
          cabReviewMessage: expect.stringMatching(/prior CAB decisions remain in history/i),
        });
        const firstSubmittedAt = new Date(firstEscalationBody.submittedAt);
        expect(firstSubmittedAt.getTime()).toBeGreaterThanOrEqual(firstRequestStartedAt);
        expect(firstSubmittedAt.getTime()).toBeLessThanOrEqual(firstRequestFinishedAt);
        expect(firstSubmittedAt.getTime()).not.toBe(priorSubmittedAt.getTime());
        expect(firstSubmittedAt.getTime()).not.toBe(forgedSubmittedAt.getTime());
        const [firstSavedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(firstSavedChange.submittedAt?.getTime()).toBe(firstSubmittedAt.getTime());

        let activeApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(activeApprovals).toHaveLength(2);
        for (const approval of activeApprovals) {
          expect(approval).toMatchObject({
            decision: "pending", comments: null, decidedAt: null, reviewVersion: 2,
          });
          expect(approval.decisionHistory).toEqual([expect.objectContaining({
            decision: "approved",
            reviewVersion: 1,
            comments: expect.stringMatching(/^Approved vote/),
            decidedAt: decidedAt.toISOString(),
            supersededAt: expect.any(String),
            reason: expect.stringMatching(/escalated from low \/ standard/),
          })]);
        }

        const approvalsResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
          headers: { "x-test-user": managerId },
        });
        expect(approvalsResponse.status).toBe(200);
        expect((await approvalsResponse.json()).map((approval: { decision: string }) => approval.decision))
          .toEqual(["pending", "pending"]);

        const secondReviewDecisions = [];
        for (let index = 0; index < approvalIds.length; index++) {
          const decision = await storage.updateChangeApproval(
            changeId, approvalIds[index], "approved", `Review 2 vote ${index + 1}`, 2,
          );
          expect(decision).toBeDefined();
          secondReviewDecisions.push(decision!);
        }
        const [approvedSecondReview] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(approvedSecondReview).toMatchObject({ status: "approved", cabReviewVersion: 2 });

        const secondForgedSubmittedAt = new Date("2100-12-31T23:59:59.000Z");
        const secondRequestStartedAt = Date.now();
        const secondEscalation = await escalate({
          ...update,
          submittedAt: secondForgedSubmittedAt.toISOString(),
        });
        const secondRequestFinishedAt = Date.now();
        expect(secondEscalation.status).toBe(200);
        const secondEscalationBody = await secondEscalation.json() as {
          submittedAt: string;
          [key: string]: unknown;
        };
        expect(secondEscalationBody).toMatchObject({
          ...update,
          status: "submitted",
          cabRequired: true,
          cabReviewVersion: 3,
          cabReviewReset: true,
          cabReviewMessage: expect.stringMatching(/prior CAB decisions remain in history/i),
        });
        const secondSubmittedAt = new Date(secondEscalationBody.submittedAt);
        expect(secondSubmittedAt.getTime()).toBeGreaterThanOrEqual(secondRequestStartedAt);
        expect(secondSubmittedAt.getTime()).toBeLessThanOrEqual(secondRequestFinishedAt);
        expect(secondSubmittedAt.getTime()).toBeGreaterThan(firstSubmittedAt.getTime());
        expect(secondSubmittedAt.getTime()).not.toBe(secondForgedSubmittedAt.getTime());

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          ...update, status: "submitted", cabRequired: true, cabReviewVersion: 3, approvedAt: null,
        });
        expect(savedChange.submittedAt?.getTime()).toBe(secondSubmittedAt.getTime());
        activeApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(activeApprovals).toHaveLength(2);
        for (const approval of activeApprovals) {
          const index = approverIds.indexOf(approval.approverId!);
          expect(index).toBeGreaterThanOrEqual(0);
          expect(approval).toMatchObject({
            decision: "pending", comments: null, decidedAt: null, reviewVersion: 3,
          });
          expect(approval.decisionHistory).toEqual([
            expect.objectContaining({
              decision: "approved",
              reviewVersion: 1,
              comments: `Approved vote ${index + 1}`,
              decidedAt: decidedAt.toISOString(),
              supersededAt: expect.any(String),
              reason: expect.stringMatching(/escalated from low \/ standard/),
            }),
            expect.objectContaining({
              decision: "approved",
              reviewVersion: 2,
              comments: `Review 2 vote ${index + 1}`,
              decidedAt: secondReviewDecisions[index].decidedAt!.toISOString(),
              supersededAt: expect.any(String),
              reason: expect.stringMatching(/escalated from/),
            }),
          ]);
        }

        // Votes captured against either superseded review cannot affect review 3.
        expect(await storage.updateChangeApproval(changeId, approvalIds[0], "approved", "stale vote", 1))
          .toBeUndefined();
        expect(await storage.updateChangeApproval(changeId, approvalIds[1], "approved", "stale vote", 2))
          .toBeUndefined();

        const attemptedApproval = await fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ status: "approved" }),
        });
        expect(attemptedApproval.status).toBe(403);
        expect(await attemptedApproval.json()).toMatchObject({ code: "CAB_PENDING" });

        const firstCurrentVote = await storage.updateChangeApproval(
          changeId, approvalIds[0], "approved", "Review 3 vote 1", 3,
        );
        expect(firstCurrentVote).toBeDefined();
        const [stillSubmitted] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(stillSubmitted).toMatchObject({ status: "submitted", cabReviewVersion: 3 });

        const finalCurrentVote = await storage.updateChangeApproval(
          changeId, approvalIds[1], "approved", "Review 3 vote 2", 3,
        );
        expect(finalCurrentVote).toBeDefined();
        const [finallyApproved] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(finallyApproved).toMatchObject({ status: "approved", cabReviewVersion: 3 });
        expect(finallyApproved?.approvedAt).toBeInstanceOf(Date);
      } finally {
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it("rolls back CAB decisions and review history when an escalation transaction fails, then retries", async () => {
    const managerId = randomUUID();
    const approverIds = [randomUUID(), randomUUID()];
    const approvalIds = [randomUUID(), randomUUID()];
    const changeId = randomUUID();
    const triggerName = `fail_cab_escalation_${randomUUID().replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;
    const decidedAt = new Date("2026-11-02T12:00:00.000Z");
    const priorHistory = {
      decision: "rejected",
      comments: "Earlier review record",
      decidedAt: "2026-10-20T12:00:00.000Z",
      supersededAt: "2026-10-21T12:00:00.000Z",
      reviewVersion: 1,
      reason: "Prior CAB assignment history",
    };
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      ...approverIds.map(id => ({
        id, username: `approver-${id}`, email: `${id}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      })),
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Atomic CAB escalation",
      type: "standard", risk: "medium", status: "approved", cabRequired: true,
      cabReviewVersion: 2, approvedAt: decidedAt, requestedById: managerId,
      cabEscalationHistory: [{
        escalatedAt: "2026-10-21T12:00:00.000Z",
        actorId: managerId, actorLabel: "CAB Manager",
        previousRisk: "low", resultingRisk: "medium",
        previousType: "standard", resultingType: "standard",
        previousReviewVersion: 1, reviewVersion: 2,
      }],
    });
    await db.insert(changeApprovals).values(approvalIds.map((id, index) => ({
      id, changeId, approverId: approverIds[index], originalApproverId: approverIds[index],
      approverLabel: "CAB Approver", decision: "approved",
      comments: `Approved before escalation ${index + 1}`, decidedAt, reviewVersion: 2,
      decisionHistory: [priorHistory],
    })));

    const [changeBefore] = await db.select().from(changes).where(eq(changes.id, changeId));
    const approvalsBefore = await Promise.all(approvalIds.map(async id =>
      (await db.select().from(changeApprovals).where(eq(changeApprovals.id, id)))[0],
    ));
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const escalate = () => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify({ risk: "high" }),
    });

    try {
      await setupPool.query(`
        CREATE FUNCTION "${schema}"."${functionName}"() RETURNS trigger
        LANGUAGE plpgsql AS $$
        DECLARE
          reset_approvals integer;
        BEGIN
          IF NEW.id = '${changeId}' AND NEW.risk = 'high' THEN
            SELECT COUNT(*)::int INTO reset_approvals
            FROM "${schema}".change_approvals
            WHERE change_id = '${changeId}'
              AND removed_at IS NULL
              AND decision = 'pending'
              AND review_version = 3
              AND jsonb_array_length(decision_history) = 2;
            IF reset_approvals <> 2 THEN
              RAISE EXCEPTION 'fixture did not reach the post-CAB-reset update';
            END IF;
            RAISE EXCEPTION 'fixture escalation transaction failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF risk ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${functionName}"()
      `);

      const failedResponse = await escalate();
      expect(failedResponse.status).toBe(500);
      expect(await db.select().from(changes).where(eq(changes.id, changeId)))
        .toEqual([changeBefore]);
      const approvalsAfterFailure = await Promise.all(approvalIds.map(async id =>
        (await db.select().from(changeApprovals).where(eq(changeApprovals.id, id)))[0],
      ));
      expect(approvalsAfterFailure).toEqual(approvalsBefore);

      await setupPool.query(`DROP TRIGGER "${triggerName}" ON "${schema}".changes`);
      const retryResponse = await escalate();
      expect(retryResponse.status).toBe(200);
      expect(await retryResponse.json()).toMatchObject({
        id: changeId, risk: "high", status: "submitted", cabRequired: true,
        cabReviewVersion: 3, cabReviewReset: true,
      });

      const [changeAfterRetry] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(changeAfterRetry).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
        cabReviewVersion: 3, approvedAt: null,
      });
      expect(changeAfterRetry.cabEscalationHistory).toHaveLength(2);
      const approvalsAfterRetry = await Promise.all(approvalIds.map(async id =>
        (await db.select().from(changeApprovals).where(eq(changeApprovals.id, id)))[0],
      ));
      approvalsAfterRetry.forEach((approval, index) => {
        expect(approval).toMatchObject({
          decision: "pending", comments: null, decidedAt: null, reviewVersion: 3,
          decisionHistory: [
            priorHistory,
            expect.objectContaining({
              decision: "approved",
              comments: `Approved before escalation ${index + 1}`,
              decidedAt: decidedAt.toISOString(),
              reviewVersion: 2,
              supersededAt: expect.any(String),
            }),
          ],
        });
      });
    } finally {
      await setupPool.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}".changes`);
      await setupPool.query(`DROP FUNCTION IF EXISTS "${schema}"."${functionName}"()`);
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("keeps pending CAB reads on the saved review after an escalation rollback and retry", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    const triggerName = `fail_pending_cab_escalation_${randomUUID().replaceAll("-", "")}`;
    const functionName = `${triggerName}_fn`;
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Pending review after escalation retry",
      type: "standard", risk: "low", status: "submitted", cabRequired: true,
      cabReviewVersion: 1,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending", reviewVersion: 1,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const readApproverState = async () => {
      const [pendingResponse, alertResponse] = await Promise.all([
        fetch(`${baseUrl}/api/changes/pending-votes`, { headers: { "x-test-user": approverId } }),
        fetch(`${baseUrl}/api/alerts`, { headers: { "x-test-user": approverId } }),
      ]);
      expect(pendingResponse.status).toBe(200);
      expect(alertResponse.status).toBe(200);
      const pendingChanges = await pendingResponse.json();
      const alerts = await alertResponse.json();
      const pendingChange = pendingChanges.find((change: any) => change.id === changeId);
      const cabAlerts = alerts.filter((alert: any) => alert.type === "cab" && alert.changeId === changeId);
      return {
        pendingReview: pendingChange ? {
          reviewVersion: pendingChange.cabReviewVersion,
          approvals: pendingChange.approvals.map((approval: any) => ({
            id: approval.id,
            decision: approval.decision,
            reviewVersion: approval.reviewVersion,
          })),
        } : null,
        alerts: cabAlerts.map((alert: any) => ({
          changeId: alert.changeId,
          title: alert.title,
          link: alert.link,
        })),
      };
    };
    const escalate = () => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify({ risk: "high" }),
    });

    try {
      const beforeFailure = await readApproverState();
      expect(beforeFailure).toEqual({
        pendingReview: {
          reviewVersion: 1,
          approvals: [{ id: approvalId, decision: "pending", reviewVersion: 1 }],
        },
        alerts: [{
          changeId,
          title: `CAB Vote Pending: TEST-${changeId}`,
          link: `/changes?approval=${encodeURIComponent(changeId)}`,
        }],
      });

      await setupPool.query(`
        CREATE FUNCTION "${schema}"."${functionName}"() RETURNS trigger
        LANGUAGE plpgsql AS $$
        DECLARE
          reset_approvals integer;
        BEGIN
          IF NEW.id = '${changeId}' AND NEW.risk = 'high' THEN
            SELECT COUNT(*)::int INTO reset_approvals
            FROM "${schema}".change_approvals
            WHERE change_id = '${changeId}'
              AND removed_at IS NULL
              AND decision = 'pending'
              AND review_version = 2;
            IF reset_approvals <> 1 THEN
              RAISE EXCEPTION 'fixture did not reach the pending review reset';
            END IF;
            RAISE EXCEPTION 'fixture escalation transaction failure';
          END IF;
          RETURN NEW;
        END
        $$
      `);
      await setupPool.query(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF risk ON "${schema}".changes
        FOR EACH ROW EXECUTE FUNCTION "${schema}"."${functionName}"()
      `);

      const failedResponse = await escalate();
      expect(failedResponse.status).toBe(500);
      expect(await readApproverState()).toEqual(beforeFailure);

      await setupPool.query(`DROP TRIGGER "${triggerName}" ON "${schema}".changes`);
      const retryResponse = await escalate();
      expect(retryResponse.status).toBe(200);
      expect(await retryResponse.json()).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
        cabReviewVersion: 2, cabReviewReset: true,
      });

      const afterRetry = await readApproverState();
      expect(afterRetry).toEqual({
        pendingReview: {
          reviewVersion: 2,
          approvals: [{ id: approvalId, decision: "pending", reviewVersion: 2 }],
        },
        alerts: [{
          changeId,
          title: `CAB Vote Pending: TEST-${changeId}`,
          link: `/changes?approval=${encodeURIComponent(changeId)}`,
        }],
      });
      expect(afterRetry.alerts).toHaveLength(1);

      const detailResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        headers: { "x-test-user": approverId },
      });
      expect(detailResponse.status).toBe(200);
      expect(await detailResponse.json()).toMatchObject({
        id: changeId, risk: "high", cabReviewVersion: 2,
        approvals: [expect.objectContaining({ id: approvalId, reviewVersion: 2, decision: "pending" })],
      });
    } finally {
      await setupPool.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}".changes`);
      await setupPool.query(`DROP FUNCTION IF EXISTS "${schema}"."${functionName}"()`);
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("keeps chained CAB reviews independent after a later rejection", async () => {
    const managerId = randomUUID();
    const approverIds = [randomUUID(), randomUUID()];
    const changeId = randomUUID();
    const approvalIds = [randomUUID(), randomUUID()];
    const rejectedAt = new Date("2026-10-30T12:00:00.000Z");
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      ...approverIds.map(id => ({
        id, username: `approver-${id}`, email: `${id}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      })),
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Rejected change before escalation",
      type: "standard", risk: "low", status: "rejected", cabRequired: true,
      cabReviewVersion: 1, requestedById: managerId,
    });
    await db.insert(changeApprovals).values([
      {
        id: approvalIds[0], changeId, approverId: approverIds[0], originalApproverId: approverIds[0],
        approverLabel: "CAB Approver", decision: "rejected", comments: "Review 1 rejection",
        decidedAt: rejectedAt, reviewVersion: 1,
      },
      {
        id: approvalIds[1], changeId, approverId: approverIds[1], originalApproverId: approverIds[1],
        approverLabel: "CAB Approver", decision: "approved", comments: "Review 1 approval",
        decidedAt: rejectedAt, reviewVersion: 1,
      },
    ]);

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const escalate = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify(body),
    });
    try {
      const escalation = await escalate({ risk: "high" });
      expect(escalation.status).toBe(200);
      expect(await escalation.json()).toMatchObject({
        risk: "high",
        status: "submitted",
        cabRequired: true,
        cabReviewVersion: 2,
        cabReviewReset: true,
      });

      const [afterEscalation] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterEscalation).toMatchObject({
        risk: "high", status: "submitted", cabReviewVersion: 2, approvedAt: null,
      });
      const activeApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(activeApprovals).toHaveLength(2);
      for (const approval of activeApprovals) {
        expect(approval).toMatchObject({
          decision: "pending", comments: null, decidedAt: null, reviewVersion: 2,
        });
      }
      expect(activeApprovals.find(approval => approval.id === approvalIds[0])?.decisionHistory)
        .toEqual([expect.objectContaining({
          decision: "rejected",
          comments: "Review 1 rejection",
          decidedAt: rejectedAt.toISOString(),
          reviewVersion: 1,
          supersededAt: expect.any(String),
        })]);

      // The old rejected vote remains auditable, but cannot count as a
      // decision in review 2 or let the change bypass its pending votes.
      expect(await storage.updateChangeApproval(
        changeId, approvalIds[0], "rejected", "Stale review 1 rejection", 1,
      )).toBeUndefined();
      const prematureApproval = await escalate({ status: "approved" });
      expect(prematureApproval.status).toBe(403);
      expect(await prematureApproval.json()).toMatchObject({ code: "CAB_PENDING" });

      const review2Approval = await storage.updateChangeApproval(
        changeId, approvalIds[1], "approved", "Review 2 approval", 2,
      );
      expect(review2Approval).toBeDefined();
      const [stillSubmittedInReview2] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(stillSubmittedInReview2).toMatchObject({ status: "submitted", cabReviewVersion: 2 });

      const review2Rejection = await storage.updateChangeApproval(
        changeId, approvalIds[0], "rejected", "Review 2 rejection", 2,
      );
      expect(review2Rejection).toBeDefined();
      const [rejectedInReview2] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(rejectedInReview2).toMatchObject({ status: "rejected", cabReviewVersion: 2 });

      const thirdReviewEscalation = await escalate({ risk: "critical" });
      expect(thirdReviewEscalation.status).toBe(200);
      expect(await thirdReviewEscalation.json()).toMatchObject({
        risk: "critical",
        status: "submitted",
        cabRequired: true,
        cabReviewVersion: 3,
        cabReviewReset: true,
      });

      const [afterThirdReviewEscalation] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(afterThirdReviewEscalation).toMatchObject({
        risk: "critical", status: "submitted", cabReviewVersion: 3, approvedAt: null,
      });
      const thirdReviewApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(thirdReviewApprovals).toHaveLength(2);
      for (const approval of thirdReviewApprovals) {
        expect(approval).toMatchObject({
          decision: "pending", comments: null, decidedAt: null, reviewVersion: 3,
        });
      }
      const firstApproverHistory = thirdReviewApprovals.find(approval => approval.id === approvalIds[0])?.decisionHistory;
      expect(firstApproverHistory).toHaveLength(2);
      expect(firstApproverHistory).toEqual([
        expect.objectContaining({
          decision: "rejected",
          comments: "Review 1 rejection",
          decidedAt: rejectedAt.toISOString(),
          reviewVersion: 1,
          supersededAt: expect.any(String),
        }),
        expect.objectContaining({
          decision: "rejected",
          comments: "Review 2 rejection",
          reviewVersion: 2,
          supersededAt: expect.any(String),
        }),
      ]);
      expect(thirdReviewApprovals.find(approval => approval.id === approvalIds[1])?.decisionHistory)
        .toEqual([
          expect.objectContaining({
            decision: "approved",
            comments: "Review 1 approval",
            reviewVersion: 1,
            supersededAt: expect.any(String),
          }),
          expect.objectContaining({
            decision: "approved",
            comments: "Review 2 approval",
            reviewVersion: 2,
            supersededAt: expect.any(String),
          }),
        ]);

      // Older review rejections remain auditable, but only version 3 votes
      // count toward the current status or satisfy the unanimous-approval rule.
      expect(await storage.updateChangeApproval(
        changeId, approvalIds[0], "rejected", "Stale review 2 rejection", 2,
      )).toBeUndefined();
      const firstThirdReviewVote = await storage.updateChangeApproval(
        changeId, approvalIds[0], "approved", "Review 3 approval 1", 3,
      );
      expect(firstThirdReviewVote).toBeDefined();
      const [stillSubmittedAfterOneFreshVote] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(stillSubmittedAfterOneFreshVote).toMatchObject({ status: "submitted", cabReviewVersion: 3 });

      const secondThirdReviewVote = await storage.updateChangeApproval(
        changeId, approvalIds[1], "approved", "Review 3 approval 2", 3,
      );
      expect(secondThirdReviewVote).toBeDefined();
      const [finallyApproved] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(finallyApproved).toMatchObject({ status: "approved", cabReviewVersion: 3 });
      expect(finallyApproved?.approvedAt).toBeInstanceOf(Date);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it.each(["rejection", "escalation"] as const)(
    "keeps a late rejection harmless when the %s commits first",
    async first => {
      const approverId = randomUUID();
      const changeId = randomUUID();
      const approvalId = randomUUID();
      await db.insert(users).values({
        id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver",
      });
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Rejection racing risk escalation",
        type: "standard", risk: "low", status: "submitted", cabRequired: true,
        cabReviewVersion: 1,
      });
      await db.insert(changeApprovals).values({
        id: approvalId, changeId, approverId, originalApproverId: approverId,
        approverLabel: "CAB Approver", decision: "pending", reviewVersion: 1,
      });

      const blocker = await appPool.connect();
      let transactionOpen = false;
      let votePromise: ReturnType<typeof storage.updateChangeApproval> | undefined;
      let escalationPromise: ReturnType<typeof storage.updateChangeWithCabStatusGuard> | undefined;
      const waitForChangeLockWaiters = async (expected: number) => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const result = await appPool.query<{ waiting: number }>(`
            SELECT COUNT(*)::int AS waiting
            FROM pg_stat_activity
            WHERE wait_event_type = 'Lock'
              AND state = 'active'
              AND query ILIKE '%FOR UPDATE%'
              AND query ILIKE '%"changes"%'
          `);
          if ((result.rows[0]?.waiting ?? 0) >= expected) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`Expected ${expected} operation(s) waiting on the change row lock`);
      };

      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        const lockedRow = await blocker.query(
          'SELECT id FROM "changes" WHERE id = $1 FOR UPDATE',
          [changeId],
        );
        expect(lockedRow.rowCount).toBe(1);

        // Both operations carry review version 1, captured before either
        // transaction can acquire the parent-row lock.
        const startVote = () => storage.updateChangeApproval(
          changeId, approvalId, "rejected", "Rejected the original review", 1,
        );
        const startEscalation = () => storage.updateChangeWithCabStatusGuard(changeId, { risk: "high" });
        if (first === "rejection") {
          votePromise = startVote();
          await waitForChangeLockWaiters(1);
          escalationPromise = startEscalation();
        } else {
          escalationPromise = startEscalation();
          await waitForChangeLockWaiters(1);
          votePromise = startVote();
        }
        await waitForChangeLockWaiters(2);

        await blocker.query("COMMIT");
        transactionOpen = false;
        const [vote, escalation] = await Promise.all([votePromise, escalationPromise]);
        expect(escalation.change).toMatchObject({
          risk: "high", status: "submitted", cabRequired: true, cabReviewVersion: 2,
        });
        expect(escalation.cabReviewReset).toBe(true);
        expect(vote?.decision).toBe(first === "rejection" ? "rejected" : undefined);

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange).toMatchObject({
          risk: "high", status: "submitted", cabRequired: true, cabReviewVersion: 2,
          approvedAt: null,
        });
        const [savedApproval] = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.id, approvalId));
        expect(savedApproval).toMatchObject({
          decision: "pending", comments: null, decidedAt: null, reviewVersion: 2,
        });
        if (first === "rejection") {
          expect(savedApproval.decisionHistory).toEqual([expect.objectContaining({
            decision: "rejected",
            comments: "Rejected the original review",
            decidedAt: expect.any(String),
            supersededAt: expect.any(String),
            reviewVersion: 1,
          })]);
        } else {
          expect(savedApproval.decisionHistory).toEqual([]);
        }

        // The former review's rejection cannot be replayed against review 2.
        expect(await storage.updateChangeApproval(
          changeId, approvalId, "rejected", "Stale original-review rejection", 1,
        )).toBeUndefined();
        const [afterStaleVote] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(afterStaleVote).toMatchObject({ status: "submitted", cabReviewVersion: 2 });
      } catch (error) {
        if (transactionOpen) {
          await blocker.query("ROLLBACK");
          transactionOpen = false;
        }
        await Promise.allSettled([votePromise, escalationPromise]
          .filter((operation): operation is Promise<unknown> => !!operation));
        throw error;
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK");
        blocker.release();
      }
    },
    15_000,
  );

  it("leaves removed CAB decision history unchanged when escalation resets active approvals", async () => {
    const managerId = randomUUID();
    const activeApproverId = randomUUID();
    const removedApproverId = randomUUID();
    const changeId = randomUUID();
    const activeApprovalId = randomUUID();
    const removedApprovalId = randomUUID();
    const activeDecisionAt = new Date("2026-10-18T09:00:00.000Z");
    const removedDecisionAt = new Date("2026-10-18T09:30:00.000Z");
    const removedAt = new Date("2026-10-18T10:00:00.000Z");
    await db.insert(users).values([
      {
        id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager",
      },
      {
        id: activeApproverId, username: `approver-${activeApproverId}`, email: `${activeApproverId}@example.invalid`,
        password: "test-only", firstName: "Current", lastName: "Approver",
      },
      {
        id: removedApproverId, username: `approver-${removedApproverId}`, email: `${removedApproverId}@example.invalid`,
        password: "test-only", firstName: "Removed", lastName: "Approver",
      },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Escalation with removed CAB history",
      type: "standard", risk: "low", status: "submitted", cabRequired: true,
      cabReviewVersion: 1,
    });
    await db.insert(changeApprovals).values([
      {
        id: activeApprovalId, changeId, approverId: activeApproverId,
        originalApproverId: activeApproverId, approverLabel: "Current Approver",
        decision: "approved", comments: "Approved on active review",
        decidedAt: activeDecisionAt, reviewVersion: 1, decisionHistory: [],
      },
      {
        id: removedApprovalId, changeId, approverId: removedApproverId,
        originalApproverId: removedApproverId, approverLabel: "Removed Approver",
        decision: "rejected", comments: "Final decision before removal",
        decidedAt: removedDecisionAt, reviewVersion: 1,
        decisionHistory: [{
          decision: "approved",
          comments: "Earlier decision",
          decidedAt: "2026-10-18T09:15:00.000Z",
          supersededAt: "2026-10-18T09:20:00.000Z",
          reviewVersion: 1,
          reason: "The approver recorded a later decision.",
        }],
        removedAt, removedById: managerId, removedByLabel: "CAB Manager",
      },
    ]);
    const [removedBefore] = await db.select().from(changeApprovals)
      .where(eq(changeApprovals.id, removedApprovalId));

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ risk: "high" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
        cabReviewVersion: 2, cabReviewReset: true,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        risk: "high", cabReviewVersion: 2, status: "submitted", cabRequired: true,
      });
      expect(savedChange.cabEscalationHistory).toEqual([
        expect.objectContaining({
          previousRisk: "low", resultingRisk: "high",
          previousReviewVersion: 1, reviewVersion: 2,
        }),
      ]);

      const [activeAfter] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, activeApprovalId));
      expect(activeAfter).toMatchObject({
        decision: "pending", comments: null, decidedAt: null, reviewVersion: 2,
        removedAt: null,
      });
      expect(activeAfter.decisionHistory).toEqual([
        expect.objectContaining({
          decision: "approved",
          comments: "Approved on active review",
          decidedAt: activeDecisionAt.toISOString(),
          reviewVersion: 1,
          supersededAt: expect.any(String),
        }),
      ]);

      const [removedAfter] = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.id, removedApprovalId));
      expect(removedAfter).toEqual(removedBefore);
      expect(JSON.stringify(removedAfter)).toBe(JSON.stringify(removedBefore));
      expect(await storage.getChangeApprovals(changeId)).toEqual([activeAfter]);
      expect(await storage.getAllChangeApprovalRecords(changeId)).toHaveLength(2);
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("persists every CAB review reset even when no approvers have been assigned", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Unassigned CAB escalation history",
      type: "standard", risk: "low", status: "submitted", cabRequired: false,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    const update = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify(body),
    });
    try {
      const first = await update({ type: "normal" });
      expect(first.status).toBe(200);
      const second = await update({ risk: "critical" });
      expect(second.status).toBe(200);

      const savedChange = await storage.getChange(changeId);
      expect(savedChange?.cabEscalationHistory).toHaveLength(2);
      expect(savedChange?.cabEscalationHistory).toEqual([
        expect.objectContaining({
          actorId: managerId,
          actorLabel: "CAB Manager",
          previousRisk: "low", resultingRisk: "low",
          previousType: "standard", resultingType: "normal",
          previousReviewVersion: 1, reviewVersion: 2,
          escalatedAt: expect.any(String),
        }),
        expect.objectContaining({
          actorId: managerId,
          actorLabel: "CAB Manager",
          previousRisk: "low", resultingRisk: "critical",
          previousType: "normal", resultingType: "normal",
          previousReviewVersion: 2, reviewVersion: 3,
          escalatedAt: expect.any(String),
        }),
      ]);
      expect(savedChange?.approvals).toEqual([]);
      expect(savedChange?.cabReviewVersion).toBe(3);

      await db.delete(users).where(eq(users.id, managerId));
      const historyAfterAccountDeletion = await storage.getChange(changeId);
      expect(historyAfterAccountDeletion?.cabEscalationHistory).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ actorId: managerId, actorLabel: "CAB Manager" }),
        ]),
      );
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("keeps the CAB reset manager name captured before a profile rename", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `snapshot-manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Morgan", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId,
      changeNumber: `TEST-${changeId}`,
      title: "CAB reset manager snapshot",
      type: "standard",
      risk: "low",
      status: "submitted",
      cabRequired: false,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);
    try {
      const response = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ risk: "critical" }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ cabReviewReset: true, cabReviewVersion: 2 });

      const resetBeforeRename = await storage.getChange(changeId);
      expect(resetBeforeRename?.cabEscalationHistory).toEqual([
        expect.objectContaining({ actorId: managerId, actorLabel: "Morgan Manager", reviewVersion: 2 }),
      ]);

      await db.update(users)
        .set({ firstName: "Changed", lastName: "Profile" })
        .where(eq(users.id, managerId));

      const resetAfterRename = await storage.getChange(changeId);
      expect(resetAfterRename?.cabEscalationHistory).toEqual([
        expect.objectContaining({ actorId: managerId, actorLabel: "Morgan Manager", reviewVersion: 2 }),
      ]);
      expect(resetAfterRename?.cabEscalationHistory?.[0]?.actorLabel).not.toBe("Changed Profile");
    } finally {
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("logs successful CAB resets centrally and leaves no success event for blocked or failed resets", async () => {
    const managerId = randomUUID();
    const successfulChangeId = randomUUID();
    const blockedChangeId = randomUUID();
    const failedChangeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `audit-manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Dana", lastName: "Manager",
    });
    await db.insert(changes).values([
      {
        id: successfulChangeId,
        changeNumber: `TEST-${successfulChangeId}`,
        title: "Successful CAB reset audit",
        status: "submitted",
        type: "standard",
        risk: "low",
        cabRequired: false,
      },
      {
        id: blockedChangeId,
        changeNumber: `TEST-${blockedChangeId}`,
        title: "Blocked CAB reset audit",
        status: "in_progress",
        type: "standard",
        risk: "low",
        cabRequired: false,
      },
      {
        id: failedChangeId,
        changeNumber: `TEST-${failedChangeId}`,
        title: "Failed CAB reset audit",
        status: "submitted",
        type: "standard",
        risk: "low",
        cabRequired: false,
      },
    ]);

    const triggerSuffix = randomUUID().replaceAll("-", "");
    const triggerName = `fail_cab_reset_audit_${triggerSuffix}`;
    const functionName = `${triggerName}_fn`;
    const resetAuditRows = (changeId: string) => db.select().from(auditLogs).where(and(
      eq(auditLogs.action, "CAB_REVIEW_RESET"),
      eq(auditLogs.recordId, changeId),
    ));
    const update = (changeId: string) => fetch(`${baseUrl}/api/changes/${changeId}`, {
      method: "PUT",
      headers: { "content-type": "application/json", "x-test-user": managerId },
      body: JSON.stringify({ risk: "critical" }),
    });
    try {
      const successfulResponse = await update(successfulChangeId);
      expect(successfulResponse.status).toBe(200);
      const successfulChange = await successfulResponse.json();
      expect(successfulChange).toMatchObject({ cabReviewReset: true, cabReviewVersion: 2 });

      const [auditEntry] = await resetAuditRows(successfulChangeId);
      expect(auditEntry).toMatchObject({
        userId: managerId,
        actorName: "Dana Manager",
        tableName: "changes",
        recordId: successfulChangeId,
        recordName: `CAB review reset: TEST-${successfulChangeId}`,
      });
      expect(JSON.parse(auditEntry.oldValues ?? "")).toMatchObject({
        risk: "low", type: "standard", reviewVersion: 1,
      });
      expect(JSON.parse(auditEntry.newValues ?? "")).toMatchObject({
        kind: "cab_review_reset",
        risk: "critical",
        type: "standard",
        reviewVersion: 2,
        managerLabel: "Dana Manager",
      });

      const blockedResponse = await update(blockedChangeId);
      expect(blockedResponse.status).toBe(409);
      expect(await resetAuditRows(blockedChangeId)).toHaveLength(0);

      await appPool.query(`
        CREATE FUNCTION "${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.action = 'CAB_REVIEW_RESET' THEN
            RAISE EXCEPTION 'simulated CAB reset audit failure' USING ERRCODE = 'P0001';
          END IF;
          RETURN NEW;
        END $$;
      `);
      await appPool.query(`
        CREATE TRIGGER "${triggerName}" BEFORE INSERT ON audit_logs
        FOR EACH ROW EXECUTE FUNCTION "${functionName}"()
      `);
      const failedResponse = await update(failedChangeId);
      expect(failedResponse.status).toBe(503);
      expect(await resetAuditRows(failedChangeId)).toHaveLength(0);
      const [failedChange] = await db.select().from(changes).where(eq(changes.id, failedChangeId));
      expect(failedChange).toMatchObject({ risk: "low", cabReviewVersion: 1, cabEscalationHistory: [] });
    } finally {
      await appPool.query(`DROP TRIGGER IF EXISTS "${triggerName}" ON audit_logs`);
      await appPool.query(`DROP FUNCTION IF EXISTS "${functionName}"()`);
    }
  }, 20_000);

  it.each([
    { targetStatus: "approved", clearCabOptIn: false },
    { targetStatus: "in_progress", clearCabOptIn: false },
    { targetStatus: "approved", clearCabOptIn: true },
    { targetStatus: "in_progress", clearCabOptIn: true },
  ] as const)(
    "does not allow a manual $targetStatus transition to overwrite a concurrent CAB rejection (opt-out: $clearCabOptIn)",
    async ({ targetStatus, clearCabOptIn }) => {
      const managerId = randomUUID();
      const originalApproverId = randomUUID();
      const concurrentApproverId = randomUUID();
      const changeId = randomUUID();
      const originalApprovalId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Manager" },
        { id: originalApproverId, username: `approver-${originalApproverId}`, email: `${originalApproverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
        { id: concurrentApproverId, username: `approver-${concurrentApproverId}`, email: `${concurrentApproverId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Approver" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Manual status versus CAB rejection",
        status: "submitted", type: clearCabOptIn ? "standard" : "normal", cabRequired: true,
      });
      if (!clearCabOptIn) {
        await db.insert(changeApprovals).values({
          id: originalApprovalId, changeId, approverId: originalApproverId,
          originalApproverId, approverLabel: "CAB Approver", decision: "approved",
        });
      }

      // Hold the manual endpoint immediately before its guarded transaction.
      // While held, add and reject a new active approver over HTTP/database.
      const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
      let releaseManualGuard!: () => void;
      let reportManualGuard!: () => void;
      const manualGuardReached = new Promise<void>(resolve => { reportManualGuard = resolve; });
      const continueManual = new Promise<void>(resolve => { releaseManualGuard = resolve; });
      let heldManualGuard = false;
      const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update) => {
        if (id === changeId && !heldManualGuard) {
          heldManualGuard = true;
          reportManualGuard();
          await continueManual;
        }
        return originalGuard(id, update);
      });
      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

      try {
        const manualUpdate = fetch(`${baseUrl}/api/changes/${changeId}`, {
          method: "PUT",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ status: targetStatus, ...(clearCabOptIn ? { cabRequired: false } : {}) }),
        });
        await manualGuardReached;

        const assignmentResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-test-user": managerId },
          body: JSON.stringify({ approverId: concurrentApproverId }),
        });
        expect(assignmentResponse.status).toBe(201);
        const assignment = await assignmentResponse.json() as { id: string };

        const rejectionResponse = await fetch(
          `${baseUrl}/api/changes/${changeId}/approvals/${assignment.id}`,
          {
            method: "PUT",
            headers: { "content-type": "application/json", "x-test-user": concurrentApproverId },
            body: JSON.stringify({ decision: "rejected" }),
          },
        );
        expect(rejectionResponse.status).toBe(200);

        releaseManualGuard();
        const manualResponse = await manualUpdate;
        expect(manualResponse.status).toBe(403);
        expect(await manualResponse.json()).toMatchObject({ code: "CAB_PENDING" });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe("rejected");
        expect(savedChange.approvedAt).toBeNull();
        expect(savedChange.cabRequired).toBe(true);
        const savedApprovals = await db.select().from(changeApprovals)
          .where(eq(changeApprovals.changeId, changeId));
        expect(savedApprovals.map(approval => approval.decision).sort())
          .toEqual(clearCabOptIn ? ["rejected"] : ["approved", "rejected"]);
      } finally {
        releaseManualGuard();
        guardSpy.mockRestore();
        permissionSpy.mockRestore();
        auditSpy.mockRestore();
      }
    },
    15_000,
  );

  it("submits using the latest risk and CAB requirement after a concurrent escalation", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Submit during risk escalation",
      type: "standard", risk: "low", status: "draft", cabRequired: false,
    });

    const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
    let releaseSubmit!: () => void;
    let reportSubmit!: () => void;
    const submitReachedGuard = new Promise<void>(resolve => { reportSubmit = resolve; });
    const continueSubmit = new Promise<void>(resolve => { releaseSubmit = resolve; });
    let heldSubmit = false;
    const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
      if (id === changeId && update.status === "submitted" && !heldSubmit) {
        heldSubmit = true;
        reportSubmit();
        await continueSubmit;
      }
      return originalGuard(id, update, options);
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    try {
      const submitRequest = fetch(`${baseUrl}/api/changes/${changeId}/submit`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      await submitReachedGuard;

      const escalationResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ risk: "high" }),
      });
      expect(escalationResponse.status).toBe(200);

      releaseSubmit();
      const submitResponse = await submitRequest;
      expect(submitResponse.status).toBe(200);
      expect(await submitResponse.json()).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
      });
      expect(await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId)))
        .toHaveLength(0);
    } finally {
      releaseSubmit();
      guardSpy.mockRestore();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("does not start a stale approved change after it becomes CAB-required", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "CAB", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Start during risk escalation",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });

    const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
    let releaseStart!: () => void;
    let reportStart!: () => void;
    const startReachedGuard = new Promise<void>(resolve => { reportStart = resolve; });
    const continueStart = new Promise<void>(resolve => { releaseStart = resolve; });
    let heldStart = false;
    const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
      if (id === changeId && update.status === "in_progress" && !heldStart) {
        heldStart = true;
        reportStart();
        await continueStart;
      }
      return originalGuard(id, update, options);
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);

    try {
      const startRequest = fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      await startReachedGuard;

      const escalationResponse = await fetch(`${baseUrl}/api/changes/${changeId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ risk: "high", status: "submitted" }),
      });
      expect(escalationResponse.status).toBe(200);
      expect(await escalationResponse.json()).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true,
      });

      releaseStart();
      const startResponse = await startRequest;
      expect(startResponse.status).toBe(400);
      expect(await startResponse.json()).toMatchObject({
        message: "Change must be approved before starting",
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        risk: "high", status: "submitted", cabRequired: true, actualStart: null,
      });
      expect(await db.select().from(changeApprovals).where(eq(changeApprovals.changeId, changeId)))
        .toHaveLength(0);
    } finally {
      releaseStart();
      guardSpy.mockRestore();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("enforces one stage per change/environment on inserts and updates while retaining retry history", async () => {
    const changeId = randomUUID();
    const otherChangeId = randomUUID();
    await db.insert(changes).values([changeId, otherChangeId].map(id => ({
      id, changeNumber: `TEST-${id}`, title: "Unique stage environments",
      type: "standard", risk: "low", status: "in_progress", cabRequired: false,
    })));
    const startedAt = new Date("2026-12-01T10:00:00.000Z");
    const completedAt = new Date("2026-12-01T10:01:00.000Z");
    const [stage, testingStage] = await db.insert(changeEnvironmentStages).values([
      { changeId, environment: "development", order: 1, status: "failed", startedAt, completedAt },
      { changeId, environment: "testing", order: 2 },
    ]).returning();

    // Check the database directly, without application locking or validation.
    await expect(appPool.query(
      'INSERT INTO change_environment_stages (change_id, environment, "order") VALUES ($1, $2, 3)',
      [changeId, "development"],
    )).rejects.toMatchObject({
      code: "23505", constraint: "change_environment_stages_change_environment_unique",
    });
    await expect(appPool.query(
      "UPDATE change_environment_stages SET environment = $1 WHERE id = $2",
      ["development", testingStage.id],
    )).rejects.toMatchObject({ code: "23505" });
    await db.insert(changeEnvironmentStages).values({
      changeId: otherChangeId, environment: "development", order: 1,
    });

    const attempts = [{
      status: "failed" as const,
      startedAt: "2026-12-01T10:00:00.000Z",
      completedAt: "2026-12-01T10:01:00.000Z",
    }];
    const retryStartedAt = new Date("2026-12-01T11:00:00.000Z");
    expect(await storage.updateChangeStage(stage.id, {
      status: "in_progress", startedAt: retryStartedAt,
    })).toMatchObject({
      id: stage.id, status: "in_progress", startedAt: retryStartedAt, completedAt: null, attempts,
    });
    expect(await storage.updateChangeStage(stage.id, {
      status: "in_progress", startedAt: new Date("2026-12-01T11:01:00.000Z"),
    })).toMatchObject({ id: stage.id, startedAt: retryStartedAt, attempts });
    await storage.updateChangeStage(stage.id, { status: "completed", completedAt: new Date() });
    expect(await db.select().from(changeEnvironmentStages)
      .where(eq(changeEnvironmentStages.changeId, changeId))).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: stage.id, status: "completed", attempts }),
        expect.objectContaining({ id: testingStage.id, environment: "testing" }),
      ]));
  });

  it.each(["failed", "completed"] as const)(
    "serializes concurrent retries of a %s stage and archives one attempt",
    async status => {
      const changeId = randomUUID();
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `TEST-${changeId}`,
        title: "Concurrent deployment stage retry",
        type: "standard",
        risk: "low",
        status: "in_progress",
        cabRequired: false,
      });
      const priorStartedAt = new Date("2026-12-01T10:00:00.000Z");
      const priorCompletedAt = new Date("2026-12-01T10:30:00.000Z");
      const [stage] = await db.insert(changeEnvironmentStages).values({
        changeId,
        environment: "development",
        order: 1,
        status,
        startedAt: priorStartedAt,
        completedAt: priorCompletedAt,
      }).returning();

      const firstRetryStartedAt = new Date("2026-12-01T11:00:00.000Z");
      const duplicateRetryStartedAt = new Date("2026-12-01T11:01:00.000Z");
      const blocker = await appPool.connect();
      let transactionOpen = false;
      try {
        await blocker.query("BEGIN");
        transactionOpen = true;
        await blocker.query(
          "SELECT id FROM change_environment_stages WHERE id = $1 FOR UPDATE",
          [stage.id],
        );
        const { rows: [{ pid: blockerPid }] } = await blocker.query<{ pid: number }>(
          "SELECT pg_backend_pid() AS pid",
        );

        const firstRetry = storage.updateChangeStage(stage.id, {
          status: "in_progress",
          startedAt: firstRetryStartedAt,
        });
        await vi.waitFor(async () => {
          const { rows: [{ waiting }] } = await appPool.query<{ waiting: number }>(`
            SELECT COUNT(*)::int AS waiting
            FROM pg_stat_activity AS activity
            WHERE activity.datname = current_database()
              AND activity.state = 'active'
              AND activity.wait_event_type = 'Lock'
              AND $1 = ANY(pg_blocking_pids(activity.pid))
              AND activity.query ILIKE '%change_environment_stages%'
              AND activity.query ILIKE '%FOR UPDATE%'
          `, [blockerPid]);
          expect(waiting).toBe(1);
        }, { timeout: 5_000, interval: 10 });

        const duplicateRetry = storage.updateChangeStage(stage.id, {
          status: "in_progress",
          startedAt: duplicateRetryStartedAt,
        });
        await vi.waitFor(async () => {
          const { rows: [{ waiting }] } = await appPool.query<{ waiting: number }>(`
            SELECT COUNT(*)::int AS waiting
            FROM pg_stat_activity AS activity
            WHERE activity.datname = current_database()
              AND activity.state = 'active'
              AND activity.wait_event_type = 'Lock'
              AND (
                activity.query ILIKE '%change_environment_stages%'
                OR activity.query ILIKE '%changes%'
              )
              AND activity.query ILIKE '%FOR UPDATE%'
          `);
          expect(waiting).toBe(2);
        }, { timeout: 5_000, interval: 10 });

        await blocker.query("COMMIT");
        transactionOpen = false;
        const [firstResult, duplicateResult] = await Promise.all([firstRetry, duplicateRetry]);
        expect(firstResult?.startedAt).toEqual(firstRetryStartedAt);
        expect(duplicateResult?.startedAt).toEqual(firstRetryStartedAt);
        expect(duplicateResult?.completedAt).toBeNull();
        expect(duplicateResult?.attempts).toEqual([{
          status,
          startedAt: priorStartedAt.toISOString(),
          completedAt: priorCompletedAt.toISOString(),
        }]);

        const rows = await db.select().from(changeEnvironmentStages)
          .where(eq(changeEnvironmentStages.changeId, changeId));
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          id: stage.id,
          status: "in_progress",
          startedAt: firstRetryStartedAt,
          completedAt: null,
          attempts: [{
            status,
            startedAt: priorStartedAt.toISOString(),
            completedAt: priorCompletedAt.toISOString(),
          }],
        });
      } finally {
        if (transactionOpen) await blocker.query("ROLLBACK").catch(() => {});
        blocker.release();
      }
    },
    15_000,
  );

  it.each([
    { terminalAction: "complete", terminalStatus: "completed", firstOperation: "stage" },
    { terminalAction: "complete", terminalStatus: "completed", firstOperation: "terminal" },
    { terminalAction: "cancel", terminalStatus: "cancelled", firstOperation: "stage" },
    { terminalAction: "cancel", terminalStatus: "cancelled", firstOperation: "terminal" },
  ] as const)(
    "serializes a stage update against $terminalAction when $firstOperation commits first",
    async ({ terminalAction, terminalStatus, firstOperation }) => {
      const userId = randomUUID();
      const changeId = randomUUID();
      const stageId = randomUUID();
      const originalStart = new Date("2026-12-01T10:00:00.000Z");
      const originalSubmitted = new Date("2026-12-01T09:00:00.000Z");

      await db.insert(users).values({
        id: userId,
        username: `manager-${userId}`,
        email: `${userId}@example.invalid`,
        password: "test-only",
        firstName: "Change",
        lastName: "Manager",
      });
      await db.insert(changes).values({
        id: changeId,
        changeNumber: `TEST-${changeId}`,
        title: "Concurrent stage update and closure",
        type: "standard",
        status: "in_progress",
        risk: "low",
        cabRequired: false,
        submittedAt: originalSubmitted,
        actualStart: originalStart,
        actualEnd: null,
        cancelledAt: null,
      });
      await db.insert(changeEnvironmentStages).values({
        id: stageId,
        changeId,
        environment: "development",
        order: 1,
        status: "in_progress",
        startedAt: originalStart,
      });

      const createGate = () => {
        let resolve!: () => void;
        const promise = new Promise<void>(done => { resolve = done; });
        return { promise, resolve };
      };
      const stageReached = createGate();
      const terminalReached = createGate();
      const releaseStage = createGate();
      const releaseTerminal = createGate();
      const stageCommitted = createGate();
      const terminalCommitted = createGate();
      const originalStageUpdate = storage.updateChangeStage.bind(storage);
      const originalChangeUpdate = storage.updateChangeWithCabStatusGuard.bind(storage);
      const stageUpdateSpy = vi.spyOn(storage, "updateChangeStage").mockImplementation(async (id, data, context) => {
        if (id !== stageId) return originalStageUpdate(id, data, context);
        stageReached.resolve();
        await releaseStage.promise;
        try {
          return await originalStageUpdate(id, data, context);
        } finally {
          stageCommitted.resolve();
        }
      });
      const terminalUpdateSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard")
        .mockImplementation(async (id, data, options) => {
          if (id !== changeId) return originalChangeUpdate(id, data, options);
          terminalReached.resolve();
          await releaseTerminal.promise;
          try {
            return await originalChangeUpdate(id, data, options);
          } finally {
            terminalCommitted.resolve();
          }
        });

      const requests: Partial<Record<"stage" | "terminal", Promise<Response>>> = {};
      const issueStageUpdate = () => fetch(`${baseUrl}/api/changes/${changeId}/stages/${stageId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": userId },
        body: JSON.stringify({ status: "completed", notes: "Stage completed before closure" }),
      });
      const issueTerminalAction = () => fetch(`${baseUrl}/api/changes/${changeId}/${terminalAction === "complete" ? "complete" : "cancel"}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-user": userId,
        },
        ...(terminalAction === "cancel"
          ? { body: JSON.stringify({ reason: "Deployment was cancelled" }) }
          : {}),
      });

      try {
        requests.stage = issueStageUpdate();
        requests.terminal = issueTerminalAction();
        await Promise.all([stageReached.promise, terminalReached.promise]);

        const firstGate = firstOperation === "stage" ? releaseStage : releaseTerminal;
        firstGate.resolve();
        const firstResponse = await requests[firstOperation]!;
        expect(firstResponse.status).toBe(200);
        await (firstOperation === "stage" ? stageCommitted.promise : terminalCommitted.promise);

        const secondGate = firstOperation === "stage" ? releaseTerminal : releaseStage;
        secondGate.resolve();
        const [stageResponse, terminalResponse] = await Promise.all([
          requests.stage!,
          requests.terminal!,
        ]);
        expect(terminalResponse.status).toBe(200);
        expect(stageResponse.status).toBe(firstOperation === "terminal" ? 409 : 200);
        if (firstOperation === "terminal") {
          expect(await stageResponse.json()).toMatchObject({ code: "CHANGE_NOT_IN_PROGRESS" });
        }

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        const [savedStage] = await db.select().from(changeEnvironmentStages).where(eq(changeEnvironmentStages.id, stageId));
        expect(savedChange).toMatchObject({
          status: terminalStatus,
          submittedAt: originalSubmitted,
          actualStart: originalStart,
        });
        if (terminalStatus === "completed") {
          expect(savedChange.actualEnd).toBeInstanceOf(Date);
          expect(savedChange.cancelledAt).toBeNull();
        } else {
          expect(savedChange.actualEnd).toBeNull();
          expect(savedChange.cancelledAt).toBeInstanceOf(Date);
        }
        expect(savedStage).toMatchObject(firstOperation === "stage"
          ? { status: "completed", notes: "Stage completed before closure" }
          : { status: "in_progress", notes: null, completedAt: null });
        if (firstOperation === "terminal") {
          expect(savedStage.startedAt).toEqual(originalStart);
        }
      } finally {
        releaseStage.resolve();
        releaseTerminal.resolve();
        await Promise.allSettled(Object.values(requests).filter((request): request is Promise<Response> => Boolean(request)));
        stageUpdateSpy.mockRestore();
        terminalUpdateSpy.mockRestore();
        await db.delete(changeEnvironmentStages).where(eq(changeEnvironmentStages.id, stageId));
        await db.delete(changes).where(eq(changes.id, changeId));
        await db.delete(users).where(eq(users.id, userId));
      }
    },
    15_000,
  );

  it.each(["migrations", "migrations/onprem"])(
    "%s stage uniqueness migration preserves conflicting history and supports safe reruns",
    async directory => {
      const migration = await readFile(
        `${directory}/20261231_change_environment_stage_uniqueness.sql`, "utf8",
      );
      const client = await appPool.connect();
      const legacySchema = `test_stage_${randomUUID().replaceAll("-", "")}`;
      try {
        await client.query("BEGIN");
        await client.query(`CREATE SCHEMA "${legacySchema}"`);
        await client.query(`CREATE TABLE "${legacySchema}".change_environment_stages
          (LIKE "${schema}".change_environment_stages INCLUDING DEFAULTS)`);
        await client.query(`SET LOCAL search_path TO "${legacySchema}"`);
        await client.query(`INSERT INTO change_environment_stages
          (id, change_id, environment, "order", status, notes, evidence, attempts)
          VALUES ('first', 'legacy', 'development', 1, 'failed', 'first notes', 'first evidence',
            '[{"status":"failed","startedAt":null,"completedAt":null}]'),
          ('second', 'legacy', 'development', 1, 'completed', 'second notes', 'second evidence', '[]')`);
        const before = await client.query("SELECT * FROM change_environment_stages ORDER BY id");
        await client.query("SAVEPOINT duplicate_history");
        await expect(client.query(migration)).rejects.toMatchObject({ code: "23505" });
        await client.query("ROLLBACK TO SAVEPOINT duplicate_history");
        expect((await client.query("SELECT * FROM change_environment_stages ORDER BY id")).rows)
          .toEqual(before.rows);

        // Only this isolated fixture is reconciled; real history needs an
        // operator's decision, never an automated deletion.
        await client.query("UPDATE change_environment_stages SET environment = 'testing' WHERE id = 'second'");
        await client.query(migration);
        await client.query(migration);
        expect((await client.query("SELECT count(*)::int AS count FROM change_environment_stages")).rows)
          .toEqual([{ count: 2 }]);
        await expect(client.query(`INSERT INTO change_environment_stages
          (change_id, environment, "order") VALUES ('legacy', 'development', 1)`))
          .rejects.toMatchObject({ code: "23505" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    },
  );

  it("hides an uncommitted change start until all default stages are committed", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    const lockKey = `change-start-stage-visibility:${changeId}`;
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Atomic start visibility",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const lockClient = await appPool.connect();
    const reader = await appPool.connect();
    let transactionOpen = false;
    let startRequest: Promise<Response> | undefined;

    try {
      await appPool.query(`
        CREATE FUNCTION pause_first_default_stage() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.environment = 'development' THEN
            PERFORM pg_advisory_xact_lock(
              hashtextextended('change-start-stage-visibility:' || NEW.change_id, 0)
            );
          END IF;
          RETURN NEW;
        END;
        $$;
      `);
      await appPool.query(`
        CREATE TRIGGER pause_first_default_stage
        BEFORE INSERT ON change_environment_stages
        FOR EACH ROW EXECUTE FUNCTION pause_first_default_stage();
      `);

      await lockClient.query("BEGIN");
      transactionOpen = true;
      const { rows: [{ pid: blockerPid }] } = await lockClient.query<{ pid: number }>(
        "SELECT pg_backend_pid() AS pid",
      );
      await lockClient.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [lockKey],
      );
      startRequest = fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      await vi.waitFor(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT COUNT(*)::int AS waiting
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND $1 = ANY(pg_blocking_pids(activity.pid))
            AND activity.query ILIKE '%change_environment_stages%'
        `, [blockerPid]);
        expect(result.rows[0].waiting).toBe(1);
      }, { timeout: 5_000, interval: 10 });

      const [beforeChange, beforeStages] = await Promise.all([
        reader.query<{ status: string }>('SELECT status FROM changes WHERE id = $1', [changeId]),
        reader.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM change_environment_stages WHERE change_id = $1",
          [changeId],
        ),
      ]);
      expect(beforeChange.rows).toEqual([{ status: "approved" }]);
      expect(beforeStages.rows[0].count).toBe(0);

      await lockClient.query("COMMIT");
      transactionOpen = false;
      const response = await startRequest;
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: changeId, status: "in_progress", stages: [
          { environment: "development", order: 1, status: "pending" },
          { environment: "testing", order: 2, status: "pending" },
          { environment: "staging", order: 3, status: "pending" },
          { environment: "production", order: 4, status: "pending" },
        ],
      });

      const [afterChange, afterStages] = await Promise.all([
        reader.query<{ status: string }>('SELECT status FROM changes WHERE id = $1', [changeId]),
        reader.query<{ environment: string; order: number; status: string }>(`
          SELECT environment, "order", status FROM change_environment_stages
          WHERE change_id = $1 ORDER BY "order"
        `, [changeId]),
      ]);
      expect(afterChange.rows).toEqual([{ status: "in_progress" }]);
      expect(afterStages.rows).toEqual([
        { environment: "development", order: 1, status: "pending" },
        { environment: "testing", order: 2, status: "pending" },
        { environment: "staging", order: 3, status: "pending" },
        { environment: "production", order: 4, status: "pending" },
      ]);
    } finally {
      if (transactionOpen) await lockClient.query("ROLLBACK");
      if (startRequest) await Promise.allSettled([startRequest]);
      await appPool.query("DROP TRIGGER IF EXISTS pause_first_default_stage ON change_environment_stages");
      await appPool.query("DROP FUNCTION IF EXISTS pause_first_default_stage()");
      reader.release();
      lockClient.release();
      permissionSpy.mockRestore();
      await db.delete(changeEnvironmentStages).where(eq(changeEnvironmentStages.changeId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);

  it("returns one complete stage set when two start requests race on an approved change", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Concurrent change starts",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });

    const expectedStages = [
      { environment: "development", order: 1, status: "pending" },
      { environment: "testing", order: 2, status: "pending" },
      { environment: "staging", order: 3, status: "pending" },
      { environment: "production", order: 4, status: "pending" },
    ];
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const blocker = await appPool.connect();
    const requests: Promise<Response>[] = [];
    let transactionOpen = false;

    try {
      await blocker.query("BEGIN");
      transactionOpen = true;
      const locked = await blocker.query('SELECT id FROM changes WHERE id = $1 FOR UPDATE', [changeId]);
      expect(locked.rowCount).toBe(1);

      // Both routes must read "approved" and reach the real PostgreSQL lock
      // chain before either can commit. Assignee locks precede the parent lock.
      for (let index = 0; index < 2; index++) {
        requests.push(fetch(`${baseUrl}/api/changes/${changeId}/start`, {
          method: "POST",
          headers: { "x-test-user": managerId },
        }));
      }
      await vi.waitFor(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT COUNT(*)::int AS waiting
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND (activity.query ILIKE '%"changes"%' OR activity.query ILIKE '%"users"%')
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation IN ($1::regclass, $2::regclass)
            )
        `, [`"${schema}".changes`, `"${schema}".users`]);
        expect(result.rows[0].waiting).toBe(2);
      }, { timeout: 5_000, interval: 10 });

      await blocker.query("COMMIT");
      transactionOpen = false;
      const responses = await Promise.all(requests);
      expect(responses.map(response => response.status)).toEqual([200, 200]);
      const bodies = await Promise.all(responses.map(response => response.json()));
      expect(bodies[0]).toEqual(bodies[1]);
      expect(bodies[0]).toMatchObject({
        id: changeId, status: "in_progress", assignedToId: managerId, actualEnd: null,
        actualStart: expect.any(String), assignedAt: expect.any(String),
        stages: expectedStages,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        status: "in_progress", assignedToId: managerId, actualEnd: null,
        actualStart: new Date(bodies[0].actualStart),
        assignedAt: new Date(bodies[0].assignedAt),
      });
      const savedStages = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.changeId, changeId))
        .orderBy(changeEnvironmentStages.order);
      expect(savedStages).toHaveLength(4);
      expect(savedStages.map(({ environment, order, status }) => ({ environment, order, status })))
        .toEqual(expectedStages);
      expect(bodies[0].stages.map((stage: { id: string }) => stage.id))
        .toEqual(savedStages.map(stage => stage.id));
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(requests);
      permissionSpy.mockRestore();
      await db.delete(changeEnvironmentStages).where(eq(changeEnvironmentStages.changeId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);

  it("lets a waiting start succeed after the first start fails during default-stage creation", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    const expectedStages = [
      { environment: "development", order: 1, status: "pending" },
      { environment: "testing", order: 2, status: "pending" },
      { environment: "staging", order: 3, status: "pending" },
      { environment: "production", order: 4, status: "pending" },
    ];
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Queued starts recover after stage failure",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const blocker = await appPool.connect();
    const requests: Promise<Response>[] = [];
    let transactionOpen = false;

    try {
      await appPool.query("CREATE SEQUENCE fail_default_change_stage_once START 1");
      await appPool.query(`
        CREATE FUNCTION fail_first_default_stage() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.environment = 'testing' AND nextval('fail_default_change_stage_once') = 1 THEN
            RAISE EXCEPTION 'one-shot stage setup failure';
          END IF;
          RETURN NEW;
        END;
        $$;
      `);
      await appPool.query(`
        CREATE TRIGGER fail_first_default_stage
        BEFORE INSERT ON change_environment_stages
        FOR EACH ROW EXECUTE FUNCTION fail_first_default_stage();
      `);

      await blocker.query("BEGIN");
      transactionOpen = true;
      const locked = await blocker.query('SELECT id FROM changes WHERE id = $1 FOR UPDATE', [changeId]);
      expect(locked.rowCount).toBe(1);
      for (let index = 0; index < 2; index++) {
        requests.push(fetch(`${baseUrl}/api/changes/${changeId}/start`, {
          method: "POST",
          headers: { "x-test-user": managerId },
        }));
      }
      await vi.waitFor(async () => {
        const result = await appPool.query<{ waiting: number }>(`
          SELECT COUNT(*)::int AS waiting
          FROM pg_stat_activity AS activity
          WHERE activity.datname = current_database()
            AND activity.state = 'active'
            AND activity.wait_event_type = 'Lock'
            AND activity.query ILIKE '%FOR UPDATE%'
            AND (activity.query ILIKE '%"changes"%' OR activity.query ILIKE '%"users"%')
            AND EXISTS (
              SELECT 1 FROM pg_locks
              WHERE pid = activity.pid AND relation IN ($1::regclass, $2::regclass)
            )
        `, [`"${schema}".changes`, `"${schema}".users`]);
        expect(result.rows[0].waiting).toBe(2);
      }, { timeout: 5_000, interval: 10 });

      await blocker.query("COMMIT");
      transactionOpen = false;
      const responses = await Promise.all(requests);
      expect(responses.map(response => response.status).sort()).toEqual([200, 500]);
      const successfulIndex = responses.findIndex(response => response.status === 200);
      const body = await responses[successfulIndex].json();
      expect(body).toMatchObject({
        id: changeId, status: "in_progress", assignedToId: managerId, actualEnd: null,
        actualStart: expect.any(String), assignedAt: expect.any(String), stages: expectedStages,
      });
      const failedBody = await responses[1 - successfulIndex].json();
      expect(failedBody.message).toBe("Failed to start change");

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange).toMatchObject({
        status: "in_progress", assignedToId: managerId,
        actualStart: new Date(body.actualStart), assignedAt: new Date(body.assignedAt),
      });
      const savedStages = await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.changeId, changeId))
        .orderBy(changeEnvironmentStages.order);
      expect(savedStages).toHaveLength(4);
      expect(savedStages.map(({ environment, order, status }) => ({ environment, order, status })))
        .toEqual(expectedStages);
      expect(body.stages.map((stage: { id: string }) => stage.id))
        .toEqual(savedStages.map(stage => stage.id));
      const sequence = await appPool.query<{ last_value: string }>(
        "SELECT last_value::text FROM fail_default_change_stage_once",
      );
      expect(sequence.rows[0].last_value).toBe("2");
    } finally {
      if (transactionOpen) await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(requests);
      await appPool.query("DROP TRIGGER IF EXISTS fail_first_default_stage ON change_environment_stages");
      await appPool.query("DROP FUNCTION IF EXISTS fail_first_default_stage()");
      await appPool.query("DROP SEQUENCE IF EXISTS fail_default_change_stage_once");
      permissionSpy.mockRestore();
      await db.delete(changeEnvironmentStages).where(eq(changeEnvironmentStages.changeId, changeId));
      await db.delete(changes).where(eq(changes.id, changeId));
      await db.delete(users).where(eq(users.id, managerId));
    }
  }, 15_000);

  it("rolls back a failed stage setup and repairs it on a start retry", async () => {
    const managerId = randomUUID();
    const changeId = randomUUID();
    await db.insert(users).values({
      id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
      password: "test-only", firstName: "Change", lastName: "Manager",
    });
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Retry stage setup",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const dropFailureTrigger = async () => {
      await appPool.query("DROP TRIGGER IF EXISTS fail_default_change_stage_setup ON change_environment_stages");
      await appPool.query("DROP FUNCTION IF EXISTS reject_default_change_stage_setup()");
    };

    try {
      await appPool.query(`
        CREATE FUNCTION reject_default_change_stage_setup() RETURNS trigger
        LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW.environment = 'testing' THEN
            RAISE EXCEPTION 'simulated stage setup failure';
          END IF;
          RETURN NEW;
        END;
        $$;
      `);
      await appPool.query(`
        CREATE TRIGGER fail_default_change_stage_setup
        BEFORE INSERT ON change_environment_stages
        FOR EACH ROW EXECUTE FUNCTION reject_default_change_stage_setup();
      `);

      const failedStart = await fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      expect(failedStart.status).toBe(500);
      expect((await db.select().from(changes).where(eq(changes.id, changeId)))[0])
        .toMatchObject({ status: "approved", actualStart: null });
      expect(await db.select().from(changeEnvironmentStages)
        .where(eq(changeEnvironmentStages.changeId, changeId))).toHaveLength(0);

      await dropFailureTrigger();
      const retryStart = await fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      expect(retryStart.status).toBe(200);
      expect(await retryStart.json()).toMatchObject({ status: "in_progress" });

      const developmentStage = await appPool.query(
        "SELECT id FROM change_environment_stages WHERE change_id = $1 AND environment = 'development'",
        [changeId],
      );
      await appPool.query(
        "UPDATE change_environment_stages SET status = 'completed' WHERE id = $1",
        [developmentStage.rows[0].id],
      );
      await appPool.query(
        "DELETE FROM change_environment_stages WHERE change_id = $1 AND environment <> 'development'",
        [changeId],
      );

      const initResponse = await fetch(`${baseUrl}/api/changes/${changeId}/stages/init`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      expect(initResponse.status).toBe(200);
      const repairedStages = await initResponse.json();
      expect(repairedStages).toHaveLength(4);
      expect(repairedStages.filter((stage: { environment: string }) =>
        stage.environment === "development")).toMatchObject([
        { id: developmentStage.rows[0].id, status: "completed" },
      ]);
    } finally {
      await dropFailureTrigger();
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it("does not allow a CAB assignment to add a pending vote after start commits", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const newApproverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
      { id: newApproverId, username: `approver-${newApproverId}`, email: `${newApproverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Assignment after start",
      type: "normal", risk: "low", status: "approved", cabRequired: true,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "approved", decidedAt: new Date(),
    });

    const originalGuard = storage.updateChangeWithCabStatusGuard.bind(storage);
    let releaseStartResponse!: () => void;
    let reportStartCommitted!: () => void;
    const startCommitted = new Promise<void>(resolve => { reportStartCommitted = resolve; });
    const continueStartResponse = new Promise<void>(resolve => { releaseStartResponse = resolve; });
    const guardSpy = vi.spyOn(storage, "updateChangeWithCabStatusGuard").mockImplementation(async (id, update, options) => {
      const result = await originalGuard(id, update, options);
      if (id === changeId && update.status === "in_progress" && result.change) {
        reportStartCommitted();
        await continueStartResponse;
      }
      return result;
    });
    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    const auditSpy = vi.spyOn(storage, "createAuditLog").mockResolvedValue(undefined as never);

    try {
      const startRequest = fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      await startCommitted;

      const assignmentResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-test-user": managerId },
        body: JSON.stringify({ approverId: newApproverId }),
      });
      expect(assignmentResponse.status).toBe(409);
      expect(await assignmentResponse.json()).toMatchObject({
        code: "CAB_CHANGE_ALREADY_APPROVED",
        message: expect.stringMatching(/approved or started/i),
      });

      releaseStartResponse();
      const startResponse = await startRequest;
      expect(startResponse.status).toBe(200);
      expect(await startResponse.json()).toMatchObject({
        status: "in_progress", cabRequired: true,
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      expect(savedChange.status).toBe("in_progress");
      const activeApprovals = await db.select().from(changeApprovals)
        .where(eq(changeApprovals.changeId, changeId));
      expect(activeApprovals).toHaveLength(1);
      expect(activeApprovals[0]).toMatchObject({ decision: "approved", removedAt: null });
    } finally {
      releaseStartResponse();
      guardSpy.mockRestore();
      permissionSpy.mockRestore();
      auditSpy.mockRestore();
    }
  }, 15_000);

  it("records a late CAB rejection without reversing a started non-CAB change", async () => {
    const managerId = randomUUID();
    const approverId = randomUUID();
    const changeId = randomUUID();
    const approvalId = randomUUID();
    await db.insert(users).values([
      { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
        password: "test-only", firstName: "Change", lastName: "Manager" },
      { id: approverId, username: `approver-${approverId}`, email: `${approverId}@example.invalid`,
        password: "test-only", firstName: "CAB", lastName: "Approver" },
    ]);
    await db.insert(changes).values({
      id: changeId, changeNumber: `TEST-${changeId}`, title: "Late optional CAB vote",
      type: "standard", risk: "low", status: "approved", cabRequired: false,
    });
    await db.insert(changeApprovals).values({
      id: approvalId, changeId, approverId, originalApproverId: approverId,
      approverLabel: "CAB Approver", decision: "pending",
    });

    const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
    try {
      const startResponse = await fetch(`${baseUrl}/api/changes/${changeId}/start`, {
        method: "POST",
        headers: { "x-test-user": managerId },
      });
      expect(startResponse.status).toBe(200);
      expect(await startResponse.json()).toMatchObject({ status: "in_progress", cabRequired: false });

      const voteResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${approvalId}`, {
        method: "PUT",
        headers: { "content-type": "application/json", "x-test-user": approverId },
        body: JSON.stringify({ decision: "rejected", comments: "Late rejection" }),
      });
      expect(voteResponse.status).toBe(200);
      expect(await voteResponse.json()).toMatchObject({
        decision: "rejected", comments: "Late rejection",
      });

      const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
      const [savedApproval] = await db.select().from(changeApprovals).where(eq(changeApprovals.id, approvalId));
      expect(savedChange.status).toBe("in_progress");
      expect(savedChange.actualStart).toBeInstanceOf(Date);
      expect(savedApproval).toMatchObject({
        decision: "rejected", comments: "Late rejection",
      });
    } finally {
      permissionSpy.mockRestore();
    }
  }, 15_000);

  it.each(["approved", "rejected"] as const)(
    "preserves a started change when a pending CAB assignment is removed beside an active %s vote",
    async activeDecision => {
      const managerId = randomUUID();
      const activeVoterId = randomUUID();
      const pendingVoterId = randomUUID();
      const changeId = randomUUID();
      const activeApprovalId = randomUUID();
      const pendingApprovalId = randomUUID();
      await db.insert(users).values([
        { id: managerId, username: `manager-${managerId}`, email: `${managerId}@example.invalid`,
          password: "test-only", firstName: "Change", lastName: "Manager" },
        { id: activeVoterId, username: `voter-${activeVoterId}`, email: `${activeVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" },
        { id: pendingVoterId, username: `voter-${pendingVoterId}`, email: `${pendingVoterId}@example.invalid`,
          password: "test-only", firstName: "CAB", lastName: "Voter" },
      ]);
      await db.insert(changes).values({
        id: changeId, changeNumber: `TEST-${changeId}`, title: "Remove a pending CAB assignment after start",
        type: "standard", risk: "low", status: "approved", cabRequired: false,
      });
      await db.insert(changeApprovals).values([
        {
          id: activeApprovalId, changeId, approverId: activeVoterId, originalApproverId: activeVoterId,
          approverLabel: "CAB Voter", decision: activeDecision, decidedAt: new Date(),
        },
        {
          id: pendingApprovalId, changeId, approverId: pendingVoterId, originalApproverId: pendingVoterId,
          approverLabel: "CAB Voter", decision: "pending",
        },
      ]);

      const permissionSpy = vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["change_manage"]);
      try {
        const startResponse = await fetch(`${baseUrl}/api/changes/${changeId}/start`, {
          method: "POST",
          headers: { "x-test-user": managerId },
        });
        expect(startResponse.status).toBe(200);
        const startedChange = await startResponse.json();
        expect(startedChange).toMatchObject({ status: "in_progress" });
        expect(startedChange.actualStart).toEqual(expect.any(String));
        const actualStart = new Date(startedChange.actualStart);

        const removalResponse = await fetch(`${baseUrl}/api/changes/${changeId}/approvals/${pendingApprovalId}`, {
          method: "DELETE",
          headers: { "x-test-user": managerId },
        });
        expect(removalResponse.status).toBe(200);
        expect(await removalResponse.json()).toEqual({ success: true });

        const [savedChange] = await db.select().from(changes).where(eq(changes.id, changeId));
        expect(savedChange.status).toBe("in_progress");
        expect(savedChange.actualStart).toEqual(actualStart);
        const activeApprovals = await storage.getChangeApprovals(changeId);
        expect(activeApprovals).toHaveLength(1);
        expect(activeApprovals[0]).toMatchObject({ id: activeApprovalId, decision: activeDecision, removedAt: null });
      } finally {
        permissionSpy.mockRestore();
      }
    },
    15_000,
  );
});
