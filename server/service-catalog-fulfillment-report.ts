import type { Express } from "express";
import { and, asc, eq, gte, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  catalogItems,
  serviceCatalogItems,
  serviceRequests,
  serviceRequestsApprovals,
} from "@shared/schema";
import { db } from "./db";
import { requireAuth } from "./auth";
import { isFeatureEnabled, sendFeatureNotEnabled } from "./module-access";
import { storage } from "./storage";
import { respondWithApiError } from "./api-error-handler";

export const serviceCatalogFulfillmentFiltersSchema = z.object({
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  catalogItemId: z.string().trim().min(1).max(128).optional(),
  status: z.string().trim().min(1).max(80).optional(),
  approvalOutcome: z.enum(["Pending", "Approved", "Rejected", "Not Required"]).optional(),
}).strict().refine(filters => !filters.from || !filters.to || filters.from <= filters.to, {
  message: "The start date must be on or before the end date.",
  path: ["to"],
});

function dateConditions(filters: { from?: string; to?: string }) {
  const conditions = [];
  if (filters.from) conditions.push(gte(serviceRequests.createdAt, new Date(`${filters.from}T00:00:00.000Z`)));
  if (filters.to) {
    const nextDay = new Date(`${filters.to}T00:00:00.000Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    conditions.push(lt(serviceRequests.createdAt, nextDay));
  }
  return conditions;
}

const reportStatus = sql<string>`coalesce(nullif(btrim(${serviceRequests.fulfillmentStage}), ''), ${serviceRequests.fulfillmentStatus})`;
const reportCatalogId = sql<string | null>`coalesce(${serviceRequests.serviceCatalogItemId}, ${serviceRequests.catalogItemId})`;
const reportCatalogName = sql<string>`coalesce(nullif(btrim(${serviceCatalogItems.title}), ''), nullif(btrim(${catalogItems.name}), ''), 'Uncatalogued request')`;
const reportApprovalOutcome = sql<string>`case
  when ${serviceRequestsApprovals.id} is not null then initcap(${serviceRequestsApprovals.status})
  when coalesce(${serviceCatalogItems.requiresApproval}, ${catalogItems.approvalRequired}, false) = false then 'Not Required'
  when ${serviceRequests.approvalStatus} = 'approved' then 'Approved'
  when ${serviceRequests.approvalStatus} = 'rejected' then 'Rejected'
  else 'Pending'
end`;
const excludedSlaRequest = sql<boolean>`(
  lower(btrim(coalesce(${serviceRequests.fulfillmentStage}, ''))) in ('cancelled', 'rejected')
  or lower(btrim(coalesce(${serviceRequests.fulfillmentStatus}, ''))) in ('cancelled', 'rejected')
  or lower(btrim(coalesce(${serviceRequests.approvalStatus}, ''))) = 'rejected'
)`;

function numberValue(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function registerServiceCatalogFulfillmentReportRoute(app: Express) {
  app.get("/api/reports/service-catalog-fulfillment", requireAuth, async (req: any, res) => {
    try {
      // Check the module before reading report permissions or querying ITSM records.
      if (!await isFeatureEnabled("itsm")) return sendFeatureNotEnabled(res, "itsm");

      const permissions = await storage.getUserPermissions(req.user.id);
      if (!permissions.includes("ticket_view_all") && !permissions.includes("system_admin")) {
        return res.status(403).json({ message: "Insufficient permissions" });
      }

      const parsed = serviceCatalogFulfillmentFiltersSchema.safeParse(req.query);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid service catalog report filters", errors: parsed.error.issues });
      }
      const filters = parsed.data;
      const conditions: any[] = dateConditions(filters);
      if (filters.catalogItemId === "uncatalogued") conditions.push(isNull(reportCatalogId));
      else if (filters.catalogItemId) conditions.push(eq(reportCatalogId, filters.catalogItemId));
      if (filters.status) conditions.push(eq(reportStatus, filters.status));
      if (filters.approvalOutcome) conditions.push(eq(reportApprovalOutcome, filters.approvalOutcome));
      const where = conditions.length ? and(...conditions) : undefined;

      const [groups, catalogOptions] = await Promise.all([
        db.select({
          catalogItemId: reportCatalogId,
          catalogItemName: reportCatalogName,
          status: reportStatus,
          approvalOutcome: reportApprovalOutcome,
          requestCount: sql<number>`count(*)::int`,
          completedCount: sql<number>`count(*) filter (where ${serviceRequests.completedAt} is not null)::int`,
          averageFulfillmentHours: sql<number | null>`avg(extract(epoch from (${serviceRequests.completedAt} - ${serviceRequests.createdAt})) / 3600.0) filter (where ${serviceRequests.completedAt} is not null)`,
          eligibleSlaCount: sql<number>`count(*) filter (
            where ${serviceRequests.fulfillmentDueAt} is not null
              and not ${excludedSlaRequest}
              and (${serviceRequests.completedAt} is not null or ${serviceRequests.fulfillmentDueAt} < now())
          )::int`,
          metSlaCount: sql<number>`count(*) filter (
            where ${serviceRequests.fulfillmentDueAt} is not null
              and ${serviceRequests.completedAt} is not null
              and ${serviceRequests.completedAt} <= ${serviceRequests.fulfillmentDueAt}
              and not ${excludedSlaRequest}
          )::int`,
          breachedSlaCount: sql<number>`count(*) filter (
            where ${serviceRequests.fulfillmentDueAt} is not null
              and not ${excludedSlaRequest}
              and (
                (${serviceRequests.completedAt} is not null and ${serviceRequests.completedAt} > ${serviceRequests.fulfillmentDueAt})
                or (${serviceRequests.completedAt} is null and ${serviceRequests.fulfillmentDueAt} < now())
              )
          )::int`,
        }).from(serviceRequests)
          .leftJoin(serviceRequestsApprovals, eq(serviceRequestsApprovals.ticketId, serviceRequests.id))
          .leftJoin(serviceCatalogItems, eq(serviceCatalogItems.id, serviceRequests.serviceCatalogItemId))
          .leftJoin(catalogItems, eq(catalogItems.id, serviceRequests.catalogItemId))
          .where(where)
          .groupBy(reportCatalogId, reportCatalogName, reportStatus, reportApprovalOutcome)
          .orderBy(asc(reportCatalogName), asc(reportStatus), asc(reportApprovalOutcome)),
        db.select({
          id: catalogItems.id,
          name: reportCatalogName,
        }).from(catalogItems)
          .leftJoin(serviceCatalogItems, eq(serviceCatalogItems.id, catalogItems.id))
          .orderBy(asc(reportCatalogName)),
      ]);

      res.json({
        groups: groups.map(row => {
          const eligibleSlaCount = numberValue(row.eligibleSlaCount);
          const metSlaCount = numberValue(row.metSlaCount);
          return {
            catalogItemId: row.catalogItemId,
            catalogItemName: row.catalogItemName,
            status: row.status,
            approvalOutcome: row.approvalOutcome,
            requestCount: numberValue(row.requestCount),
            completedCount: numberValue(row.completedCount),
            averageFulfillmentHours: row.averageFulfillmentHours == null ? null : numberValue(row.averageFulfillmentHours),
            eligibleSlaCount,
            metSlaCount,
            breachedSlaCount: numberValue(row.breachedSlaCount),
            slaComplianceRate: eligibleSlaCount ? metSlaCount / eligibleSlaCount * 100 : null,
          };
        }),
        catalogOptions: [
          { id: "uncatalogued", name: "Uncatalogued request" },
          ...catalogOptions,
        ],
        filters,
      });
    } catch (error) {
      respondWithApiError(res, error, "Failed to fetch service catalog fulfillment report");
    }
  });
}
