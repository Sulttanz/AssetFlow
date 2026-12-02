import { describe, expect, it } from "vitest";
import { groupDashboardActivityRows } from "./dashboard-domain-metrics";
import { incidentLifecycleGroup, isServiceRequestApprovalPending, isServiceRequestOpen, serviceRequestStage } from "@shared/itsm-lifecycle";

const activity = (overrides: Partial<{
  id: string; recordId: string; action: string; tableName: string; recordName: string;
  actorName: string | null; timestamp: string;
}> = {}) => ({
  id: "event-1",
  recordId: "asset-1",
  action: "UPDATE",
  tableName: "assets",
  recordName: "Laptop A",
  actorName: "Alex",
  timestamp: "2026-12-02T12:00:00.000Z",
  ...overrides,
});

describe("dashboard recent activity grouping", () => {
  it("groups repeated updates for one record within five minutes and retains the newest actor and time", () => {
    const rows = groupDashboardActivityRows([
      activity({ id: "a3", actorName: "Latest", timestamp: "2026-12-02T12:03:00.000Z" }),
      activity({ id: "a2", actorName: "Earlier", timestamp: "2026-12-02T12:02:00.000Z" }),
      activity({ id: "a1", timestamp: "2026-12-02T12:01:00.000Z" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "a3", groupCount: 3, actorName: "Latest", timestamp: "2026-12-02T12:03:00.000Z" });
  });

  it("keeps separate records and non-update events distinct, and uses an identifier when the name is blank", () => {
    const rows = groupDashboardActivityRows([
      activity({ id: "new", action: "CREATE", recordName: "" }),
      activity({ id: "other", recordId: "asset-2", recordName: "Laptop B" }),
      activity({ id: "duplicate", recordId: "asset-2", recordName: "Laptop B" }),
      activity({ id: "old", timestamp: "2026-12-02T11:50:00.000Z" }),
    ]);
    expect(rows.map(row => row.id)).toEqual(["new", "other", "old"]);
    expect(rows[0].recordName).toBe("asset-1");
    expect(rows.every(row => (row.groupCount ?? 1) >= 1)).toBe(true);
  });
});

describe("read-only tracker lifecycle classification", () => {
  it("includes pending incidents in open backlog and cancelled incidents in terminal counts", () => {
    const statuses = ["New", "Open", "In_Progress", "Pending", "Resolved", "Closed", "Cancelled"];
    expect(statuses.map(incidentLifecycleGroup)).toEqual(["active", "active", "active", "pending", "closed", "closed", "closed"]);
    expect(statuses.filter(status => incidentLifecycleGroup(status) !== "closed")).toHaveLength(4);
  });
  it("keeps approval decisions independent from fulfillment and prioritizes terminal status", () => {
    const submitted = { fulfillmentStatus: "Submitted", approvalStatus: "pending" };
    const completed = { fulfillmentStatus: "Completed", fulfillmentStage: "Submitted", approvalStatus: "pending" };
    const progressing = { fulfillmentStatus: "Submitted", fulfillmentStage: "In Procurement", approvalStatus: "approved" };
    expect(serviceRequestStage(submitted)).toBe("submitted");
    expect(isServiceRequestApprovalPending(submitted)).toBe(true);
    expect(isServiceRequestOpen(submitted)).toBe(true);
    expect(serviceRequestStage(completed)).toBe("completed");
    expect(isServiceRequestOpen(completed)).toBe(false);
    expect(isServiceRequestOpen(progressing)).toBe(true);
    expect(isServiceRequestApprovalPending(progressing)).toBe(false);
    expect(serviceRequestStage({ fulfillmentStatus: "Submitted", completedAt: "2026-12-02" })).toBe("completed");
  });
});
