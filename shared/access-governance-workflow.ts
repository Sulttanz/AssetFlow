import { z } from "zod";

export const ACCESS_ENTITLEMENT_TIERS = [
  "read_only",
  "standard_user",
  "power_user_approver",
  "admin_privileged",
] as const;

export type AccessEntitlementTier = typeof ACCESS_ENTITLEMENT_TIERS[number];

export const ACCESS_ENTITLEMENT_TIER_LABELS: Record<AccessEntitlementTier, string> = {
  read_only: "Read-Only",
  standard_user: "Standard User",
  power_user_approver: "Power User / Approver",
  admin_privileged: "Admin / Privileged",
};

export const ACCESS_GOVERNANCE_STATUSES = [
  "pending_approval",
  "pending_provisioning",
  "active",
  "expired",
  "revoked",
  "rejected",
] as const;

export const ACCESS_GOVERNANCE_CATALOG_SOURCES = ["application", "server"] as const;

const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid YYYY-MM-DD date");

export const accessGovernanceRequestSchema = z.object({
  employeeIds: z.array(z.string().trim().min(1).max(200)).min(1).max(25),
  catalogSource: z.enum(ACCESS_GOVERNANCE_CATALOG_SOURCES),
  catalogItemId: z.string().trim().min(1).max(200),
  privilegeTier: z.enum(ACCESS_ENTITLEMENT_TIERS),
  grantType: z.enum(["permanent", "time_bound"]),
  startDate: calendarDate,
  endDate: calendarDate.nullable().optional(),
  businessJustification: z.string().trim().min(5).max(4000),
  ticketReference: z.string().trim().max(200).nullable().optional(),
  sodOverrideReason: z.string().trim().max(2000).nullable().optional(),
}).superRefine((value, context) => {
  if (new Set(value.employeeIds).size !== value.employeeIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["employeeIds"], message: "Select each employee once" });
  }
  if (value.grantType === "time_bound" && !value.endDate) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endDate"], message: "A time-bound grant needs an end date" });
  }
  if (value.grantType === "permanent" && value.endDate) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endDate"], message: "Permanent grants must not have an end date" });
  }
  if (value.endDate && value.endDate < value.startDate) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["endDate"], message: "End date cannot be earlier than start date" });
  }
});

export const accessSodRuleSchema = z.object({
  tierA: z.enum(ACCESS_ENTITLEMENT_TIERS),
  tierB: z.enum(ACCESS_ENTITLEMENT_TIERS),
  description: z.string().trim().min(3).max(1000),
}).superRefine((value, context) => {
  if (value.tierA === value.tierB) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["tierB"], message: "Choose two different entitlement tiers" });
  }
});

export const accessSodRuleUpdateSchema = z.object({
  isActive: z.boolean(),
});

export const accessSodCheckSchema = z.object({
  employeeIds: z.array(z.string().trim().min(1).max(200)).min(1).max(25),
  privilegeTier: z.enum(ACCESS_ENTITLEMENT_TIERS),
});

export const accessGovernanceReasonSchema = z.object({
  reason: z.string().trim().min(3).max(2000),
});

export const accessProvisionSchema = z.object({
  evidence: z.string().trim().min(3).max(4000),
});

export function accessSodPairKey(tierA: string, tierB: string) {
  return [tierA, tierB].sort().join("::");
}

