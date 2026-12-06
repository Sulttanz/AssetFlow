// @vitest-environment node
import express from "express";
import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Pool } from "pg";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import * as s from "@shared/schema";
import {
  DEFAULT_PROJECT_RISK_REVIEW_REMINDER_LEAD_DAYS,
  PROJECT_RISK_REVIEW_REMINDER_LEAD_DAYS_SETTING_KEY,
} from "@shared/project-management";
import { initializeTestSchema, testDatabaseUrlForSchema } from "./test-database";

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" && process.env.VITEST_NATIVE_PG === "1";
describe.runIf(enabled)("Project delivery governance in isolated PostgreSQL", () => {
  const schema = `test_projects_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const originalUrl = process.env.DATABASE_URL;
  const originalUploadRoot = process.env.PROJECT_DOCUMENT_UPLOAD_DIR;
  const manager = randomUUID();
  const member = randomUUID();
  const other = randomUUID();
  const demo = randomUUID();
  const admin = randomUUID();
  const project = randomUUID();
  const emptyProject = randomUUID();
  const restrictedProject = randomUUID();
  let setupPool: Pool;
  let appPool: Pool;
  let db: typeof import("./db").db;
  let storage: typeof import("./storage").storage;
  let server: Server;
  let base = "";
  let uploadRoot = "";
  let taskId = "";
  let riskId = "";

  const request = (url: string, method = "GET", body?: unknown, actor = manager) => fetch(`${base}${url}`, {
    method,
    headers: { "x-test-user": actor, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const prefix = `/api/projects/${project}`;
  const createReviewRaceRisk = async (title: string, ownerId: string | null = member) => {
    const [risk] = await db.insert(s.projectRisks).values({
      projectId: project,
      title,
      probability: 4,
      impact: 3,
      residualProbability: 4,
      residualImpact: 3,
      ownerId,
    }).returning();
    return risk;
  };
  const waitForProjectRiskRowWaiters = async (expected: number) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const result = await appPool.query<{ waiting: number }>(`
        SELECT count(*)::int AS waiting
        FROM pg_stat_activity
        WHERE pid <> pg_backend_pid()
          AND datname = current_database()
          AND state = 'active'
          AND wait_event_type = 'Lock'
          AND query ILIKE '%project_risks%'
          AND (query ILIKE '%FOR UPDATE%' OR query ILIKE 'UPDATE%')
      `);
      if ((result.rows[0]?.waiting ?? 0) >= expected) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`Expected ${expected} project risk operation(s) waiting on the held row lock.`);
  };

  beforeAll(async () => {
    if (!originalUrl) throw new Error("A disposable test database is required.");
    const url = new URL(originalUrl);
    if (!["127.0.0.1", "localhost"].includes(url.hostname) || !url.searchParams.get("options")?.includes("test_full_")) {
      throw new Error("Refusing project integration tests outside the disposable full-suite database.");
    }
    setupPool = new Pool({ connectionString: originalUrl });
    const client = await setupPool.connect();
    try { await initializeTestSchema(client, schema); } finally { client.release(); }
    process.env.DATABASE_URL = testDatabaseUrlForSchema(originalUrl, schema);
    uploadRoot = await mkdtemp(path.join(tmpdir(), "project-documents-test-"));
    process.env.PROJECT_DOCUMENT_UPLOAD_DIR = uploadRoot;
    const database = await import("./db");
    db = database.db;
    appPool = database.pool;
    storage = (await import("./storage")).storage;
    await db.insert(s.users).values([manager, member, other, demo, admin].map((id, index) => ({
      id, username: `project-test-${index}`, email: `project-${index}@example.test`, password: "not-a-login",
      firstName: `Project user ${index}`, lastName: "Test",
    })));
    await db.insert(s.projects).values({ id: project, name: "Workspace fixture", title: "Workspace fixture", budget: "10000.00" });
    await db.insert(s.projects).values({ id: emptyProject, name: "Empty fixture", title: "Empty fixture", budget: "0.00" });
    await db.insert(s.projects).values({ id: restrictedProject, name: "Restricted fixture", title: "Restricted fixture", budget: "900.00" });
    await db.insert(s.projectManagers).values([
      { projectId: project, userId: manager, isPrimary: true },
      { projectId: emptyProject, userId: manager, isPrimary: true },
      { projectId: project, userId: demo, isPrimary: false },
    ]);
    await db.insert(s.projectTeamMembers).values({ projectId: project, userId: member, roleTitle: "Engineer" });
    await db.insert(s.projectBaselines).values({
      projectId: restrictedProject,
      versionNumber: "restricted-v1",
      baselineBudget: "900.00",
      baselineStartDate: "2026-01-01",
      baselineTargetEndDate: "2026-12-31",
      approvedBy: manager,
    });
    const app = express();
    app.use(express.json());
    const { registerProjectWorkspaceRoutes } = await import("./project-workspace");
    registerProjectWorkspaceRoutes(app, (req, res, next) => {
      const id = req.get("x-test-user");
      if (!id) return void res.status(401).json({ message: "Authentication required." });
      req.user = { id } as Express.User;
      next();
    }, (_req, _res, next) => next());
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.on("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  }, 60_000);

  beforeEach(() => {
    vi.spyOn(storage, "getUserRoles").mockImplementation(async id =>
      [{ id: `${id}-role`, name: id === demo ? "Demo Viewer" : id === admin ? "admin" : "project_member", description: null }] as any);
    vi.spyOn(storage, "getUserPermissions").mockImplementation(async id =>
      id === admin ? ["system_admin"] : id === demo ? ["project_view"] : []);
  });

  afterAll(async () => {
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
    if (appPool) await appPool.end();
    if (setupPool) {
      await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await setupPool.end();
    }
    if (uploadRoot) await rm(uploadRoot, { recursive: true, force: true });
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
    if (originalUploadRoot === undefined) delete process.env.PROJECT_DOCUMENT_UPLOAD_DIR;
    else process.env.PROJECT_DOCUMENT_UPLOAD_DIR = originalUploadRoot;
    vi.restoreAllMocks();
  });

  it("allows assigned managers to create work and limits assignees to status and hours", async () => {
    const created = await request(`${prefix}/tasks`, "POST", {
      title: "Validate deployment", assigneeId: member, estimatedHours: 8, dueDate: "2027-01-01",
    });
    expect(created.status).toBe(201);
    taskId = (await created.json()).id;
    expect((await request(`${prefix}/tasks/${taskId}`, "PATCH", { status: "In Progress", loggedHours: 2.5 }, member)).status).toBe(200);
    expect((await request(`${prefix}/tasks/${taskId}`, "PATCH", { assigneeId: other }, member)).status).toBe(400);
    expect((await request(`${prefix}/tasks/${taskId}`, "PATCH", { loggedHours: 100 }, other)).status).toBe(403);
    expect((await request(`${prefix}/tasks/reorder`, "PATCH", { taskIds: [taskId] })).status).toBe(200);
    const rows = await (await request(`${prefix}/tasks?assigneeId=${member}`)).json();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ assigneeId: member, loggedHours: "2.50", status: "In Progress" });
    expect((await request(`${prefix}/tasks/${taskId}`, "PATCH", { status: "In Review" })).status).toBe(200);
    const [unchangedHours] = await db.select().from(s.projectTasks).where(eq(s.projectTasks.id, taskId));
    expect(unchangedHours).toMatchObject({ loggedHours: "2.50", estimatedHours: "8.00" });
  });

  it("returns an empty project report without a baseline and denies unrelated project access", async () => {
    const response = await request(`/api/reports/project-governance?projectId=${emptyProject}`);
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report.projects).toHaveLength(1);
    expect(report.projects[0]).toMatchObject({
      projectId: emptyProject,
      baseline: null,
      tasks: { total: 0, completed: 0, byStatus: {} },
      milestones: { total: 0, completed: 0, byStatus: {} },
      risks: {
        total: 0,
        inherentHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
        residualHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
        details: [],
          completedReviews: [],
      },
    });
    expect(report.availableProjects).toContainEqual({ projectId: emptyProject, title: "Empty fixture" });
    expect((await request(`/api/reports/project-governance?projectId=${emptyProject}`, "GET", undefined, other)).status).toBe(403);
    const exportResponse = await request(`/api/reports/project-governance/export.xlsx?view=variance&projectId=${emptyProject}`);
    expect(exportResponse.status).toBe(200);
    const exportWorkbook = new ExcelJS.Workbook();
    await exportWorkbook.xlsx.load(Buffer.from(await exportResponse.arrayBuffer()));
    expect(exportWorkbook.getWorksheet("Current baseline")!.getRow(2).values).toContain("Empty fixture");
    expect((await request(`/api/reports/project-governance/export.xlsx?view=variance&projectId=${emptyProject}`, "GET", undefined, other)).status).toBe(403);
    expect((await request(`/api/reports/project-governance/export.xlsx?view=unknown`)).status).toBe(400);
  });

  it("compares the latest baseline and summarizes delivery and both risk ratings", async () => {
    await db.update(s.projects).set({
      budget: "700.00",
      actualSpend: "650.00",
      startDate: new Date("2026-01-10T12:00:00.000Z"),
      targetEndDate: new Date("2026-12-15T12:00:00.000Z"),
    }).where(eq(s.projects.id, emptyProject));
    await db.insert(s.projectBaselines).values([
      {
        projectId: emptyProject,
        versionNumber: "v1.0",
        baselineBudget: "500.00",
        baselineStartDate: "2026-01-01",
        baselineTargetEndDate: "2026-12-01",
        approvedBy: manager,
        createdAt: new Date("2026-01-02T00:00:00.000Z"),
      },
      {
        projectId: emptyProject,
        versionNumber: "v2.0",
        baselineBudget: "600.00",
        baselineStartDate: "2026-01-05",
        baselineTargetEndDate: "2026-12-10",
        approvedBy: manager,
        createdAt: new Date("2026-02-02T00:00:00.000Z"),
      },
    ]);
    await db.insert(s.projectTasks).values({ projectId: emptyProject, title: "Deploy update", status: "Done" });
    await db.insert(s.projectMilestones).values({
      projectId: emptyProject,
      title: "Deployment complete",
      dueDate: new Date("2026-12-01T12:00:00.000Z"),
      status: "Completed",
    });
    const [reportRisk] = await db.insert(s.projectRisks).values({
      projectId: emptyProject,
      title: "Supplier delay",
      category: "Schedule",
      probability: 4,
      impact: 5,
      residualProbability: 2,
      residualImpact: 3,
    }).returning();
    await db.insert(s.projectRiskReviews).values({
      riskId: reportRisk.id,
      reviewerId: member,
      reviewerName: "Project Reviewer",
      completedAt: new Date("2026-03-14T12:00:00.000Z"),
      probability: 3,
      impact: 4,
      residualProbability: 2,
      residualImpact: 1,
      status: "Identified",
    });

    const [restrictedRisk] = await db.insert(s.projectRisks).values({
      projectId: restrictedProject,
      title: "Restricted review",
      category: "Compliance",
      probability: 5,
      impact: 5,
    }).returning();
    await db.insert(s.projectRiskReviews).values({
      riskId: restrictedRisk.id,
      reviewerName: "Restricted Reviewer",
      completedAt: new Date("2026-03-15T12:00:00.000Z"),
      probability: 5,
      impact: 5,
      status: "Identified",
    });

    const response = await request(`/api/reports/project-governance?projectId=${emptyProject}`);
    expect(response.status).toBe(200);
    const [report] = (await response.json()).projects;
    expect(report.baseline).toMatchObject({
      versionNumber: "v2.0",
      baselineBudget: 600,
      budgetVariance: -50,
      budgetChange: 100,
      scheduleVarianceDays: -5,
    });
    expect(report.baselineComparisons).toMatchObject([
      {
        versionNumber: "v2.0",
        baselineBudget: 600,
        budgetVariance: -50,
        budgetChange: 100,
        scheduleVarianceDays: -5,
      },
      {
        versionNumber: "v1.0",
        baselineBudget: 500,
        budgetVariance: -150,
        budgetChange: 200,
        scheduleVarianceDays: -14,
      },
    ]);
    const allAccessibleReport = await (await request("/api/reports/project-governance")).json();
    expect(allAccessibleReport.projects.map((entry: { projectId: string }) => entry.projectId)).not.toContain(restrictedProject);
    expect(allAccessibleReport.projects.flatMap((entry: { baselineComparisons: Array<{ versionNumber: string }> }) =>
      entry.baselineComparisons.map(comparison => comparison.versionNumber))).not.toContain("restricted-v1");
    const accessibleExportResponse = await request("/api/reports/project-governance/export.xlsx?view=variance");
    const accessibleWorkbook = new ExcelJS.Workbook();
    await accessibleWorkbook.xlsx.load(Buffer.from(await accessibleExportResponse.arrayBuffer()));
    expect(accessibleWorkbook.getWorksheet("Current baseline")!.getSheetValues().flat()).not.toContain("Restricted fixture");
    expect(report.tasks).toMatchObject({ total: 1, completed: 1, byStatus: { Done: 1 } });
    expect(report.milestones).toMatchObject({ total: 1, completed: 1, byStatus: { Completed: 1 } });
    expect(report.risks).toMatchObject({
      total: 1,
      residualHeatmap: expect.any(Array),
      details: [expect.objectContaining({ inherentScore: 20, residualScore: 6, residualAssessed: true })],
      completedReviews: [expect.objectContaining({
        riskId: reportRisk.id,
        riskTitle: "Supplier delay",
        reviewerName: "Project Reviewer",
        completedAt: "14-03-2026",
        inherentProbability: 3,
        inherentImpact: 4,
        inherentScore: 12,
        residualProbability: 2,
        residualImpact: 1,
        residualScore: 2,
        residualAssessed: true,
      })],
    });
    expect(report.risks.inherentHeatmap[3][4]).toBe(1);
    expect(report.risks.residualHeatmap[1][2]).toBe(1);
    const riskExportResponse = await request(`/api/reports/project-governance/export.xlsx?view=risk&projectId=${emptyProject}`);
    const riskWorkbook = new ExcelJS.Workbook();
    await riskWorkbook.xlsx.load(Buffer.from(await riskExportResponse.arrayBuffer()));
    const completedReviews = riskWorkbook.getWorksheet("Completed risk reviews")!;
    expect(completedReviews.getRow(2).values).toEqual([
      , "Empty fixture", "Supplier delay", "Project Reviewer", "14-03-2026",
      3, 4, 12, 2, 1, 2, "Yes",
    ]);

    const allRiskExportResponse = await request("/api/reports/project-governance/export.xlsx?view=risk");
    const allRiskWorkbook = new ExcelJS.Workbook();
    await allRiskWorkbook.xlsx.load(Buffer.from(await allRiskExportResponse.arrayBuffer()));
    const allCompletedReviews = allRiskWorkbook.getWorksheet("Completed risk reviews")!.getSheetValues().flat();
    expect(allCompletedReviews).not.toContain("Restricted Reviewer");
  });

  it("keeps demo accounts read-only even when assigned as a project manager", async () => {
    expect((await request(`${prefix}/tasks/${taskId}`, "DELETE", undefined, demo)).status).toBe(403);
    expect((await request(`${prefix}/tasks/${taskId}`, "PATCH", { status: "Done" }, demo)).status).toBe(403);
    expect((await request(`${prefix}/tasks`, "GET", undefined, other)).status).toBe(403);
  });

  it("generates risk scores in PostgreSQL and enforces owner field boundaries", async () => {
    const created = await request(`${prefix}/risks`, "POST", {
      title: "Cutover failure", probability: 4, impact: 5, ownerId: member,
    });
    expect(created.status).toBe(201);
    const risk = await created.json();
    riskId = risk.id;
    expect(risk.riskScore).toBe(20);
    expect((await request(`${prefix}/risks/${riskId}`, "PATCH", { impact: 1 }, member)).status).toBe(403);
    const nextReviewDate = new Date();
    nextReviewDate.setUTCDate(nextReviewDate.getUTCDate() + 1);
    const nextReview = nextReviewDate.toISOString().slice(0, 10);
    expect((await request(`${prefix}/risks/${riskId}`, "PATCH", {
      status: "Mitigated", mitigationStrategy: "Verified rollback plan", reviewDate: nextReview,
    }, member)).status).toBe(200);
    const [ownerUpdatedRisk] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, riskId));
    expect(ownerUpdatedRisk.reviewDate).toBe(nextReview);
    const changed = await request(`${prefix}/risks/${riskId}`, "PATCH", { impact: 2 });
    expect((await changed.json()).riskScore).toBe(8);
    const dueRiskDate = new Date();
    dueRiskDate.setUTCDate(dueRiskDate.getUTCDate() + 3);
    const dueDate = dueRiskDate.toISOString().slice(0, 10);
    expect((await request(`${prefix}/risks/${riskId}`, "PATCH", { status: "Identified", reviewDate: dueDate })).status).toBe(200);
    const queue = await (await request("/api/projects/risk-reviews/queue?filter=due-soon", "GET", undefined, member)).json();
    expect(queue).toMatchObject({
      dueSoonCount: 1,
      overdueCount: 0,
      reviews: [expect.objectContaining({ id: riskId, projectId: project, reviewDate: dueDate })],
    });
    expect(await (await request("/api/projects/risk-reviews/queue", "GET", undefined, other)).json())
      .toMatchObject({ dueSoonCount: 0, overdueCount: 0, reviews: [] });
    expect((await request(`${prefix}/risks/${riskId}`, "DELETE", undefined, demo)).status).toBe(403);
    expect((await request(`/api/projects/${randomUUID()}/risks/${riskId}`, "PATCH", { impact: 1 })).status).toBe(404);
  });

  it("records explicit completed risk reviews without treating rescheduling as completion", async () => {
    const created = await request(`${prefix}/risks`, "POST", {
      title: "Review history fixture", probability: 5, impact: 4, ownerId: member,
      residualProbability: 3, residualImpact: 2, reviewDate: "2031-01-01",
    });
    expect(created.status).toBe(201);
    const risk = await created.json();
    const url = `${prefix}/risks/${risk.id}`;
    expect((await request(url, "PATCH", { reviewDate: "2031-02-01" }, member)).status).toBe(200);
    expect(await (await request(`${url}/reviews`)).json()).toEqual([]);
    const before = Date.now();
    const completed = await request(`${url}/reviews`, "POST", {
      status: "Mitigated", residualProbability: 2, residualImpact: 1,
      reviewDate: "2031-03-01", mitigationStrategy: "Tested failover", contingencyPlan: "Restore backup",
    }, member);
    expect(completed.status).toBe(201);
    const review = await completed.json();
    expect(review).toMatchObject({
      riskId: risk.id, reviewerId: member, reviewerName: "Project user 1 Test",
      probability: 5, impact: 4, residualProbability: 2, residualImpact: 1,
      status: "Mitigated", nextReviewDate: "2031-03-01", mitigationStrategy: "Tested failover",
    });
    expect(new Date(review.completedAt).getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(new Date(review.completedAt).getTime()).toBeLessThanOrEqual(Date.now());
    const [updated] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
    expect(updated).toMatchObject({ status: "Mitigated", reviewDate: "2031-03-01", residualImpact: 1 });
    expect((await request(url, "PATCH", {
      probability: 1, impact: 1, residualProbability: null, residualImpact: null, mitigationStrategy: "Later changes",
    })).status).toBe(200);
    await db.update(s.users).set({ firstName: "Renamed reviewer" }).where(eq(s.users.id, member));
    try {
      expect(await (await request(`${url}/reviews`, "GET", undefined, member)).json()).toEqual([review]);
      const second = await request(`${url}/reviews`, "POST", {}, manager);
      expect(second.status).toBe(201);
      const secondReview = await second.json();
      expect(secondReview).toMatchObject({ probability: 1, impact: 1, residualProbability: null, reviewerId: manager });
      expect(await (await request(`${url}/reviews`)).json()).toEqual([secondReview, review]);
      const audits = await db.select().from(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id));
      expect(audits.filter(log => log.action === "COMPLETE_REVIEW")).toHaveLength(2);
    } finally {
      await db.update(s.users).set({ firstName: "Project user 1" }).where(eq(s.users.id, member));
    }
  });

  it("waits for a manager exposure edit and snapshots the committed risk state", async () => {
    const risk = await createReviewRaceRisk(`Exposure race ${randomUUID()}`);
    const lockClient = await appPool.connect();
    let transactionOpen = false;
    const pendingRequests: Promise<Response>[] = [];
    try {
      await lockClient.query("BEGIN");
      transactionOpen = true;
      await lockClient.query('SELECT "id" FROM "project_risks" WHERE "id" = $1 FOR UPDATE', [risk.id]);

      const managerEdit = request(`${prefix}/risks/${risk.id}`, "PATCH", { probability: 2, impact: 5 }, manager);
      pendingRequests.push(managerEdit);
      await waitForProjectRiskRowWaiters(1);

      const completion = request(`${prefix}/risks/${risk.id}/reviews`, "POST", {
        residualProbability: 1,
        residualImpact: 2,
      }, member);
      pendingRequests.push(completion);
      await waitForProjectRiskRowWaiters(2);

      await lockClient.query("COMMIT");
      transactionOpen = false;
      const [managerResponse, reviewResponse] = await Promise.all(pendingRequests);
      expect(managerResponse.status).toBe(200);
      expect(reviewResponse.status).toBe(201);
      const review = await reviewResponse.json();
      expect(review).toMatchObject({
        riskId: risk.id,
        probability: 2,
        impact: 5,
        residualProbability: 1,
        residualImpact: 2,
      });
      const [committedRisk] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
      expect(committedRisk).toMatchObject({
        probability: 2,
        impact: 5,
        residualProbability: 1,
        residualImpact: 2,
      });
    } finally {
      if (transactionOpen) await lockClient.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(pendingRequests);
      lockClient.release();
      await db.delete(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id));
      await db.delete(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
    }
  }, 15_000);

  it("rechecks risk ownership after a manager reassignment commits ahead of review completion", async () => {
    const risk = await createReviewRaceRisk(`Ownership race ${randomUUID()}`);
    const lockClient = await appPool.connect();
    let transactionOpen = false;
    const pendingRequests: Promise<Response>[] = [];
    try {
      await lockClient.query("BEGIN");
      transactionOpen = true;
      await lockClient.query('SELECT "id" FROM "project_risks" WHERE "id" = $1 FOR UPDATE', [risk.id]);

      const managerEdit = request(`${prefix}/risks/${risk.id}`, "PATCH", { ownerId: manager }, manager);
      pendingRequests.push(managerEdit);
      await waitForProjectRiskRowWaiters(1);

      const completion = request(`${prefix}/risks/${risk.id}/reviews`, "POST", {}, member);
      pendingRequests.push(completion);
      await waitForProjectRiskRowWaiters(2);

      await lockClient.query("COMMIT");
      transactionOpen = false;
      const [managerResponse, reviewResponse] = await Promise.all(pendingRequests);
      expect(managerResponse.status).toBe(200);
      expect(reviewResponse.status).toBe(403);
      const [updatedRisk] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
      expect(updatedRisk.ownerId).toBe(manager);
      expect(await db.select().from(s.projectRiskReviews).where(eq(s.projectRiskReviews.riskId, risk.id))).toEqual([]);
      expect(await db.select().from(s.auditLogs).where(and(
        eq(s.auditLogs.recordId, risk.id),
        eq(s.auditLogs.action, "COMPLETE_REVIEW"),
      ))).toEqual([]);
    } finally {
      if (transactionOpen) await lockClient.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(pendingRequests);
      lockClient.release();
      await db.delete(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id));
      await db.delete(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
    }
  }, 15_000);

  it("rolls back risk changes if inserting a completed review fails", async () => {
    const risk = await createReviewRaceRisk(`Review insert failure ${randomUUID()}`);
    await appPool.query(`
      CREATE OR REPLACE FUNCTION test_reject_project_review_insert()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'test review snapshot insert failure';
      END;
      $$
    `);
    await appPool.query(`
      CREATE TRIGGER test_reject_project_review_insert
      BEFORE INSERT ON project_risk_reviews
      FOR EACH ROW EXECUTE FUNCTION test_reject_project_review_insert()
    `);
    try {
      const response = await request(`${prefix}/risks/${risk.id}/reviews`, "POST", {
        residualProbability: 1,
        residualImpact: 2,
        status: "Mitigated",
      }, member);
      expect(response.status).toBe(500);
      const [unchangedRisk] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
      expect(unchangedRisk).toMatchObject({
        probability: 4,
        impact: 3,
        residualProbability: 4,
        residualImpact: 3,
        status: "Identified",
      });
      expect(await db.select().from(s.projectRiskReviews).where(eq(s.projectRiskReviews.riskId, risk.id))).toEqual([]);
      expect(await db.select().from(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id))).toEqual([]);
    } finally {
      await appPool.query("DROP TRIGGER IF EXISTS test_reject_project_review_insert ON project_risk_reviews");
      await appPool.query("DROP FUNCTION IF EXISTS test_reject_project_review_insert()");
      await db.delete(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id));
      await db.delete(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
    }
  }, 15_000);

  it("rolls back risk changes and the review snapshot if writing its audit record fails", async () => {
    const risk = await createReviewRaceRisk(`Review audit failure ${randomUUID()}`);
    await appPool.query(`
      CREATE OR REPLACE FUNCTION test_reject_project_review_audit()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'COMPLETE_REVIEW' AND NEW.table_name = 'project_risks' THEN
          RAISE EXCEPTION 'test review audit failure';
        END IF;
        RETURN NEW;
      END;
      $$
    `);
    await appPool.query(`
      CREATE TRIGGER test_reject_project_review_audit
      BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION test_reject_project_review_audit()
    `);
    try {
      const response = await request(`${prefix}/risks/${risk.id}/reviews`, "POST", {
        residualProbability: 1,
        residualImpact: 2,
        status: "Mitigated",
      }, member);
      expect(response.status).toBe(500);
      const [unchangedRisk] = await db.select().from(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
      expect(unchangedRisk).toMatchObject({
        probability: 4,
        impact: 3,
        residualProbability: 4,
        residualImpact: 3,
        status: "Identified",
      });
      expect(await db.select().from(s.projectRiskReviews).where(eq(s.projectRiskReviews.riskId, risk.id))).toEqual([]);
      expect(await db.select().from(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id))).toEqual([]);
    } finally {
      await appPool.query("DROP TRIGGER IF EXISTS test_reject_project_review_audit ON audit_logs");
      await appPool.query("DROP FUNCTION IF EXISTS test_reject_project_review_audit()");
      await db.delete(s.auditLogs).where(eq(s.auditLogs.recordId, risk.id));
      await db.delete(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
    }
  }, 15_000);

  it("scopes review history to project viewers and completion to mutable managers or owners", async () => {
    const [risk] = await db.insert(s.projectRisks).values({
      projectId: project, title: "Restricted review", probability: 2, impact: 3,
    }).returning();
    const url = `${prefix}/risks/${risk.id}/reviews`;
    expect((await request(url, "GET", undefined, member)).status).toBe(200);
    expect((await request(url, "GET", undefined, other)).status).toBe(403);
    expect((await request(url, "POST", {}, other)).status).toBe(403);
    expect((await request(url, "POST", {}, member)).status).toBe(403);
    expect((await request(url, "POST", {}, demo)).status).toBe(403);
    expect((await request(`/api/projects/${emptyProject}/risks/${risk.id}/reviews`)).status).toBe(404);
    expect((await request(`/api/projects/${emptyProject}/risks/${risk.id}/reviews`, "POST", {})).status).toBe(404);
    expect((await request(url, "POST", { completedAt: "2000-01-01", reviewerId: other })).status).toBe(400);
    expect((await request(url, "POST", { residualProbability: 6 })).status).toBe(400);
    expect((await request(url, "POST", { reviewDate: "01-01-2031" })).status).toBe(400);
    expect(await (await request(url)).json()).toEqual([]);
    // An owner whose project access was removed must not retain access via the risk.
    await db.update(s.projectRisks).set({ ownerId: other }).where(eq(s.projectRisks.id, risk.id));
    expect((await request(url, "POST", {}, other)).status).toBe(403);
  });

  it("enforces the RFC lifecycle and prevents edits after submission", async () => {
    const created = await request(`${prefix}/changes`, "POST", { rfcNumber: "PRFC-TEST-001", title: "Upgrade production" });
    expect(created.status).toBe(201);
    const id = (await created.json()).id;
    const url = `${prefix}/changes/${id}`;
    expect((await request(`${url}/status`, "POST", { status: "Implemented" })).status).toBe(409);
    expect((await request(url, "PATCH", { reason: "Required security update" })).status).toBe(200);
    for (const status of ["Submitted", "Approved", "Implemented"]) {
      expect((await request(`${url}/status`, "POST", { status })).status).toBe(200);
    }
    expect((await request(url, "PATCH", { title: "Rewritten after approval" })).status).toBe(409);
    expect((await request(url, "DELETE")).status).toBe(409);
  });

  describe("owner risk review reminders", () => {
    const now = new Date("2031-01-01T23:59:59.000Z");
    const fixtureProjects: string[] = [];
    afterEach(async () => {
      for (const id of fixtureProjects.splice(0)) {
        await db.delete(s.projects).where(eq(s.projects.id, id));
      }
    });
    const seed = async (reviewDate = "2031-01-31", ownerId: string | null = member) => {
      const id = randomUUID();
      await db.insert(s.projects).values({ id, name: `Reminder fixture ${id}`, title: "Reminder fixture" });
      fixtureProjects.push(id);
      await db.insert(s.projectTeamMembers).values({ projectId: id, userId: member });
      const [risk] = await db.insert(s.projectRisks).values({
        projectId: id, title: "Review cutover", ownerId, reviewDate, probability: 3, impact: 3,
      }).returning();
      return { projectId: id, risk };
    };
    const reminders = async (projectId: string, userId = member, at = now) => {
      const { getProjectRiskReviewAlerts } = await import("./project-workspace");
      return (await getProjectRiskReviewAlerts(userId, at)).filter(alert => alert.projectId === projectId);
    };
    const unownedReviewAlerts = async (userId: string, at: Date, projectId?: string) => {
      const { getUnownedProjectRiskReviewAlerts } = await import("./project-workspace");
      const alerts = await getUnownedProjectRiskReviewAlerts(userId, at);
      return projectId ? alerts.filter(alert => alert.projectId === projectId) : alerts;
    };

    it("covers the inclusive 30-day window, due day and overdue transition without duplicates", async () => {
      const { projectId, risk } = await seed();
      expect(await reminders(projectId)).toEqual([expect.objectContaining({
        riskId: risk.id, severity: "medium", title: "Risk review due soon: Review cutover",
        message: "Reminder fixture — Review cutover: your risk review is due soon (31-01-2031).",
        link: `/projects/${projectId}?tab=risks`,
      })]);
      expect(await reminders(projectId)).toHaveLength(1);
      expect(await reminders(projectId, member, new Date("2030-12-31T23:59:59Z"))).toEqual([]);
      expect(await reminders(projectId, member, new Date("2031-01-31T23:59:59Z")))
        .toEqual([expect.objectContaining({ severity: "medium", title: "Risk review due today: Review cutover" })]);
      expect(await reminders(projectId, member, new Date("2031-02-01T00:00:00Z")))
        .toEqual([expect.objectContaining({ severity: "high", title: "Risk review overdue: Review cutover" })]);
      // Ownership, not project management or broad visibility, selects recipients.
      expect(await reminders(projectId, manager)).toEqual([]);
      expect(await reminders(projectId, admin)).toEqual([]);
      expect(await reminders(projectId, other)).toEqual([]);
    });

    it("uses the configured lead time consistently for owner alerts and the shared review queue", async () => {
      const queueNow = new Date();
      queueNow.setUTCHours(12, 0, 0, 0);
      const reviewDateIn = (days: number) => {
        const date = new Date(queueNow);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      const { projectId, risk } = await seed(reviewDateIn(7));
      const settingKey = PROJECT_RISK_REVIEW_REMINDER_LEAD_DAYS_SETTING_KEY;
      const previousSetting = await storage.getSystemSetting(settingKey);
      const setLeadDays = async (days: number) => db.insert(s.systemSettings).values({
        key: settingKey,
        value: String(days),
        description: "Project risk review reminder lead time",
        category: "project_management",
      }).onConflictDoUpdate({
        target: s.systemSettings.key,
        set: { value: String(days) },
      });
      const queue = async () => {
        const response = await request("/api/projects/risk-reviews/queue?filter=all", "GET", undefined, member);
        expect(response.status).toBe(200);
        return response.json() as Promise<{
          reminderLeadDays: number;
          reviews: { id: string; projectId: string }[];
        }>;
      };

      try {
        expect(await reminders(projectId, member, queueNow)).toHaveLength(1);
        const defaultQueue = await queue();
        expect(defaultQueue.reminderLeadDays).toBe(DEFAULT_PROJECT_RISK_REVIEW_REMINDER_LEAD_DAYS);
        expect(defaultQueue.reviews.some(review => review.id === risk.id)).toBe(true);

        await setLeadDays(6);
        expect(await reminders(projectId, member, queueNow)).toEqual([]);
        const shorterQueue = await queue();
        expect(shorterQueue.reminderLeadDays).toBe(6);
        expect(shorterQueue.reviews.some(review => review.id === risk.id)).toBe(false);

        await db.update(s.projectRisks).set({ reviewDate: reviewDateIn(6) }).where(eq(s.projectRisks.id, risk.id));
        expect(await reminders(projectId, member, queueNow)).toHaveLength(1);
        const dueWithinLeadTime = await queue();
        expect(dueWithinLeadTime.reminderLeadDays).toBe(6);
        expect(dueWithinLeadTime.reviews.some(review => review.id === risk.id)).toBe(true);
      } finally {
        if (previousSetting) {
          await db.update(s.systemSettings).set({ value: previousSetting.value }).where(eq(s.systemSettings.key, settingKey));
        } else {
          await db.delete(s.systemSettings).where(eq(s.systemSettings.key, settingKey));
        }
      }
    });

    it("alerts only project managers about due risks without an active owner", async () => {
      const reference = new Date();
      reference.setUTCHours(12, 0, 0, 0);
      const dateOffset = (days: number) => {
        const date = new Date(reference);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      const { projectId, risk } = await seed(dateOffset(5), null);
      await db.insert(s.projectManagers).values({ projectId, userId: manager, isPrimary: true });
      const alertsForManager = () => unownedReviewAlerts(manager, reference, projectId);

      try {
        expect(await alertsForManager()).toEqual([expect.objectContaining({
          type: "project_risk_review_unassigned",
          severity: "medium",
          title: "Risk review needs an owner: Review cutover",
          riskId: risk.id,
          projectId,
          link: `/projects/${projectId}?tab=risks`,
        })]);
        expect(await unownedReviewAlerts(member, reference, projectId)).toEqual([]);
        expect(await unownedReviewAlerts(other, reference, projectId)).toEqual([]);

        await db.update(s.projectRisks).set({ reviewDate: dateOffset(-1) }).where(eq(s.projectRisks.id, risk.id));
        expect(await alertsForManager()).toEqual([expect.objectContaining({ severity: "high", message: expect.stringContaining("overdue") })]);

        await db.update(s.projectRisks).set({ ownerId: member }).where(eq(s.projectRisks.id, risk.id));
        expect(await alertsForManager()).toEqual([]);
        await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, member));
        expect(await alertsForManager()).toHaveLength(1);
        await db.update(s.projectRisks).set({ status: "Closed" }).where(eq(s.projectRisks.id, risk.id));
        expect(await alertsForManager()).toEqual([]);
      } finally {
        await db.update(s.users).set({ isActive: true }).where(eq(s.users.id, member));
      }
    });

    it("immediately reconciles resolved risks, review changes, reassignment and account deactivation", async () => {
      const { projectId, risk } = await seed();
      const update = (values: Partial<typeof s.projectRisks.$inferInsert>) =>
        db.update(s.projectRisks).set(values).where(eq(s.projectRisks.id, risk.id));
      for (const status of ["Closed", "Mitigated"]) {
        await update({ status });
        expect(await reminders(projectId)).toEqual([]);
      }
      await update({ status: "Identified", reviewDate: null });
      expect(await reminders(projectId)).toEqual([]);
      await update({ reviewDate: "2031-02-01" });
      expect(await reminders(projectId)).toEqual([]);
      await update({ reviewDate: "2031-01-31", ownerId: null });
      expect(await reminders(projectId)).toEqual([]);
      await update({ ownerId: manager });
      expect(await reminders(projectId)).toEqual([]);
      await db.insert(s.projectManagers).values({ projectId, userId: manager });
      expect(await reminders(projectId, manager)).toHaveLength(1);
      await db.update(s.users).set({ isActive: false }).where(eq(s.users.id, manager));
      try {
        expect(await reminders(projectId, manager)).toEqual([]);
      } finally {
        await db.update(s.users).set({ isActive: true }).where(eq(s.users.id, manager));
      }
      await db.delete(s.projectRisks).where(eq(s.projectRisks.id, risk.id));
      expect(await reminders(projectId, manager)).toEqual([]);
    });

    it("never treats risk ownership as access and rechecks membership, task access and global permissions", async () => {
      const { projectId } = await seed();
      await db.delete(s.projectTeamMembers).where(eq(s.projectTeamMembers.projectId, projectId));
      expect(await reminders(projectId)).toEqual([]);
      const [task] = await db.insert(s.projectTasks).values({
        projectId, title: "Assigned project work", assigneeId: member,
      }).returning();
      expect(await reminders(projectId)).toHaveLength(1);
      await db.delete(s.projectTasks).where(eq(s.projectTasks.id, task.id));
      expect(await reminders(projectId)).toEqual([]);
      vi.spyOn(storage, "getUserPermissions").mockResolvedValue(["project_view"]);
      expect(await reminders(projectId)).toHaveLength(1);
      vi.spyOn(storage, "getUserPermissions").mockResolvedValue([]);
      expect(await reminders(projectId)).toEqual([]);
      await db.insert(s.projectTeamMembers).values({ projectId, userId: member });
      vi.spyOn(storage, "getUserRoles").mockResolvedValue([
        { id: "end-user-role", name: "End User", description: null },
      ] as any);
      // The alerts API is shared by all personas, but a restricted persona
      // cannot use it to read details from a project it cannot open.
      expect(await reminders(projectId)).toEqual([]);
    });
  });

  it("creates one linked project task after the project change receives its final approval", async () => {
    const change = await storage.createChange({
      changeNumber: `CHG-${randomUUID().slice(0, 8)}`,
      title: "Apply approved project configuration",
      description: "Test project change",
      type: "normal",
      status: "submitted",
      priority: "medium",
      risk: "low",
      cabRequired: true,
      projectId: project,
      requestedById: member,
    });
    const approval = await storage.createChangeApproval({
      changeId: change.id,
      approverId: manager,
      decision: "pending",
    });
    const result = await storage.updateChangeApproval(change.id, approval.id, "approved", "Approved for delivery");
    expect(result?.decision).toBe("approved");

    const linkedTasks = await db.select().from(s.projectTasks).where(eq(s.projectTasks.changeRequestId, change.id));
    expect(linkedTasks).toHaveLength(1);
    expect(linkedTasks[0]).toMatchObject({
      projectId: project,
      status: "To Do",
      title: expect.stringContaining(change.changeNumber),
    });

    // Repeating the approval completion path cannot duplicate the task.
    await storage.updateChangeWithCabStatusGuard(change.id, { status: "approved" });
    expect(await db.select().from(s.projectTasks).where(eq(s.projectTasks.changeRequestId, change.id))).toHaveLength(1);
  });

  it("stores versioned documents, protects downloads, and records audit entries", async () => {
    const body = new FormData();
    body.set("file", new Blob(["Approved project charter"], { type: "text/plain" }), "charter.txt");
    body.set("name", "Project charter");
    body.set("category", "Charter");
    body.set("version", "1.0");
    const created = await fetch(`${base}${prefix}/documents`, { method: "POST", headers: { "x-test-user": manager }, body });
    expect(created.status).toBe(201);
    const doc = await created.json();
    expect(doc.version).toBe("1.0");
    expect(doc.filePath).toBeUndefined();
    expect((await request(`${prefix}/documents/${doc.id}`, "PATCH", { category: "SOW", version: "1.1" }, demo)).status).toBe(403);
    const edited = await request(`${prefix}/documents/${doc.id}`, "PATCH", { category: "SOW", version: "1.1" });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ version: "1.1", category: "SOW" });
    const download = await request(doc.fileUrl, "GET", undefined, member);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("Approved project charter");
    expect((await request(doc.fileUrl, "GET", undefined, other)).status).toBe(403);
    expect((await request(`${prefix}/documents/${doc.id}`, "DELETE", undefined, demo)).status).toBe(403);
    expect((await request(`${prefix}/documents/${doc.id}`, "DELETE")).status).toBe(200);
    const audit = await db.select().from(s.auditLogs).where(eq(s.auditLogs.tableName, "project_documents"));
    expect(audit.map(entry => entry.action)).toEqual(expect.arrayContaining(["CREATE", "UPDATE", "DELETE"]));
    expect(audit.every(entry => entry.userId === manager && entry.ipAddress)).toBe(true);
  });

  it("reports project membership and task workloads without granting universal reporting access", async () => {
    expect((await request("/api/reports/project-allocations", "GET", undefined, member)).status).toBe(403);
    const report = await (await request("/api/reports/project-allocations", "GET", undefined, admin)).json();
    expect(report.rows.find((row: { userId: string }) => row.userId === member)).toMatchObject({
      taskCount: 1, estimatedHours: 8, loggedHours: 2.5, projectCount: 1,
    });
  });
});
