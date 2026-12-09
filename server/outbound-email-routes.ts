import type { Express, RequestHandler } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { respondWithApiError } from "./api-error-handler";
import {
  getPublicOutboundEmailSettings,
  saveOutboundEmailSettings,
  testOutboundEmail,
  type SmtpSecurityMode,
} from "./outbound-email";
const recipientGroupSchema = z.object({
  enabled: z.boolean(),
  emails: z.array(z.string().trim().email().max(254)).max(25),
}).strict();
const offboardingRecipientsSchema = z.object({
  employee: recipientGroupSchema,
  hr: recipientGroupSchema,
  manager: recipientGroupSchema,
  itManagement: recipientGroupSchema,
  department: recipientGroupSchema,
  ccEmails: z.array(z.string().trim().email().max(254)).max(100).optional(),
}).strict().superRefine((groups, context) => {
  const total = [
    groups.employee,
    groups.hr,
    groups.manager,
    groups.itManagement,
    groups.department,
  ].reduce((count, group) => count + group.emails.length, 0) + (groups.ccEmails?.length ?? 0);
  if (total > 100) context.addIssue({
    code: "custom",
    message: "Use no more than 100 offboarding recipient addresses across all groups and CC.",
    path: [],
  });
});
const emailSettingsSchema = z.object({
  enabled: z.boolean(),
  host: z.string().trim().max(255),
  port: z.number().int().min(1).max(65535),
  securityMode: z.enum(["starttls", "ssl", "none"]),
  username: z.string().trim().max(255),
  password: z.string().max(1024).optional(),
  clearPassword: z.boolean().optional(),
  fromName: z.string().trim().max(200),
  fromEmail: z.union([z.string().trim().email().max(254), z.literal("")]),
  replyToEmail: z.union([z.string().trim().email().max(254), z.literal("")]),
  applicationBaseUrl: z.string().trim().max(2048),
  alertCategories: z.object({
    incidentSla: z.boolean(),
    serviceRequests: z.boolean(),
    criticalOverdue: z.boolean(),
    offboarding: z.boolean(),
  }).strict(),
  // Older clients can keep saving their existing SMTP settings without
  // replacing the separately configured offboarding recipient groups.
  offboardingRecipients: offboardingRecipientsSchema.optional(),
}).strict().refine(value => !(value.password && value.clearPassword), {
  message: "Choose either a new password or clear the saved password.",
  path: ["password"],
});

const testEmailSchema = z.object({
  recipient: z.string().trim().email().max(254),
}).strict();

const testEmailRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: "Too many test emails. Try again later." },
});

export function registerOutboundEmailRoutes(
  app: Express,
  requireAuth: RequestHandler,
  requireSystemAdmin: RequestHandler,
) {
  app.get("/api/system-settings/email", requireAuth, requireSystemAdmin, async (_req, res) => {
    try {
      res.json(await getPublicOutboundEmailSettings());
    } catch (error) {
      respondWithApiError(res, error, "Failed to load outbound email settings");
    }
  });

  app.put("/api/system-settings/email", requireAuth, requireSystemAdmin, async (req: any, res) => {
    const parsed = emailSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Invalid outbound email settings.", errors: parsed.error.issues });
    }
    try {
      const result = await saveOutboundEmailSettings(
        parsed.data as typeof parsed.data & { securityMode: SmtpSecurityMode },
        {
          id: req.user.id,
          ipAddress: req.ip || null,
          userAgent: req.get("user-agent") || null,
        },
      );
      res.json(result);
    } catch (error: any) {
      if (error?.status === 400) return res.status(400).json({ message: error.message });
      respondWithApiError(res, error, "Failed to save outbound email settings");
    }
  });

  app.post(
    "/api/system-settings/email/test",
    requireAuth,
    requireSystemAdmin,
    testEmailRateLimit,
    async (req, res) => {
      const parsed = testEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Enter a valid test recipient email address.", errors: parsed.error.issues });
      }
      try {
        res.json(await testOutboundEmail(parsed.data.recipient));
      } catch (error) {
        respondWithApiError(res, error, "Failed to send test email");
      }
    },
  );
}
