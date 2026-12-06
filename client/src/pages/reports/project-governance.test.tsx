import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectGovernanceReport from "./project-governance";

const mockState = vi.hoisted(() => ({
  location: "/reports/project-variance",
  projects: [] as Array<Record<string, any>>,
  availableProjects: [] as Array<{ projectId: string; title: string }>,
  exportReport: vi.fn(),
}));

vi.mock("wouter", () => ({ useLocation: () => [mockState.location] }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: { projects: mockState.projects, availableProjects: mockState.availableProjects },
    isLoading: false,
    isError: false,
  }),
}));
vi.mock("@/lib/project-governance-export", () => ({
  exportProjectGovernanceReport: mockState.exportReport,
}));

const project = (overrides: Record<string, unknown> = {}) => ({
  projectId: "project-1",
  title: "Network refresh",
  budget: 1200,
  actualSpend: 450,
  startDate: "2026-01-01",
  targetEndDate: "2026-10-01",
  baseline: null,
  baselineComparisons: [],
  tasks: { total: 0, completed: 0, byStatus: {} },
  milestones: { total: 0, completed: 0, byStatus: {} },
  risks: {
    total: 0,
    inherentHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
    residualHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
    details: [],
      completedReviews: [],
  },
  ...overrides,
});

describe("Project governance reports", () => {
  beforeEach(() => {
    mockState.location = "/reports/project-variance";
    mockState.projects = [];
    mockState.availableProjects = [];
    mockState.exportReport.mockReset();
    mockState.exportReport.mockResolvedValue(undefined);
  });
  afterEach(() => cleanup());

  it("explains when no approved baseline exists and supports empty project results", () => {
    mockState.projects = [project()];
    mockState.availableProjects = [{ projectId: "project-1", title: "Network refresh" }];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("No approved baseline is available for comparison.")).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "project-1" } });
    expect(screen.getByRole("heading", { name: "Schedule & Budget Variance" })).toBeTruthy();

    cleanup();
    mockState.projects = [];
    mockState.availableProjects = [];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("No accessible projects are available for this report.").length).toBeGreaterThan(0);
  });

  it("shows schedule and budget variances for each approved baseline version", () => {
    mockState.projects = [project({
      baselineComparisons: [
        {
          versionNumber: "v2.0", approvedAt: "2026-02-02T00:00:00.000Z",
          baselineBudget: 600, baselineStartDate: "2026-01-05", baselineTargetEndDate: "2026-12-10",
          budgetVariance: -50, budgetChange: 100, scheduleVarianceDays: -5,
        },
        {
          versionNumber: "v1.0", approvedAt: "2026-01-02T00:00:00.000Z",
          baselineBudget: 500, baselineStartDate: "2026-01-01", baselineTargetEndDate: "2026-12-01",
          budgetVariance: -150, budgetChange: 200, scheduleVarianceDays: -14,
        },
      ],
    })];
    render(<ProjectGovernanceReport />);
    expect(screen.getByText("Delivery against approved baseline history")).toBeTruthy();
    expect(screen.getAllByText("v2.0")).toHaveLength(2);
    expect(screen.getAllByText("v1.0")).toHaveLength(2);
    expect(screen.getAllByText("-5 days")).toHaveLength(2);
    expect(screen.getAllByText("-14 days")).toHaveLength(2);
    expect(screen.getAllByText("Current budget change")).toHaveLength(3);
  });

  it("summarizes task and milestone completion", () => {
    mockState.location = "/reports/project-velocity";
    mockState.projects = [project({
      tasks: { total: 4, completed: 2, byStatus: { "In Progress": 2, Done: 2 } },
      milestones: { total: 2, completed: 1, byStatus: { Completed: 1, Pending: 1 } },
    })];
    render(<ProjectGovernanceReport />);
    expect(screen.getAllByText("2 / 4")).toHaveLength(2);
    expect(screen.getAllByText("1 / 2")).toHaveLength(2);
    expect(screen.getByText("In Progress: 2 · Done: 2")).toBeTruthy();
  });

  it("compares inherent and residual risk exposure and labels unassessed residual ratings", () => {
    mockState.location = "/reports/risk-heatmap";
    const inherent = Array.from({ length: 5 }, () => Array(5).fill(0));
    const residual = Array.from({ length: 5 }, () => Array(5).fill(0));
    inherent[3][4] = 1;
    residual[3][4] = 1;
    mockState.projects = [project({
      risks: {
        total: 1,
        inherentHeatmap: inherent,
        residualHeatmap: residual,
        details: [{
          title: "Supplier delay", category: "Schedule", status: "Identified",
          inherentProbability: 4, inherentImpact: 5, inherentScore: 20,
          residualProbability: 4, residualImpact: 5, residualScore: 20, residualAssessed: false,
        }],
        completedReviews: [],
      },
    })];
    render(<ProjectGovernanceReport />);
    expect(screen.getByRole("heading", { name: "Inherent exposure" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Residual exposure" })).toBeTruthy();
    expect(screen.getByText("Not assessed · using inherent")).toBeTruthy();
    expect(screen.getAllByText("4 × 5 = 20")).toHaveLength(2);
  });

  it("shows reviewer, DD-MM-YYYY completion date, and the exposure captured in each completed review", () => {
    mockState.location = "/reports/risk-heatmap";
    mockState.projects = [project({
      risks: {
        total: 1,
        inherentHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
        residualHeatmap: Array.from({ length: 5 }, () => Array(5).fill(0)),
        details: [],
        completedReviews: [{
          riskId: "risk-1",
          riskTitle: "Supplier delay",
          reviewerName: "Jordan Reviewer",
          completedAt: "14-02-2026",
          inherentProbability: 3,
          inherentImpact: 4,
          inherentScore: 12,
          residualProbability: 2,
          residualImpact: 1,
          residualScore: 2,
          residualAssessed: true,
        }],
      },
    })];
    render(<ProjectGovernanceReport />);

    expect(screen.getByText("Completed risk reviews")).toBeTruthy();
    expect(screen.getAllByText("Jordan Reviewer").length).toBeGreaterThan(0);
    expect(screen.getAllByText("14-02-2026").length).toBeGreaterThan(0);
    expect(screen.getAllByText("3 × 4").length).toBeGreaterThan(0);
    expect(screen.getAllByText("2 × 1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("12").length).toBeGreaterThan(0);
  });

  it("exports the active view with the currently selected project", async () => {
    mockState.location = "/reports/project-velocity";
    mockState.availableProjects = [{ projectId: "project-1", title: "Network refresh" }];
    render(<ProjectGovernanceReport />);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "project-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    await vi.waitFor(() => expect(mockState.exportReport).toHaveBeenCalledWith("throughput", "project-1"));
  });

  it("reports spreadsheet export errors in the page", async () => {
    mockState.exportReport.mockRejectedValueOnce(new Error("Export is unavailable."));
    render(<ProjectGovernanceReport />);
    fireEvent.click(screen.getByRole("button", { name: "Export Excel" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Export is unavailable.");
  });
});
