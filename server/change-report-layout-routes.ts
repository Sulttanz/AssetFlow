import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { CHANGE_REPORT_EXPORT_FIELD_KEYS } from "@shared/change-report";
import type { ChangeReportLayoutListItem } from "@shared/schema";

export type ChangeReportLayoutInput = {
  name: string;
  fieldKeys: (typeof CHANGE_REPORT_EXPORT_FIELD_KEYS)[number][];
};

export type ChangeReportLayoutRoutesServices = {
  list: (userId: string) => Promise<ChangeReportLayoutListItem[]>;
  create: (userId: string, input: ChangeReportLayoutInput) => Promise<ChangeReportLayoutListItem>;
  update: (userId: string, id: string, input: ChangeReportLayoutInput) => Promise<ChangeReportLayoutListItem | null>;
  remove: (userId: string, id: string) => Promise<boolean>;
  createShared: (adminId: string, input: ChangeReportLayoutInput) => Promise<ChangeReportLayoutListItem>;
  updateShared: (adminId: string, id: string, input: ChangeReportLayoutInput) => Promise<ChangeReportLayoutListItem | null>;
  retireShared: (adminId: string, id: string) => Promise<boolean>;
};

const fieldKeySchema = z.enum(CHANGE_REPORT_EXPORT_FIELD_KEYS);
const layoutInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  fieldKeys: z.array(fieldKeySchema).min(1).max(CHANGE_REPORT_EXPORT_FIELD_KEYS.length)
    .refine(keys => new Set(keys).size === keys.length, "Choose each field only once."),
}).strict();

function getUserId(req: any): string | null {
  return typeof req.user?.id === "string" && req.user.id.length > 0 ? req.user.id : null;
}

function getLayoutId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 128 ? value : null;
}

function isUniqueViolation(error: unknown, seen = new Set<unknown>()): boolean {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  const candidate = error as { code?: unknown; cause?: unknown };
  return candidate.code === "23505" || isUniqueViolation(candidate.cause, seen);
}

export function registerChangeReportLayoutRoutes(
  app: Express,
  requireAuth: RequestHandler,
  requireItsm: RequestHandler,
  requireAdmin: RequestHandler,
  services: ChangeReportLayoutRoutesServices,
) {
  app.get("/api/reports/changes/layouts", requireAuth, requireItsm, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    try {
      return res.json(await services.list(userId));
    } catch (error) {
      console.error("Failed to load change report layouts:", error);
      return res.status(500).json({ message: "Unable to load saved layouts right now." });
    }
  });

  app.post("/api/reports/changes/layouts", requireAuth, requireItsm, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const parsed = layoutInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Enter a layout name and choose valid export fields." });
    }
    try {
      return res.status(201).json(await services.create(userId, parsed.data));
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ message: "A layout with that name already exists." });
      console.error("Failed to save change report layout:", error);
      return res.status(500).json({ message: "Unable to save this layout right now." });
    }
  });

  app.post("/api/reports/changes/layouts/shared", requireAuth, requireItsm, requireAdmin, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const parsed = layoutInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Enter a layout name and choose valid export fields." });
    }
    try {
      return res.status(201).json(await services.createShared(userId, parsed.data));
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ message: "A shared layout with that name already exists." });
      console.error("Failed to publish shared change report layout:", error);
      return res.status(500).json({ message: "Unable to publish this shared layout right now." });
    }
  });

  app.put("/api/reports/changes/layouts/:id", requireAuth, requireItsm, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const id = getLayoutId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid layout ID." });
    const parsed = layoutInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Enter a layout name and choose valid export fields." });
    }
    try {
      const layout = await services.update(userId, id, parsed.data);
      return layout ? res.json(layout) : res.status(404).json({ message: "Saved layout not found." });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ message: "A layout with that name already exists." });
      console.error("Failed to update change report layout:", error);
      return res.status(500).json({ message: "Unable to update this layout right now." });
    }
  });

  app.put("/api/reports/changes/layouts/shared/:id", requireAuth, requireItsm, requireAdmin, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const id = getLayoutId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid layout ID." });
    const parsed = layoutInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Enter a layout name and choose valid export fields." });
    }
    try {
      const layout = await services.updateShared(userId, id, parsed.data);
      return layout ? res.json(layout) : res.status(404).json({ message: "Shared layout not found." });
    } catch (error) {
      if (isUniqueViolation(error)) return res.status(409).json({ message: "A shared layout with that name already exists." });
      console.error("Failed to update shared change report layout:", error);
      return res.status(500).json({ message: "Unable to update this shared layout right now." });
    }
  });

  app.delete("/api/reports/changes/layouts/:id", requireAuth, requireItsm, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const id = getLayoutId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid layout ID." });
    try {
      return await services.remove(userId, id)
        ? res.status(204).end()
        : res.status(404).json({ message: "Saved layout not found." });
    } catch (error) {
      console.error("Failed to delete change report layout:", error);
      return res.status(500).json({ message: "Unable to delete this layout right now." });
    }
  });

  app.delete("/api/reports/changes/layouts/shared/:id", requireAuth, requireItsm, requireAdmin, async (req: any, res) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ message: "Authentication required" });
    const id = getLayoutId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid layout ID." });
    try {
      return await services.retireShared(userId, id)
        ? res.status(204).end()
        : res.status(404).json({ message: "Shared layout not found." });
    } catch (error) {
      console.error("Failed to retire shared change report layout:", error);
      return res.status(500).json({ message: "Unable to retire this shared layout right now." });
    }
  });
}
