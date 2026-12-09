import { describe, expect, it } from "vitest";
import { ACCESS_DROPDOWN_CATEGORIES, classifyAccessAsset } from "@shared/access-governance";
import { isPersonaApiAllowed, isPersonaPageAllowed } from "@shared/personas";
import {
  ACCESS_ENTITLEMENT_TIERS,
  ACCESS_DUPLICATE_BLOCKING_STATUSES,
  ACCESS_AUTO_APPROVAL_NOTE,
  ACCESS_SELF_APPROVAL_FLAG,
  nextAccessReviewDate,
  DEFAULT_ACCESS_APPROVAL_POLICY,
  ACCESS_APPROVAL_POLICY_KEYS,
  accessApprovalPolicySchema,
  accessGovernanceRequestSchema,
  accessSodCheckSchema,
  accessSodPairKey,
  accessSodRuleSchema,
  accessSodRuleAppliesToGrant,
  parseAccessPolicyBoolean,
  resolveAccessApprovalPolicy,
} from "@shared/access-governance-workflow";

describe("access governance catalog classification", () => {
  it.each([
    ["software", null, "application"],
    ["server", "Infrastructure", "server_remote_access"],
    ["hardware", "Servers", "server_remote_access"],
    ["cloud_service", null, "cloud_tenant"],
    ["network_vpn", null, "network_vpn"],
  ] as const)("classifies type %s and category %s as %s", (type, category, expected) => {
    expect(classifyAccessAsset(type, category)).toBe(expected);
  });

  it("maps curated dropdown categories to access types", () => {
    expect(ACCESS_DROPDOWN_CATEGORIES.access_network_vpn).toBe("network_vpn");
    expect(ACCESS_DROPDOWN_CATEGORIES.access_server_remote_access).toBe("server_remote_access");
  });

  it("does not include unrelated physical assets in the access catalog", () => {
    expect(classifyAccessAsset("laptop", "Hardware")).toBeNull();
  });
});

describe("enterprise access governance validation", () => {
  it("calculates calendar-based review dates and leaves manual reviews unscheduled", () => {
    expect(nextAccessReviewDate("quarterly", new Date("2026-01-31T16:00:00.000Z"))).toBe("2026-04-30");
    expect(nextAccessReviewDate("semi_annual", new Date("2026-08-31T00:00:00.000Z"))).toBe("2027-02-28");
    expect(nextAccessReviewDate("annual", new Date("2024-02-29T00:00:00.000Z"))).toBe("2025-02-28");
    expect(nextAccessReviewDate("manual", new Date("2026-01-01T00:00:00.000Z"))).toBeNull();
  });
  it("opens governance workbenches for operators and keeps auditor certification explicitly authorized", () => {
    for (const role of ["it_manager", "it_agent"]) {
      expect(isPersonaPageAllowed([role], ["access_governance_view"], "/access-governance")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/access-governance/requests", "POST")).toBe(true);
      expect(isPersonaApiAllowed([role], ["access_request_revoke"], "/employees/e/access-rights/g/revoke", "POST")).toBe(true);
      expect(isPersonaApiAllowed([role], [], "/employees/e/access-rights/g/revoke", "POST")).toBe(false);
    }
    for (const path of ["/access-governance/g/events", "/access-governance/sod-rules", "/access-governance/revocation-checklist"]) {
      expect(isPersonaApiAllowed(["auditor"], ["access_governance_view"], path, "GET")).toBe(true);
      expect(isPersonaApiAllowed(["read_only_user"], ["access_governance_view"], path, "GET")).toBe(true);
    }
    expect(isPersonaApiAllowed(["auditor"], ["access_review_certify"], "/access-governance/g/certify", "POST")).toBe(true);
    expect(isPersonaApiAllowed(["auditor"], [], "/access-governance/g/certify", "POST")).toBe(false);
    expect(isPersonaApiAllowed(["auditor"], ["access_review_certify"], "/access-governance/requests", "POST")).toBe(false);
    expect(isPersonaApiAllowed(["read_only_user"], ["access_review_certify"], "/access-governance/g/certify", "POST")).toBe(false);
    expect(isPersonaApiAllowed(["end_user"], ["access_request_create"], "/access-governance/requests", "POST")).toBe(false);
  });
  it("limits new catalog requests to CMDB application and server sources", () => {
    expect(ACCESS_ENTITLEMENT_TIERS).toEqual([
      "read_only",
      "standard_user",
      "power_user_approver",
      "admin_privileged",
    ]);
    expect(accessGovernanceRequestSchema.safeParse({
      employeeIds: ["employee-1"],
      catalogSource: "asset",
      catalogItemId: "asset-1",
      privilegeTier: "standard_user",
      grantType: "permanent",
      startDate: "2026-12-01",
      businessJustification: "Approved project work",
    }).success).toBe(false);
  });

  it("blocks duplicate grants while approval, fulfillment, or active access remains", () => {
    expect(ACCESS_DUPLICATE_BLOCKING_STATUSES).toEqual([
      "pending_approval",
      "pending_provisioning",
      "active",
    ]);
  });

  it("requires an end date only for time-bound grants", () => {
    const request = {
      employeeIds: ["employee-1"],
      catalogSource: "application",
      catalogItemId: "app-1",
      privilegeTier: "standard_user",
      startDate: "2026-12-01",
      businessJustification: "Approved project work",
    } as const;
    expect(accessGovernanceRequestSchema.safeParse({ ...request, grantType: "time_bound" }).success).toBe(false);
    expect(accessGovernanceRequestSchema.safeParse({
      ...request, grantType: "time_bound", endDate: "2027-01-01",
    }).success).toBe(true);
    expect(accessGovernanceRequestSchema.safeParse({
      ...request, grantType: "permanent", endDate: "2027-01-01",
    }).success).toBe(false);
  });

  it("requires a documented SoD rule and canonicalizes rule pairs", () => {
    expect(accessSodRuleSchema.safeParse({
      tierA: "read_only", tierB: "read_only", description: "Duplicate tiers",
    }).success).toBe(false);
    expect(accessSodRuleSchema.parse({
      tierA: "read_only", tierB: "admin_privileged", description: "Separate duties",
    })).toMatchObject({ scope: "global" });
    expect(accessSodPairKey("admin_privileged", "read_only"))
      .toBe(accessSodPairKey("read_only", "admin_privileged"));
  });

  it("keeps access approval defaults strict and parses only explicit stored booleans", () => {
    expect(DEFAULT_ACCESS_APPROVAL_POLICY).toEqual({
      requireAccessApproval: true,
      allowSelfApproval: false,
      allowSelfFulfillment: false,
    });
    expect(accessApprovalPolicySchema.safeParse(DEFAULT_ACCESS_APPROVAL_POLICY).success).toBe(true);
    expect(resolveAccessApprovalPolicy([])).toEqual(DEFAULT_ACCESS_APPROVAL_POLICY);
    expect(resolveAccessApprovalPolicy([
      { key: ACCESS_APPROVAL_POLICY_KEYS.requireAccessApproval, value: "false" },
      { key: ACCESS_APPROVAL_POLICY_KEYS.allowSelfApproval, value: "true" },
      { key: ACCESS_APPROVAL_POLICY_KEYS.allowSelfFulfillment, value: "true" },
    ])).toEqual({ requireAccessApproval: false, allowSelfApproval: true, allowSelfFulfillment: true });
    expect(parseAccessPolicyBoolean("yes", true)).toBe(true);
    expect(ACCESS_AUTO_APPROVAL_NOTE).toBe("Auto-approved: approval step disabled by policy");
    expect(ACCESS_SELF_APPROVAL_FLAG).toBe("Self-Approved (Policy Allowed)");
    expect(resolveAccessApprovalPolicy([
      { key: ACCESS_APPROVAL_POLICY_KEYS.allowSelfFulfillment, value: "invalid" },
    ]).allowSelfFulfillment).toBe(false);
  });

  it("limits scoped SoD rules to requests for the same registered target", () => {
    const sameApplication = { catalogSource: "application", catalogItemId: "app-1" };
    expect(accessSodRuleAppliesToGrant("same_target", sameApplication, sameApplication)).toBe(true);
    expect(accessSodRuleAppliesToGrant("same_target", sameApplication, {
      catalogSource: "server", catalogItemId: "server-1",
    })).toBe(false);
    expect(accessSodRuleAppliesToGrant("same_target", null, sameApplication)).toBe(false);
    expect(accessSodRuleAppliesToGrant("global", null, sameApplication)).toBe(true);
    expect(accessSodCheckSchema.safeParse({
      employeeIds: ["employee-1"],
      privilegeTier: "admin_privileged",
      catalogSource: "application",
    }).success).toBe(false);
  });
});
