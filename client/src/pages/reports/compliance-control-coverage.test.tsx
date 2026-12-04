import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ComplianceControlCoverageReport from "./compliance-control-coverage";
import { exportToExcel, exportToPDF } from "@/lib/report-utils";

const queryState = vi.hoisted(() => ({
  data: {
    frameworks: [{
      framework: "ISO 27001", totalControls: 3, coveredControls: 1, openReviews: 1,
      evidenceGaps: 1, coveragePercent: 33,
      mappedEvidenceCount: 2, completeEvidenceCount: 1, evidenceCompletenessPercent: 50,
      statusCounts: { covered: 1, open_review: 1, evidence_gap: 1 },
    }],
    controls: [
      {
        framework: "ISO 27001", controlId: "A.5.1", controlTitle: "Security policy",
        mappingCount: 1, completedEvidenceCount: 1, openReviewCount: 0,
        evidenceCompleteness: 100, status: "covered",
        evidence: [{
          articleId: "article-1", title: "Security policy", version: "2.0",
          status: "published", href: "/knowledge-base?articleId=article-1",
          operationalRecords: [{ type: "incident", label: "INC-101", href: "/incidents/tracker?search=INC-101" }],
        }],
      },
      {
        framework: "ISO 27001", controlId: "A.5.2", controlTitle: "Access responsibilities",
        mappingCount: 1, completedEvidenceCount: 0, openReviewCount: 1,
        evidenceCompleteness: 0, status: "open_review", evidence: [],
      },
      {
        framework: "ISO 27001", controlId: "A.5.3", controlTitle: "Segregation of duties",
        mappingCount: 0, completedEvidenceCount: 0, openReviewCount: 0,
        evidenceCompleteness: 0, status: "evidence_gap", evidence: [],
      },
    ],
    summary: {
      totalControls: 3, coveredControls: 1, openReviews: 1, evidenceGaps: 1, coveragePercent: 33,
      mappedEvidenceCount: 2, completeEvidenceCount: 1, evidenceCompletenessPercent: 50,
    },
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: queryState.data, isLoading: false, isError: false }),
}));
vi.mock("@/lib/report-utils", () => ({
  exportToExcel: vi.fn().mockResolvedValue(undefined),
  exportToPDF: vi.fn(),
}));
vi.mock("@/components/layout/header", () => ({
  default: ({ title }: { title: string }) => <header><h1>{title}</h1></header>,
}));

describe("compliance control coverage report", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows framework coverage, mapped evidence, linked records, and filters controls by status", () => {
    render(<ComplianceControlCoverageReport />);

    expect(screen.getByText("33%")).toBeTruthy();
    expect(screen.getByText("ISO 27001 · A.5.1")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Security policy" }).getAttribute("href")).toBe("/knowledge-base?articleId=article-1");
    expect(screen.getByRole("link", { name: "INC-101" }).getAttribute("href")).toBe("/incidents/tracker?search=INC-101");
    expect(screen.getByText("ISO 27001 · A.5.3")).toBeTruthy();
    expect(screen.getByText("Segregation of duties")).toBeTruthy();
    expect(screen.getByText("No evidence mapped")).toBeTruthy();
    expect(screen.getAllByText("Evidence gap").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText("Control status"), { target: { value: "open_review" } });
    expect(screen.getByText("ISO 27001 · A.5.2")).toBeTruthy();
    expect(screen.queryByText("ISO 27001 · A.5.1")).toBeNull();
  });

  it("exports the visible filtered controls with evidence, linked identifiers, and coverage summaries", async () => {
    render(<ComplianceControlCoverageReport />);

    fireEvent.click(screen.getByRole("button", { name: "Export filtered control coverage to Excel" }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
    const allExcelRows = vi.mocked(exportToExcel).mock.calls[0][0];
    expect(allExcelRows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        controlId: "A.5.1",
        evidenceReferences: "article-1 · Security policy · v2.0 · published",
        linkedOperationalRecords: "Incident: INC-101",
      }),
    ]));

    fireEvent.click(screen.getByRole("button", { name: "Export filtered control coverage to PDF" }));
    const allPdfRows = vi.mocked(exportToPDF).mock.calls[0][0];
    expect(allPdfRows[0]).toContain("article-1 · Security policy · v2.0 · published");
    expect(allPdfRows[0]).toContain("Incident: INC-101");
    vi.clearAllMocks();

    fireEvent.change(screen.getByLabelText("Framework"), { target: { value: "ISO 27001" } });
    fireEvent.change(screen.getByLabelText("Control status"), { target: { value: "open_review" } });

    fireEvent.click(screen.getByRole("button", { name: "Export filtered control coverage to Excel" }));
    await waitFor(() => expect(exportToExcel).toHaveBeenCalledOnce());
    const [excelRows, excelColumns, excelFilename, excelSummary] = vi.mocked(exportToExcel).mock.calls[0];
    expect(excelFilename).toBe("compliance-control-coverage");
    expect(excelRows).toEqual([expect.objectContaining({
      framework: "ISO 27001",
      controlId: "A.5.2",
      status: "Open review",
      mappingCount: 1,
      evidenceReferences: "None mapped",
      linkedOperationalRecords: "None linked",
    })]);
    expect(excelColumns.map(column => column.header)).toContain("Evidence references");
    expect(excelSummary).toEqual(expect.arrayContaining([
      { label: "Framework", value: "ISO 27001" },
      { label: "Control status", value: "Open review" },
      { label: "Controls in selection", value: "1" },
      { label: "Covered controls", value: "0" },
      { label: "Open review controls", value: "1" },
      { label: "Coverage", value: "0%" },
      { label: "Evidence completeness", value: "0% (0/1)" },
    ]));

    fireEvent.click(screen.getByRole("button", { name: "Export filtered control coverage to PDF" }));
    expect(exportToPDF).toHaveBeenCalledOnce();
    const [pdfRows, pdfColumns, pdfTitle, pdfFilename, pdfOrientation, pdfSummary] = vi.mocked(exportToPDF).mock.calls[0];
    expect(pdfRows).toEqual([[
      "ISO 27001", "A.5.2", "Access responsibilities", "Open review", 1, 0, 1, "0%",
      "None mapped", "None linked",
    ]]);
    expect(pdfColumns).toContain("Evidence references");
    expect(pdfTitle).toBe("Audit Evidence Coverage by Control");
    expect(pdfFilename).toBe("compliance-control-coverage");
    expect(pdfOrientation).toBe("landscape");
    expect(pdfSummary).toEqual(expect.arrayContaining([
      { label: "Framework", value: "ISO 27001" },
      { label: "Control status", value: "Open review" },
      { label: "Controls in selection", value: "1" },
      { label: "Coverage", value: "0%" },
    ]));
  });
});
