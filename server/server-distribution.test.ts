// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
vi.mock("./db", () => ({ db: {} }));
import { buildServerDistribution } from "./server-distribution";

describe("server distribution", () => {
  it("retains empty configured purposes and groups missing and legacy unspecified roles together", () => {
    const result = buildServerDistribution([
      { purpose: null, environment: "production", status: "online", count: 2 },
      { purpose: "  ", environment: "staging", status: "offline", count: 1 },
      { purpose: "Unspecified", environment: "development", status: "maintenance", count: 1 },
      { purpose: " Database ", environment: "production", status: "degraded", count: 3 },
      { purpose: "database", environment: "staging", status: "online", count: 1 },
      { purpose: "legacy-role", environment: "", status: null, count: 1 },
    ], [
      { value: "database", label: "Database Services", isActive: true },
      { value: "file", label: "File", isActive: true },
      { value: "inactive-empty", label: "Retired", isActive: false },
    ]);
    expect(result.total).toBe(9);
    expect(result.purposes.find(row => row.value === "")).toMatchObject({ label: "Unspecified", total: 4 });
    expect(result.purposes.find(row => row.value === "database")).toMatchObject({
      label: "Database Services", total: 4, environments: { production: 3, staging: 1 }, statuses: { degraded: 3, online: 1 },
    });
    expect(result.purposes.find(row => row.value === "file")?.total).toBe(0);
    expect(result.purposes.some(row => row.value === "inactive-empty")).toBe(false);
    for (const row of result.purposes) {
      expect(Object.values(row.environments).reduce((sum, count) => sum + count, 0)).toBe(row.total);
      expect(Object.values(row.statuses).reduce((sum, count) => sum + count, 0)).toBe(row.total);
    }
  });

  it("has explicit zero totals on an empty installation without hardcoded purpose categories", () => {
    const result = buildServerDistribution([], []);
    expect(result.total).toBe(0);
    expect(result.purposes).toEqual([{ value: "", label: "Unspecified", total: 0, environments: {}, statuses: {} }]);
    expect(result.statuses).toContain("degraded");
    expect(result.environments).toContain("production");
  });
});
