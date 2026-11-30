import { respondWithApiError } from "./api-error-handler";
import type { Express, RequestHandler } from "express";
import type { User } from "@shared/schema";
import {
  DEFAULT_RESET_OPTIONS, systemDataResetSummary, type SystemDataResetActor,
} from "@shared/system-data-reset";
import { z } from "zod";

const resetOptionsSchema = z.object({
  keepUsers: z.boolean().default(DEFAULT_RESET_OPTIONS.keepUsers),
  keepEmployees: z.boolean().default(DEFAULT_RESET_OPTIONS.keepEmployees),
  keepAssets: z.boolean().default(DEFAULT_RESET_OPTIONS.keepAssets),
}).strict();

interface ResetStorage {
  getUser(id: string): Promise<User | undefined>;
  clearAllData(actor: SystemDataResetActor): Promise<boolean>;
}

export function registerSystemClearDataRoute(
  app: Express,
  requireAuth: RequestHandler,
  requireAdmin: RequestHandler,
  storage: ResetStorage,
  comparePasswords: (supplied: string, stored: string) => Promise<boolean>,
) {
  app.post("/api/system/clear-data", requireAuth, requireAdmin, async (req, res) => {
    try {
      const parsed = resetOptionsSchema.safeParse(req.body?.options === undefined ? {} : req.body.options);
      if (!parsed.success) return void res.status(400).json({ message: "Invalid reset options", errors: parsed.error.flatten() });
      const options = parsed.data;
      const confirmPassword = req.body?.confirmPassword;
      if (typeof confirmPassword !== "string" || !confirmPassword || confirmPassword.length > 1024) {
        return void res.status(400).json({ message: "A valid password confirmation is required" });
      }
      const userId = req.user?.id;
      if (!userId) return void res.status(401).json({ message: "User not authenticated" });
      const user = await storage.getUser(userId);
      if (!user || !user.isActive) return void res.status(403).json({ message: "An active administrator account is required" });
      let passwordValid = false;
      try {
        passwordValid = await comparePasswords(confirmPassword, user.password);
      } catch {
        // Accounts without a valid local password cannot authorize a wipe.
      }
      if (!passwordValid) return void res.status(403).json({ message: "Invalid password confirmation" });
      const success = await storage.clearAllData({
        userId, username: user.username, ipAddress: req.ip, options,
        userAgent: req.get("user-agent")?.slice(0, 512),
      });
      if (!success) return void respondWithApiError(res, new Error("Clear data operation returned false"), "Failed to clear system data; no changes were committed");
      res.json({
        message: `${options.keepAssets ? "Tickets, handovers and assignments cleared; inventory and other workspaces preserved." : "Operational workspace data cleared."} Users: ${options.keepUsers ? "all kept" : "removed except the signed-in administrator"}. Employees: ${options.keepEmployees ? "kept" : "removed"}. Protected dropdowns, catalogs, RBAC, settings and System Manual guides preserved.`,
        clearedAt: new Date().toISOString(),
        clearedBy: user.username,
        ...systemDataResetSummary(options),
        detachedCatalogReferencesToClearedRecords: true,
        preservedSystemGuideRecords: true,
        defaultAssignmentGroupsRestored: !options.keepAssets,
        auditLogRefreshed: !options.keepAssets,
        auditRecordCreated: true,
      });
    } catch (error) {
      console.error("Error clearing system data:", error);
      respondWithApiError(res, error, "Failed to clear system data; no changes were committed");
    }
  });
}
