import type { Express, RequestHandler } from "express";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { TABLE_PAGE_SIZE_PREFERENCE_FIELDS, TABLE_PAGE_SIZE_OPTIONS, type TablePageSizePreferenceField } from "@shared/schema";

export type SelfProfileFields = {
  firstName: string;
  lastName: string;
  phone: string | null;
  jobTitle: string | null;
};

export type SelfProfileView = SelfProfileFields & {
  id: string;
  username: string;
  email: string | null;
  department: string;
  pendingEmail: string | null;
  status: string;
  roleLabels: string[];
  themePreference: string | null;
  changeReportPageSize: number | null;
  maintenanceSchedulePageSize: number | null;
  maintenanceRecordPageSize: number | null;
  vendorPageSize: number | null;
  applicationPageSize: number | null;
  consumablePageSize: number | null;
  accessGovernancePageSize: number | null;
  serverPageSize: number | null;
};

const optionalContact = (maxLength: number) => z.preprocess(
  value => typeof value === "string" && value.trim() === "" ? null : value,
  z.string().trim().max(maxLength).nullable().optional(),
);

export const selfProfileUpdateSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  phone: optionalContact(40),
  jobTitle: optionalContact(120),
}).strict().transform(fields => ({
  ...fields,
  phone: fields.phone ?? null,
  jobTitle: fields.jobTitle ?? null,
}));

const emailChangeSchema = z.object({
  email: z.string().trim().email("Enter a valid email address").max(254)
    .transform(value => value.toLowerCase()),
}).strict();

const emailConfirmationSchema = z.object({
  token: z.string().min(32).max(256),
}).strict();

export const selfPasswordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string()
    .min(12, "Use a password of at least 12 characters.")
    .max(256)
    .regex(/[a-z]/, "Include a lowercase letter.")
    .regex(/[A-Z]/, "Include an uppercase letter.")
    .regex(/[0-9]/, "Include a number.")
    .regex(/[^A-Za-z0-9]/, "Include a symbol."),
}).strict();

export type ProfilePasswordChangeResult =
  | "changed"
  | "changed_session_cleanup_failed"
  | "invalid_current_password"
  | "not_found";
export type EmailVerificationResult = "verified" | "expired" | "invalid" | "email_taken";

export type ProfileRouteServices = {
  getProfile: (userId: string) => Promise<SelfProfileView | null>;
  updateProfile: (userId: string, fields: SelfProfileFields) => Promise<SelfProfileView | null>;
  updateThemePreference: (
    userId: string,
    theme: "daylight" | "hybrid-navy" | "midnight",
  ) => Promise<SelfProfileView | null>;
  updateChangeReportPageSize: (
    userId: string,
    pageSize: number,
  ) => Promise<SelfProfileView | null>;
  updateTablePageSizePreference: (
    userId: string,
    field: TablePageSizePreferenceField,
    pageSize: number,
  ) => Promise<SelfProfileView | null>;
  setPendingEmailVerification?: (
    userId: string,
    email: string,
    tokenHash: string,
    expiresAt: Date,
  ) => Promise<boolean>;
  cancelPendingEmailVerification?: (userId: string) => Promise<boolean>;
  clearPendingEmailVerification?: (userId: string, tokenHash: string) => Promise<void>;
  confirmPendingEmailVerification?: (tokenHash: string, now: Date) => Promise<EmailVerificationResult>;
  getProfileEmailDeliveryBaseUrl?: () => Promise<string | null>;
  sendProfileEmailVerification?: (email: string, confirmationUrl: string) => Promise<void>;
  changePassword: (
    userId: string,
    currentPassword: string,
    newPassword: string,
    currentSessionId: string,
    currentSession: { loginStamp?: string },
  ) => Promise<ProfilePasswordChangeResult>;
  auditProfileUpdate?: (
    request: any,
    before: SelfProfileView,
    after: SelfProfileView,
  ) => Promise<void>;
  auditPasswordChange?: (request: any) => Promise<void>;
  auditThemePreference?: (
    request: any,
    before: string | null,
    after: string | null,
  ) => Promise<void>;
  auditChangeReportPageSize?: (
    request: any,
    before: number | null,
    after: number | null,
  ) => Promise<void>;
};

function authenticatedUserId(req: any): string | null {
  const id = req.user?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function postgresErrorCode(error: unknown, seen = new Set<unknown>()): string | undefined {
  if (!error || typeof error !== "object" || seen.has(error)) return undefined;
  seen.add(error);
  const detail = error as { code?: unknown; cause?: unknown };
  return typeof detail.code === "string" ? detail.code : postgresErrorCode(detail.cause, seen);
}

export function registerProfileRoutes(
  app: Express,
  requireAuth: RequestHandler,
  services: ProfileRouteServices,
) {
  const themePreferenceSchema = z.object({
    themePreference: z.enum(["daylight", "hybrid-navy", "midnight"]),
  }).strict();
  const pageSizePreferenceSchema = z.object({
    changeReportPageSize: z.union([z.literal(25), z.literal(50), z.literal(100)]),
  }).strict();
  const tablePageSizePreferenceSchema = z.object({
    key: z.enum(TABLE_PAGE_SIZE_PREFERENCE_FIELDS),
    value: z.union(TABLE_PAGE_SIZE_OPTIONS.map(option => z.literal(option)) as [
      z.ZodLiteral<20>,
      z.ZodLiteral<50>,
    ]),
  }).strict();
  const preferencesUpdateSchema = z.object({
    themePreference: themePreferenceSchema.shape.themePreference.optional(),
    changeReportPageSize: pageSizePreferenceSchema.shape.changeReportPageSize.optional(),
    tablePageSize: tablePageSizePreferenceSchema.optional(),
  }).strict().refine(preferences =>
    Number(preferences.themePreference !== undefined)
      + Number(preferences.changeReportPageSize !== undefined)
      + Number(preferences.tablePageSize !== undefined) === 1,
  );

  app.get("/api/profile/preferences", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const profile = await services.getProfile(userId);
      if (!profile) return res.status(404).json({ message: "Account not found" });
      return res.json({
        themePreference: profile.themePreference,
        changeReportPageSize: profile.changeReportPageSize,
        maintenanceSchedulePageSize: profile.maintenanceSchedulePageSize,
        maintenanceRecordPageSize: profile.maintenanceRecordPageSize,
        vendorPageSize: profile.vendorPageSize,
        applicationPageSize: profile.applicationPageSize,
        consumablePageSize: profile.consumablePageSize,
        accessGovernancePageSize: profile.accessGovernancePageSize,
        serverPageSize: profile.serverPageSize,
      });
    } catch (error) {
      console.error("Failed to load user preferences:", error);
      return res.status(500).json({ message: "Unable to load your preferences right now." });
    }
  });

  app.patch("/api/profile/preferences", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const parsed = preferencesUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Choose one supported profile preference.",
          errors: parsed.error.issues,
        });
      }
      const before = await services.getProfile(userId);
      if (!before) return res.status(404).json({ message: "Account not found" });
      const after = parsed.data.themePreference !== undefined
        ? await services.updateThemePreference(userId, parsed.data.themePreference)
        : parsed.data.changeReportPageSize !== undefined
          ? await services.updateChangeReportPageSize(userId, parsed.data.changeReportPageSize)
          : await services.updateTablePageSizePreference(
              userId,
              parsed.data.tablePageSize!.key,
              parsed.data.tablePageSize!.value,
            );
      if (!after) return res.status(404).json({ message: "Account not found" });
      if (parsed.data.themePreference !== undefined) {
        await services.auditThemePreference?.(req, before.themePreference, after.themePreference);
      }
      if (parsed.data.changeReportPageSize !== undefined) {
        await services.auditChangeReportPageSize?.(req, before.changeReportPageSize, after.changeReportPageSize);
      }
      return res.json({
        themePreference: after.themePreference,
        changeReportPageSize: after.changeReportPageSize,
        maintenanceSchedulePageSize: after.maintenanceSchedulePageSize,
        maintenanceRecordPageSize: after.maintenanceRecordPageSize,
        vendorPageSize: after.vendorPageSize,
        applicationPageSize: after.applicationPageSize,
        consumablePageSize: after.consumablePageSize,
        accessGovernancePageSize: after.accessGovernancePageSize,
        serverPageSize: after.serverPageSize,
      });
    } catch (error) {
      console.error("Failed to save user preferences:", error);
      return res.status(500).json({ message: "Unable to save your preferences right now." });
    }
  });

  app.get("/api/profile", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const profile = await services.getProfile(userId);
      if (!profile) return res.status(404).json({ message: "Account not found" });
      return res.json(profile);
    } catch (error) {
      console.error("Failed to load signed-in user profile:", error);
      return res.status(500).json({ message: "Unable to load your profile right now." });
    }
  });

  app.patch("/api/profile", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const parsed = selfProfileUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Check the profile fields and try again.",
          errors: parsed.error.issues,
        });
      }

      const before = await services.getProfile(userId);
      if (!before) return res.status(404).json({ message: "Account not found" });
      const after = await services.updateProfile(userId, parsed.data);
      if (!after) return res.status(404).json({ message: "Account not found" });
      await services.auditProfileUpdate?.(req, before, after);
      return res.json(after);
    } catch (error) {
      if (postgresErrorCode(error) === "23505") {
        return res.status(409).json({ message: "That email address is already used by another account." });
      }
      console.error("Failed to update signed-in user profile:", error);
      return res.status(500).json({ message: "Unable to save your profile right now." });
    }
  });

  app.post("/api/profile/email-verification", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const parsed = emailChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Enter a valid email address.",
          errors: parsed.error.issues,
        });
      }

      const profile = await services.getProfile(userId);
      if (!profile) return res.status(404).json({ message: "Account not found" });

      if (parsed.data.email === profile.email?.trim().toLowerCase()) {
        const cancelled = await services.cancelPendingEmailVerification?.(userId);
        return res.json({
          pendingEmail: null,
          status: cancelled ? "cancelled" : "unchanged",
        });
      }
      if (
        !services.setPendingEmailVerification ||
        !services.clearPendingEmailVerification ||
        !services.getProfileEmailDeliveryBaseUrl ||
        !services.sendProfileEmailVerification
      ) {
        return res.status(503).json({
          code: "email_delivery_not_configured",
          message: "Email verification delivery is not configured. Your active email address has not changed.",
        });
      }

      const configuredBaseUrl = await services.getProfileEmailDeliveryBaseUrl();
      if (!configuredBaseUrl) {
        return res.status(503).json({
          code: "email_delivery_not_configured",
          message: "Email verification delivery is not configured. Your active email address has not changed.",
        });
      }
      let baseUrl: URL;
      try {
        baseUrl = new URL(configuredBaseUrl);
      } catch {
        return res.status(503).json({
          code: "email_delivery_not_configured",
          message: "Email verification delivery is not configured. Your active email address has not changed.",
        });
      }
      if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost" && baseUrl.hostname !== "127.0.0.1") {
        return res.status(503).json({
          code: "email_delivery_not_configured",
          message: "Email verification delivery is not configured. Your active email address has not changed.",
        });
      }

      const token = randomBytes(32).toString("base64url");
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
      const saved = await services.setPendingEmailVerification(
        userId,
        parsed.data.email,
        tokenHash,
        expiresAt,
      );
      if (!saved) return res.status(404).json({ message: "Account not found" });

      const confirmationUrl = new URL("/profile/email-verification", baseUrl);
      confirmationUrl.searchParams.set("emailVerificationToken", token);
      try {
        await services.sendProfileEmailVerification(parsed.data.email, confirmationUrl.toString());
      } catch {
        await services.clearPendingEmailVerification(userId, tokenHash);
        console.error("Failed to send profile email verification message.");
        return res.status(503).json({
          code: "email_delivery_failed",
          message: "We could not send the verification email. Your active email address has not changed.",
        });
      }
      return res.json({ pendingEmail: parsed.data.email, status: "sent" });
    } catch (error) {
      console.error("Failed to request profile email verification:", error);
      return res.status(500).json({ message: "Unable to request email verification right now." });
    }
  });

  app.post("/api/profile/email-verification/cancel", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      if (!services.cancelPendingEmailVerification) {
        return res.status(503).json({ message: "Email verification is not configured." });
      }
      const cancelled = await services.cancelPendingEmailVerification(userId);
      if (!cancelled) return res.status(404).json({ message: "Account not found" });
      return res.json({ pendingEmail: null, status: "cancelled" });
    } catch {
      return res.status(500).json({ message: "Unable to cancel the pending email change right now." });
    }
  });

  app.post("/api/profile/email-verification/confirm", async (req: any, res) => {
    try {
      const parsed = emailConfirmationSchema.safeParse(req.body);
      if (!parsed.success || !services.confirmPendingEmailVerification) {
        return res.status(parsed.success ? 503 : 400).json({
          message: parsed.success
            ? "Email verification is not configured."
            : "This verification link is invalid or has already been used.",
        });
      }
      const tokenHash = createHash("sha256").update(parsed.data.token).digest("hex");
      const result = await services.confirmPendingEmailVerification(tokenHash, new Date());
      if (result === "invalid") {
        return res.status(400).json({ message: "This verification link is invalid or has already been used." });
      }
      if (result === "expired") {
        return res.status(410).json({ message: "This verification link has expired. Request a new one from your profile." });
      }
      if (result === "email_taken") {
        return res.status(409).json({ message: "That email address is already used by another account." });
      }
      return res.json({ success: true, status: "verified" });
    } catch (error) {
      if (postgresErrorCode(error) === "23505") {
        return res.status(409).json({ message: "That email address is already used by another account." });
      }
      console.error("Failed to confirm profile email:", error);
      return res.status(500).json({ message: "Unable to verify your email address right now." });
    }
  });

  app.post("/api/profile/password", requireAuth, async (req: any, res) => {
    try {
      const userId = authenticatedUserId(req);
      if (!userId) return res.status(401).json({ message: "Authentication required" });
      const parsed = selfPasswordChangeSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: parsed.error.issues[0]?.message ?? "Enter a valid new password.",
          errors: parsed.error.issues,
        });
      }

      const result = await services.changePassword(
        userId,
        parsed.data.currentPassword,
        parsed.data.newPassword,
        req.sessionID,
        req.session,
      );
      if (result === "not_found") return res.status(404).json({ message: "Account not found" });
      if (result === "invalid_current_password") {
        return res.status(400).json({ message: "Current password is incorrect." });
      }
      await services.auditPasswordChange?.(req);
      return res.json({
        success: true,
        ...(result === "changed_session_cleanup_failed" ? {
          sessionCleanupFailed: true,
          message: "Your password was changed. Older sessions are blocked, but their saved records could not be removed.",
        } : {}),
      });
    } catch (error) {
      console.error("Failed to change signed-in user password:", error);
      return res.status(500).json({ message: "Unable to change your password right now." });
    }
  });
}
