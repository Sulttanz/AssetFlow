import { describe, expect, it } from "vitest";
import {
  CHANGE_REPORT_EXPORT_FIELDS,
  buildPdfDocument,
  getChangeReportPdfLayout,
} from "./report-utils";
import type { ChangeReportExportFieldKey } from "./report-utils";

describe("generated change report PDFs", () => {
  it("preserves headings, long values, and non-overlapping cells across horizontal pages", () => {
    const fieldKeys = CHANGE_REPORT_EXPORT_FIELDS.map(field => field.key);
    const layout = getChangeReportPdfLayout(fieldKeys);
    const values: Record<ChangeReportExportFieldKey, string> = {
      changeNumber: "CHG-2026-0042",
      title: "Database failover requires coordinated regional validation across payroll reporting and identity services",
      type: "normal",
      status: "in_progress",
      priority: "high",
      risk: "medium",
      requestedBy: "A very long requester name for readable testing",
      assignedTo: "A very long assignee name for readable testing",
      affectedServices: "Payroll Identity Reporting Treasury Archive Kubernetes services with unusually long descriptor",
      affectedAssets: "Primary database cluster reporting replica identity gateway plus several additional protected application hosts",
      approvals: "2 approved, 1 pending",
      cabReviewResets: "Review reset after escalation detailed reason describes changed risk level and CAB membership history without losing words in report",
      supersededCabDecisions: "Review 1 · CAB Approver: approved · 02-10-2026 12:30:00",
      scheduledStart: "05-12-2026",
      scheduledEnd: "06-12-2026",
      createdAt: "04-12-2026",
    };
    const drawnCells: Array<{
      pageNumber: number;
      section: string;
      rowIndex: number;
      x: number;
      y: number;
      width: number;
      height: number;
    }> = [];

    const doc = buildPdfDocument(
      [fieldKeys.map(key => values[key])],
      layout.fieldKeys.map(key => CHANGE_REPORT_EXPORT_FIELDS.find(field => field.key === key)!.label),
      "Change Management Report",
      layout.orientation,
      [],
      {
        ...layout.tableOptions,
        didDrawCell: ({ pageNumber, section, row, cell }) => {
          drawnCells.push({
            pageNumber,
            section,
            rowIndex: row.index,
            x: cell.x,
            y: cell.y,
            width: cell.width,
            height: cell.height,
          });
        },
      },
    );

    const pageCount = doc.getNumberOfPages();
    const pdfBytes = doc.output("arraybuffer");
    const pageText = Array.from({ length: pageCount }, (_, index) =>
      doc.internal.pages[index + 1].join(""),
    );

    expect(pdfBytes.byteLength).toBeGreaterThan(0);
    expect(pageCount).toBeGreaterThan(1);
    expect(pageText.every(page => page.includes("(Change #) Tj"))).toBe(true);
    expect(pageText.every(page => (
      CHANGE_REPORT_EXPORT_FIELDS.filter(field => page.includes(`(${field.label}) Tj`)).length >= 2
    ))).toBe(true);
    expect(pageText[0]).toContain("(Title) Tj");
    expect(pageText[0]).toContain("coordinated");
    expect(pageText[0]).toContain("services");
    expect(pageText[1]).toContain("descriptor");
    expect(pageText[1]).toContain("(Affected Assets) Tj");
    expect(pageText[1]).toContain("(CAB Review Resets) Tj");
    expect(pageText[1]).toContain("protected");
    expect(pageText[1]).toContain("hosts");
    expect(pageText[1]).toContain("membership");
    expect(pageText[1]).toContain("report");
    expect(pageText.some(page => page.includes("(Replaced CAB Decisions) Tj"))).toBe(true);
    expect(pageText.some(page => page.includes("CAB Approver"))).toBe(true);
    expect(pageText.some(page => page.includes("Review 1"))).toBe(true);
    expect(pageText.at(-1)).toContain("(Scheduled End) Tj");

    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    for (const cell of drawnCells) {
      expect(cell.x).toBeGreaterThanOrEqual(14 - 0.1);
      expect(cell.x + cell.width).toBeLessThanOrEqual(pageWidth - 14 + 0.1);
      expect(cell.y).toBeGreaterThanOrEqual(14 - 0.1);
      expect(cell.y + cell.height).toBeLessThanOrEqual(pageHeight - 14 + 0.1);
    }

    const cellsByRow = new Map<string, typeof drawnCells>();
    for (const cell of drawnCells) {
      const key = `${cell.pageNumber}:${cell.section}:${cell.rowIndex}`;
      const rowCells = cellsByRow.get(key) ?? [];
      rowCells.push(cell);
      cellsByRow.set(key, rowCells);
    }
    for (const rowCells of cellsByRow.values()) {
      rowCells.sort((left, right) => left.x - right.x);
      for (let index = 1; index < rowCells.length; index += 1) {
        expect(rowCells[index - 1].x + rowCells[index - 1].width)
          .toBeLessThanOrEqual(rowCells[index].x + 0.1);
      }
    }
  });
});
