// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ChangeReportRow } from "@shared/schema";
import { buildChangeReportPdf, getChangeReportExportValue } from "./change-report-export";

function makeReportRow(index: number): ChangeReportRow {
  return {
    id: `change-${index}`,
    changeNumber: `CHG-${String(index).padStart(6, "0")}`,
    title: `Change ${index}`,
    type: "normal",
    status: "completed",
    priority: "medium",
    risk: "low",
    scheduledStart: null,
    scheduledEnd: null,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    requestedByLabel: "Requested User",
    assignedToLabel: null,
    activeApprovalCount: 1,
    approvedCount: 1,
    pendingCount: 0,
    cabEscalationHistory: [],
    impactSummary: { services: ["Payroll"], assets: ["ASSET-1 — Router"] },
  };
}

describe("server-generated change report files", () => {
  it("formats selected fields consistently for large export batches", () => {
    const row = makeReportRow(1);
    expect(getChangeReportExportValue(row, "requestedBy")).toBe("Requested User");
    expect(getChangeReportExportValue(row, "affectedServices")).toBe("Payroll");
    expect(getChangeReportExportValue(row, "affectedAssets")).toBe("ASSET-1 — Router");
    expect(getChangeReportExportValue(row, "approvals")).toBe("1 approved, 0 pending");
    expect(getChangeReportExportValue(row, "createdAt")).toBe("01-10-2026");
    expect(getChangeReportExportValue(
      { ...row, createdAt: new Date("2026-10-01T23:00:00.000Z") },
      "createdAt",
      "Asia/Riyadh",
    )).toBe("02-10-2026");
  });

  it("generates a PDF while consuming a history larger than the browser threshold in bounded batches", async () => {
    let consumedRows = 0;
    async function* pages() {
      for (let offset = 0; offset < 5001; offset += 100) {
        const page = Array.from({ length: Math.min(100, 5001 - offset) }, (_, index) => {
          consumedRows += 1;
          return makeReportRow(offset + index + 1);
        });
        yield page;
      }
    }

    const pdf = await buildChangeReportPdf(["changeNumber", "title"], [], pages());

    expect(consumedRows).toBe(5001);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    expect(pdf.length).toBeGreaterThan(10_000);
  }, 30_000);
});
