import { describe, expect, it } from "vitest";
import { ACCESS_DROPDOWN_CATEGORIES, classifyAccessAsset } from "@shared/access-governance";
import {
  ACCESS_ENTITLEMENT_TIERS,
  accessGovernanceRequestSchema,
  accessSodPairKey,
  accessSodRuleSchema,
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
    expect(accessSodPairKey("admin_privileged", "read_only"))
      .toBe(accessSodPairKey("read_only", "admin_privileged"));
  });
});
