// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import {
  complianceFrameworkControls,
  incidents,
  kbArticleControlMappings,
  kbTicketLinks,
  serviceRequests,
} from "@shared/schema";

const state = vi.hoisted(() => ({
  select: vi.fn(),
  isFeatureEnabled: vi.fn(),
  getUserPermissions: vi.fn(),
  mappingRows: [] as Record<string, any>[],
  catalogRows: [] as Record<string, any>[],
  ticketLinkRows: [] as Record<string, any>[],
  incidentRows: [] as Record<string, any>[],
  serviceRequestRows: [] as Record<string, any>[],
  selectedTables: [] as unknown[],
}));

vi.mock("./db", () => ({ db: { select: state.select } }));
vi.mock("./module-access", () => ({
  isFeatureEnabled: state.isFeatureEnabled,
  sendFeatureNotEnabled: (res: express.Response, moduleKey: string) => res.status(403).json({
    error: "Feature Not Enabled", code: "FEATURE_NOT_ENABLED", moduleKey,
  }),
}));
vi.mock("./storage", () => ({ storage: { getUserPermissions: state.getUserPermissions } }));

import { registerComplianceControlCoverageReportRoute } from "./compliance-control-coverage-report";

describe("compliance control coverage report route", () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.user = { id: "report-viewer" } as express.Request["user"];
      next();
    });
    registerComplianceControlCoverageReportRoute(app);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()),
    );
  });

  beforeEach(() => {
    vi.clearAllMocks();
    state.mappingRows = [];
    state.catalogRows = [];
    state.ticketLinkRows = [];
    state.incidentRows = [];
    state.serviceRequestRows = [];
    state.selectedTables = [];
    state.getUserPermissions.mockResolvedValue(["compliance_view"]);
    state.isFeatureEnabled.mockImplementation(async (moduleKey: string) => moduleKey === "risk_management");
    state.select.mockImplementation(() => {
      const query: { table?: unknown } = {};
      const builder = {
        from(table: unknown) { query.table = table; state.selectedTables.push(table); return builder; },
        innerJoin() { return builder; },
        where() { return builder; },
        then(resolve: (rows: Record<string, any>[]) => unknown, reject?: (reason: unknown) => unknown) {
          const rows = query.table === complianceFrameworkControls
            ? state.catalogRows
            : query.table === kbArticleControlMappings
              ? state.mappingRows
            : query.table === kbTicketLinks
              ? state.ticketLinkRows
              : query.table === incidents
                ? state.incidentRows
                : query.table === serviceRequests
                  ? state.serviceRequestRows
                  : [];
          return Promise.resolve(rows).then(resolve, reject);
        },
      };
      return builder;
    });
  });

  it("summarizes framework coverage, open reviews, evidence gaps, and linked records", async () => {
    state.mappingRows = [
      {
        framework: "ISO 27001", controlId: "A.5.1", controlTitle: "Policies for information security",
        articleId: "policy-1", articleTitle: "Security policy", articleStatus: "published",
        articleCategory: "Policy", articleVersion: "2.0", mappedVersion: "2.0",
        isSystemGuide: false, authorId: null, ownerId: null,
      },
      {
        framework: "ISO 27001", controlId: "A.5.2", controlTitle: "Roles and responsibilities",
        articleId: "policy-2", articleTitle: "Roles procedure", articleStatus: "under_review",
        articleCategory: "Policy", articleVersion: "1.0", mappedVersion: "1.0",
        isSystemGuide: false, authorId: null, ownerId: null,
      },
      {
        framework: "ISO 27001", controlId: "A.5.3", controlTitle: "Segregation of duties",
        articleId: "policy-3", articleTitle: "Duties policy", articleStatus: "published",
        articleCategory: "Policy", articleVersion: "2.0", mappedVersion: "1.0",
        isSystemGuide: false, authorId: null, ownerId: null,
      },
    ];
    state.catalogRows = [
      { framework: "ISO 27001", controlId: "A.5.1", controlTitle: "Policies for information security" },
      { framework: "ISO 27001", controlId: "A.5.2", controlTitle: "Roles and responsibilities" },
      { framework: "ISO 27001", controlId: "A.5.3", controlTitle: "Segregation of duties" },
      { framework: "ISO 27001", controlId: "A.5.4", controlTitle: "Management responsibilities" },
    ];
    state.ticketLinkRows = [{ articleId: "policy-1", incidentId: "incident-1", serviceRequestId: null }];
    state.incidentRows = [{ id: "incident-1", number: "INC-101" }];
    state.isFeatureEnabled.mockImplementation(async (moduleKey: string) =>
      moduleKey === "risk_management" || moduleKey === "itsm",
    );
    state.getUserPermissions.mockResolvedValue(["compliance_view", "ticket_view_all"]);

    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.summary).toEqual({
      totalControls: 4,
      coveredControls: 1,
      openReviews: 1,
      evidenceGaps: 2,
      coveragePercent: 25,
      mappedEvidenceCount: 3,
      completeEvidenceCount: 1,
      evidenceCompletenessPercent: 33,
    });
    expect(body.frameworks).toEqual([{
      framework: "ISO 27001",
      totalControls: 4,
      coveredControls: 1,
      openReviews: 1,
      evidenceGaps: 2,
      coveragePercent: 25,
      mappedEvidenceCount: 3,
      completeEvidenceCount: 1,
      evidenceCompletenessPercent: 33,
      statusCounts: { covered: 1, open_review: 1, evidence_gap: 2 },
    }]);
    expect(body.controls.find((control: Record<string, any>) => control.controlId === "A.5.4")).toMatchObject({
      controlTitle: "Management responsibilities",
      mappingCount: 0,
      completedEvidenceCount: 0,
      openReviewCount: 0,
      evidenceCompleteness: 0,
      status: "evidence_gap",
      evidence: [],
    });
    expect(body.controls[0].evidence[0]).toMatchObject({
      title: "Security policy",
      href: "/knowledge-base?articleId=policy-1",
      operationalRecords: [{
        type: "incident",
        label: "INC-101",
        href: "/incidents/tracker?search=INC-101",
      }],
    });
  });

  it("includes active catalog controls when no evidence mappings exist", async () => {
    state.catalogRows = [{ framework: "SOC 2", controlId: "CC1.1", controlTitle: "Governance and oversight" }];
    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.summary).toMatchObject({
      totalControls: 1, coveredControls: 0, evidenceGaps: 1, coveragePercent: 0,
      mappedEvidenceCount: 0, completeEvidenceCount: 0, evidenceCompletenessPercent: 0,
    });
    expect(body.controls[0]).toMatchObject({
      framework: "SOC 2", controlId: "CC1.1", controlTitle: "Governance and oversight",
      mappingCount: 0, status: "evidence_gap", evidence: [],
    });
  });

  it("returns an empty report when no catalog controls exist", async () => {
    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      frameworks: [], controls: [],
      summary: { totalControls: 0, coveredControls: 0, evidenceGaps: 0, coveragePercent: 0 },
    });
  });

  it("does not query optional ITSM records when that module is disabled", async () => {
    state.mappingRows = [{
      framework: "SOC 2", controlId: "CC1", controlTitle: "Governance",
      articleId: "policy-1", articleTitle: "Security policy", articleStatus: "published",
      articleCategory: "Policy", articleVersion: "1.0", mappedVersion: "1.0",
      isSystemGuide: false, authorId: null, ownerId: null,
    }];
    state.getUserPermissions.mockResolvedValue(["audit_view", "ticket_view_all"]);
    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(200);
    expect(state.selectedTables).not.toContain(kbTicketLinks);
    expect(state.selectedTables).not.toContain(incidents);
    expect(state.selectedTables).not.toContain(serviceRequests);
  });

  it("rejects viewers without audit or compliance access before reading report data", async () => {
    state.getUserPermissions.mockResolvedValue(["asset_view"]);
    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(403);
    expect(state.select).not.toHaveBeenCalled();
  });

  it("enforces the Risk Management feature gate before checking permissions", async () => {
    state.isFeatureEnabled.mockResolvedValue(false);
    const response = await fetch(`${baseUrl}/api/reports/compliance-control-coverage`);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "FEATURE_NOT_ENABLED", moduleKey: "risk_management" });
    expect(state.getUserPermissions).not.toHaveBeenCalled();
    expect(state.select).not.toHaveBeenCalled();
  });
});
