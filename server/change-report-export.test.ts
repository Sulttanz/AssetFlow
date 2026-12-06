// @vitest-environment node
import { describe, expect, it } from "vitest";
import { PassThrough } from "node:stream";
import ExcelJS from "exceljs";
import type { ChangeReportRow } from "@shared/schema";
import { buildChangeReportPdf, getChangeReportExportValue, writeChangeReportWorkbook } from "./change-report-export";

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
    actualEnd: null,
    cancelledAt: null,
    createdAt: new Date("2026-10-01T00:00:00.000Z"),
    requestedByLabel: "Requested User",
    assignedToLabel: null,
    activeApprovalCount: 1,
    approvedCount: 1,
    pendingCount: 0,
    cabEscalationHistory: [],
    supersededCabDecisions: [],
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
    expect(getChangeReportExportValue(row, "supersededCabDecisions")).toBe("None");
    expect(getChangeReportExportValue(row, "createdAt")).toBe("01-10-2026");
    expect(getChangeReportExportValue({
      ...row,
      actualEnd: new Date("2026-10-03T23:00:00.000Z"),
      cancelledAt: new Date("2026-10-04T01:00:00.000Z"),
    }, "actualEnd")).toBe("03-10-2026");
    expect(getChangeReportExportValue({
      ...row,
      actualEnd: new Date("2026-10-03T23:00:00.000Z"),
      cancelledAt: new Date("2026-10-04T01:00:00.000Z"),
    }, "cancelledAt")).toBe("04-10-2026");
    expect(getChangeReportExportValue(
      { ...row, createdAt: new Date("2026-10-01T23:00:00.000Z") },
      "createdAt",
      "Asia/Riyadh",
    )).toBe("02-10-2026");
  });

  it("exports each replaced CAB decision with approver, decision, date, and review number", async () => {
    const row = {
      ...makeReportRow(1),
      supersededCabDecisions: [
        {
          approverLabel: "Alex Morgan",
          decision: "approved",
          decidedAt: "2026-10-01T12:15:00.000Z",
          reviewVersion: 1,
        },
        {
          approverLabel: "Jordan Lee",
          decision: "rejected",
          decidedAt: "2026-10-02T12:30:00.000Z",
          reviewVersion: 2,
        },
      ],
    };
    const expected = [
      "Review 1 · Alex Morgan: approved · 01-10-2026 12:15:00",
      "Review 2 · Jordan Lee: rejected · 02-10-2026 12:30:00",
    ].join("\n");
    expect(getChangeReportExportValue(row, "supersededCabDecisions")).toBe(expected);
    expect(getChangeReportExportValue(row, "supersededCabDecisions", "Asia/Riyadh")).toContain(
      "Review 1 · Alex Morgan: approved · 01-10-2026 15:15:00",
    );

    const chunks: Buffer[] = [];
    const output = new PassThrough();
    output.on("data", chunk => chunks.push(Buffer.from(chunk)));
    await writeChangeReportWorkbook(
      output,
      ["changeNumber", "supersededCabDecisions"],
      [],
      (async function* () { yield [row]; })(),
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.concat(chunks));
    const worksheet = workbook.getWorksheet("Report")!;
    expect(worksheet.getRow(2).values).toEqual([, "CHG-000001", expected]);

    const pdf = await buildChangeReportPdf(
      ["changeNumber", "supersededCabDecisions"],
      [],
      (async function* () { yield [row]; })(),
    );
    const pdfText = pdf.toString("latin1");
    expect(pdfText).toContain("Alex Morgan");
    expect(pdfText).toContain("Review 1");
    expect(pdfText).toContain("Jordan Lee");
    expect(pdfText).toContain("Review 2");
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
