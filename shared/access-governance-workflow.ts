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

/**
 * A grant blocks an equivalent new grant while it is waiting for approval,
 * waiting for technical fulfillment, or active.
 */
export const ACCESS_DUPLICATE_BLOCKING_STATUSES = [
  "pending_approval",
  "pending_provisioning",
  "active",
] as const;

export const ACCESS_GOVERNANCE_CATALOG_SOURCES = ["application", "server"] as const;

export const ACCESS_REVIEW_CADENCES = ["quarterly", "semi_annual", "annual", "manual"] as const;
export type AccessReviewCadence = typeof ACCESS_REVIEW_CADENCES[number];
export const DEFAULT_ACCESS_REVIEW_CADENCE: AccessReviewCadence = "quarterly";

/**
 * Return the next calendar review date for a cadence. Manual reviews are
 * intentionally unscheduled; quarterly is the compatibility default.
 */
export function nextAccessReviewDate(cadence: AccessReviewCadence, from: Date): string | null {
  if (cadence === "manual") return null;
  const months = cadence === "quarterly" ? 3 : cadence === "semi_annual" ? 6 : 12;
  const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const day = next.getUTCDate();
  next.setUTCDate(1);
  next.setUTCMonth(next.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate();
  next.setUTCDate(Math.min(day, lastDay));
  return next.toISOString().slice(0, 10);
}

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

export const ACCESS_SOD_RULE_SCOPES = ["global", "same_target"] as const;
export type AccessSodRuleScope = typeof ACCESS_SOD_RULE_SCOPES[number];

export const accessSodRuleSchema = z.object({
  tierA: z.enum(ACCESS_ENTITLEMENT_TIERS),
  tierB: z.enum(ACCESS_ENTITLEMENT_TIERS),
  scope: z.enum(ACCESS_SOD_RULE_SCOPES).default("global"),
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
  catalogSource: z.enum(ACCESS_GOVERNANCE_CATALOG_SOURCES).optional(),
  catalogItemId: z.string().trim().min(1).max(200).optional(),
}).superRefine((value, context) => {
  if (Boolean(value.catalogSource) !== Boolean(value.catalogItemId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["catalogItemId"],
      message: "Provide both target source and target ID for scoped conflict checks",
    });
  }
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

/**
 * Decides whether an SoD rule applies to an existing grant. Global rules apply to any
 * target; same-target rules only apply when the existing grant is on the requested target.
 * Without a known requested target, same-target rules cannot match.
 */
export function accessSodRuleAppliesToGrant(
  scope: string | null | undefined,
  requestedTarget: { catalogSource?: string | null; catalogItemId?: string | null } | null | undefined,
  existingGrant: { catalogSource?: string | null; catalogItemId?: string | null },
) {
  if ((scope ?? "global") !== "same_target") return true;
  if (!requestedTarget?.catalogSource || !requestedTarget.catalogItemId) return false;
  return existingGrant.catalogSource === requestedTarget.catalogSource &&
    existingGrant.catalogItemId === requestedTarget.catalogItemId;
}

export const ACCESS_APPROVAL_POLICY_KEYS = {
  requireAccessApproval: "access_require_approval",
  allowSelfApproval: "access_allow_self_approval",
  allowSelfFulfillment: "access_allow_self_fulfillment",
} as const;

export type AccessApprovalPolicy = {
  requireAccessApproval: boolean;
  allowSelfApproval: boolean;
  allowSelfFulfillment: boolean;
};

/** Strict audit defaults that apply until an administrator changes them. */
export const DEFAULT_ACCESS_APPROVAL_POLICY: AccessApprovalPolicy = {
  requireAccessApproval: true,
  allowSelfApproval: false,
  allowSelfFulfillment: false,
};

export const accessApprovalPolicySchema = z.object({
  requireAccessApproval: z.boolean(),
  allowSelfApproval: z.boolean(),
  allowSelfFulfillment: z.boolean(),
}).strict();

export const ACCESS_AUTO_APPROVAL_NOTE = "Auto-approved: approval step disabled by policy";
export const ACCESS_SELF_APPROVAL_FLAG = "Self-Approved (Policy Allowed)";
export const ACCESS_SELF_FULFILLMENT_FLAG = "Self-fulfilled by policy";
export const ACCESS_APPROVAL_POLICY_FLAGS = ["auto_approved", "self_approved"] as const;
export type AccessApprovalPolicyFlag = typeof ACCESS_APPROVAL_POLICY_FLAGS[number];

export function parseAccessPolicyBoolean(value: string | null | undefined, fallback: boolean) {
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

export function resolveAccessApprovalPolicy(rows: Array<{ key: string; value: string | null }>): AccessApprovalPolicy {
  const byKey = new Map(rows.map(row => [row.key, row.value]));
  return {
    requireAccessApproval: parseAccessPolicyBoolean(
      byKey.get(ACCESS_APPROVAL_POLICY_KEYS.requireAccessApproval),
      DEFAULT_ACCESS_APPROVAL_POLICY.requireAccessApproval,
    ),
    allowSelfApproval: parseAccessPolicyBoolean(
      byKey.get(ACCESS_APPROVAL_POLICY_KEYS.allowSelfApproval),
      DEFAULT_ACCESS_APPROVAL_POLICY.allowSelfApproval,
    ),
    allowSelfFulfillment: parseAccessPolicyBoolean(
      byKey.get(ACCESS_APPROVAL_POLICY_KEYS.allowSelfFulfillment),
      DEFAULT_ACCESS_APPROVAL_POLICY.allowSelfFulfillment,
    ),
  };
}
