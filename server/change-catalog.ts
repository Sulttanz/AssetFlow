import { randomUUID } from "node:crypto";
import type { Express, Request, RequestHandler, Response } from "express";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { auditLogs, changeCatalogItems } from "@shared/schema";
import { canManageServiceCatalog } from "@shared/service-catalog";
import { respondWithApiError } from "./api-error-handler";
import { db } from "./db";
import { storage } from "./storage";

class ChangeCatalogError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const changeCatalogInput = z.object({
  title: z.string().trim().min(2).max(200),
  category: z.string().trim().min(1).max(100),
  changeType: z.enum(["standard", "normal", "emergency"]),
  priority: z.enum(["low", "medium", "high", "critical"]).optional(),
  risk: z.enum(["low", "medium", "high", "critical"]),
  allowClassificationOverride: z.boolean().optional(),
  impactSummary: z.string().trim().min(1).max(1000),
  description: z.string().trim().min(1).max(4000),
  defaultImplementationPlan: z.string().max(10000).nullable().optional(),
  defaultRollbackPlan: z.string().max(10000).nullable().optional(),
  defaultTestPlan: z.string().max(10000).nullable().optional(),
  isActive: z.boolean().optional(),
  displayOrder: z.number().int().min(0).max(100000).optional(),
}).strict();

async function canManage(userId: string) {
  const [permissions, roles] = await Promise.all([
    storage.getUserPermissions(userId),
    storage.getUserRoles(userId),
  ]);
  return permissions.some(permission => ["system_admin", "change_manage"].includes(permission)) ||
    canManageServiceCatalog({ roles });
}

function handle(
  handler: (req: Request, res: Response, userId: string) => Promise<void>,
): RequestHandler {
  return async (req, res) => {
    const userId = (req.user as { id?: string } | undefined)?.id;
    if (!userId) {
      res.status(401).json({ message: "Authentication required" });
      return;
    }
    try {
      await handler(req, res, userId);
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ message: "Invalid change catalog item", errors: error.issues });
        return;
      }
      if (error instanceof ChangeCatalogError) {
        res.status(error.status).json({ message: error.message });
        return;
      }
      respondWithApiError(res, error, "Change catalog operation failed");
    }
  };
}

async function writeAudit(
  userId: string,
  action: "CREATE" | "UPDATE",
  recordId: string,
  item: unknown,
  req: Request,
) {
  await db.insert(auditLogs).values({
    userId,
    action,
    tableName: "change_catalog_items",
    recordId,
    newValues: JSON.stringify(item),
    ipAddress: req.ip ?? null,
    userAgent: req.get("user-agent") ?? null,
  });
}

export function registerChangeCatalogRoutes(
  app: Express,
  requireAuth: RequestHandler,
  requireItsm: RequestHandler,
) {
  app.get("/api/change-catalog/items", requireAuth, requireItsm, handle(async (req, res, userId) => {
    const manager = await canManage(userId);
    const includeInactive = req.query.includeInactive === "true" && manager;
    const rows = await db.select().from(changeCatalogItems)
      .where(includeInactive ? undefined : eq(changeCatalogItems.isActive, true))
      .orderBy(asc(changeCatalogItems.displayOrder), asc(changeCatalogItems.title));
    res.json({ items: rows, canManage: manager });
  }));

  app.get("/api/change-catalog/items/:id", requireAuth, requireItsm, handle(async (req, res, userId) => {
    const manager = await canManage(userId);
    const [item] = await db.select().from(changeCatalogItems).where(and(
      eq(changeCatalogItems.id, req.params.id),
      ...(manager ? [] : [eq(changeCatalogItems.isActive, true)]),
    ));
    if (!item) throw new ChangeCatalogError(404, "Active change catalog item not found");
    res.json(item);
  }));

  app.post("/api/change-catalog/items", requireAuth, requireItsm, handle(async (req, res, userId) => {
    if (!await canManage(userId)) throw new ChangeCatalogError(403, "Change catalog management access required");
    const input = changeCatalogInput.parse(req.body);
    const slug = input.title.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "change";
    const [item] = await db.insert(changeCatalogItems).values({
      code: `custom-${slug}-${randomUUID().slice(0, 8)}`,
      ...input,
      priority: input.priority ?? "medium",
      allowClassificationOverride: input.allowClassificationOverride ?? false,
      isBuiltIn: false,
      isActive: input.isActive ?? true,
      displayOrder: input.displayOrder ?? 1000,
    }).returning();
    await writeAudit(userId, "CREATE", item.id, item, req);
    res.status(201).json(item);
  }));

  app.put("/api/change-catalog/items/:id", requireAuth, requireItsm, handle(async (req, res, userId) => {
    if (!await canManage(userId)) throw new ChangeCatalogError(403, "Change catalog management access required");
    const input = changeCatalogInput.parse(req.body);
    const [previous] = await db.select().from(changeCatalogItems)
      .where(eq(changeCatalogItems.id, req.params.id)).limit(1);
    if (!previous) throw new ChangeCatalogError(404, "Change catalog item not found");
    const [item] = await db.update(changeCatalogItems).set({
      ...input,
      priority: input.priority ?? previous.priority,
      allowClassificationOverride: input.allowClassificationOverride ?? previous.allowClassificationOverride,
      isActive: input.isActive ?? previous.isActive,
      displayOrder: input.displayOrder ?? previous.displayOrder,
      updatedAt: new Date(),
    }).where(eq(changeCatalogItems.id, previous.id)).returning();
    await writeAudit(userId, "UPDATE", item.id, { previous, item }, req);
    res.json(item);
  }));
}
