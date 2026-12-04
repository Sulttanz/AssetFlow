import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ComplianceControlCoverageReport from "./compliance-control-coverage";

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
vi.mock("@/components/layout/header", () => ({
  default: ({ title }: { title: string }) => <header><h1>{title}</h1></header>,
}));

describe("compliance control coverage report", () => {
  afterEach(() => cleanup());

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
});
