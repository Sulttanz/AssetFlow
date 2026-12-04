import type { Express } from "express";
import { and, eq, inArray } from "drizzle-orm";
import {
  complianceFrameworkControls,
  incidents,
  kbArticleControlMappings,
  kbArticles,
  kbTicketLinks,
  serviceRequests,
} from "@shared/schema";
import { db } from "./db";
import { isFeatureEnabled, sendFeatureNotEnabled } from "./module-access";
import { storage } from "./storage";
import { respondWithApiError } from "./api-error-handler";

type EvidenceLink = {
  articleId: string;
  title: string;
  version: string;
  status: string;
  href: string;
  operationalRecords: Array<{ type: "incident" | "service_request"; label: string; href: string }>;
};

type ControlGroup = {
  framework: string;
  controlId: string;
  controlTitle: string;
  mappingCount: number;
  evidence: EvidenceLink[];
  completedEvidenceCount: number;
  openReviewCount: number;
};

function controlKey(framework: string, controlId: string) {
  return `${framework.trim().toLocaleLowerCase()}\u0000${controlId.trim().toLocaleLowerCase()}`;
}

export function registerComplianceControlCoverageReportRoute(app: Express) {
  app.get("/api/reports/compliance-control-coverage", async (req, res) => {
    try {
      if (!req.user?.id) return res.status(401).json({ message: "Authentication required" });
      // Risk Management owns this report; check its gate before reading permissions or records.
      if (!await isFeatureEnabled("risk_management")) return sendFeatureNotEnabled(res, "risk_management");

      const permissions = await storage.getUserPermissions(req.user.id);
      const canViewReport = permissions.some(permission =>
        ["audit_view", "compliance_view", "system_admin"].includes(permission),
      );
      if (!canViewReport) return res.status(403).json({ message: "Insufficient permissions" });
      const canViewItsmRecords = permissions.some(permission =>
        ["ticket_view_all", "system_admin"].includes(permission),
      ) && await isFeatureEnabled("itsm");

      const [catalogControls, mappings] = await Promise.all([
        db.select({
          framework: complianceFrameworkControls.framework,
          controlId: complianceFrameworkControls.controlId,
          controlTitle: complianceFrameworkControls.controlTitle,
        }).from(complianceFrameworkControls)
          .where(eq(complianceFrameworkControls.isActive, true)),
        db.select({
          framework: kbArticleControlMappings.framework,
          controlId: kbArticleControlMappings.controlId,
          controlTitle: kbArticleControlMappings.controlTitle,
          articleId: kbArticles.id,
          articleTitle: kbArticles.title,
          articleStatus: kbArticles.status,
          articleCategory: kbArticles.category,
          articleVersion: kbArticles.version,
          mappedVersion: kbArticleControlMappings.articleVersion,
          isSystemGuide: kbArticles.isSystemGuide,
          authorId: kbArticles.authorId,
          ownerId: kbArticles.ownerId,
        }).from(kbArticleControlMappings)
          .innerJoin(kbArticles, eq(kbArticleControlMappings.articleId, kbArticles.id))
          .where(eq(kbArticleControlMappings.isActive, true)),
      ]);

      const canReadArticle = (row: typeof mappings[number]) => {
        const category = String(row.articleCategory ?? "").trim().toLowerCase();
        const isPublishedReadable = row.articleStatus === "published" &&
          (row.isSystemGuide || category === "policy");
        const isOwned = row.authorId === req.user!.id || row.ownerId === req.user!.id;
        return isPublishedReadable || isOwned;
      };
      const visibleMappings = mappings.filter(canReadArticle);

      const ticketLinks = canViewItsmRecords && visibleMappings.length
        ? await db.select().from(kbTicketLinks).where(inArray(
          kbTicketLinks.articleId,
          Array.from(new Set(visibleMappings.map(row => row.articleId))),
        ))
        : [];
      const incidentIds = Array.from(new Set(ticketLinks.map(link => link.incidentId).filter((id): id is string => Boolean(id))));
      const requestIds = Array.from(new Set(ticketLinks.map(link => link.serviceRequestId).filter((id): id is string => Boolean(id))));
      const [incidentRows, requestRows] = canViewItsmRecords
        ? await Promise.all([
          incidentIds.length
            ? db.select({ id: incidents.id, number: incidents.incidentNumber }).from(incidents).where(inArray(incidents.id, incidentIds))
            : [],
          requestIds.length
            ? db.select({ id: serviceRequests.id, number: serviceRequests.requestNumber }).from(serviceRequests).where(inArray(serviceRequests.id, requestIds))
            : [],
        ])
        : [[], []];
      const incidentMap = new Map(incidentRows.map(row => [row.id, row.number]));
      const requestMap = new Map(requestRows.map(row => [row.id, row.number]));
      const linksByArticle = new Map<string, EvidenceLink["operationalRecords"]>();
      for (const link of ticketLinks) {
        const record = link.incidentId
          ? incidentMap.has(link.incidentId) ? {
            type: "incident" as const,
            label: incidentMap.get(link.incidentId)!,
            href: `/incidents/tracker?search=${encodeURIComponent(incidentMap.get(link.incidentId)!)}`,
          } : null
          : link.serviceRequestId && requestMap.has(link.serviceRequestId) ? {
            type: "service_request" as const,
            label: requestMap.get(link.serviceRequestId)!,
            href: `/service-requests/tracker?search=${encodeURIComponent(requestMap.get(link.serviceRequestId)!)}`,
          } : null;
        if (!record) continue;
        const records = linksByArticle.get(link.articleId) ?? [];
        records.push(record);
        linksByArticle.set(link.articleId, records);
      }

      const controls = new Map<string, ControlGroup>();
      for (const control of catalogControls) {
        const key = controlKey(control.framework, control.controlId);
        controls.set(key, {
          framework: control.framework.trim(),
          controlId: control.controlId.trim(),
          controlTitle: control.controlTitle.trim(),
          mappingCount: 0,
          evidence: [],
          completedEvidenceCount: 0,
          openReviewCount: 0,
        });
      }
      for (const row of mappings) {
        const key = controlKey(row.framework, row.controlId);
        let control = controls.get(key);
        if (!control) {
          control = {
            framework: row.framework.trim(),
            controlId: row.controlId.trim(),
            controlTitle: row.controlTitle.trim(),
            mappingCount: 0,
            evidence: [],
            completedEvidenceCount: 0,
            openReviewCount: 0,
          };
          controls.set(key, control);
        }
        control.mappingCount += 1;
        const isCurrent = row.mappedVersion === row.articleVersion;
        const isPublished = row.articleStatus === "published";
        if (isCurrent && isPublished) control.completedEvidenceCount += 1;
        if (isCurrent && row.articleStatus === "under_review") control.openReviewCount += 1;
        if (canReadArticle(row)) {
          control.evidence.push({
            articleId: row.articleId,
            title: row.articleTitle,
            version: row.articleVersion,
            status: row.articleStatus,
            href: `/knowledge-base?articleId=${encodeURIComponent(row.articleId)}`,
            operationalRecords: linksByArticle.get(row.articleId) ?? [],
          });
        }
      }

      const controlsList = Array.from(controls.values()).map(control => {
        const evidenceCompleteness = control.mappingCount
          ? Math.round(control.completedEvidenceCount / control.mappingCount * 100)
          : 0;
        const status = control.openReviewCount
          ? "open_review"
          : control.completedEvidenceCount
            ? "covered"
            : "evidence_gap";
        return { ...control, evidenceCompleteness, status };
      }).sort((left, right) =>
        left.framework.localeCompare(right.framework) ||
        left.controlId.localeCompare(right.controlId),
      );

      const frameworkMap = new Map<string, typeof controlsList>();
      for (const control of controlsList) {
        const rows = frameworkMap.get(control.framework) ?? [];
        rows.push(control);
        frameworkMap.set(control.framework, rows);
      }
      const frameworks = Array.from(frameworkMap, ([framework, rows]) => {
        const totalControls = rows.length;
        const coveredControls = rows.filter(row => row.status === "covered").length;
        const openReviews = rows.reduce((total, row) => total + row.openReviewCount, 0);
        const evidenceGaps = rows.filter(row => row.status === "evidence_gap").length;
        const mappedEvidenceCount = rows.reduce((total, row) => total + row.mappingCount, 0);
        const completeEvidenceCount = rows.reduce((total, row) => total + row.completedEvidenceCount, 0);
        return {
          framework,
          totalControls,
          coveredControls,
          openReviews,
          evidenceGaps,
          coveragePercent: totalControls ? Math.round(coveredControls / totalControls * 100) : 0,
          mappedEvidenceCount,
          completeEvidenceCount,
          evidenceCompletenessPercent: mappedEvidenceCount
            ? Math.round(completeEvidenceCount / mappedEvidenceCount * 100)
            : 0,
          statusCounts: {
            covered: coveredControls,
            open_review: rows.filter(row => row.status === "open_review").length,
            evidence_gap: evidenceGaps,
          },
        };
      });
      const totalControls = controlsList.length;
      const mappedEvidenceCount = controlsList.reduce((total, row) => total + row.mappingCount, 0);
      const completeEvidenceCount = controlsList.reduce((total, row) => total + row.completedEvidenceCount, 0);
      res.json({
        frameworks,
        controls: controlsList,
        summary: {
          totalControls,
          coveredControls: controlsList.filter(row => row.status === "covered").length,
          openReviews: controlsList.reduce((total, row) => total + row.openReviewCount, 0),
          evidenceGaps: controlsList.filter(row => row.status === "evidence_gap").length,
          coveragePercent: totalControls
            ? Math.round(controlsList.filter(row => row.status === "covered").length / totalControls * 100)
            : 0,
          mappedEvidenceCount,
          completeEvidenceCount,
          evidenceCompletenessPercent: mappedEvidenceCount
            ? Math.round(completeEvidenceCount / mappedEvidenceCount * 100)
            : 0,
        },
      });
    } catch (error) {
      respondWithApiError(res, error, "Failed to fetch compliance control coverage");
    }
  });
}
